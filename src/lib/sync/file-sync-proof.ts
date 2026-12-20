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

/** Record the accepted upload/download bytes, not a later local disk snapshot. */
export async function recordFileSyncProof(
  key: string | null, content: string | Uint8Array, version?: string, isCurrent: () => boolean = () => true,
): Promise<void> {
  if (!key || !isCurrent()) return
  const operation = writes.then(async () => {
    if (!isCurrent()) return
    const store = await Store.load('sync_file_proofs.json')
    if (!isCurrent()) return
    const digest = await fileSyncContentHash(content)
    if (!isCurrent()) return
    await store.set(key, { hash: digest, version, updatedAt: Date.now() } satisfies FileSyncProof)
    await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}

export type MovedFileProof = { metadataKey: string; hash: string; version: string }

/** Serialize with old-path invalidations and persist directory moves in one batch. */
export async function recordMovedFileSyncProofs(
  identity: string, files: MovedFileProof[], assertCurrent: () => Promise<unknown>,
) {
  if (!files.length) return
  const operation = writes.then(async () => {
    const store = await Store.load('sync_file_proofs.json')
    const keys = await Promise.all(files.map(file => fileSyncProofKeyForMetadata(file.metadataKey, identity)))
    await assertCurrent()
    for (const [index, { hash, version }] of files.entries()) {
      await store.set(keys[index], { hash, version, updatedAt: Date.now() } satisfies FileSyncProof)
    }
    await store.save()
  })
  writes = operation.catch(() => undefined)
  return operation
}

// A deleted file's path may be reused before its remote deletion is processed.
// Keep the old SHA for the pending DELETE, but never authorize a PUT with it.
// A tombstone also masks proofs in the old 'entries' store.
export async function fileSyncProofInvalidated(key: string) {
  return (await (await Store.load('sync_file_proofs.json')).get(key)) === false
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
