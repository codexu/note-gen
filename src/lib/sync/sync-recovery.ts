import { noteSyncCongestion, syncReadLimit } from './sync-scheduling'

export type SyncFailure = 'temporary' | 'rate-limit' | 'permanent' | 'unknown'

function failureText(error: unknown) {
  return error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
}

function retrySeconds(error: unknown) {
  const seconds = /\bHTTP (?:403|429|503) Retry-After: (\d+)\b/i.exec(failureText(error))?.[1]
  return Math.min(86_400, Number(seconds || 0))
}

export function classifySyncFailure(error: unknown): SyncFailure {
  const message = failureText(error)
  // A file name can itself contain "network" or "timeout". Structured data
  // errors and explicit HTTP statuses take precedence over transport wording.
  if (/SYNC_(?:DATA_|SWITCH_|CONVERSATION_|RECORDS_MISSING|RESTORE_INCOMPLETE)|\b(?:unauthorized|forbidden|permission denied|invalid token|conflict|certificate)\b/i.test(message)) return 'permanent'
  if (/(?:^|: )SYNC_(?:INDEX_CHANGED|LOCAL_BUSY)$/.test(message)) return 'temporary'
  if (message.startsWith('SYNC_GITEE_CONNECTION_FAILED:')) return 'temporary'
  const status = /\b(?:HTTP(?: status)?|status(?: code)?)[:\s]+(\d{3})\b/i.exec(message)?.[1]
    ?? (typeof error === 'object' && error && 'status' in error && error.status ? String(error.status) : undefined)
  if (status === '429' || retrySeconds(error) || /temporarily (?:blocked|rate limited)\b/i.test(message)) return 'rate-limit'
  if (status) return ['408', '500', '502', '503', '504'].includes(status) ? 'temporary' : 'permanent'
  if (/missing remote|invalid (?:remote|legacy)|attachment unavailable|not found|no such file|文件不存在/i.test(message)) return 'permanent'
  if (/failed to fetch|fetch failed|load failed|error sending request|network(?: ?error| request| connection| is| failure| unavailable)|offline|timed? out|timeout|connection (?:lost|reset|refused|closed)|ECONN(?:RESET|REFUSED)|ENETUNREACH|ETIMEDOUT|网络|超时|断网/i.test(message)) return 'temporary'
  return 'unknown'
}

export function canResumeTransfer(error: unknown) {
  const kind = classifySyncFailure(error)
  return kind === 'temporary' || kind === 'rate-limit'
}

export function recoveryDelay(error: unknown, attempt: number) {
  noteSyncCongestion()
  const limited = classifySyncFailure(error) === 'rate-limit'
  const hint = limited ? retrySeconds(error) : 0
  if (hint) return Math.max(5_000, hint * 1_000)
  const delays = limited
    ? [60_000, 120_000, 300_000]
    : [5_000, 15_000, 60_000, 300_000]
  return delays[Math.min(attempt, delays.length - 1)]
}

// Only retry a read, never a mutation whose response might have been lost.
export async function retrySyncRead<T>(read: () => Promise<T>, current: () => boolean = () => true): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    try {
      const result = await read()
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      return result
    } catch (error) {
      if (canResumeTransfer(error)) noteSyncCongestion()
      if (attempt >= 2 || classifySyncFailure(error) !== 'temporary'
        || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw error
      await new Promise(resolve => setTimeout(resolve, 400 * 3 ** attempt))
    }
  }
}

// Snapshot results preserve index order. Wait for in-flight reads to finish
// before the caller rolls back or releases its cache and repository lock.
export async function mapSyncReads<T, R>(
  entries: readonly T[], read: (item: T, index: number) => Promise<R>, concurrency = 3,
): Promise<R[]> {
  const results: R[] = new Array(entries.length)
  let next = 0
  const failures: unknown[] = []
  async function worker(slot: number) {
    // Retire extra workers as soon as the current read completes. A new
    // chunk can scale up again after typing or network congestion subsides.
    while (!failures.length && next < entries.length && slot < syncReadLimit(concurrency)) {
      const index = next++
      try {
        results[index] = await read(entries[index], index)
      } catch (error) {
        failures.push(error)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, (_, slot) => worker(slot)))
  if (failures.length) throw failures[0]
  return results
}
