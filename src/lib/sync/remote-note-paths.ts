import { invoke } from '@tauri-apps/api/core'
import { lstat, readFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import {
  editorPathsCouldReferToSameFile, getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision,
  lockEditorPathsForMutation, markEditorPathMutation, markEditorPathTreeMutation, runEditorPathWriteTransaction,
} from '@/lib/editor-deactivation'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore, { isArticleDiskReloadBlocked } from '@/stores/article'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import useSettingStore from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { dismissTransfer, updateTransfer, useSyncActivity } from '@/stores/sync-activity'
import { getLocalRecordedSha, setLocalRecordedSha } from './auto-sync'
import { sameFileBytes } from './file-content'
import {
  captureFileSyncWorkspaceGuard, fileSyncContentHash, fileSyncProofInvalidated, getFileSyncProof,
  getFileSyncProofKey, recordFileSyncProof, commitReceivedFileProofs, retireReceivedNoteProof,
} from './file-sync-proof'
import { readNoteSnapshot, type WorkspaceRemotePlatform } from './guarded-workspace-upload'
import { readMergeDraft } from './merge-draft'
import { isMissingMovePath, workspaceMoveHash } from './move-content'
import { mergeFiles, mergeInProgress } from './note-merge-journal'
import { keepAttachmentSnapshot, keepNoteSnapshot } from './note-recovery'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { attachmentFolderPairs, matchRemoteFolders, receiveVerifiedFolder, vacatedRoot } from './remote-folder-paths'
import { rememberReceivedMove } from './received-link-repair'
import { stageReceivedMove } from './received-move-recovery'
import { remoteAttachmentDigest, workspacePathCheck } from './remote-library'
import { getSyncRepoName } from './repo-utils'
import { getGiteaConnection } from './gitea-connection'
import { classifySyncFailure } from './sync-recovery'
import { withStaticAssetSyncLock } from './static-asset-sync-origin'
import { hasPendingAssetUpload, isSafeWorkspaceFile } from './static-asset-sync-queue'
import { getCurrentSyncContext, saveVerifiedFileMetadata, syncMetadataKey } from './sync-context'
import { getSyncManager, isSyncConfigured } from './sync-manager'
import { getPendingWorkspacePathMoves, runWorkspacePathPullWrite } from './workspace-path-moves'

type Paths = ReadonlyMap<string, string>
type Change = { attachment?: boolean; source: string; version: string; target?: string; targetVersion?: string; pruneRoot?: string; ambiguous: boolean; guardedDelete: boolean }
const fold = (path: string) => path.normalize('NFC').toLowerCase()
const gitProvider = (platform: WorkspaceRemotePlatform): platform is 'github' | 'gitee' | 'gitlab' | 'gitea' => ['github', 'gitee', 'gitlab', 'gitea'].includes(platform)

// Only pair a disappearing path with a unique newly observed path. A shared
// ETag is merely a candidate: opaque storage versions are not content hashes.
function changesFor(
  platform: WorkspaceRemotePlatform, removed: Paths, added: Paths,
  listings: ReadonlyMap<string, ReadonlyMap<string, string | null>>, pairs: Paths, oldFolders: Paths,
) {
  const names = new Map<string, string[]>()
  const versions = new Map<string, string[]>()
  const counts = new Map<string, number>()
  let remaining = 0
  for (const listing of listings.values()) {
    for (const [path, version] of listing) {
      if (version !== null) remaining++
      const key = fold(path)
      if (!names.has(key)) names.set(key, [])
      names.get(key)!.push(path)
    }
  }
  for (const [path, version] of added) {
    if (!versions.has(version)) versions.set(version, [])
    versions.get(version)!.push(path)
  }
  for (const version of removed.values()) counts.set(version, (counts.get(version) ?? 0) + 1)
  const batch: Change[] = []
  const activity = useSyncActivity.getState()
  for (const [source, version] of removed) {
    const matches = versions.get(version) ?? []
    const aliases = names.get(fold(source)) ?? []
    const paired = pairs.get(source)
    // Several identical (often blank) notes do not identify a rename.
    // Process those additions and deletions independently.
    const target = paired ?? (matches.length === 1 && counts.get(version) === 1 ? matches[0]
      : !gitProvider(platform) && !matches.length && added.size === 1 && removed.size === 1
        ? added.keys().next().value : undefined)
    const ambiguous = aliases.some(path => path !== target)
      || (!!target && (names.get(fold(target))?.length !== 1 || target === source))
    const pending = activity.files.get(source)
    const guardedDelete = !target && (added.size > 0 || removed.size > 10 || (!remaining && removed.size > 1)
      || pending?.phase === 'conflict' || (pending?.action === 'pull' && pending.phase !== 'synced'))
    batch.push({ source, version, target, targetVersion: target && added.get(target),
      pruneRoot: vacatedRoot(source, oldFolders), ambiguous, guardedDelete })
  }
  return batch
}

async function localBytes(path: string) {
  const options = await getFilePathOptions(path)
  return readFile(options.path, { baseDir: options.baseDir })
}

async function matchesLocalCopy(path: string, bytes: Uint8Array) {
  const options = await getFilePathOptions(path)
  const info = await lstat(options.path, { baseDir: options.baseDir })
  return info.isFile && !info.isSymlink && info.size === bytes.byteLength
    && sameFileBytes(bytes, await localBytes(path))
}

type Lookup = Awaited<ReturnType<typeof workspacePathCheck>>
type CheckedBatch = { check: Lookup; at: number; confirm: (check: Lookup) => Promise<boolean> }

// When the last notes are removed there is no surviving note to check.
// Verify that this repository actually held a removed blob at the old path.
// A fresh directory read still has to establish absence for every candidate.
async function confirmGitHistory(
  platform: WorkspaceRemotePlatform, removed: Paths, current: () => boolean,
) {
  if (!gitProvider(platform) || !current()) return false
  const context = await getCurrentSyncContext()
  if (context.provider !== platform) return false
  const shas = await (await Store.load('store.json')).get<Record<string, string>>('syncedFileShas') ?? {}
  const candidate = [...removed].find(([path, version]) => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(version)
    && !!normalizeRemoteVersion(shas[syncMetadataKey(context, path)]))
  if (!candidate) return false
  const [path, version] = candidate
  const repo = await getSyncRepoName(platform)
  const git = platform === 'github' ? await import('./github') : platform === 'gitee' ? await import('./gitee')
    : platform === 'gitlab' ? await import('./gitlab') : await import('./gitea')
  const branch = platform === 'gitea' ? (await getGiteaConnection()).branch : undefined
  const query = { path, repo, ref: branch || undefined }
  const result: unknown = await git.getFileCommits(query)
  const commits = result && typeof result === 'object' && 'data' in result ? result.data : result
  if (!Array.isArray(commits) || !current()) return false
  const latest = commits[0]
  const ref: unknown = latest?.parents?.[0]?.sha ?? latest?.parent_ids?.[0] ?? commits[1]?.sha ?? commits[1]?.id
  if (typeof ref !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(ref)) return false
  const previous: unknown = 'getFileContent' in git
    ? await git.getFileContent({ path, repo, ref })
    : await git.getFiles({ path, repo, ref })
  return current() && !!previous && typeof previous === 'object' && 'sha' in previous && previous.sha === version
}

// Prefer a surviving note in this exact repository, already received locally.
async function confirmSurvivor(
  platform: WorkspaceRemotePlatform, scope: string, check: Lookup, current: () => boolean,
  listings: ReadonlyMap<string, ReadonlyMap<string, string | null>>, added: Paths,
) {
  const context = await getCurrentSyncContext()
  const shas = await (await Store.load('store.json')).get<Record<string, string>>('syncedFileShas') ?? {}
  if (context.provider !== platform || await getFileSyncProofKey('', platform) !== scope) return false
  const candidates = [added, ...listings.values()]
  for (const listing of candidates) for (const [path, version] of listing) {
    if (!current()) return false
    if (!version || normalizeRemoteVersion(shas[syncMetadataKey(context, path)]) !== version) continue
    const item = useSyncActivity.getState().files.get(path)
    if (item && item.phase !== 'synced') continue
    const key = await getFileSyncProofKey(path, platform)
    if (!key || await fileSyncProofInvalidated(key) || !await isSafeWorkspaceFile(path)) continue
    const proof = await getFileSyncProof(key)
    const bytes = await localBytes(path)
    if (proof ? normalizeRemoteVersion(proof.version) !== version || await fileSyncContentHash(bytes) !== proof.hash
      : !gitProvider(platform) || await gitBlobVersion(bytes, version.length) !== version) continue
    return current() && normalizeRemoteVersion((await check(path))?.version) === version
  }
  return false
}

function refreshViews(platform: WorkspaceRemotePlatform, source: string, target?: string, newVersion?: string, pruned?: string | null) {
  const sync = useSyncStore.getState()
  if (platform === 's3') {
    sync.removeS3FileEtag(source)
    if (target && newVersion) sync.updateS3FileEtag(target, newVersion)
  } else if (platform === 'webdav') {
    sync.removeWebDAVFileEtag(source)
    if (target && newVersion) sync.updateWebDAVFileEtag(target, newVersion)
  }
  const article = useArticleStore.getState()
  if (article.fileTreeInitialized || article.mobilePage) {
    article.removeLocalEntry(pruned ?? source)
    if (target) article.reconcileLocalFile(target, true)
  }
}

async function refreshIndex(source: string, target: string | undefined, ownsScope: () => boolean) {
  // The vector index is derived data and must not cause a file retry.
  try {
    const vectors = await import('@/db/vector')
    if (!ownsScope()) return
    const index = useArticleStore.getState().vectorIndexedFiles
    if (target && index.has(source)) await vectors.renameVectorDocumentsByFilename(source, target)
    else await vectors.deleteVectorDocumentsByFilename(source)
    if (!ownsScope()) return
    const updated = new Map(useArticleStore.getState().vectorIndexedFiles)
    const at = updated.get(source)
    if (target && at !== undefined) updated.set(target, at)
    updated.delete(source)
    useArticleStore.setState({ vectorIndexedFiles: updated })
  } catch { /* The workspace can rebuild the index. */ }
}

async function receive(
  scope: string, platform: WorkspaceRemotePlatform, change: Change, available: () => boolean, ownsScope: () => boolean,
  movedTargets: string[], checked?: CheckedBatch,
): Promise<boolean | 'retry' | 'conflict'> {
  const { source, version, target, attachment } = change
  let targetVersion = change.targetVersion
  const paths = target ? [source, target] : [source]
  const root = await getCurrentEditorWorkspaceRoot()
  const activity = useSyncActivity.getState()
  const revisions = paths.map(path => getEditorPathMutationRevision(path))
  const sourceItem = activity.files.get(source)
  if (attachment && (!change.pruneRoot || !checked)) return false
  const retryDeletion = !attachment && !!checked && !target && !!sourceItem
    && ((sourceItem.action === 'pull' && (sourceItem.phase === 'queued' || sourceItem.phase === 'failed'))
      || (sourceItem.phase === 'conflict' && !sourceItem.error && ['pull', 'push'].includes(sourceItem.action)))
    && !activity.deferred.has(sourceItem) && !activity.mergeHints.has(sourceItem)
  const review = attachment && sourceItem?.action === 'check' && sourceItem.phase === 'conflict'
  if (sourceItem?.phase === 'conflict' && !retryDeletion && !review) return !attachment
  if (isFileDeletionPending(source)) return false
  const deletions = paths.map(path => getFileDeletionRevision(path))
  if (paths.some(path => isArticleDiskReloadBlocked(path, root))) return false
  const current = () => {
    const article = useArticleStore.getState()
    const state = useSyncActivity.getState()
    return available() && (!attachment || !paths.some(hasPendingAssetUpload))
      && !state.storageError && !state.loading && !Object.keys(article.pendingFileTreeRenames).length
      && (!sourceItem || (!state.deferred.has(sourceItem) && !state.mergeHints.has(sourceItem)))
      && paths.every((path, index) => {
        const busy = (name?: string | null) => !!name && editorPathsCouldReferToSameFile(name, path, root)
        return !busy(article.activeFilePath) && !busy(article.aiGeneratingFilePath) && !busy(article.readFilePath)
          && !article.openTabs.some(tab => busy(tab.path) && (!!target || tab.id === article.activeTabId))
          && !isFileDeletionPending(path)
          && deletions[index] === getFileDeletionRevision(path) && state.files.get(path) === activity.files.get(path)
          && state.saves.get(path) !== 'saving' && state.saves.get(path) !== 'failed'
          && revisions[index] === getEditorPathMutationRevision(path)
      })
  }
  if (!current()) return false
  if (!await isSafeWorkspaceFile(source)) {
    if (attachment) {
      const location = await getFilePathOptions(source)
      try {
        await lstat(location.path, { baseDir: location.baseDir })
        return 'conflict'
      } catch (error) {
        if (!isMissingMovePath(error)) return 'retry'
      }
    }
    const absent = await isSafeWorkspaceFile(source, { allowMissing: true })
    if (absent && retryDeletion && sourceItem && current()) dismissTransfer(sourceItem)
    return absent || (attachment ? 'retry' : false)
  }
  const key = await getFileSyncProofKey(source, platform)
  if (!key || !current()) return false
  if (await fileSyncProofInvalidated(key)) return true
  const nextKey = target ? await getFileSyncProofKey(target, platform) : null
  const mergeBusy = () => [key, nextKey].some(id => id && (mergeInProgress(id) || readMergeDraft(id)))
  if (mergeBusy() || sourceItem?.phase === 'syncing') return false
  const context = await getCurrentSyncContext()
  if (context.provider !== platform || await getFileSyncProofKey('', platform) !== scope) return false
  const metadataKey = syncMetadataKey(context, source)
  const scopedVersion = async () => (await (await Store.load('store.json')).get<Record<string, string>>('syncedFileShas'))?.[metadataKey]
  const recorded = await scopedVersion()
  const proof = await getFileSyncProof(key)
  // Older binary downloads only saved a byte proof. An explicit empty
  // metadata value, unlike an absent one, invalidates that fallback.
  const accepted = attachment && recorded === undefined ? proof?.version : recorded
  const baseline = typeof accepted === 'string' ? normalizeRemoteVersion(accepted) : null
  const git = gitProvider(platform)
  let attachmentSize: number | undefined
  if (attachment) {
    // Never adopt a local-only attachment on name alone. Previously
    // accepted files with inconsistent evidence stay pending for review.
    if (!recorded && !proof) return true
    if (!baseline || (!proof && !git) || (proof && normalizeRemoteVersion(proof.version) !== baseline)) return 'conflict'
    if (sourceItem && sourceItem.phase !== 'synced' && !review) return false
    const options = await getFilePathOptions(source)
    const info = await lstat(options.path, { baseDir: options.baseDir })
    if (!info.isFile || info.isSymlink) return 'conflict'
    attachmentSize = info.size
  }
  const conflict = (): boolean | 'conflict' => {
    if (!current()) return false
    // A changed or unverified attachment stays local. Do not offer a
    // Markdown conflict dialog for a binary file.
    if (attachment) return 'conflict'
    if (sourceItem?.phase !== 'conflict') updateTransfer(source, 'pull', 'conflict')
    return true
  }
  // Read the exact old path again. Network, permission and listing errors
  // propagate to the scheduler and never count as a negative answer.
  const checkedAt = checked?.at ?? Date.now()
  const check = checked?.check ?? await workspacePathCheck(platform)
  // The parent of a vanished note may itself be gone. Check the highest
  // missing directory in its surviving parent instead of requesting a 404.
  const missingFolder = (git || attachment) && change.pruneRoot
  const stillPresent = async (lookup: typeof check) => {
    if (!missingFolder) return lookup(source)
    const folder = await lookup(missingFolder, true)
    if (folder || git) return folder
    return lookup(source)
  }
  if (!current() || (!attachment && await stillPresent(check))) return false
  if (!accepted || !baseline || (target && !attachment && baseline !== version) || change.ambiguous
    || (sourceItem && sourceItem.phase !== 'synced' && !retryDeletion && !review)) return conflict()
  // Only a deletion or a verified duplicate needs local bytes for recovery.
  // For a pure move the native rename checks the digest again under the path lock.
  const duplicate = attachment && !!target && fold(source) !== fold(target) && await isSafeWorkspaceFile(target)
  const streamed = attachment && (!target || duplicate) && attachmentSize !== undefined && attachmentSize >= 8 * 1024 ** 2
  const bytes = streamed || (attachment && target && !duplicate) ? undefined : await localBytes(source)
  let hash: string
  if (bytes) {
    hash = await fileSyncContentHash(bytes)
    // The inventory may have observed an intermediate edit before deletion.
    // Compare the disk with the version actually accepted on this device.
    const matchesReceipt = proof?.hash === hash && normalizeRemoteVersion(proof.version) === baseline
    if (attachment && proof && !matchesReceipt) return 'conflict'
    if (!matchesReceipt && (!git || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(baseline)
      || await gitBlobVersion(bytes, baseline.length) !== baseline)) return conflict()
  } else if (streamed) {
    const actual = await workspaceMoveHash(root, source, git ? baseline : null)
    if (!actual || (proof && proof.hash !== actual)) return conflict()
    hash = actual
  } else if (proof) {
    hash = proof.hash
  } else {
    if (!git || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(baseline)) return conflict()
    hash = 'git:' + baseline
  }

  const targetMatches = async (path: string) => streamed
    ? await workspaceMoveHash(root, path, git ? baseline : null) === hash
    : !!bytes && await matchesLocalCopy(path, bytes)

  if (attachment && checked) {
    if (!current() || (!target && !await checked.confirm(check))) return false
    if (await stillPresent(check)) return target && fold(source) === fold(target) ? 'retry' : false
  }

  let moveTo = target
  let newVersion: string | undefined
  if (target) {
    if (!nextKey || await fileSyncProofInvalidated(nextKey)) return conflict()
    const transfer = activity.files.get(target)
    if (transfer && transfer.phase !== 'synced') return transfer.phase === 'conflict' ? conflict() : false
    if (!await isSafeWorkspaceFile(target, { allowMissing: true })) return conflict()
    const metadata = await check(target)
    if (!metadata) return attachment ? 'retry' : false
    if (attachment) targetVersion = normalizeRemoteVersion(metadata.version) ?? undefined
    if (!targetVersion || normalizeRemoteVersion(metadata.version) !== targetVersion) return conflict()
    newVersion = metadata.version
    if (git) {
      if (bytes) {
        if (await gitBlobVersion(bytes, targetVersion.length) !== targetVersion) return conflict()
      } else if (targetVersion !== baseline || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(targetVersion)) {
        return conflict()
      }
    } else if (attachment) {
      const remote = await remoteAttachmentDigest(target, platform)
      if (!remote || normalizeRemoteVersion(remote.etag) !== targetVersion
        || remote.content.hash !== hash || remote.content.byteLength !== attachmentSize) return conflict()
      newVersion = remote.etag
    } else {
      if (!bytes) return conflict()
      const remote = await readNoteSnapshot(target, platform)
      if (normalizeRemoteVersion(remote.version) !== targetVersion || !sameFileBytes(bytes, remote.content)) return conflict()
      newVersion = remote.version
    }
    if (fold(source) !== fold(target) && await isSafeWorkspaceFile(target)) {
      // A previous slice may already have pulled the destination. Never
      // replace an independently created note, even if its name matches.
      const received = await getFileSyncProof(nextKey)
      if (received?.hash !== hash || normalizeRemoteVersion(received.version) !== targetVersion
        || !await targetMatches(target)) return conflict()
      moveTo = undefined
    } else if (fold(source) !== fold(target) && (await getFileSyncProof(nextKey)
      || await getLocalRecordedSha(target, syncMetadataKey(context, target)))) {
      // A previously accepted but missing destination may be a local deletion.
      return conflict()
    }
  }

  if (!current() || mergeBusy()) return false
  // An exclusive rename preserves the original bytes. Only deduplication
  // and deletion of an attachment consume the bounded recovery budget.
  let recoveryName = ''
  if (!attachment || !moveTo) {
    let snapshot = bytes ? await keepNoteSnapshot(source, key, bytes, 'local', current, false, !!checked) : undefined
    if (!snapshot && attachment && attachmentSize !== undefined) {
      snapshot = await keepAttachmentSnapshot(root, scope, source, key, hash, attachmentSize, current)
    }
    if (!snapshot) return checked ? conflict() : false
    recoveryName = snapshot
  }
  const assertScope = async () => {
    if (!ownsScope() || scope !== await getFileSyncProofKey('', platform) || !ownsScope()) throw new Error('SYNC_SWITCH_STALE')
  }
  let binaryConflict = false
  const completed = await runWorkspacePathPullWrite(async () => {
    await assertScope()
    const moves = await getPendingWorkspacePathMoves()
    if (moves.some(move => [move.source, move.target].some(prefix =>
      paths.some(path => fold(path) === fold(prefix) || fold(path).startsWith(fold(prefix) + '/'))))) return false
    // A slow download, snapshot or queued local move can outlive the read.
    if (Date.now() - checkedAt > 5_000) {
      if (!current()) return false
      const fresh = await workspacePathCheck(platform)
      if (!moveTo && checked && !await checked.confirm(fresh)) return false
      if (await stillPresent(fresh) || (target && normalizeRemoteVersion((await fresh(target))?.version) !== targetVersion)) return false
    }
    if (!current() || mergeBusy() || paths.some(path => isArticleDiskReloadBlocked(path, root))) return false
    const unlock = lockEditorPathsForMutation(paths, root)
    if (!unlock) return false
    try {
      return await runEditorPathWriteTransaction(source, async ({ hasQueuedSave }) => {
        const apply = async (targetBusy: () => boolean) => {
          if (attachment) {
            const latest = await getFileSyncProof(key)
            if (await scopedVersion() !== recorded || latest?.hash !== proof?.hash
              || latest?.version !== proof?.version || latest?.updatedAt !== proof?.updatedAt) return false
          } else if (await getLocalRecordedSha(source, metadataKey) !== accepted) return false
          if (await getFileSyncProofKey(source, platform) !== key || await fileSyncProofInvalidated(key)
            || (target && await getFileSyncProofKey(target, platform) !== nextKey)) return false
          if (nextKey && await fileSyncProofInvalidated(nextKey)) return false
          if (target && !moveTo && !await targetMatches(target)) return false
          if (!await getSyncManager().automaticPullEnabled()) return false
          await assertScope()
          if (!current() || mergeBusy() || hasQueuedSave() || targetBusy()) return false
          const finish = target && newVersion ? await stageReceivedMove(scope, [
            { source, target, before: accepted, version: newVersion, hash },
          ]) : undefined
          if (!current() || mergeBusy() || hasQueuedSave() || targetBusy()) { await finish?.(); return false }
          let pruned: string | null
          try {
            const result = await invoke<[string | null, string]>('apply_remote_note_path_change', {
              workspaceRoot: root, sourcePath: source, targetPath: moveTo ?? null, expectedHash: hash,
              expectedBlob: git && attachment && !bytes ? baseline : null,
              recoveryScope: scope, recoveryName, pruneRoot: change.pruneRoot ?? null,
            })
            pruned = result[0]
            hash = result[1]
          } catch (error) {
            if (/target_occupied|git_move_blob_mismatch|remote_path_move_local_activity|Invalid synchronized (?:note|attachment) path|not portable/.test(String(error))) {
              await finish?.()
              if (attachment) { binaryConflict = true; return false }
              return conflict() === true
            }
            throw error
          }
          if (pruned) markEditorPathTreeMutation(pruned, root)
          for (const path of paths) markEditorPathMutation(path, root)
          await assertScope()
          if (target && nextKey && newVersion) {
            if (attachment) {
              await commitReceivedFileProofs([{ key, nextKey, hash, before: proof?.version ?? accepted, version: newVersion }], assertScope)
            } else if (bytes) await recordFileSyncProof(nextKey, bytes, newVersion, ownsScope, target)
            await saveVerifiedFileMetadata(context, [{ path: target, sha: newVersion }], assertScope,
              recorded ? { key: metadataKey, version: recorded } : undefined)
          }
          if (!attachment || !target) {
            await retireReceivedNoteProof(key, attachment && proof?.version ? proof.version : accepted, hash, ownsScope)
          }
          if (!target && recorded !== undefined) await setLocalRecordedSha(source, '', metadataKey, recorded)
          await finish?.()
          if (!ownsScope()) return false
          refreshViews(platform, source, target, newVersion, pruned)
          if (!target) {
            const article = useArticleStore.getState()
            if (article.openTabs.some(tab => editorPathsCouldReferToSameFile(tab.path, source, root))
              || article.selectedFilePaths.includes(source) || article.pendingFileTabOpenRequest?.path === source) {
              await article.cleanTabsByDeletedFile(source, root, { preservePendingSaves: true })
                .catch(error => console.warn('Could not refresh deleted note tabs', error))
            }
          }
          if (!ownsScope()) return false
          if (target && change.pruneRoot) rememberReceivedMove(scope, source, target, hash)
          if (target) movedTargets.push(target)
          if (useSyncActivity.getState().files.get(source) === sourceItem) updateTransfer(source, 'delete', 'synced')
          if ((review || retryDeletion) && sourceItem) dismissTransfer(sourceItem)
          if (target && useSyncActivity.getState().files.get(target) === activity.files.get(target)) updateTransfer(target, 'pull', 'synced')
          if (!attachment) await refreshIndex(source, moveTo, ownsScope)
          return true
        }
        return target && !editorPathsCouldReferToSameFile(source, target, root)
          ? runEditorPathWriteTransaction(target, gate => apply(gate.hasQueuedSave), root)
          : apply(() => false)
      }, root)
    } finally {
      unlock()
    }
  })
  return binaryConflict ? 'conflict' : completed
}

export async function reconcileRemoteNotePaths(
  scope: string, platform: WorkspaceRemotePlatform, removed: Paths, added: Paths,
  listings: ReadonlyMap<string, ReadonlyMap<string, string | null>>, protectedPaths: Set<string>, current: () => boolean,
  oldFolders: Paths, newFolders: Paths, attachments: ReadonlySet<string>,
) {
  const workspace = captureFileSyncWorkspaceGuard()
  const ownsScope = () => workspace() && useSyncActivity.getState().scope === scope
    && useSettingStore.getState().primaryBackupMethod === platform
  const available = () => current() && ownsScope()
  const settled: string[] = []
  const postponed: string[] = []
  const movedTargets: string[] = []
  const conflicts: string[] = []
  const retryable: string[] = []
  if (!available() || !await isSyncConfigured() || !await getSyncManager().automaticPullEnabled()
    || (await mergeFiles(scope)).some(file => file.status === 'pending')) return { settled, postponed, movedTargets, conflicts, retryable }
  const folders = matchRemoteFolders(removed, added, oldFolders, newFolders, gitProvider(platform))
  const pairs = new Map<string, string>()
  for (const folder of folders) {
    for (const path of folder.paths) pairs.set(path, folder.target + path.slice(folder.source.length))
  }
  const assetFolders = attachmentFolderPairs(oldFolders, newFolders, folders)
  const assetPairs = new Map<string, string>()
  // Group by ancestor in one pass, including folders containing no notes.
  // Case-only folder aliases must be verified as a unit.
  const trees = new Map(folders.map(folder => [folder.source, folder] as const))
  for (const [source, target] of assetFolders) {
    const tree = oldFolders.get(source)
    const caseOnly = !gitProvider(platform) && fold(source) === fold(target)
    if ((!caseOnly && (!tree || tree !== newFolders.get(target))) || trees.has(source)) continue
    const paths = caseOnly ? [...removed.keys()].filter(path => path.startsWith(source + '/')
      && added.has(target + path.slice(source.length))) : []
    const folder = { source, target, tree: tree ?? '', paths, pruneRoot: vacatedRoot(source, oldFolders) }
    trees.set(source, folder)
    folders.push(folder)
  }
  for (const path of attachments) {
    const slash = path.lastIndexOf('/')
    const next = assetFolders.get(path.slice(0, slash))
    if (!next) continue
    const target = next + path.slice(slash)
    assetPairs.set(path, target)
    for (let i = slash; i > 0; i = path.lastIndexOf('/', i - 1)) {
      const folder = trees.get(path.slice(0, i))
      if (folder && folder.target + path.slice(i) === target) folder.paths.push(path)
    }
  }
  const batch = changesFor(platform, removed, added, listings, pairs, oldFolders)
  // Older inventories also protected every mixed batch. An unpaired
  // deletion can be reconsidered only with positive evidence on both sides.
  for (const change of batch) {
    if (change.ambiguous) protectedPaths.add(change.source)
    else if (protectedPaths.has(change.source)) {
      if (!change.target) change.guardedDelete = true
      else change.ambiguous = true
    }
  }
  // Limit full directory verification to one subtree per background pass.
  const folder = folders
    .filter(item => (gitProvider(platform) ? !!item.tree : fold(item.source) === fold(item.target)) && item.paths.length && !item.paths.some(path => protectedPaths.has(path)))
    .sort((a, b) => a.source.length - b.source.length)[0]
  if (folder && available()) {
    try {
      if (await receiveVerifiedFolder(folder, removed, platform, scope, available, ownsScope)) {
        for (const path of folder.paths) {
          settled.push(path)
          movedTargets.push(folder.target + path.slice(folder.source.length))
        }
      }
    } catch (error) {
      if (classifySyncFailure(error) === 'rate-limit') throw error
      // On an uncertain read or write, revisit this tree on a fresh pass.
      for (const path of folder.paths) {
        postponed.push(path)
        if (attachments.has(path)) retryable.push(path)
      }
    }
  }
  const handled = new Set([...settled, ...postponed])
  let confirmed: CheckedBatch | undefined
  let waitingForConfirmation = false
  const confirm = async (check: Lookup) => await confirmSurvivor(platform, scope, check, available, listings, added)
    || await confirmGitHistory(platform, removed, available)
  const pending = batch.filter(item => !handled.has(item.source)).slice(0, 12)
  // Reserve some slots for attachments even when notes remain open.
  const assets: Change[] = []
  for (const source of attachments) {
    if (handled.has(source)) continue
    const target = assetPairs.get(source)
    // A simultaneous addition can be a rename. If it has no unique match,
    // leave the old file intact rather than treating it as a deletion.
    assets.push({ source, target, version: '', attachment: true, pruneRoot: vacatedRoot(source, oldFolders),
      ambiguous: !!newFolders.size && !target, guardedDelete: false })
    if (assets.length >= Math.max(4, 12 - pending.length)) break
  }
  pending.splice(8, 0, ...assets)
  let assetBatch: CheckedBatch | undefined
  let commit: Promise<boolean> | undefined
  // A newly initialized empty repository cannot prove a folder deletion.
  // Validate the branch once per batch without downloading a historical blob.
  const confirmAssets = async () => {
    if (!gitProvider(platform)) return true
    const git = platform === 'github' ? await import('./github') : platform === 'gitee' ? await import('./gitee')
      : platform === 'gitlab' ? await import('./gitlab') : await import('./gitea')
    return !!await git.getLatestCommit(await getSyncRepoName(platform))
  }
  const started = Date.now()
  for (const change of pending.slice(0, 12)) {
    if (Date.now() - started > 3000) break
    if (!available()) break
    try {
      // Avoid repeating history queries while the editor owns this note.
      const article = useArticleStore.getState()
      if (article.activeFilePath === change.source || article.readFilePath === change.source
        || article.aiGeneratingFilePath === change.source) {
        postponed.push(change.source)
        continue
      }
      if (change.attachment) {
        assetBatch ??= { check: await workspacePathCheck(platform), at: Date.now(),
          confirm: check => check === assetBatch?.check ? (commit ??= confirmAssets()) : confirmAssets() }
        const apply = () => receive(scope, platform, change, available, ownsScope, movedTargets, assetBatch)
        const [first, second] = change.target ? [change.source, change.target].sort() : [change.source]
        const done = await withStaticAssetSyncLock(first, () => second ? withStaticAssetSyncLock(second, apply) : apply())
        if (done === true) settled.push(change.source)
        else {
          postponed.push(change.source)
          if (done === 'conflict') conflicts.push(change.source)
          if (done === 'retry') retryable.push(change.source)
        }
        continue
      }
      if (change.guardedDelete && !change.ambiguous && !confirmed) {
        if (waitingForConfirmation) {
          postponed.push(change.source)
          continue
        }
        const at = Date.now()
        const check = await workspacePathCheck(platform)
        if (!await confirm(check)) {
          waitingForConfirmation = true
          postponed.push(change.source)
          continue
        }
        confirmed = { check, at, confirm }
      }
      if (await receive(scope, platform, change, available, ownsScope, movedTargets,
        change.guardedDelete && !change.ambiguous ? confirmed : undefined) === true) settled.push(change.source)
      else postponed.push(change.source)
    } catch (error) {
      if (classifySyncFailure(error) === 'rate-limit') throw error
      // A failed proof, backup or filesystem operation leaves the candidate pending.
      if (change.attachment) retryable.push(change.source)
      postponed.push(change.source)
    }
  }
  return { settled, postponed, movedTargets, conflicts, retryable }
}
