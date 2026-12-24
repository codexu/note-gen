import { Store } from '@tauri-apps/plugin-store'
import useSettingStore from '@/stores/setting'
import type { SyncPlatform } from '@/types/sync'
import { syncContentBytes } from './file-content'
import { getPathMoveConfiguration } from './path-move-configuration'
import { getSyncMetadataKey } from './sync-context'

interface FileSyncProof {
  hash: string
  version?: string
  updatedAt: number
}

let writes: Promise<void> = Promise.resolve()
let workspaceRevision = 0
let observingWorkspace = false

/** Returning to the same workspace must not revive an earlier transfer. */
export function captureFileSyncWorkspaceGuard(): () => boolean {
  if (!observingWorkspace) {
    observingWorkspace = true
    useSettingStore.subscribe((state, previous) => {
      if (state.workspacePath !== previous.workspacePath) workspaceRevision++
    })
  }
  const revision = workspaceRevision
  const path = useSettingStore.getState().workspacePath
  return () => revision === workspaceRevision && path === useSettingStore.getState().workspacePath
}

export async function fileSyncContentHash(content: string | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(syncContentBytes(content)).buffer)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function fileSyncProofKeyForMetadata(metadataKey: string, identity: string) {
  return fileSyncContentHash(JSON.stringify([metadataKey, identity]))
}

/** Bind a receipt to the actual provider target, never merely a relative path. */
export async function getFileSyncProofKey(path: string, platform: SyncPlatform): Promise<string | null> {
  const target = await getPathMoveConfiguration()
  if (!target || target.provider !== platform) return null
  const metadataKey = await getSyncMetadataKey(path, platform)
  return fileSyncProofKeyForMetadata(metadataKey, target.identity)
}

export async function getFileSyncProof(key: string): Promise<FileSyncProof | null> {
  const store = await Store.load('sync_file_proofs.json')
  const proof = await store.get<FileSyncProof>(key)
    ?? (await store.get<Record<string, FileSyncProof>>('entries'))?.[key]
  return proof && /^[a-f0-9]{64}$/.test(proof.hash) && Number.isFinite(proof.updatedAt) ? proof : null
}

// A folder can have many notes. Open the store and read the legacy map
// once per candidate, keeping explicit deletion markers distinct from misses.
async function loadMoveProofs(count: number) {
  const store = await Store.load('sync_file_proofs.json')
  // Avoid one IPC round trip per key on large folder moves. Small batches
  // still use targeted reads so one image never requires a full store scan.
  const snapshot = count >= 32 ? new Map(await store.entries<unknown>()) : undefined
  const legacy = snapshot ? snapshot.get('entries') as Record<string, FileSyncProof> | undefined
    : await store.get<Record<string, FileSyncProof>>('entries')
  const read = async (key: string): Promise<FileSyncProof | false | undefined> => {
    const proof = (snapshot ? snapshot.get(key) as FileSyncProof | false | undefined : await store.get<FileSyncProof | false>(key)) ?? legacy?.[key]
    if (proof === undefined) return undefined
    if (!proof || !/^[a-f0-9]{64}$/.test(proof.hash) || !Number.isFinite(proof.updatedAt)) return false
    return proof
  }
  return { store, legacy, read }
}

export async function readMoveProofs(count = 0) {
  return (await loadMoveProofs(count)).read
}

export interface ReceivedFileProof {
  key: string
  nextKey: string
  before: string
  version: string
  hash: string
}

// Drain even a failed group before releasing the serialized writer. A late
// IPC response must never race a newer upload or deletion marker.
async function writeProofGroups<T>(files: readonly T[], write: (file: T) => Promise<unknown>) {
  for (let start = 0; start < files.length; start += 8) {
    const results = await Promise.allSettled(files.slice(start, start + 8).map(async file => write(file)))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
}

// Serialize both sides of a received move with uploads and invalidations.
// Never replace a tombstone or a different receipt that arrived mid-rename.
export function commitReceivedFileProofs(files: readonly ReceivedFileProof[], assertCurrent: () => Promise<void>) {
  const operation = writes.then(async () => {
    const { store, legacy, read } = await loadMoveProofs(files.length * 2)
    let changedLegacy = false
    for (const { key, nextKey, before, version, hash } of files) {
      const [old, next] = await Promise.all([read(key), read(nextKey)])
      if (key === nextKey || !/^[a-f0-9]{64}$/.test(hash) || old === false || next === false
        || (old && (old.hash !== hash || old.version !== before))
        || (next && (next.hash !== hash || next.version !== version))) throw new Error('SYNC_SWITCH_STALE')
    }
    await assertCurrent()
    const updatedAt = Date.now()
    await writeProofGroups(files, ({ nextKey, hash, version }) =>
      store.set(nextKey, { hash, version, updatedAt } satisfies FileSyncProof))
    await writeProofGroups(files, ({ key }) => {
      if (legacy && Object.hasOwn(legacy, key)) {
        delete legacy[key]
        changedLegacy = true
      }
      return store.delete(key)
    })
    if (changedLegacy) await store.set('entries', legacy)
    await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}

async function writeProof(
  key: string, getHash: () => string | Promise<string>, version: string | undefined, isCurrent: () => boolean,
  protectDeletion = false,
) {
  const operation = writes.then(async () => {
    if (!isCurrent()) return
    const store = await Store.load('sync_file_proofs.json')
    if (!isCurrent()) return
    if (protectDeletion && await store.get(key) === false) throw new Error('SYNC_SWITCH_STALE')
    const digest = await getHash()
    if (!isCurrent()) return
    await store.set(key, { hash: digest, version, updatedAt: Date.now() } satisfies FileSyncProof)
    await store.save()
  })
  writes = operation.catch(() => undefined)
  await operation
}

export function recordStreamedAssetProof(key: string, hash: string, version: string, current: () => boolean) {
  if (!/^[a-f0-9]{64}$/.test(hash) || !version) throw new Error('SYNC_SWITCH_STALE')
  return writeProof(key, () => hash, version, current, true)
}

/** Record the accepted upload/download bytes, not a later local disk snapshot. */
export async function recordFileSyncProof(
  key: string | null, content: string | Uint8Array, version?: string, isCurrent: () => boolean = () => true, path?: string,
  protectDeletion = false,
): Promise<void> {
  if (!key || !isCurrent()) return
  await writeProof(key, () => fileSyncContentHash(content), version, isCurrent, protectDeletion)
  if (path && /\.md$/i.test(path) && version && isCurrent()) {
    // Caching is optional. A lost cache never invalidates a durable receipt.
    try {
      const { cacheAcceptedNote } = await import('./note-recovery')
      await cacheAcceptedNote(path, key, content, isCurrent)
    } catch { /* Rebuild from the verified local bytes during idle time. */ }
  }
}

export type MovedFileProof = { metadataKey: string; hash: string; version: string }

/** Serialize verified batches with old-path invalidations. */
export async function recordVerifiedFileSyncProofs(
  identity: string, files: MovedFileProof[], assertCurrent: () => Promise<unknown>,
) {
  if (!files.length) return
  const operation = writes.then(async () => {
    const store = await Store.load('sync_file_proofs.json')
    const receipts = new Map<string, MovedFileProof>()
    for (const file of files) receipts.set(file.metadataKey, file)
    const entries = [...receipts.values()]
    const keys = new Map<string, string>()
    await writeProofGroups(entries, async ({ metadataKey }) => {
      keys.set(metadataKey, await fileSyncProofKeyForMetadata(metadataKey, identity))
    })
    await assertCurrent()
    const updatedAt = Date.now()
    await writeProofGroups(entries, ({ metadataKey, hash, version }) =>
      store.set(keys.get(metadataKey)!, { hash, version, updatedAt } satisfies FileSyncProof))
    await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}

export const recordMovedFileSyncProofs = recordVerifiedFileSyncProofs

// A deleted file's path may be reused before its remote deletion is processed.
// Keep the old SHA for the pending DELETE, but never authorize a PUT with it.
// A tombstone also masks proofs in the old 'entries' store.
export async function fileSyncProofInvalidated(key: string) {
  return (await (await Store.load('sync_file_proofs.json')).get(key)) === false
}

// A confirmed incoming deletion retires the old receipt. Unlike a local
// pending DELETE, it must not block a later remote recreation at this path.
export function retireReceivedNoteProof(key: string, version: string, hash: string, current: () => boolean) {
  return retireReceivedNoteProofs([{ key, version, hash }], current)
}

export function retireReceivedNoteProofs(
  entries: { key: string; version: string; hash: string }[], current: () => boolean,
) {
  const operation = writes.then(async () => {
    const store = await Store.load('sync_file_proofs.json')
    const legacy = await store.get<Record<string, FileSyncProof>>('entries')
    let changed = false, changedLegacy = false
    for (const { key, version, hash } of entries) {
      const proof = await store.get<FileSyncProof | false>(key) ?? legacy?.[key]
      if (!current()) break
      if (!proof || proof.version !== version || proof.hash !== hash) continue
      if (legacy && Object.hasOwn(legacy, key)) {
        delete legacy[key]
        changedLegacy = true
      }
      await store.delete(key)
      changed = true
    }
    if (changedLegacy) await store.set('entries', legacy)
    if (changed) await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}

export async function invalidateFileSyncProofs(
  path: string, platform: SyncPlatform, expectedScope?: string | null, knownPaths: Iterable<string> = [],
) {
  const operation = writes.then(async () => {
    const target = await getPathMoveConfiguration()
    if (!target || target.provider !== platform) return
    const context = await getSyncMetadataKey('', platform)
    const keyFor = (key: string) => fileSyncProofKeyForMetadata(key, target.identity)
    if (expectedScope && await keyFor(context) !== expectedScope) return
    const [workspace, provider, repo] = JSON.parse(context) as string[]
    const paths = new Set([path])
    const shas = await (await Store.load('store.json')).get<Record<string, string>>('syncedFileShas') ?? {}
    for (const candidate of knownPaths) if (candidate.startsWith(path + '/')) paths.add(candidate)
    for (const key of Object.keys(shas)) {
      if (!key.startsWith('[')) continue
      let parts: unknown
      try { parts = JSON.parse(key) } catch { continue }
      if (Array.isArray(parts) && parts[0] === workspace && parts[1] === provider && parts[2] === repo
        && typeof parts[3] === 'string' && parts[3].startsWith(path + '/')) paths.add(parts[3])
    }
    const store = await Store.load('sync_file_proofs.json')
    for (const child of paths) {
      const key = await keyFor(JSON.stringify([workspace, provider, repo, child]))
      await store.set(key, false)
    }
    await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}
