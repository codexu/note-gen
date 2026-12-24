import { sanitizeSyncErrorMessage } from './remote-file'
import { SwitchJournalPersistenceError } from './platform-switch-journal'
import { readSyncStaleDetails } from './sync-stale-error'

export type RestoreFileChoice = 'retry' | 'ignore' | 'cancel'
export interface RestoreFileIssue {
  path: string
  error: string
  resolve: (choice: RestoreFileChoice | 'ignoreAll') => void
}

// A workspace path cannot start with a dot. Attachment paths always include
// their full .data/assets/ prefix, so the two namespaces do not overlap.
export interface RestoreFiles {
  ignored: Set<string>
  ignoredItems: Record<'canvases' | 'conversations', Set<string>>
  decide: (path: string, error: string) => Promise<RestoreFileChoice>
  assertActive: () => void
}

export function createRestoreFiles(
  show: (issue: RestoreFileIssue | null, ignored: string[]) => void,
  assertActive: () => void,
): RestoreFiles {
  const ignored = new Set<string>()
  let ignoreAll = false
  // Scans and verification have multiple workers. Present one choice at a time.
  let queue = Promise.resolve()
  return {
    ignored, assertActive,
    ignoredItems: { canvases: new Set(), conversations: new Set() },
    decide(path, error) {
      const decision = queue.then(async (): Promise<RestoreFileChoice> => {
        assertActive()
        // Check inside the queue so failures already waiting also skip the prompt.
        if (ignoreAll || ignored.has(path)) {
          ignored.add(path)
          return 'ignore'
        }
        const choice = await new Promise<RestoreFileChoice | 'ignoreAll'>(resolve => show({ path, error, resolve }, [...ignored]))
        if (choice === 'ignoreAll') ignoreAll = true
        if (choice === 'ignore' || choice === 'ignoreAll') ignored.add(path)
        show(null, [...ignored])
        return choice === 'ignoreAll' ? 'ignore' : choice
      })
      queue = decision.then(() => undefined, () => undefined)
      return decision
    },
  }
}

export async function restoreFile<T>(files: RestoreFiles | undefined, path: string, task: () => Promise<T>): Promise<T | undefined> {
  if (!files) return task()
  while (!files.ignored.has(path)) {
    files.assertActive()
    try {
      return await task()
    } catch (error) {
      files.assertActive()
      // A failed write-ahead log, changed target or cancellation affects the whole operation.
      if (error instanceof SwitchJournalPersistenceError || readSyncStaleDetails(error)?.check === 'configuration'
        || (error instanceof Error && error.message === 'SYNC_SWITCH_CANCELLED')) throw error
      const choice = await files.decide(path, sanitizeSyncErrorMessage(error))
      if (choice === 'cancel') throw new Error('SYNC_SWITCH_CANCELLED')
      if (choice === 'ignore') return
    }
  }
}
