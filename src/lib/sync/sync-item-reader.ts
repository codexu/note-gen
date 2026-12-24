import type { Store } from '@tauri-apps/plugin-store'
import type { SyncPlatform } from '@/types/sync'
import { downloadRemoteBytesWithVersion, listRemoteLibraryFiles } from './remote-library'
import { gitBlobVersion, normalizeRemoteVersion, openRemoteContentCache } from './remote-content-cache'
import { isMissingRemoteFileError } from './remote-file'
import { canResumeTransfer, mapSyncReads, retrySyncRead } from './sync-recovery'

export type SyncReadProgress = (completed: number, total: number) => void
type IndexedItem = { path: string }

// Listings are an optimization only. The data index remains authoritative,
// including when an older provider cannot enumerate a subtree or supply ETags.
async function openItemCache(store: Store, folderPath: string) {
  const platform = await store.get<SyncPlatform>('primaryBackupMethod') || 'github'
  if (platform === 'local' || platform === 'selfHosted' || platform === 'cloudFolder') return
  const git = platform !== 'webdav' && platform !== 's3'
  try {
    const { targetIdentity } = await import('./platform-switch-plan')
    const identity = await targetIdentity(platform)
    const listing = await listRemoteLibraryFiles({ platform, scope: 'data', folderPath })
    const files = new Map(listing.map(file => [file.path, file]))
    if (!files.size) return
    const cache = await openRemoteContentCache(JSON.stringify(['indexed-data', identity, folderPath]))
    cache.reconcileInventory('data', listing)
    return {
      commit: cache.commit,
      async read(path: string, fallback: () => Promise<string | null>) {
        const file = files.get(path)
        const version = normalizeRemoteVersion(file?.sha)
        if (!file || !version || (git && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(version))) return fallback()
        try {
          const loaded = await cache.read('data', path, file.sha, file.size, async () => {
            const result = await downloadRemoteBytesWithVersion(path, 'data', platform)
            if (!git) return result
            const blob = await gitBlobVersion(result.content, version.length)
            if (result.version && normalizeRemoteVersion(result.version) !== blob) throw new Error('SYNC_SWITCH_STALE')
            return { content: result.content, version: blob }
          })
          return new TextDecoder('utf-8', { fatal: true }).decode(loaded.bytes)
        } catch (error) {
          // Preserve the adapter's missing-item handling and index recheck.
          if (error instanceof Error && isMissingRemoteFileError(error.message)) return fallback()
          throw error
        }
      },
    }
  } catch (error) {
    if (canResumeTransfer(error)) throw error
    // Some providers permit individual reads but not directory listings.
    return undefined
  }
}

// Keep each committed chunk independently reusable across retries/restarts.
// No item receipt or domain baseline is advanced by a cache write.
export async function readIndexedSyncItems<T extends IndexedItem, R>(
  store: Store, folder: string, entries: T[],
  read: (path: string) => Promise<string | null>,
  parse: (entry: T, content: string | null) => R,
  current: () => boolean, progress?: SyncReadProgress,
) {
  const results = new Map<T, R>()
  if (!entries.length) return results
  progress?.(0, entries.length)
  const cache = entries.length >= 4 ? await retrySyncRead(() => openItemCache(store, folder), current) : undefined
  for (let start = 0; start < entries.length; start += 24) {
    try {
      await mapSyncReads(entries.slice(start, start + 24), async entry => {
        const direct = () => read(entry.path)
        const content = await retrySyncRead(() => cache ? cache.read(entry.path, direct) : direct(), current)
        results.set(entry, parse(entry, content))
        progress?.(results.size, entries.length)
      })
    } finally {
      await cache?.commit()
    }
  }
  return results
}
