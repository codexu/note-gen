import { invoke } from '@tauri-apps/api/core'
import { bytesToBase64Url } from '@/lib/self-hosted-sync/blob'
import { syncContentBytes } from './file-content'
import { syncStaleError } from './sync-stale-error'

async function snapshotHash(bytes: Uint8Array) {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))))
}

// Reuse the native journal: fsync a sibling, verify the destination immediately
// before installation, then atomically replace it (or exclusively create it).
// A rollback has the same precondition as a write, with the snapshots reversed.
export async function replaceSyncSnapshot(
  workspaceRoot: string, relativePath: string, previous: string | Uint8Array | null,
  next: string | Uint8Array, current: () => boolean,
) {
  const bytes = syncContentBytes(next)
  const expectedHash = await snapshotHash(bytes)
  const hash = previous === null ? null : await snapshotHash(syncContentBytes(previous))
  const stale = () => syncStaleError({ stage: 'apply', path: relativePath, source: 'local', check: 'content' })
  if (!current()) throw stale()
  try {
    await invoke('self_hosted_atomic_write', {
      workspaceId: 'local-file-sync', objectId: null, workspaceRoot, relativePath,
      contents: bytesToBase64Url(bytes), expectedHash, targetSnapshot: { hash },
    })
  } catch (error) {
    if (String(error).includes('remote_asset_local_activity')) throw stale()
    throw error
  }
}
