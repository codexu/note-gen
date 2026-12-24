import { invoke } from '@tauri-apps/api/core'
import { exists } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import {
  editorPathIsSameOrDescendant, getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision,
  lockEditorPathsForMutation, markEditorPathTreeMutation,
} from '@/lib/editor-deactivation'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore, { isArticleDiskReloadBlocked } from '@/stores/article'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import { recordSyncSuccess, useSyncActivity } from '@/stores/sync-activity'
import {
  fileSyncProofKeyForMetadata, getFileSyncProofKey, readMoveProofs,
  commitReceivedFileProofs, type ReceivedFileProof,
} from './file-sync-proof'
import type { WorkspaceRemotePlatform } from './guarded-workspace-upload'
import { readMergeDraft } from './merge-draft'
import { mergeInProgress } from './note-merge-journal'
import { getPathMoveConfiguration } from './path-move-configuration'
import { stageReceivedMove } from './received-move-recovery'
import { normalizeRemoteVersion } from './remote-content-cache'
import { rememberReceivedMove } from './received-link-repair'
import { remoteAttachmentDigest, workspacePathCheck } from './remote-library'
import { hasPendingAssetUpload } from './static-asset-sync-queue'
import { getCurrentSyncContext, queueFileMetadataWrite, syncMetadataKey } from './sync-context'
import { getSyncManager } from './sync-manager'
import { getPendingWorkspacePathMoves, runWorkspacePathPullWrite } from './workspace-path-moves'

type Paths = ReadonlyMap<string, string>
type Folder = { source: string; target: string; tree: string; paths: string[]; pruneRoot?: string }
const fold = (path: string) => path.normalize('NFC').toLowerCase()

// Only removed ancestors of a successfully processed file are eligible for
// cleanup. Never enumerate unrelated local folders looking for empty ones.
export function vacatedRoot(path: string, removed: Paths) {
  let root: string | undefined
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    const parent = path.slice(0, i)
    if (!removed.has(parent)) break
    root = parent
  }
  return root
}

export function matchRemoteFolders(removed: Paths, added: Paths, oldFolders: Paths, newFolders: Paths, git: boolean) {
  if (!oldFolders.size || !newFolders.size) return []
  const sources = new Map<string, string[]>()
  const targets = new Map<string, string[]>()
  const append = (map: Map<string, string[]>, root: string, path: string) => {
    const paths = map.get(root) ?? []
    paths.push(path)
    map.set(root, paths)
  }
  // Both endpoints may have gained or lost their parent in the same pass.
  const group = (notes: Paths, folders: Paths, groups: Map<string, string[]>) => {
    for (const path of notes.keys()) {
      for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
        const parent = path.slice(0, i)
        if (folders.has(parent)) append(groups, parent, path)
      }
    }
  }
  group(removed, oldFolders, sources)
  group(added, newFolders, targets)
  // Object stores can assign fresh ETags to every copy. A unique relative
  // layout only suggests a pairing there. receive() still compares bytes.
  const signature = (root: string, paths: string[], folders: Paths, versions: Paths) =>
    JSON.stringify([folders.get(root), paths.slice().sort().map(path =>
      [path.slice(root.length), git ? versions.get(path) : undefined])])
  const candidates = new Map<string, string[]>()
  for (const [root, paths] of targets) append(candidates, signature(root, paths, newFolders, added), root)
  const matches = new Map<string, Folder | null>()
  for (const [source, paths] of sources) {
    const key = signature(source, paths, oldFolders, removed)
    const options = candidates.get(key)
    if (options?.length !== 1) continue
    const target = options[0]
    if (source === target || fold(source).startsWith(fold(target) + '/') || fold(target).startsWith(fold(source) + '/')) continue
    matches.set(key, matches.has(key) ? null : {
      source, target, paths, tree: oldFolders.get(source)!, pruneRoot: vacatedRoot(source, oldFolders),
    })
  }
  // Prefer the highest matching tree. Never pair two sources to one file,
  // including when the same subtree also exists as an independent folder.
  const covered = new Set<string>()
  const destinations = new Map<string, number>()
  const candidatesByDepth = [...matches.values()].filter((item): item is Folder => !!item)
    .sort((a, b) => a.source.length - b.source.length)
    .filter(({ source, target, paths }) => {
      if (paths.some(path => covered.has(path))) return false
      for (const path of paths) {
        covered.add(path)
        const next = fold(target + path.slice(source.length))
        destinations.set(next, (destinations.get(next) ?? 0) + 1)
      }
      return true
    })
  return candidatesByDepth.filter(({ source, target, paths }) =>
    paths.every(path => destinations.get(fold(target + path.slice(source.length))) === 1))
}

// Attachment-only directories have no note pairs. Prefer a unique tree,
// then a paired ancestor, then a unique relative layout. These are hints:
// every file must still match its accepted bytes and the new remote path.
export function attachmentFolderPairs(oldFolders: Paths, newFolders: Paths, folders: Folder[]) {
  const pairs = new Map<string, string>()
  if (!oldFolders.size || !newFolders.size) return pairs
  const claimed = new Set<string>()
  const pair = (source: string, target: string) => {
    if (pairs.has(source) || claimed.has(fold(target)) || source === target
      || fold(source).startsWith(fold(target) + '/') || fold(target).startsWith(fold(source) + '/')) return
    pairs.set(source, target)
    claimed.add(fold(target))
  }
  const unique = (paths: Paths, key: (path: string, tree: string) => string) => {
    const result = new Map<string, string | null>()
    for (const [path, tree] of paths) {
      const id = key(path, tree)
      if (id) result.set(id, result.has(id) ? null : path)
    }
    return result
  }
  const match = (key: (path: string, tree: string) => string) => {
    const targets = unique(newFolders, key)
    for (const [id, source] of unique(oldFolders, key)) {
      const target = targets.get(id)
      if (source && target) pair(source, target)
    }
  }
  match(path => fold(path))
  match((_, tree) => tree)
  for (const folder of folders) pair(folder.source, folder.target)
  // An edited link changes the tree ID. Moving into a newly created parent
  // can also add an extra level on one side.
  match(path => path.slice(path.lastIndexOf('/') + 1))
  const parent = (path: string) => path.substring(0, path.lastIndexOf('/'))
  const roots = (paths: Paths) => [...paths.keys()].filter(path => !paths.has(parent(path)))
  const from = roots(oldFolders)
  const to = roots(newFolders)
  if (from.length === 1 && to.length === 1) pair(from[0], to[0])
  for (const source of [...oldFolders.keys()].sort((a, b) => a.length - b.length)) {
    const base = parent(source)
    const next = pairs.get(base)
    if (!next) continue
    const target = next + source.slice(base.length)
    if (newFolders.has(target)) pair(source, target)
  }
  return pairs
}

// Require an immutable Git tree or an exact case-only directory rename
// with individually verified contents and versions.
export async function receiveVerifiedFolder(
  folder: Folder, removed: Paths, platform: WorkspaceRemotePlatform, scope: string,
  available: () => boolean, ownsScope: () => boolean,
) {
  const { source, target, tree } = folder
  const caseOnly = !tree && fold(source) === fold(target) && source !== target
  if ((!tree && !caseOnly) || !available()) return false
  const root = await getCurrentEditorWorkspaceRoot()
  const context = await getCurrentSyncContext()
  const config = await getPathMoveConfiguration()
  if (!config || config.provider !== platform || context.provider !== platform) return false
  const keyFor = (path: string) => fileSyncProofKeyForMetadata(syncMetadataKey(context, path), config.identity)
  if (await keyFor('') !== scope) return false
  // A partial per-note move may already have created the destination.
  // Avoid rechecking every receipt on subsequent slices in that case.
  if (fold(source) !== fold(target)) {
    const location = await getFilePathOptions(target)
    if (await exists(location.path, { baseDir: location.baseDir }).catch(() => true)) return false
  }
  const destination = (path: string) => target + path.slice(source.length)
  const paths = [source, target, ...folder.paths, ...folder.paths.map(destination)]
  if (new Set(folder.paths.map(fold)).size !== folder.paths.length) return false
  const revisions = paths.map(path => getEditorPathMutationRevision(path, root))
  const deletions = paths.map(path => getFileDeletionRevision(path))
  const within = (path?: string | null) => !!path && [source, target].some(prefix =>
    editorPathIsSameOrDescendant(fold(path), fold(prefix), fold(root)))
  const keys: string[] = []
  const idle = () => {
    const article = useArticleStore.getState()
    const state = useSyncActivity.getState()
    return available() && !state.loading && !state.storageError && !Object.keys(article.pendingFileTreeRenames).length
      && !within(article.mobilePage?.directory) && !within(article.activeFilePath)
      && !within(article.readFilePath) && !within(article.aiGeneratingFilePath)
      && !article.openTabs.some(tab => within(tab.path))
      && ![...state.files.values()].some(item => item.phase !== 'synced' && !(item.action === 'check' && item.phase === 'conflict' && !state.deferred.has(item)) && within(item.path))
      && ![...state.saves].some(([path, status]) => (status === 'saving' || status === 'failed') && within(path))
      && !paths.some((path, i) => hasPendingAssetUpload(path) || isFileDeletionPending(path) || deletions[i] !== getFileDeletionRevision(path)
        || revisions[i] !== getEditorPathMutationRevision(path, root))
      && !keys.some(key => mergeInProgress(key) || readMergeDraft(key))
  }
  if (!idle() || paths.some(path => isArticleDiskReloadBlocked(path, root))) return false
  const store = await Store.load('store.json')
  const accepted = await store.get<Record<string, string>>('syncedFileShas') ?? {}
  const hasDestination = (shas: Record<string, string>, path: string) => {
    const key = syncMetadataKey(context, path)
    if (Object.hasOwn(shas, key)) return !!shas[key]
    return context.workspaceKey === '__default__' && context.allowLegacyMetadata && !!shas[path]
  }
  const expected: Record<string, string> = Object.create(null)
  const proofs: (ReceivedFileProof & { metadataKey: string; recorded?: string })[] = []
  const readProofs = await readMoveProofs(folder.paths.length * 2)
  const checkedAt = Date.now()
  const check = await workspacePathCheck(platform)
  for (const path of folder.paths) {
    if (!available()) return false
    const next = destination(path)
    const recorded = accepted[syncMetadataKey(context, path)]
    const metadataKey = syncMetadataKey(context, next)
    if (hasDestination(accepted, next)) return false
    const [key, nextKey] = await Promise.all([keyFor(path), keyFor(next)])
    keys.push(key, nextKey)
    const [proof, existing] = await Promise.all([readProofs(key), readProofs(nextKey)])
    if (existing !== undefined || proof === false) return false
    const before = recorded ?? (/\.md$/i.test(path) ? undefined : proof?.version)
    if (!before || (proof && normalizeRemoteVersion(proof.version) !== normalizeRemoteVersion(before))) return false
    let version = before
    let hash = proof?.hash
    if (caseOnly) {
      if (!hash || !normalizeRemoteVersion(before)) return false
      const remote = await remoteAttachmentDigest(next, platform)
      if (!remote || !normalizeRemoteVersion(remote.etag) || remote.content.hash !== hash) return false
      version = remote.etag
    } else {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(before)) return false
      const blob = removed.get(path) ?? normalizeRemoteVersion((await check(next))?.version)
      if (normalizeRemoteVersion(before) !== blob) return false
      // The native verifier derives the legacy SHA-256 in the rename pass.
      hash ??= 'git:' + before
    }
    expected[path.slice(source.length + 1)] = hash
    proofs.push({ key, nextKey, metadataKey, version, before: proof?.version ?? before, recorded, hash })
  }
  const verifyRemote = async (lookup: typeof check) => {
    if (caseOnly) {
      if (await lookup(source, true, target)) throw new Error('SYNC_SWITCH_STALE')
      for (const [i, path] of folder.paths.entries()) {
        if (normalizeRemoteVersion((await lookup(destination(path)))?.version) !== normalizeRemoteVersion(proofs[i].version)) {
          throw new Error('SYNC_SWITCH_STALE')
        }
      }
      return
    }
    if (await lookup(folder.pruneRoot ?? source, true) || (await lookup(target, true))?.version !== tree) {
      throw new Error('SYNC_SWITCH_STALE')
    }
  }
  if (!idle()) return false
  await verifyRemote(check)
  const assertScope = async () => {
    if (!ownsScope() || await getFileSyncProofKey('', platform) !== scope
      || await store.get('platformSwitchRecovery') || !ownsScope()) throw new Error('SYNC_SWITCH_STALE')
  }
  return runWorkspacePathPullWrite(async () => {
    const moves = await getPendingWorkspacePathMoves()
    if (moves.some(move => [move.source, move.target].some(path => within(path)
      || [source, target].some(prefix => fold(prefix).startsWith(fold(path) + '/'))))) return false
    let moved = false
    let pruned: string | null = null
    await queueFileMetadataWrite(async () => {
      const shas = await store.get<Record<string, string>>('syncedFileShas') ?? {}
      const times = await store.get<Record<string, number>>('lastSyncTimes') ?? {}
      for (const [i, path] of folder.paths.entries()) {
        const old = syncMetadataKey(context, path)
        const { metadataKey, version } = proofs[i]
        if (shas[old] !== proofs[i].recorded || hasDestination(shas, destination(path))) return
        shas[old] = ''
        shas[metadataKey] = version
        delete times[old]
        times[metadataKey] = Date.now()
      }
      if (Date.now() - checkedAt > 5_000) await verifyRemote(await workspacePathCheck(platform))
      await assertScope()
      if (!await getSyncManager().automaticPullEnabled() || !idle()
        || paths.some(path => isArticleDiskReloadBlocked(path, root))) return
      const unlock = lockEditorPathsForMutation(paths, root)
      if (!unlock) return
      try {
        const finish = await stageReceivedMove(scope, folder.paths.map((path, i) => ({
          source: path, target: destination(path), before: proofs[i].recorded ?? proofs[i].before, version: proofs[i].version, hash: proofs[i].hash,
        })))
        await assertScope()
        if (!idle()) { await finish(); return }
        try {
          const result = await invoke<[string | null, Record<string, string>]>('move_verified_note_folder', {
            workspaceRoot: root, sourcePath: source, targetPath: target, expected, pruneRoot: folder.pruneRoot ?? null,
          })
          pruned = result[0]
          for (const [i, path] of folder.paths.entries()) {
            if (proofs[i].hash.startsWith('git:')) proofs[i].hash = result[1][path.slice(source.length + 1)]
          }
        } catch (error) {
          if (!/folder_not_movable|Invalid synchronized/.test(String(error))) throw error
          await finish()
          return
        }
        moved = true
        markEditorPathTreeMutation(pruned ?? source, root)
        markEditorPathTreeMutation(target, root)
        await assertScope()
        await commitReceivedFileProofs(proofs, assertScope)
        await assertScope()
        await store.set('syncedFileShas', shas)
        await store.set('lastSyncTimes', times)
        await store.save()
        await finish()
      } finally {
        unlock()
      }
    })
    if (!moved || !ownsScope()) return false
    for (const [index, path] of folder.paths.entries()) {
      rememberReceivedMove(scope, path, destination(path), proofs[index].hash)
    }
    const article = useArticleStore.getState()
    if (article.fileTreeInitialized || article.mobilePage) article.reconcileReceivedFolder(source, target, pruned)
    recordSyncSuccess()
    try {
      const vectors = await import('@/db/vector')
      if (ownsScope()) await vectors.renameVectorDocumentsByPrefix(source, target)
      if (ownsScope()) await useArticleStore.getState().initVectorIndexedFiles()
    } catch { /* A derived index can be rebuilt without replaying the rename. */ }
    return true
  })
}
