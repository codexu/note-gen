import { Store } from '@tauri-apps/plugin-store'
import { lstat, readDir } from '@tauri-apps/plugin-fs'
import { getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision, lockEditorPathsForMutation } from '@/lib/editor-deactivation'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore, { isArticleDiskReloadBlocked } from '@/stores/article'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import { useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import {
  fileSyncContentHash, fileSyncProofKeyForMetadata, getFileSyncProofKey, readMoveProofs,
  commitReceivedFileProofs, type ReceivedFileProof,
} from './file-sync-proof'
import type { WorkspaceRemotePlatform } from './guarded-workspace-upload'
import { isMissingMovePath, workspaceMoveHash } from './move-content'
import { getPathMoveConfiguration } from './path-move-configuration'
import { rememberReceivedMove } from './received-link-repair'
import { normalizeRemoteVersion } from './remote-content-cache'
import { workspacePathCheck } from './remote-library'
import { hasPendingAssetUpload, isSafeWorkspaceFile } from './static-asset-sync-queue'
import { getCurrentSyncContext, queueFileMetadataWrite, syncMetadataKey } from './sync-context'
import { getPendingWorkspacePathMoves, runWorkspacePathPullWrite } from './workspace-path-moves'

// A separate temporary key in the local inventory. No changes to inventory
// format, server files or durable proofs. Only one native rename runs at a time.
type Receipt = { source: string; target: string; before: string; version: string; hash: string }
const pendingKey = (scope: string) => 'receiving:' + scope
const inventory = () => Store.load('sync_remote_inventory.json')
const checksum = (scope: string, files: Receipt[]) => fileSyncContentHash(JSON.stringify([
  scope, files.map(f => [f.source, f.target, f.before, f.version, f.hash]),
]))
const active = new Set<string>()

export function needsMoveRecovery(scope: string) {
  return active.has(scope)
}

async function clear(scope: string) {
  const store = await inventory()
  await store.delete(pendingKey(scope))
  await store.save()
  active.delete(scope)
}

export async function stageReceivedMove(scope: string, files: Receipt[]) {
  const store = await inventory()
  if (await store.has(pendingKey(scope))) {
    active.add(scope)
    throw new Error('SYNC_LOCAL_BUSY')
  }
  active.add(scope)
  await store.set(pendingKey(scope), { files, checksum: await checksum(scope, files) })
  await store.save()
  return () => clear(scope)
}

const fold = (path: string) => path.normalize('NFC').toLowerCase()

// A case-insensitive lookup can resolve both paths. Require the actual
// directory entry at the changed segment, never infer completion from exists().
async function sourceGone(source: string, target: string) {
  if (fold(source) !== fold(target)) {
    const options = await getFilePathOptions(source)
    try {
      await lstat(options.path, { baseDir: options.baseDir })
      return false
    } catch (error) {
      if (!isMissingMovePath(error)) throw error
      return isSafeWorkspaceFile(source, { allowMissing: true })
    }
  }
  const parts = source.split('/')
  const next = target.split('/')
  const index = parts.findIndex((part, i) => part !== next[i])
  if (index < 0) return false
  const dir = await getFilePathOptions(parts.slice(0, index).join('/'))
  const entries = await readDir(dir.path, { baseDir: dir.baseDir })
  return entries.some(entry => entry.name === next[index]) && !entries.some(entry => entry.name === parts[index])
}

// Recovery never renames, deletes or uploads. Only finish missing receipts
// when disk, remote and the old accepted version still agree.
export async function recoverReceivedMove(scope: string, platform: WorkspaceRemotePlatform, current: () => boolean) {
  const recovered: Receipt[] = []
  const store = await inventory()
  const key = pendingKey(scope)
  if (!await store.has(key)) { active.delete(scope); return recovered }
  active.add(scope)
  await runWorkspacePathPullWrite(async () => {
    const pending = await store.get<{ files: Receipt[]; checksum: string }>(key)
    if (!pending) return clear(scope)
    const { files } = pending
    if (!Array.isArray(files) || files.some(f => !f || typeof f.source !== 'string' || typeof f.target !== 'string'
      || !validSyncPath(f.source) || !validSyncPath(f.target)
      || f.source === f.target || typeof f.version !== 'string' || typeof f.before !== 'string' || typeof f.hash !== 'string'
      || !normalizeRemoteVersion(f.version) || !normalizeRemoteVersion(f.before)
      || !/^(?:[a-f0-9]{64}|git:[a-f0-9]{40}(?:[a-f0-9]{24})?)$/i.test(f.hash))
      || await checksum(scope, files) !== pending.checksum) return clear(scope)
    const config = await getPathMoveConfiguration()
    const context = await getCurrentSyncContext()
    const settings = await Store.load('store.json')
    const assertScope = async () => {
      if (!current() || await settings.get('platformSwitchRecovery')
        || await getFileSyncProofKey('', platform) !== scope || !current()) throw new Error('SYNC_SWITCH_STALE')
    }
    if (!config || config.provider !== platform || context.provider !== platform) return
    await assertScope()
    const root = await getCurrentEditorWorkspaceRoot()
    const lookup = await workspacePathCheck(platform)
    const moves = await getPendingWorkspacePathMoves()
    const ready: Receipt[] = []
    const revisions = new Map<string, { editor: number; deletion: number }>()
    const superseded = (path: string) => {
      const state = useSyncActivity.getState()
      const item = state.files.get(path)
      return (item && item.phase !== 'synced' && !(item.action === 'check' && item.phase === 'conflict' && !state.deferred.has(item)))
        || isFileDeletionPending(path) || hasPendingAssetUpload(path) || state.saves.get(path) === 'failed'
        || moves.some(move => [move.source, move.target].some(prefix =>
          fold(path) === fold(prefix) || fold(path).startsWith(fold(prefix) + '/')))
    }
    const busy = (path: string) => isArticleDiskReloadBlocked(path, root) || useSyncActivity.getState().saves.get(path) === 'saving'
    for (const file of files) {
      const { source, target, version, hash } = file
      if (!current()) return
      if (!await sourceGone(source, target)) continue
      // A newer operation owns its own receipts. Never restore an older
      // version over it, or block unrelated files behind an unresolved conflict.
      if (superseded(source) || superseded(target)) continue
      if (busy(source) || busy(target)) return
      for (const path of [source, target]) revisions.set(path, {
        editor: getEditorPathMutationRevision(path, root), deletion: getFileDeletionRevision(path),
      })
      if (!await isSafeWorkspaceFile(target)) continue
      const remote = await lookup(target)
      if (!remote || normalizeRemoteVersion(remote.version) !== normalizeRemoteVersion(version)) continue
      const blob = hash.startsWith('git:') ? hash.slice(4) : null
      const actual = await workspaceMoveHash(root, target, blob)
      if (!actual || (!blob && actual !== hash)) continue
      ready.push({ ...file, hash: actual })
    }
    await assertScope()
    if (!ready.length) return clear(scope)
    await queueFileMetadataWrite(async () => {
      const shas = await settings.get<Record<string, string>>('syncedFileShas') ?? {}
      const times = await settings.get<Record<string, number>>('lastSyncTimes') ?? {}
      const read = await readMoveProofs(ready.length * 2)
      const proofs: ReceivedFileProof[] = []
      const applied: Receipt[] = []
      for (const file of ready) {
        const { source, target, hash, version, before } = file
        const old = syncMetadataKey(context, source)
        const metadataKey = syncMetadataKey(context, target)
        const key = await fileSyncProofKeyForMetadata(old, config.identity)
        const previous = await read(key)
        const nextKey = await fileSyncProofKeyForMetadata(metadataKey, config.identity)
        const next = await read(nextKey)
        if (previous === false || next === false || (previous && previous.hash !== hash)
          || (next && (next.hash !== hash || next.version !== version))
          || (shas[metadataKey] !== undefined && shas[metadataKey] !== version)
          || (shas[old] !== undefined && shas[old] !== before && !(shas[old] === '' && next))
          || (shas[old] === undefined && !previous && !next)) continue
        if (previous && normalizeRemoteVersion(previous.version) !== normalizeRemoteVersion(before)) continue
        proofs.push({ key, nextKey, hash, version, before: previous?.version ?? before })
        applied.push(file)
        shas[old] = ''
        shas[metadataKey] = version
        delete times[old]
        times[metadataKey] = Date.now()
      }
      await assertScope()
      if ([...revisions].some(([path, revision]) => superseded(path) || busy(path)
        || revision.editor !== getEditorPathMutationRevision(path, root)
        || revision.deletion !== getFileDeletionRevision(path))) return
      const unlock = lockEditorPathsForMutation([...revisions.keys()], root)
      if (!unlock) return
      try {
        if (proofs.length) {
          await commitReceivedFileProofs(proofs, assertScope)
          await assertScope()
          await settings.set('syncedFileShas', shas)
          await settings.set('lastSyncTimes', times)
          await settings.save()
          await assertScope()
          const article = useArticleStore.getState()
          for (const { source, target, hash } of applied) {
            rememberReceivedMove(scope, source, target, hash)
            if (article.fileTreeInitialized || article.mobilePage) {
              article.removeLocalEntry(source)
              article.reconcileLocalFile(target, true)
            }
          }
        }
        await clear(scope)
        for (const file of applied) recovered.push(file)
      } finally { unlock() }
    })
  })
  return recovered
}
