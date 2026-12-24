'use client'

import { shouldExclude } from '@/config/sync-exclusions'
import { EditorMenuSlot } from '@/contexts/editor-menu'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useTranslations } from 'next-intl'
import { replaceSyncSnapshot } from '@/lib/sync/guarded-local-write'
import { saveNoteCopy } from '@/lib/sync/note-copy'
import { fileSyncContentHash, getFileSyncProof, getFileSyncProofKey, recordFileSyncProof } from '@/lib/sync/file-sync-proof'
import { dismissRemoteUpdate, dismissTransfer, updateTransfer, syncErrorText, useSyncActivity } from '@/stores/sync-activity'
import { decodeSyncText } from '@/lib/sync/file-content'
import { Editor } from '@tiptap/react'
import { ArrowDownCircle, Loader2 } from 'lucide-react'
import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { compareFileVersions, getLocalRecordedSha, setLocalRecordedSha } from '@/lib/sync/auto-sync'
import { updateFileSyncTime } from '@/lib/sync/conflict-resolution'
import emitter from '@/lib/emitter'
import { toast } from '@/hooks/use-toast'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { appDataDir, join } from '@tauri-apps/api/path'
import { getFilePathOptions, isAbsoluteFsPath } from '@/lib/workspace'
import { getSyncManager } from '@/lib/sync/sync-manager'
import { canResumeTransfer, recoveryDelay } from '@/lib/sync/sync-recovery'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import { syncQuotaDelay } from '@/lib/sync/sync-http-error'
import { isSyncHidden, onSyncForeground, passiveCheckDelay, recentInventory, syncInteractionDelay } from '@/lib/sync/sync-scheduling'
import { normalizeRemoteVersion } from '@/lib/sync/remote-content-cache'
import { isFileDeletionPending } from '@/stores/file-deletion'
import { getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision, isEditorPathMutationLocked, markEditorPathMutation, prepareActiveEditorDeactivationDurably, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
import { captureWorkspaceRemoteWriteGuard } from '@/lib/sync/workspace-remote-write-guard'
import { getSyncMetadataKey } from '@/lib/sync/sync-context'
import { readNoteSnapshot } from '@/lib/sync/guarded-workspace-upload'
import { isSyncStaleError, syncStaleError } from '@/lib/sync/sync-stale-error'
import { ConflictDialog } from './conflict-dialog'
import { useDocumentSyncConfiguration } from './sync-button'

interface PullButtonProps {
  editor: Editor
  markdown?: string
  getMarkdown?: () => string
  prepareExternalAction?: () => boolean
  applyDiskSnapshot: (content: string) => boolean
}

export type PullStatus = 'idle' | 'checking' | 'update-available' | 'pulling' | 'conflict' | 'error'

type PassivePull = { proofKey: string; expectedHash: string; revision: number; idle: () => boolean }

export function usePullSync({ editor, markdown, getMarkdown, prepareExternalAction, applyDiskSnapshot }: PullButtonProps) {
  const a = useTranslations('syncOverview.activity')
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const requested = useSyncActivity(state => state.requested)
  const requestedPull = useSyncActivity(state => state.requestedPull)
  const observedUpdate = useSyncActivity(state => activeFilePath && state.remoteUpdates.get(activeFilePath))
  const conflict = useSyncActivity(state => !!activeFilePath && state.files.get(activeFilePath)?.phase === 'conflict')
  const autoPullOnOpen = useSettingStore(state => state.autoPullOnOpen)
  const { configured, contextKey, isContextCurrent } = useDocumentSyncConfiguration()
  const activeContext = `${contextKey}:${activeFilePath ?? ''}`
  const activeContextRef = useRef(activeContext)
  useLayoutEffect(() => {
    activeContextRef.current = activeContext
  })
  const mountedRef = useRef(false)
  const callbacksRef = useRef({ markdown, getMarkdown, prepareExternalAction, applyDiskSnapshot })
  useLayoutEffect(() => {
    callbacksRef.current = { markdown, getMarkdown, prepareExternalAction, applyDiskSnapshot }
  })
  const [state, setState] = useState<{ context: string; status: PullStatus; hasUpdate: boolean }>({
    context: '', status: 'idle', hasUpdate: false,
  })
  const [conflictContext, setConflictContext] = useState<string | null>(null)
  const operationRef = useRef<{ context: string } | null>(null)
  const checkedSnapshotRef = useRef<{ context: string; markdown: string } | null>(null)
  const monitor = useRef({ checkedAt: 0, failures: 0, retryAt: 0 })

  const isCurrent = useCallback(() => mountedRef.current
    && isContextCurrent()
    && activeContextRef.current === activeContext
    && useArticleStore.getState().activeFilePath === activeFilePath,
  [activeContext, activeFilePath, isContextCurrent])

  const setStatus = useCallback((status: PullStatus, hasUpdate = false) => {
    if (isCurrent()) setState(previous =>
      previous.context === activeContext && previous.status === status && previous.hasUpdate === hasUpdate
        ? previous : { context: activeContext, status, hasUpdate })
  }, [activeContext, isCurrent])

  const readMarkdown = useCallback(() => callbacksRef.current.getMarkdown?.()
    ?? callbacksRef.current.markdown
    ?? editor.getMarkdown(), [editor])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  if (useInputsChanged([activeContext])) {
    setConflictContext(null)
  }

  useEffect(() => {
    checkedSnapshotRef.current = null
    monitor.current = { checkedAt: 0, failures: 0, retryAt: 0 }
  }, [activeContext])

  const openConflict = useCallback(() => {
    if (!activeFilePath || !configured || !isCurrent()) return
    if (callbacksRef.current.prepareExternalAction && !callbacksRef.current.prepareExternalAction()) return
    if (useSyncActivity.getState().files.get(activeFilePath)?.phase !== 'conflict') {
      updateTransfer(activeFilePath, 'pull', 'conflict')
    }
    setConflictContext(activeContext)
  }, [activeContext, activeFilePath, configured, isCurrent])

  useEffect(() => {
    if (!configured || !activeFilePath || requested !== activeFilePath || !isCurrent()) return
    useSyncActivity.setState({ requested: null })
    openConflict()
  }, [activeFilePath, configured, requested, isCurrent, openConflict])

  const applyRemoteSnapshot = useCallback(async (
    remoteFile: { content: string; version: string },
    localSnapshot: string,
    backedUp = false,
    passive?: PassivePull,
    deferReceipt = false,
  ): Promise<boolean> => {
    if (!activeFilePath || !configured || !isCurrent()) return false
    const safeToApply = () => !passive || (passive.idle() && getEditorPathMutationRevision(activeFilePath) === passive.revision)
    const assertCurrent = () => {
      if (!safeToApply()) throw new Error('SYNC_LOCAL_BUSY')
      if (!isCurrent()) throw syncStaleError({ stage: 'apply', path: activeFilePath, check: 'configuration' })
      if (readMarkdown() !== localSnapshot) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'local', check: 'content' })
      }
    }
    assertCurrent()
    if (callbacksRef.current.prepareExternalAction && !callbacksRef.current.prepareExternalAction()) return false
    if (!await prepareActiveEditorDeactivationDurably(activeFilePath)) return false
    assertCurrent()
    await useArticleStore.getState().flushPendingArticleSave(activeFilePath)
    assertCurrent()
    const platform = useSettingStore.getState().primaryBackupMethod
    if (platform === 'local' || platform === 'selfHosted') return false
    const localWriteGuard = await captureWorkspaceRemoteWriteGuard(activeFilePath, platform)
    const metadataKey = await getSyncMetadataKey(activeFilePath, platform)
    const pathOptions = await getFilePathOptions(activeFilePath)
    const absolutePath = pathOptions.baseDir === undefined
      ? pathOptions.path : await join(await appDataDir(), pathOptions.path)
    const workspaceRoot = await getCurrentEditorWorkspaceRoot()
    assertCurrent()
    const diskSnapshot = await readTextFile(absolutePath)
    assertCurrent()
    if (diskSnapshot !== localSnapshot) {
      throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'local', check: 'content' })
    }
    const proofKey = await getFileSyncProofKey(activeFilePath, platform)
    let acceptedVersion: string | undefined
    if (passive) {
      if (proofKey !== passive.proofKey || await fileSyncContentHash(diskSnapshot) !== passive.expectedHash) return false
      const proof = await getFileSyncProof(passive.proofKey)
      if (proof?.hash !== passive.expectedHash || !proof.version || proof.version !== await getLocalRecordedSha(activeFilePath, metadataKey)) return false
      acceptedVersion = proof.version
    }
    const verifyRemote = async () => {
      const latest = await readNoteSnapshot(activeFilePath, platform)
      if (latest.version !== remoteFile.version || decodeSyncText(activeFilePath, latest.content) !== remoteFile.content
        || !proofKey || proofKey !== await getFileSyncProofKey(activeFilePath, platform)) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'remote', check: 'version' })
      }
      assertCurrent()
    }
    if (proofKey && diskSnapshot !== remoteFile.content && /\.md$/i.test(activeFilePath)) {
      const { keepNoteSnapshot } = await import('@/lib/sync/note-recovery')
      await keepNoteSnapshot(activeFilePath, proofKey, diskSnapshot, 'local', isCurrent)
      assertCurrent()
    }
    await verifyRemote()
    if (!passive && !backedUp && diskSnapshot !== remoteFile.content) {
      const copy = await saveNoteCopy(activeFilePath, diskSnapshot, a('local'), isCurrent)
      toast({ title: a('copied', { path: copy }) })
      await verifyRemote()
    }
    markEditorPathMutation(activeFilePath)
    if (passive) passive.revision = getEditorPathMutationRevision(activeFilePath)
    const didSave = await runEditorPathWriteTransaction(activeFilePath, async ({ hasQueuedSave }) => {
      assertCurrent()
      await localWriteGuard?.()
      assertCurrent()
      const currentDisk = await readTextFile(absolutePath)
      if (currentDisk !== diskSnapshot || hasQueuedSave()) return false
      assertCurrent()
      await replaceSyncSnapshot(workspaceRoot, activeFilePath, diskSnapshot, remoteFile.content,
        () => isCurrent() && safeToApply() && readMarkdown() === localSnapshot && !hasQueuedSave())
      // A switch or new save during the disk write can only restore the old
      // workspace's captured absolute path; it cannot address a new workspace.
      // Apply the exact bytes already saved, without emitting a local edit.
      // Re-serializing a parsed document can drop trailing newlines and cause
      // a false conflict on the next pull.
      if (!isCurrent() || !safeToApply() || readMarkdown() !== localSnapshot || hasQueuedSave()
        || !callbacksRef.current.applyDiskSnapshot(remoteFile.content)) {
        await replaceSyncSnapshot(workspaceRoot, activeFilePath, remoteFile.content, diskSnapshot, () => true)
        return false
      }
      markEditorPathMutation(activeFilePath)
      return true
    }, workspaceRoot)
    if (!didSave || !isCurrent()) return false
    checkedSnapshotRef.current = null
    // The merge coordinator verifies both installed snapshots before
    // advancing the common base and completing its recovery journal.
    if (deferReceipt) return readMarkdown() === remoteFile.content
    const applied = useSyncActivity.getState().files.get(activeFilePath)
    const appliedRevision = getEditorPathMutationRevision(activeFilePath)
    const stillApplied = () => isCurrent() && (!passive || (
      getEditorPathMutationRevision(activeFilePath) === appliedRevision
      && applied === useSyncActivity.getState().files.get(activeFilePath)
      && readMarkdown() === remoteFile.content
    ))
    if (!stillApplied()) return false
    await setLocalRecordedSha(activeFilePath, remoteFile.version, metadataKey, acceptedVersion)
    if ((passive && await getLocalRecordedSha(activeFilePath, metadataKey) !== remoteFile.version) || !stillApplied()) return false
    await recordFileSyncProof(proofKey, remoteFile.content, remoteFile.version, stillApplied, activeFilePath)
    if (!stillApplied()) return false
    await updateFileSyncTime(activeFilePath, metadataKey)
    if (!stillApplied()) return false
    if (applied === useSyncActivity.getState().files.get(activeFilePath) && !backedUp) {
      emitter.emit('sync-pulled', { path: activeFilePath })
    }
    setStatus('idle')
    return true
  }, [a, activeFilePath, configured, isCurrent, readMarkdown, setStatus])

  const check = useCallback(async () => {
    if (!activeFilePath || isAbsoluteFsPath(activeFilePath) || shouldExclude(activeFilePath) || !configured || !isCurrent() || isSyncHidden() || syncInteractionDelay()
      || operationRef.current?.context === activeContext) return
    const activity = useSyncActivity.getState()
    const before = activity.files.get(activeFilePath)
    const article = useArticleStore.getState()
    const saving = activity.saves.get(activeFilePath)
    if (activity.offline || activity.managedFolder || (before && activity.deferred.has(before)) || saving === 'saving' || saving === 'failed'
      || (before && before.phase !== 'synced' && !(before.action === 'pull' && (before.phase === 'failed' || before.phase === 'queued')))
      || article.aiGeneratingFilePath === activeFilePath || article.readFilePath === activeFilePath) return
    const operation = { context: activeContext }
    operationRef.current = operation
    const polling = monitor.current
    const revision = getEditorPathMutationRevision(activeFilePath)
    const idle = () => {
      const article = useArticleStore.getState()
      const state = useSyncActivity.getState()
      const settings = useSettingStore.getState()
      const save = state.saves.get(activeFilePath)
      return isCurrent() && !isSyncHidden() && !syncInteractionDelay() && !editor.isDestroyed
        && !editor.isFocused && !editor.view.composing && editor.state.selection.empty
        && !document.activeElement?.closest('textarea, input, [contenteditable="true"], .cm-editor')
        && !document.querySelector('[role="dialog"], [role="alertdialog"]')
        && article.aiGeneratingFilePath !== activeFilePath && !article.loading && !article.isPulling
        && article.readFilePath !== activeFilePath && state.files.get(activeFilePath) === before && (!before || !state.deferred.has(before))
        && save !== 'saving' && save !== 'failed' && !isFileDeletionPending(activeFilePath)
        && !isEditorPathMutationLocked(activeFilePath) && !state.offline
        && settings.autoSync !== 'disabled' && settings.autoPullOnOpen
    }
    try {
      const result = await compareFileVersions(activeFilePath, true)
      if (!isCurrent() || operationRef.current !== operation || revision !== getEditorPathMutationRevision(activeFilePath)) return
      polling.checkedAt = Date.now()
      if (result.action === 'conflict') {
        setStatus('conflict')
      } else if (result.action === 'pull') {
        const local = readMarkdown()
        const previous = checkedSnapshotRef.current
        const snapshot = previous?.context === activeContext ? previous.markdown : local
        checkedSnapshotRef.current = { context: activeContext, markdown: snapshot }
        const showPending = () => {
          if (isCurrent() && useSyncActivity.getState().files.get(activeFilePath) === before) {
            setStatus(readMarkdown() === snapshot ? 'update-available' : 'conflict', true)
          }
        }
        const guard = result.localGuard
        if (!/\.md$/i.test(activeFilePath) || !guard?.expectedHash || local !== snapshot || !idle() || !await getSyncManager().automaticPullEnabled()) return showPending()
        const platform = useSettingStore.getState().primaryBackupMethod
        if (platform === 'local' || platform === 'selfHosted' || !idle()) return showPending()
        const remote = await readNoteSnapshot(activeFilePath, platform)
        const content = decodeSyncText(activeFilePath, remote.content)
        if (!idle() || content === undefined || !normalizeRemoteVersion(remote.version)
          || (!content.trim() && local.trim()) || !remote.writable) return showPending()
        const applied = await applyRemoteSnapshot({ content, version: remote.version }, local, false, {
          expectedHash: guard.expectedHash, proofKey: guard.proofKey, revision, idle,
        })
        if (!applied && isCurrent()) showPending()
      } else {
        if (before?.action === 'pull' && before.phase === 'queued' && result.remoteMissing) {
          getSyncPushQueue().requestRemoteCheck(true)
        } else if (before?.action === 'pull' && before.phase === 'queued' && result.action === 'push'
          && useSyncActivity.getState().files.get(activeFilePath) === before) {
          updateTransfer(activeFilePath, 'pull', 'conflict')
          return
        }
        if (result.confirmed && (!before || before.phase === 'failed' || before.phase === 'queued') && useSyncActivity.getState().files.get(activeFilePath) === before) {
          updateTransfer(activeFilePath, 'check', 'synced')
        }
        const hint = activity.remoteUpdates.get(activeFilePath)
        if (hint && (result.confirmed || result.remoteMissing || result.action === 'push')) dismissRemoteUpdate(activeFilePath, hint)
        checkedSnapshotRef.current = null
        setStatus('idle')
      }
      polling.failures = 0
      polling.retryAt = 0
    } catch (error) {
      if (!isCurrent()) return
      if (canResumeTransfer(error) || isSyncStaleError(error)) {
        polling.retryAt = Date.now() + recoveryDelay(error, polling.failures++)
        return
      }
      const item = useSyncActivity.getState().files.get(activeFilePath)
      if (!item || item.phase === 'synced') updateTransfer(activeFilePath, 'pull', 'failed', error)
      setStatus('error')
    } finally {
      if (operationRef.current === operation) operationRef.current = null
    }
  }, [activeContext, activeFilePath, applyRemoteSnapshot, configured, editor, isCurrent, readMarkdown, setStatus])

  const pull = useCallback(async () => {
    if (!activeFilePath || !configured || !isCurrent()
      || operationRef.current?.context === activeContext) return
    if (callbacksRef.current.prepareExternalAction && !callbacksRef.current.prepareExternalAction()) return
    const operation = { context: activeContext }
    operationRef.current = operation
    const localSnapshot = readMarkdown()
    const checkedSnapshot = checkedSnapshotRef.current
    if (checkedSnapshot?.context === activeContext && checkedSnapshot.markdown !== localSnapshot) {
      operationRef.current = null
      setStatus('conflict', true)
      openConflict()
      return
    }
    setStatus('pulling')
    try {
      if (!await prepareActiveEditorDeactivationDurably(activeFilePath)) {
        setStatus('idle')
        return
      }
      if (!isCurrent()) return
      const platform = useSettingStore.getState().primaryBackupMethod
      if (platform === 'local' || platform === 'selfHosted') {
        setStatus('idle')
        return
      }
      const result = await compareFileVersions(activeFilePath)
      if (!isCurrent()) return
      if (result.remoteMissing) {
        const item = useSyncActivity.getState().files.get(activeFilePath)
        if (item?.action === 'pull' && item.phase === 'failed') dismissTransfer(item)
        setStatus('idle')
        toast({ title: a('noRemote') })
        return
      }
      if (result.action === 'conflict' || result.action === 'push') {
        setStatus('conflict')
        openConflict()
        return
      }
      if (!result.confirmed && !result.localGuard) throw new Error(a('changed'))
      if (result.localGuard?.expectedMissing) {
        if (readMarkdown() !== '' || localSnapshot !== '') throw new Error(a('changed'))
        await useArticleStore.getState().readArticle(activeFilePath, undefined, false, { createIfMissing: false })
        if (isCurrent()) setStatus(useSyncActivity.getState().files.get(activeFilePath)?.phase === 'failed' ? 'error' : 'idle')
        return
      }
      const remoteFile = await readNoteSnapshot(activeFilePath, platform)
      if (!isCurrent()) return
      const content = decodeSyncText(activeFilePath, remoteFile.content)
      if (content === undefined) throw new Error(a('unreadable'))
      const didSave = await applyRemoteSnapshot({ content, version: remoteFile.version }, localSnapshot)
      if (!didSave) {
        setStatus('conflict', true)
        updateTransfer(activeFilePath, 'pull', 'conflict')
      }
    } catch (error) {
      if (!isCurrent()) return
      if (isSyncStaleError(error)) {
        setStatus('conflict', true)
        updateTransfer(activeFilePath, 'pull', 'conflict')
        return
      }
      const item = useSyncActivity.getState().files.get(activeFilePath)
      if (!item || item.phase === 'synced' || (item.action === 'pull' && item.phase !== 'conflict')) {
        updateTransfer(activeFilePath, 'pull', 'failed', error)
      }
      console.error('Pull failed:', error)
      setStatus('error')
      toast({
        title: a('pullFailed'),
        description: error instanceof Error ? syncErrorText(error) : a('network'),
        variant: 'destructive',
      })
    } finally {
      if (operationRef.current === operation) operationRef.current = null
    }
  }, [a, activeContext, activeFilePath, applyRemoteSnapshot, configured, isCurrent, openConflict, readMarkdown, setStatus])

  useEffect(() => {
    if (!activeFilePath || requestedPull !== activeFilePath || !configured || !isCurrent()
      || operationRef.current?.context === activeContext) return
    useSyncActivity.setState({ requestedPull: null })
    void pull()
  }, [activeContext, activeFilePath, configured, isCurrent, requestedPull, pull, state.status])

  useEffect(() => {
    if (!configured || !activeFilePath) return
    let timer: ReturnType<typeof setTimeout>
    let disposed = false
    let sequence = 0
    const schedule = (delay: number) => {
      clearTimeout(timer)
      if (disposed || isSyncHidden()) return
      const tick = ++sequence
      timer = setTimeout(async () => {
        const method = useSettingStore.getState().primaryBackupMethod
        const wait = Math.max(syncInteractionDelay(), syncQuotaDelay(method))
        if (wait) return schedule(wait)
        const activity = useSyncActivity.getState()
        const shared = recentInventory(activity.scope)
        // Opening a note already performs a fresh comparison. After that the
        // inventory wakes this editor on a new revision, even for nested notes.
        const covered = autoPullOnOpen && shared?.provider === method && shared.covers(activeFilePath)
          && !observedUpdate && !checkedSnapshotRef.current && !monitor.current.retryAt
          && Date.now() - monitor.current.checkedAt < 300_000
        if (!covered) await check()
        if (disposed || tick !== sequence) return
        const { retryAt } = monitor.current
        const pending = observedUpdate && autoPullOnOpen && !editor.isFocused
        schedule(retryAt > Date.now() ? retryAt - Date.now() : passiveCheckDelay(pending ? 0 : 30_000))
      }, Math.max(delay, monitor.current.retryAt - Date.now()))
    }
    const wake = () => {
      schedule(300)
    }
    const stopForeground = onSyncForeground(wake)
    // A remote change seen during composition must wait for the editor's
    // existing idle and local-version guards, not for the next polling cycle.
    const onBlur = () => {
      if (isCurrent()) getSyncPushQueue().finishEditing(activeFilePath)
      if (autoPullOnOpen && (observedUpdate || checkedSnapshotRef.current)) wake()
    }
    editor.on('blur', onBlur)
    window.addEventListener('online', wake)
    if (observedUpdate) wake()
    else schedule(autoPullOnOpen ? 30_000 : 500)
    return () => {
      disposed = true
      clearTimeout(timer)
      window.removeEventListener('online', wake)
      editor.off('blur', onBlur)
      stopForeground()
    }
  }, [activeFilePath, autoPullOnOpen, configured, check, observedUpdate, editor, isCurrent])

  const conflictDialog = activeFilePath && configured && conflictContext === activeContext ? (
    <ConflictDialog
      key={activeContext}
      open
      onOpenChange={open => { if (!open) setConflictContext(null) }}
      activeFilePath={activeFilePath}
      editor={editor}
      localMarkdown={markdown}
      getMarkdown={getMarkdown}
      prepareExternalAction={() => isCurrent()
        && (!callbacksRef.current.prepareExternalAction || callbacksRef.current.prepareExternalAction())}
      isScopeCurrent={isCurrent}
      onKeepRemote={(remote, local, backedUp, deferReceipt) => applyRemoteSnapshot(remote, local, backedUp, undefined, deferReceipt)}
      onResolved={() => {
        if (!isCurrent()) return
        checkedSnapshotRef.current = null
        setStatus('idle')
      }}
    />
  ) : null
  const status = conflict ? 'conflict' : state.context === activeContext ? state.status : 'idle'

  return {
    configured,
    path: activeFilePath,
    busy: status === 'checking' || status === 'pulling',
    status,
    hasUpdate: state.context === activeContext && state.hasUpdate,
    pull,
    check,
    openConflict,
    conflictDialog,
  }
}

export function PullButton(props: PullButtonProps) {
  const t = useTranslations('syncOverview')
  const a = useTranslations('syncOverview.activity')
  const offline = useSyncActivity(state => state.offline)
  const {
    configured: isConfigured,
    path: activeFilePath,
    status: pullStatus,
    hasUpdate,
    pull: handlePull,
    openConflict: handleConflict,
    conflictDialog,
  } = usePullSync(props)
  if (!isConfigured || !activeFilePath) return null

  return (
    <>
      <EditorMenuSlot name="pull">
        <div className="flex items-center gap-1">
          {/* 拉取中状态 */}
          {pullStatus === 'pulling' ? (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Loader2 size={12} className="animate-spin" />
              {a('downloading')}
            </span>
          ) : pullStatus === 'conflict' ? (
            /* 冲突状态 - 提示用户处理 */
            <button
              disabled={offline}
              onClick={handleConflict}
              className="p-0.5 rounded transition-colors hover:bg-red-500/10 text-red-500 flex items-center gap-1"
              title={t('document.resolve')}
            >
              <ArrowDownCircle size={14} />
              <span className="text-xs">{a('conflict')}</span>
            </button>
          ) : hasUpdate ? (
            /* 有更新可以拉取 */
            <button
              disabled={offline}
              onClick={handlePull}
              className="p-0.5 rounded transition-colors hover:bg-amber-500/10 text-amber-500 flex items-center gap-1"
              title={t('document.download')}
            >
              <ArrowDownCircle size={14} />
              <span className="text-xs">{a('updated')}</span>
            </button>
          ) : pullStatus === 'checking' ? (
            /* 检查中状态 */
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Loader2 size={12} className="animate-spin" />
              {t('checking')}
            </span>
          ) : (
            /* 无需拉取时也显示可点击的按钮，让用户可以手动拉取 */
            <button
              disabled={offline}
              onClick={handlePull}
              className="p-0.5 rounded transition-colors hover:bg-accent text-muted-foreground flex items-center gap-1"
              title={t('document.download')}
            >
              <ArrowDownCircle size={14} />
              <span className="text-xs">{a('pullLabel')}</span>
            </button>
          )}
        </div>
      </EditorMenuSlot>

      {conflictDialog}
    </>
  )
}

export default PullButton
