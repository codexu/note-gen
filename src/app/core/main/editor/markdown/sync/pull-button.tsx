'use client'

import { EditorMenuSlot } from '@/contexts/editor-menu'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useTranslations } from 'next-intl'
import { replaceSyncSnapshot } from '@/lib/sync/guarded-local-write'
import { saveNoteCopy } from '@/lib/sync/note-copy'
import { getFileSyncProofKey, recordFileSyncProof } from '@/lib/sync/file-sync-proof'
import { dismissTransfer, updateTransfer, syncErrorText, useSyncActivity } from '@/stores/sync-activity'
import { decodeSyncText } from '@/lib/sync/file-content'
import { Editor } from '@tiptap/react'
import { ArrowDownCircle, Loader2 } from 'lucide-react'
import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { compareFileVersions, setLocalRecordedSha } from '@/lib/sync/auto-sync'
import { updateFileSyncTime } from '@/lib/sync/conflict-resolution'
import emitter from '@/lib/emitter'
import { toast } from '@/hooks/use-toast'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { appDataDir, join } from '@tauri-apps/api/path'
import { getFilePathOptions } from '@/lib/workspace'
import { getCurrentEditorWorkspaceRoot, markEditorPathMutation, prepareActiveEditorDeactivationDurably, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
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

const IDLE_PULL_INTERVAL = 30 * 1000
const IDLE_THRESHOLD = 10 * 1000

export function usePullSync({ editor, markdown, getMarkdown, prepareExternalAction, applyDiskSnapshot }: PullButtonProps) {
  const a = useTranslations('syncOverview.activity')
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const requested = useSyncActivity(state => state.requested)
  const requestedPull = useSyncActivity(state => state.requestedPull)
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
  const lastInputTimeRef = useRef(0)

  const isCurrent = useCallback(() => mountedRef.current
    && isContextCurrent()
    && activeContextRef.current === activeContext
    && useArticleStore.getState().activeFilePath === activeFilePath,
  [activeContext, activeFilePath, isContextCurrent])

  const setStatus = useCallback((status: PullStatus, hasUpdate = false) => {
    if (isCurrent()) setState({ context: activeContext, status, hasUpdate })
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
    lastInputTimeRef.current = 0
  }, [activeContext])

  const check = useCallback(async () => {
    if (!activeFilePath || !configured || !isCurrent()
      || operationRef.current?.context === activeContext) return
    if (useSyncActivity.getState().offline || useSyncActivity.getState().files.get(activeFilePath)?.phase === 'syncing') return
    const operation = { context: activeContext }
    operationRef.current = operation
    const localSnapshot = readMarkdown()
    setStatus('checking')
    try {
      const result = await compareFileVersions(activeFilePath)
      if (!isCurrent() || operationRef.current !== operation) return
      const item = useSyncActivity.getState().files.get(activeFilePath)
      if (result.confirmed && readMarkdown() === localSnapshot && (!item || (item.action === 'pull' && item.phase === 'failed'))) {
        updateTransfer(activeFilePath, 'check', 'synced')
      }
      if (result.action === 'conflict') {
        setStatus('conflict')
      } else if (result.action === 'pull') {
        const previousSnapshot = checkedSnapshotRef.current
        const snapshot = previousSnapshot?.context === activeContext ? previousSnapshot.markdown : localSnapshot
        checkedSnapshotRef.current = { context: activeContext, markdown: snapshot }
        setStatus(readMarkdown() === snapshot ? 'update-available' : 'conflict', true)
      } else {
        checkedSnapshotRef.current = null
        setStatus('idle')
      }
    } catch (error) {
      if (!isCurrent()) return
      const item = useSyncActivity.getState().files.get(activeFilePath)
      if (!item || item.phase === 'synced') updateTransfer(activeFilePath, 'pull', 'failed', error)
      setStatus('error')
    } finally {
      if (operationRef.current === operation) operationRef.current = null
    }
  }, [activeContext, activeFilePath, configured, isCurrent, readMarkdown, setStatus])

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
  ): Promise<boolean> => {
    if (!activeFilePath || !configured || !isCurrent()) return false
    const assertCurrent = () => {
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
    const verifyRemote = async () => {
      const latest = await readNoteSnapshot(activeFilePath, platform)
      if (latest.version !== remoteFile.version || decodeSyncText(activeFilePath, latest.content) !== remoteFile.content
        || !proofKey || proofKey !== await getFileSyncProofKey(activeFilePath, platform)) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'remote', check: 'version' })
      }
      assertCurrent()
    }
    await verifyRemote()
    if (!backedUp && diskSnapshot !== remoteFile.content) {
      const copy = await saveNoteCopy(activeFilePath, diskSnapshot, a('local'), isCurrent)
      toast({ title: a('copied', { path: copy }) })
      await verifyRemote()
    }
    markEditorPathMutation(activeFilePath)
    const didSave = await runEditorPathWriteTransaction(activeFilePath, async ({ hasQueuedSave }) => {
      assertCurrent()
      await localWriteGuard?.()
      assertCurrent()
      const currentDisk = await readTextFile(absolutePath)
      if (currentDisk !== diskSnapshot || hasQueuedSave()) return false
      assertCurrent()
      await replaceSyncSnapshot(workspaceRoot, activeFilePath, diskSnapshot, remoteFile.content,
        () => isCurrent() && readMarkdown() === localSnapshot && !hasQueuedSave())
      // A switch or new save during the disk write can only restore the old
      // workspace's captured absolute path; it cannot address a new workspace.
      // Apply the exact bytes already saved, without emitting a local edit.
      // Re-serializing a parsed document can drop trailing newlines and cause
      // a false conflict on the next pull.
      if (!isCurrent() || readMarkdown() !== localSnapshot || hasQueuedSave()
        || !callbacksRef.current.applyDiskSnapshot(remoteFile.content)) {
        await replaceSyncSnapshot(workspaceRoot, activeFilePath, remoteFile.content, diskSnapshot, () => true)
        return false
      }
      markEditorPathMutation(activeFilePath)
      return true
    }, workspaceRoot)
    if (!didSave || !isCurrent()) return false
    checkedSnapshotRef.current = null
    const applied = useSyncActivity.getState().files.get(activeFilePath)
    await updateFileSyncTime(activeFilePath, metadataKey)
    if (!isCurrent()) return false
    await setLocalRecordedSha(activeFilePath, remoteFile.version, metadataKey)
    if (!isCurrent()) return false
    await recordFileSyncProof(proofKey, remoteFile.content, remoteFile.version, isCurrent)
    if (!isCurrent()) return false
    if (applied === useSyncActivity.getState().files.get(activeFilePath) && !backedUp) {
      emitter.emit('sync-pulled', { path: activeFilePath })
    }
    setStatus('idle')
    return true
  }, [a, activeFilePath, configured, isCurrent, readMarkdown, setStatus])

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
    // syncOnOpen owns the initial automatic pull. The persistent monitor only
    // checks versions afterwards, and never applies changes in the background.
    if (!activeFilePath || !configured || autoPullOnOpen) return
    const timeout = setTimeout(() => { void check() }, 500)
    return () => clearTimeout(timeout)
  }, [activeFilePath, configured, autoPullOnOpen, check])

  useEffect(() => {
    const handleInput = () => { lastInputTimeRef.current = Date.now() }
    const recheck = () => { if (autoPullOnOpen) void check() }
    window.addEventListener('online', recheck)
    emitter.on('editor-input', handleInput)
    return () => {
      window.removeEventListener('online', recheck)
      emitter.off('editor-input', handleInput)
    }
  }, [autoPullOnOpen, check])

  useEffect(() => {
    if (!configured || !activeFilePath) return
    const interval = setInterval(() => {
      if (Date.now() - lastInputTimeRef.current >= IDLE_THRESHOLD) void check()
    }, IDLE_PULL_INTERVAL)
    return () => clearInterval(interval)
  }, [configured, activeFilePath, check])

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
      onKeepRemote={applyRemoteSnapshot}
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
