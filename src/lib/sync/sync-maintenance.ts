import { readFile } from '@tauri-apps/plugin-fs'
import { computedParentPath } from '@/lib/path'
import { getFilePathOptions } from '@/lib/workspace'
import { editorPathsCouldReferToSameFile, getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision, isEditorPathMutationLocked, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
import { collectLocalMarkdownImagePaths } from '@/lib/markdown-media-path'
import useArticleStore, { isArticleDiskReloadBlocked, type DirTree } from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import { dismissRemoteUpdate, dismissTransfer, hasActiveLibraryTransfer, updateTransfer, useSyncActivity, validSyncPath, type SyncItem } from '@/stores/sync-activity'
import { compareFileVersions, getLocalRecordedSha, setLocalRecordedSha } from './auto-sync'
import { getSyncMetadataKey } from './sync-context'
import { getFileSyncProofKey, getFileSyncProof, fileSyncContentHash, fileSyncProofInvalidated, captureFileSyncWorkspaceGuard, recordFileSyncProof } from './file-sync-proof'
import { normalizeRemoteVersion } from './remote-content-cache'
import { readNoteSnapshot } from './guarded-workspace-upload'
import { repairReceivedLinks } from './received-link-repair'
import { getRemoteFileMetadata } from './remote-library'
import { getSyncManager, isSyncConfigured } from './sync-manager'
import { decodeSyncText, sameFileBytes } from './file-content'
import { mergeFiles, mergeInProgress, readMergeFile, type MergeFile } from './note-merge-journal'
import { applyNoteMerge, clearMergeSuggestions, noteMergeMode, planNoteMerge, reconcileMerge } from './note-merge'
import { readMergeDraft } from './merge-draft'
import { keepNoteSnapshot, readAcceptedNote } from './note-recovery'
import { isSafeWorkspaceFile, repairMissingImage } from './static-asset-sync-queue'
import { canResumeTransfer, classifySyncFailure, recoveryDelay } from './sync-recovery'
import { getPendingWorkspacePathMoves } from './workspace-path-moves'
import { syncQuotaDelay } from './sync-http-error'
import { isSyncHidden, onSyncForeground, syncInteractionDelay, syncReadLimit } from './sync-scheduling'

function* localNotes(tree: DirTree[]): Generator<string> {
  for (const node of tree) {
    if (node.isFile && node.isLocale && !node.isEditing && /\.md$/i.test(node.name)) yield computedParentPath(node)
    if (node.children) yield* localNotes(node.children)
  }
}

function needsPull(item: SyncItem) {
  return item.action === 'pull' && (item.phase === 'queued' || (item.phase === 'failed' && canResumeTransfer(item.error)))
}

// A directory hint and an interrupted pull both require a fresh comparison.
// Never give an inventory entry permission to overwrite local content.
async function refreshNote(path: string, valid: () => boolean, checkPaths: () => void, hint?: string) {
  const initial = useSyncActivity.getState().files.get(path)
  if (hint && initial && initial.phase !== 'synced') return
  let attempt = initial
  const revision = getEditorPathMutationRevision(path)
  const deletion = getFileDeletionRevision(path)
  const root = await getCurrentEditorWorkspaceRoot()
  const key = await getFileSyncProofKey(path, useSettingStore.getState().primaryBackupMethod)
  if (!key) return
  const current = () => {
    const state = useSyncActivity.getState()
    const article = useArticleStore.getState()
    return valid() && state.files.get(path) === attempt && (!attempt || !state.deferred.has(attempt))
      && (!hint || attempt !== initial || state.remoteUpdates.get(path) === hint)
      && !editorPathsCouldReferToSameFile(article.activeFilePath, path, root)
      && !article.openTabs.some(tab => editorPathsCouldReferToSameFile(tab.path, path, root))
      && !mergeInProgress(key) && !readMergeDraft(key)
      && getEditorPathMutationRevision(path) === revision && getFileDeletionRevision(path) === deletion
  }
  if (!current() || isArticleDiskReloadBlocked(path, root)) return
  try {
    if (hint && (deletion || await fileSyncProofInvalidated(key))) {
      if (current()) dismissRemoteUpdate(path, hint)
      return
    }
    if ((await getPendingWorkspacePathMoves()).some(({ source, target }) =>
      [source, target].some(prefix => path === prefix || path.startsWith(prefix + '/')))) return
    if (!await isSafeWorkspaceFile(path, { allowMissing: true })) {
      if (hint && current()) dismissRemoteUpdate(path, hint)
      return
    }
    if (!current()) return
    const comparison = await compareFileVersions(path, true, current)
    if (!current()) return
    if (comparison.confirmed) {
      updateTransfer(path, 'check', 'synced')
      return
    }
    if (comparison.remoteMissing) {
      if (hint) dismissRemoteUpdate(path, hint)
      else if (initial && current()) {
        if (await getLocalRecordedSha(path)) checkPaths()
        else if (current() && !await isSafeWorkspaceFile(path)) dismissTransfer(initial)
        else if (current()) updateTransfer(path, 'pull', 'conflict')
      }
      return
    }
    if (comparison.action !== 'pull' || !comparison.localGuard) {
      if (hint && comparison.action === 'push') dismissRemoteUpdate(path, hint)
      else if (comparison.action === 'push' || comparison.action === 'conflict') {
        updateTransfer(path, 'pull', 'conflict')
      }
      return
    }
    if (key !== comparison.localGuard.proofKey) return
    if (comparison.localGuard.expectedMissing && (deletion || await fileSyncProofInvalidated(key)
      || await getFileSyncProof(key) || await getLocalRecordedSha(path))) {
      if (current()) updateTransfer(path, 'pull', 'conflict')
      return
    }
    if (!current() || isArticleDiskReloadBlocked(path, root)) return
    attempt = updateTransfer(path, 'pull', 'syncing')
    const result = await getSyncManager().pullFile(path, revision, { ...comparison.localGuard, automatic: true, isCurrent: current })
    if (result.success && result.action === 'pull') {
      const article = useArticleStore.getState()
      // Inserting into an unopened tree would mark a partial listing as initialized.
      if (comparison.localGuard.expectedMissing && valid() && (article.fileTreeInitialized || article.mobilePage)) {
        article.reconcileLocalFile(path, true)
      }
      return
    }
    if (result.action === 'conflict' && current()) {
      updateTransfer(path, 'pull', 'conflict')
      return
    }
    throw new Error(result.error || 'SYNC_LOCAL_BUSY')
  } catch (error) {
    if (useSyncActivity.getState().files.get(path) === attempt) {
      if (hint && attempt === initial && (!current() || canResumeTransfer(error))) throw error
      if (!current() || canResumeTransfer(error)) updateTransfer(path, 'pull', 'queued')
      else updateTransfer(path, 'pull', 'failed', error)
    }
    throw error
  }
}

export function startSyncMaintenance(available: () => boolean, checkPaths: () => void) {
  let timer: ReturnType<typeof setTimeout>
  let stopped = false, running = false, failures = 0, retryAt = 0
  let wakePending = false
  let cursor: Generator<string> | undefined
  let lastScope: string | null = null
  const captured = new WeakSet<SyncItem>()
  const delayed = new Map<string, number>()
  let servicing: string | undefined
  let pendingMerges: MergeFile[] = []
  let nextJournalScan = 0
  let servicingJournal = false
  const verified = new WeakSet<SyncItem>()
  const offsets = new Map<string, number>()
  const enabled = () => !stopped && available() && !isSyncHidden() && !syncInteractionDelay()
    && !useSyncActivity.getState().offline && !useSyncActivity.getState().managedFolder
    && !hasActiveLibraryTransfer() && !useArticleStore.getState().fileTreeLoading

  async function step() {
    const { scope, files, history, remoteUpdates } = useSyncActivity.getState()
    const { primaryBackupMethod: platform, autoPullOnOpen } = useSettingStore.getState()
    if (!scope || platform === 'local' || platform === 'selfHosted' || !enabled()) {
      return remoteUpdates.size && autoPullOnOpen ? syncInteractionDelay() || 1_000 : 30_000
    }
    if (lastScope !== scope) {
      pendingMerges = []
      nextJournalScan = 0
      offsets.clear()
      delayed.clear()
      cursor = undefined
      lastScope = scope
    }
    const workspace = captureFileSyncWorkspaceGuard()
    const current = () => enabled() && workspace() && useSyncActivity.getState().scope === scope
      && useSettingStore.getState().primaryBackupMethod === platform
    if (Date.now() >= nextJournalScan && !pendingMerges.length) {
      nextJournalScan = Date.now() + 120_000
      pendingMerges = (await mergeFiles(scope)).filter(file => file.status === 'pending')
    }
    // Interleave recovery with ordinary work, even with many old journals.
    const journal = servicingJournal ? undefined : pendingMerges.shift()
    servicingJournal = !!journal
    if (journal && current() && await isSyncConfigured()) {
      const { path, key } = await readMergeFile(journal)
      const entry = files.get(path)
      const revision = getEditorPathMutationRevision(path)
      const root = await getCurrentEditorWorkspaceRoot()
      const safe = () => {
        const state = useSyncActivity.getState()
        const article = useArticleStore.getState()
        return current() && state.files.get(path) === entry && !mergeInProgress(key)
          && (!entry || (entry.phase === 'conflict' && !state.deferred.has(entry)) || entry.phase === 'synced')
          && !editorPathsCouldReferToSameFile(article.activeFilePath, path, root)
          && article.aiGeneratingFilePath !== path && article.readFilePath !== path && !readMergeDraft(key)
          && state.saves.get(path) !== 'saving' && state.saves.get(path) !== 'failed'
          && !isFileDeletionPending(path) && !isEditorPathMutationLocked(path)
          && getEditorPathMutationRevision(path) === revision
      }
      if (safe()) {
        const status = await reconcileMerge(journal, platform, safe)
        if (status && safe() && entry?.phase !== 'synced') {
          if (status === 'synced') updateTransfer(path, 'check', 'synced')
          else if (!entry) updateTransfer(path, 'pull', 'conflict')
        }
      }
      return 3_000
    }
    for (const [name, due] of delayed) if (due <= Date.now()) delayed.delete(name)
    const availablePath = (path: string) => validSyncPath(path) && (delayed.get(path) ?? 0) <= Date.now()
    const pending = [...files.values()].filter(item => item.phase !== 'synced' && /\.md$/i.test(item.path)
      && availablePath(item.path)
      && !useSyncActivity.getState().deferred.has(item))
    const pull = autoPullOnOpen && pending.find(item => needsPull(item) && item.path !== useArticleStore.getState().activeFilePath)
    let incoming: string | undefined
    if (autoPullOnOpen && !pull && !pendingMerges.length && remoteUpdates.size) {
      const article = useArticleStore.getState()
      for (const name of remoteUpdates.keys()) {
        if (files.get(name)?.phase === 'conflict') continue
        if (availablePath(name) && name !== article.activeFilePath && !article.openTabs.some(tab => tab.path === name)) {
          incoming = name
          break
        }
      }
    }
    const conflict = !pull && !incoming && pending.find(item => item.phase === 'conflict' && !captured.has(item))
    const recent = history.find(item => item.phase === 'synced' && item.action !== 'delete'
      && /\.md$/i.test(item.path) && !verified.has(item) && availablePath(item.path))
    const selected = (pull && pull.path) || incoming || (conflict && conflict.path) || recent?.path
    const nextNote = () => {
      cursor ??= localNotes(useArticleStore.getState().fileTree)
      const next = cursor.next()
      if (next.done) { cursor = undefined; return }
      return next.value
    }
    const path = selected || nextNote()
    if (!path) return delayed.size ? 10_000 : 120_000
    servicing = path
    if (!availablePath(path) || !await isSyncConfigured() || scope !== await getFileSyncProofKey('', platform)) return 30_000
    const valid = () => {
      const state = useSyncActivity.getState()
      const article = useArticleStore.getState()
      return current() && article.aiGeneratingFilePath !== path && article.readFilePath !== path
        && !isFileDeletionPending(path) && !isEditorPathMutationLocked(path)
        && state.saves.get(path) !== 'saving' && state.saves.get(path) !== 'failed'
    }
    if (!valid()) {
      if (selected) delayed.set(path, Date.now() + 15_000)
      return 4_000
    }
    if (pull || incoming) {
      if (!await getSyncManager().automaticPullEnabled() || !valid()) return 30_000
      const active = useSyncActivity.getState()
      const hint = incoming ? remoteUpdates.get(path) : undefined
      if (active.files.get(path) !== files.get(path) || (incoming && active.remoteUpdates.get(path) !== hint)) return 2_000
      delayed.set(path, Date.now() + 30_000)
      await refreshNote(path, () => valid() && useSettingStore.getState().autoPullOnOpen, checkPaths, hint)
      const latest = useSyncActivity.getState()
      if (latest.files.get(path)?.phase !== 'queued' && !latest.remoteUpdates.has(path)) delayed.delete(path)
      return latest.remoteUpdates.size || pending.some(item => item !== pull && needsPull(item)) ? 200 : 4_000
    }
    const entry = files.get(path)
    const revision = getEditorPathMutationRevision(path)
    const stable = () => valid() && useSyncActivity.getState().files.get(path) === entry && revision === getEditorPathMutationRevision(path)
    if (!conflict && recent) {
      for (const item of history) if (item.path === path) verified.add(item)
    }
    if (!conflict && entry && entry.phase !== 'synced') return 10_000
    const key = await getFileSyncProofKey(path, platform)
    if (!key || !stable()) {
      if (selected) delayed.set(path, Date.now() + 30_000)
      return 10_000
    }
    const local = await isSafeWorkspaceFile(path)
    if (conflict) {
      const initialHint = remoteUpdates.get(path)
      let localBytes: Uint8Array | undefined
      if (local) {
        const options = await getFilePathOptions(path)
        localBytes = await readFile(options.path, { baseDir: options.baseDir })
        await keepNoteSnapshot(path, key, localBytes, 'local', stable)
      }
      if (stable() && await getRemoteFileMetadata(path, 'workspace', platform)) {
        const remote = await readNoteSnapshot(path, platform)
        await keepNoteSnapshot(path, key, remote.content, 'remote', stable)
        const eligible = () => stable() && !useSyncActivity.getState().deferred.has(conflict)
          && !mergeInProgress(key) && !readMergeDraft(key)
        // A lost acknowledgement or a change made on another device can
        // resolve a conflict. Only repair receipts, never rewrite either file.
        if (localBytes && remote.writable && normalizeRemoteVersion(remote.version)
          && sameFileBytes(localBytes, remote.content) && conflict.action !== 'delete' && eligible()) {
          const root = await getCurrentEditorWorkspaceRoot()
          const safe = () => {
            const article = useArticleStore.getState()
            return eligible() && !getFileDeletionRevision(path)
              && useSyncActivity.getState().remoteUpdates.get(path) === initialHint
              && !editorPathsCouldReferToSameFile(article.activeFilePath, path, root)
              && !article.openTabs.some(tab => editorPathsCouldReferToSameFile(tab.path, path, root))
          }
          if (!safe() || isArticleDiskReloadBlocked(path, root) || (await getPendingWorkspacePathMoves()).some(({ source, target }) =>
            [source, target].some(prefix => path === prefix || path.startsWith(prefix + '/')))) {
            if (stable()) captured.add(conflict)
            return 3_000
          }
          const metadataKey = await getSyncMetadataKey(path, platform)
          const previous = await getLocalRecordedSha(path, metadataKey)
          const latest = await getRemoteFileMetadata(path, 'workspace', platform)
          if (latest?.version !== remote.version) {
            delayed.set(path, Date.now() + 15_000)
            return 3_000
          }
          const confirmed = await runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
            const unchanged = () => !hasQueuedSave() && safe()
            if (!unchanged() || !await isSafeWorkspaceFile(path)) return false
            const options = await getFilePathOptions(path)
            const bytes = await readFile(options.path, { baseDir: options.baseDir })
            if (!sameFileBytes(bytes, remote.content) || await fileSyncProofInvalidated(key)
              || await getFileSyncProofKey(path, platform) !== key || !unchanged()) return false
            await setLocalRecordedSha(path, remote.version, metadataKey, previous)
            if (await getLocalRecordedSha(path, metadataKey) !== remote.version || !unchanged()) return false
            await recordFileSyncProof(key, bytes, remote.version, unchanged, path, true)
            return unchanged()
          }, root)
          if (confirmed && safe() && !isArticleDiskReloadBlocked(path, root)) updateTransfer(path, 'check', 'synced')
          else delayed.set(path, Date.now() + 60_000)
          return 3_000
        }
        if (localBytes && eligible()) {
          const plan = await planNoteMerge(path, platform, key, localBytes, remote)
          if (plan && eligible()) {
            const state = useSyncActivity.getState()
            useSyncActivity.setState({ mergeHints: new Set([...state.mergeHints, conflict]) })
            if (noteMergeMode() === 'automatic' && await getSyncManager().automaticPullEnabled()) {
              const root = await getCurrentEditorWorkspaceRoot()
              const canApply = () => {
                const article = useArticleStore.getState()
                const settings = useSettingStore.getState()
                return stable() && !useSyncActivity.getState().deferred.has(conflict) && !readMergeDraft(key)
                  && !getFileDeletionRevision(path) && settings.autoPullOnOpen && settings.autoSync !== 'disabled'
                  && !editorPathsCouldReferToSameFile(article.activeFilePath, path, root)
                  && !article.openTabs.some(tab => editorPathsCouldReferToSameFile(tab.path, path, root))
              }
              if (canApply()) {
                await applyNoteMerge(plan, platform, canApply)
                if (canApply()) updateTransfer(path, 'push', 'synced')
              }
            }
          }
        }
      }
      if (stable() && useSyncActivity.getState().remoteUpdates.get(path) === initialHint) captured.add(conflict)
      return 3_000
    }
    if (!local) return 30_000
    const accepted = await getLocalRecordedSha(path)
    if (!accepted || !normalizeRemoteVersion(accepted) || !stable() || await fileSyncProofInvalidated(key)) return 30_000
    const proof = await getFileSyncProof(key)
    const options = await getFilePathOptions(path)
    const bytes = await readFile(options.path, { baseDir: options.baseDir })
    if (!stable()) return 15_000
    if (proof?.version !== accepted || proof.hash !== await fileSyncContentHash(bytes)) {
      // Legacy receipts or interrupted metadata writes can be repaired only
      // by proving the local bytes match the currently observed remote file.
      if (autoPullOnOpen && stable() && useArticleStore.getState().activeFilePath !== path
        && (recent || !proof || proof.version !== accepted)) {
        await compareFileVersions(path, true)
      }
      return 30_000
    }
    // Rebuild lost/legacy cache entries only from a matching accepted hash.
    if (!await readAcceptedNote(scope, key, proof.hash)) await keepNoteSnapshot(path, key, bytes, 'base', stable, !recent)
    const text = decodeSyncText(path, bytes)
    if (text && autoPullOnOpen && stable()
      && await repairReceivedLinks(scope, platform, path, key, accepted, proof.hash, bytes, text, stable)) return 3_000
    if (text && autoPullOnOpen && useArticleStore.getState().syncStaticAssets && stable()) {
      const images = collectLocalMarkdownImagePaths(text, path)
      const offset = offsets.get(path) ?? 0
      if (offset >= images.length) offsets.delete(path)
      for (let i = offset; i < Math.min(offset + 8, images.length); i++) {
        if (!stable()) break
        // Move the cursor before network I/O so a transient failure cannot
        // starve the remaining references in this note.
        if (i + 1 < images.length) offsets.set(path, i + 1)
        else offsets.delete(path)
        const asset = images[i]
        const status = useSyncActivity.getState().files.get(asset)
        if (status && status.phase !== 'synced') continue
        try {
          await repairMissingImage(asset, () => stable() && useSyncActivity.getState().files.get(asset) === status)
        } catch (error) {
          if (canResumeTransfer(error)) throw error
          // Keep both sides untouched and continue with independent images.
        }
      }
    }
    return recent ? 6_000 : 30_000
  }

  function schedule(delay: number) {
    clearTimeout(timer)
    if (stopped || running || isSyncHidden()) return
    timer = setTimeout(async () => {
      running = true
      servicing = undefined
      let next = 30_000
      try {
        // Drain a small batch on the same wake, without overlapping writes.
        const limit = syncReadLimit(3)
        const started = Date.now()
        for (let index = 0; index < limit; index++) {
          const quota = syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)
          if (quota) { next = quota; break }
          next = await step()
          if (next !== 200 || !enabled() || Date.now() - started > 2_000) break
        }
        failures = 0
      } catch (error) {
        const delay = canResumeTransfer(error) ? recoveryDelay(error, failures++) : 300_000
        if (servicing) delayed.set(servicing, Date.now() + delay)
        if (classifySyncFailure(error) === 'rate-limit') retryAt = Date.now() + delay
        next = 5_000
      } finally {
        running = false
        schedule(wakePending ? 100 : next)
        wakePending = false
      }
    }, Math.max(delay, retryAt - Date.now()))
  }
  const wake = () => {
    if (running) wakePending = true
    else schedule(100)
  }
  const unsubscribe = useSyncActivity.subscribe((state, previous) => {
    if (state.scope !== previous.scope) {
      clearMergeSuggestions()
      retryAt = failures = 0
      wake()
    }
    else if (state.remoteUpdates.size && state.remoteUpdates !== previous.remoteUpdates) {
      for (const [path, hint] of state.remoteUpdates) {
        const item = state.files.get(path)
        if (item?.phase === 'conflict' && previous.remoteUpdates.get(path) !== hint) captured.delete(item)
      }
      for (const path of delayed.keys()) {
        if (state.remoteUpdates.has(path) && previous.remoteUpdates.get(path) !== state.remoteUpdates.get(path)) delayed.delete(path)
      }
      wake()
    }
    else if (state.history !== previous.history && state.history[0]?.phase === 'conflict') wake()
  })
  const unsubscribeTabs = useArticleStore.subscribe((state, previous) => {
    if (state.openTabs.length >= previous.openTabs.length && state.activeFilePath === previous.activeFilePath) return
    const { remoteUpdates, pathProgress, files } = useSyncActivity.getState()
    let revisit = false
    for (const path of [previous.activeFilePath, ...previous.openTabs.map(tab => tab.path)]) {
      const item = files.get(path)
      if (item?.phase === 'conflict' && path !== state.activeFilePath && !state.openTabs.some(tab => tab.path === path)
        && captured.delete(item)) revisit = true
    }
    if (remoteUpdates.size || revisit) wake()
    if (pathProgress) checkPaths()
  })
  window.addEventListener('online', wake)
  const stopForeground = onSyncForeground(wake)
  schedule(useSyncActivity.getState().remoteUpdates.size ? 100 : 5_000)
  return () => {
    stopped = true
    clearMergeSuggestions()
    clearTimeout(timer)
    unsubscribe()
    unsubscribeTabs()
    window.removeEventListener('online', wake)
    stopForeground()
  }
}
