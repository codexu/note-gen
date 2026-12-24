import { classifySyncFailure } from './sync-recovery'

export type SyncStrategy = 'merge' | 'local' | 'remote'
export type SyncDomain = 'records' | 'settings' | 'conversations'

// Only a confirmed snapshot can authorize a one-way transfer or deletion.
// An absent destination is different from an unreadable one. Callers must
// finish inventory and validation before providing hashes.
export function planFileTransfer(strategy: SyncStrategy, resolved: string, local?: string, remote?: string) {
  return {
    writeLocal: strategy !== 'local' && local !== resolved,
    writeRemote: strategy !== 'remote' && remote !== resolved,
  }
}

export function dataDomainForPath(path: string): SyncDomain | undefined {
  if (path === '.data/marks.json' || path === '.data/tags.json' || path === '.data/canvases.json'
    || path.startsWith('.data/canvases/') || path.startsWith('.data/assets/records/')) return 'records'
  if (path === '.data/settings.json' || path === '.data/memories.json') return 'settings'
  if (path === '.data/chats.json' || path.startsWith('.data/conversations/') || path.startsWith('.data/assets/conversations/')) return 'conversations'
}

type DomainPlanInput = {
  localPending: boolean
  remoteChanged: boolean
  requiresMerge: boolean
  canReplaceLocal: () => Promise<boolean>
}

// A manual refresh is still two-way. A confirmed full restore has its own
// inventory, backup and verification and never goes through this decision.
export async function planDomainSync(input: DomainPlanInput): Promise<'merge' | 'pull' | 'upload' | 'idle'> {
  if (input.requiresMerge) return 'merge'
  if (input.remoteChanged) return await input.canReplaceLocal() ? 'pull' : 'merge'
  return input.localPending ? 'upload' : 'idle'
}

export function syncRetryDelay(message: string, previousAttempts: number) {
  const kind = classifySyncFailure(message)
  if (previousAttempts >= 3 || kind === 'permanent' || kind === 'rate-limit') return null
  return 5_000 * 2 ** previousAttempts
}

// Top-level operations share a lane. Internal steps run directly so a job
// cannot wait for another job queued behind itself.
export class DataSyncExecutor {
  private tail: Promise<void> = Promise.resolve()
  private revisions: Record<SyncDomain, number> = { records: 0, settings: 0, conversations: 0 }

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  idle() {
    return this.tail
  }

  changed(domain: SyncDomain) {
    this.revisions[domain]++
  }

  capture(domain: SyncDomain) {
    const revision = this.revisions[domain]
    return () => this.revisions[domain] === revision
  }
}

export async function runDomainBatch(
  domains: readonly SyncDomain[],
  execute: (domain: SyncDomain) => Promise<void>,
) {
  const failures = new Map<SyncDomain, string>()
  for (const domain of new Set(domains)) {
    try {
      await execute(domain)
    } catch (error) {
      failures.set(domain, error instanceof Error ? error.message : String(error))
    }
  }
  return failures
}
