import { readFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { getFilePathOptions } from '@/lib/workspace'
import { getCurrentEditorWorkspaceRoot, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import { hasActiveLibraryTransfer, useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import useSettingStore from '@/stores/setting'
import { getLocalRecordedSha, setLocalRecordedSha } from './auto-sync'
import { isWikiSyncFile } from './commit-message'
import { updateFileSyncTime } from './conflict-resolution'
import { decodeSyncText, sameFileBytes, syncContentBytes } from './file-content'
import { captureFileSyncWorkspaceGuard, fileSyncContentHash, fileSyncProofInvalidated, getFileSyncProof, getFileSyncProofKey, recordFileSyncProof } from './file-sync-proof'
import { replaceSyncSnapshot } from './guarded-local-write'
import { readNoteSnapshot, uploadGuardedWorkspaceFile, type WorkspaceRemotePlatform } from './guarded-workspace-upload'
import { mergeByteLimit, mergeMarkdown } from './markdown-merge'
import { beginMerge, finishMerge, mergeInProgress, readMergeFile, releaseMerge, type MergeFile, type MergePlan } from './note-merge-journal'
import { readAcceptedNote } from './note-recovery'
import { normalizeRemoteVersion } from './remote-content-cache'
import { isSafeWorkspaceFile } from './static-asset-sync-queue'
import { getSyncMetadataKey } from './sync-context'
import { syncStaleError } from './sync-stale-error'
import { captureWorkspaceRemoteWriteGuard } from './workspace-remote-write-guard'
import { runWorkspacePathPullWrite } from './workspace-path-moves'

// Release gate. During validation the only writer is the explicit Save Merge action.
export function noteMergeMode(): 'preview' | 'automatic' {
  return 'preview'
}

type Remote = Awaited<ReturnType<typeof readNoteSnapshot>>
const suggestions = new Map<string, MergePlan>()

export function clearMergeSuggestions() {
  suggestions.clear()
}

function exactText(path: string, bytes: Uint8Array) {
  if (bytes.length > mergeByteLimit) return
  const text = decodeSyncText(path, bytes)
  if (text && sameFileBytes(syncContentBytes(text), bytes)) return text
}

export async function planNoteMerge(
  path: string, platform: WorkspaceRemotePlatform, key: string, localBytes: Uint8Array, remoteFile: Remote,
): Promise<MergePlan | undefined> {
  const scope = useSyncActivity.getState().scope
  if (!scope || !validSyncPath(path) || !/\.md$/i.test(path) || isFileDeletionPending(path)
    || !remoteFile.writable || !normalizeRemoteVersion(remoteFile.version) || remoteFile.version === 'uploaded') return
  const local = exactText(path, localBytes), remote = exactText(path, remoteFile.content)
  if (!local || !remote || local === remote || isWikiSyncFile(path, local) || await fileSyncProofInvalidated(key)) return
  const proof = await getFileSyncProof(key)
  const metadataKey = await getSyncMetadataKey(path, platform)
  if (!proof?.version || proof.version === 'uploaded' || !normalizeRemoteVersion(proof.version)
    || proof.version !== await getLocalRecordedSha(path, metadataKey)
    || normalizeRemoteVersion(proof.version) === normalizeRemoteVersion(remoteFile.version)
    || key !== await getFileSyncProofKey(path, platform) || scope !== await getFileSyncProofKey('', platform)) return
  const bytes = await readAcceptedNote(scope, key, proof.hash)
  const base = bytes && exactText(path, bytes)
  if (!base || !bytes || base === local || base === remote || await fileSyncContentHash(bytes) !== proof.hash) return
  const previous = suggestions.get(key)
  if (previous && previous.scope === scope && previous.path === path && previous.baseVersion === proof.version
    && previous.remoteVersion === remoteFile.version && previous.base === base && previous.local === local && previous.remote === remote) return previous
  const result = mergeMarkdown(base, local, remote)
  if (!result || syncContentBytes(result).length > mergeByteLimit) return
  const plan = { scope, key, path, baseVersion: proof.version, remoteVersion: remoteFile.version, base, local, remote, result }
  suggestions.set(key, plan)
  if (suggestions.size > 8) suggestions.delete(suggestions.keys().next().value!)
  return plan
}

function guard(plan: MergePlan, platform: WorkspaceRemotePlatform, valid: () => boolean) {
  const workspace = captureFileSyncWorkspaceGuard()
  const deletion = getFileDeletionRevision(plan.path)
  const current = () => workspace() && valid() && !isFileDeletionPending(plan.path)
    && getFileDeletionRevision(plan.path) === deletion
    && useSyncActivity.getState().scope === plan.scope && !hasActiveLibraryTransfer()
    && useSettingStore.getState().primaryBackupMethod === platform
  const stale = () => syncStaleError({ stage: 'apply', path: plan.path, check: 'content' })
  const check = async () => {
    if (!current() || plan.scope !== await getFileSyncProofKey('', platform)
      || plan.key !== await getFileSyncProofKey(plan.path, platform)
      || await (await Store.load('store.json')).get('platformSwitchRecovery')
      || await fileSyncProofInvalidated(plan.key) || !current()) throw stale()
  }
  const disk = async () => {
    if (!current() || !await isSafeWorkspaceFile(plan.path)) throw stale()
    const file = await getFilePathOptions(plan.path)
    return readFile(file.path, { baseDir: file.baseDir })
  }
  return { check, current, stale, disk }
}

type Guard = ReturnType<typeof guard>

async function verifyAndRecord(
  plan: MergePlan, platform: WorkspaceRemotePlatform, version: string, checked: Guard,
) {
  const { path, key, result } = plan
  const { current, check, stale, disk } = checked
  await check()
  const remote = await readNoteSnapshot(path, platform)
  const matches = async () => sameFileBytes(await disk(), syncContentBytes(result))
  if (!remote.writable || remote.version !== version || exactText(path, remote.content) !== result || !await matches()) throw stale()
  const metadataKey = await getSyncMetadataKey(path, platform)
  const accepted = await getLocalRecordedSha(path, metadataKey)
  if (accepted !== plan.baseVersion && accepted !== version) throw stale()
  await check()
  await setLocalRecordedSha(path, version, metadataKey, accepted)
  if (await getLocalRecordedSha(path, metadataKey) !== version || !current()) throw stale()
  await recordFileSyncProof(key, result, version, current, path)
  const proof = await getFileSyncProof(key)
  if (proof?.version !== version || proof.hash !== await fileSyncContentHash(result) || !await matches()) throw stale()
  await check()
  await updateFileSyncTime(path, metadataKey)
}

type EditorInstall = (content: string, version: string) => Promise<boolean>

// Keep the conflict pending until both installations have been verified.
// Never compensate by overwriting a newer local edit or a newer remote version.
export async function applyNoteMerge(
  plan: MergePlan, platform: WorkspaceRemotePlatform, valid: () => boolean, install?: EditorInstall,
) {
  const { path, key, local, result } = plan
  const checked = guard(plan, platform, valid)
  const { current, check, stale, disk } = checked
  if (!install && noteMergeMode() !== 'automatic') throw stale()
  await check()
  const metadataKey = await getSyncMetadataKey(path, platform)
  const root = await getCurrentEditorWorkspaceRoot()
  const localGuard = await captureWorkspaceRemoteWriteGuard(path, platform, true, local)
  if (!localGuard) throw stale()
  const beforeWrite = async () => {
    await check()
    await localGuard()
    const proof = await getFileSyncProof(key)
    if (proof?.version !== plan.baseVersion || proof.hash !== await fileSyncContentHash(plan.base)
      || await getLocalRecordedSha(path, metadataKey) !== plan.baseVersion || !current()) throw stale()
  }
  await beforeWrite()
  const remote = await readNoteSnapshot(path, platform)
  const fresh = await planNoteMerge(path, platform, key, await disk(), remote)
  if (!fresh || fresh.base !== plan.base || fresh.remote !== plan.remote || fresh.remoteVersion !== plan.remoteVersion
    || fresh.local !== local || fresh.result !== result || mergeMarkdown(plan.base, local, plan.remote) !== result) throw stale()
  await beforeWrite()
  const journal = await beginMerge(plan, !install, current)
  try {
    await beforeWrite()
    const version = result === plan.remote ? remote.version : await uploadGuardedWorkspaceFile(
      path, result, platform, remote.version, 'Merge ' + path, metadataKey, beforeWrite, remote,
    )
    await beforeWrite()
    const latest = await readNoteSnapshot(path, platform)
    if (!latest.writable || latest.version !== version || exactText(path, latest.content) !== result) throw stale()
    if (result !== local) {
      if (install) {
        if (!await install(result, version)) throw stale()
      } else {
        const saved = await runWorkspacePathPullWrite(() => runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
          await beforeWrite()
          await replaceSyncSnapshot(root, path, local, result, () => current() && !hasQueuedSave())
          return current() && !hasQueuedSave()
        }, root))
        if (!saved) throw stale()
      }
    }
    await verifyAndRecord(plan, platform, version, checked)
    await finishMerge(journal, install ? 'confirmed' : 'automatic')
    suggestions.delete(key)
    if (!current()) throw stale()
    return version
  } finally {
    releaseMerge(key)
  }
}

// An interrupted operation is never replayed. Only the exact installed
// result on BOTH sides can authorize repairing receipts. A partial installation
// stays available in history, with the original conflict left for the user.
export async function reconcileMerge(file: MergeFile, platform: WorkspaceRemotePlatform, valid: () => boolean) {
  const plan = await readMergeFile(file)
  if (mergeInProgress(plan.key) || !valid()) return
  const checked = guard(plan, platform, valid)
  await checked.check()
  const bytes = await checked.disk()
  const remote = await readNoteSnapshot(plan.path, platform)
  await checked.check()
  const localText = exactText(plan.path, bytes)
  const remoteText = exactText(plan.path, remote.content)
  const accepted = await getLocalRecordedSha(plan.path, await getSyncMetadataKey(plan.path, platform))
  if (localText === plan.result && remote.writable && normalizeRemoteVersion(remote.version)
    && remoteText === plan.result && !mergeInProgress(plan.key)
    && (accepted === plan.baseVersion || accepted === remote.version)) {
    await verifyAndRecord(plan, platform, remote.version, checked)
    await finishMerge(file, plan.automatic ? 'automatic' : 'confirmed')
    return 'synced'
  }
  if (!mergeInProgress(plan.key) && checked.current()) {
    // Keep half-installed bundles pinned until the user resolves them.
    // A later manual resolution or force-restore supersedes the journal.
    const originalConflict = accepted === plan.baseVersion && localText !== remoteText
      && (localText === plan.local || localText === plan.result)
      && (remoteText === plan.remote || remoteText === plan.result)
    if (originalConflict && (localText === plan.result || remoteText === plan.result)) return 'review'
    await finishMerge(file, 'review')
    if (originalConflict) return 'review'
  }
}
