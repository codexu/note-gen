'use client'

import { useIsMobileApp } from '@/hooks/use-mobile'
import { MobileConflictActions } from './mobile-conflict-actions'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useLayoutEffect, useCallback, useState, useEffect, useRef } from 'react'
import { Editor } from '@tiptap/react'
import {
  ResponsiveDialog as Dialog,
  ResponsiveDialogContent as DialogContent,
  ResponsiveDialogHeader as DialogHeader,
  ResponsiveDialogTitle as DialogTitle,
  ResponsiveDialogDescription as DialogDescription,
  ResponsiveDialogFooter as DialogFooter,
} from '@/components/responsive-dialog'
import { Button } from '@/components/ui/button'
import { MergeEditor, SyncContentComparison } from '@/components/sync-content-comparison'
import { Spinner } from '@/components/ui/spinner'
import { X } from 'lucide-react'
import { saveNoteCopy } from '@/lib/sync/note-copy'
import { syncErrorText, dismissTransfer, updateTransfer, useSyncActivity } from '@/stores/sync-activity'
import { updateMergeDraft, useMergeDraft } from '@/lib/sync/merge-draft'
import { getFileSyncProofKey, recordFileSyncProof } from '@/lib/sync/file-sync-proof'
import type { MergePlan } from '@/lib/sync/note-merge-journal'
import { decodeSyncText, sameFileBytes, syncContentBytes } from '@/lib/sync/file-content'
import { isSyncStaleError, syncStaleError } from '@/lib/sync/sync-stale-error'
import { setLocalRecordedSha } from '@/lib/sync/auto-sync'
import { readFile, readTextFile } from '@tauri-apps/plugin-fs'
import { appDataDir, join } from '@tauri-apps/api/path'
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import useSettingStore from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { getFilePathOptions } from '@/lib/workspace'
import { getRemoteFileMetadata } from '@/lib/sync/remote-library'
import { getSyncMetadataKey } from '@/lib/sync/sync-context'
import { readNoteSnapshot, uploadGuardedWorkspaceFile, type WorkspaceRemotePlatform } from '@/lib/sync/guarded-workspace-upload'
import { prepareActiveEditorDeactivationDurably } from '@/lib/editor-deactivation'
import { captureWorkspaceRemoteWriteGuard } from '@/lib/sync/workspace-remote-write-guard'
import { generateGitSyncCommitMessage } from '@/lib/sync/commit-message'
import { syncReferencedAssets } from '@/lib/sync/static-asset-sync-queue'
import { updateFileSyncTime } from '@/lib/sync/conflict-resolution'
import emitter from '@/lib/emitter'
import useArticleStore from '@/stores/article'

interface ConflictDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  activeFilePath: string | null
  editor: Editor
  localMarkdown?: string
  getMarkdown?: () => string
  prepareExternalAction?: () => boolean
  isScopeCurrent: () => boolean
  onKeepRemote: (remote: { content: string; version: string }, localSnapshot: string, backedUp?: boolean, deferReceipt?: boolean) => Promise<boolean>
  onResolved: () => void
}

export function ConflictDialog({
  open,
  onOpenChange,
  activeFilePath,
  editor,
  localMarkdown,
  getMarkdown,
  prepareExternalAction,
  isScopeCurrent,
  onKeepRemote,
  onResolved,
}: ConflictDialogProps) {
  const mobile = useIsMobileApp()
  const t = useTranslations('syncOverview.document')
  const a = useTranslations('syncOverview.activity')
  const [revision, setRevision] = useState(0)
  const c = useTranslations('syncOverview.selfHostedConflict')
  const [preview, setPreview] = useState<{
    content: string
    version: string
    localContent: string
    writable: boolean
    missing: boolean
    platform: WorkspaceRemotePlatform
    workspacePath: string
    proofKey: string
    metadataKey: string
    absolutePath: string
    suggestion?: MergePlan
  } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const mountedRef = useRef(false)
  const operationRef = useRef(false)
  const [operating, setOperating] = useState(false)
  const callbacksRef = useRef({ getMarkdown, localMarkdown, prepareExternalAction, isScopeCurrent, onKeepRemote })
  useLayoutEffect(() => {
    callbacksRef.current = { getMarkdown, localMarkdown, prepareExternalAction, isScopeCurrent, onKeepRemote }
  })
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  })
  const readMarkdown = () => callbacksRef.current.getMarkdown?.()
    ?? callbacksRef.current.localMarkdown
    ?? editor.getMarkdown()
  const isCurrent = useCallback(() => mountedRef.current && openRef.current
    && useArticleStore.getState().activeFilePath === activeFilePath
    && callbacksRef.current.isScopeCurrent(), [activeFilePath])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  if (useInputsChanged([open, activeFilePath, editor, isCurrent, t, a, c, revision], true) && open && activeFilePath) {
    setPreview(null)
    setLoadError('')
    setIsLoading(true)
  }

  useEffect(() => {
    if (!open || !activeFilePath) return
    let cancelled = false
    const current = () => !cancelled && isCurrent()
    const fetchContents = async () => {
      try {
        const { primaryBackupMethod: platform, workspacePath } = useSettingStore.getState()
        if (platform === 'local' || platform === 'selfHosted' || !current()) return
        const pathOptions = await getFilePathOptions(activeFilePath)
        const absolutePath = pathOptions.baseDir === undefined
          ? pathOptions.path : await join(await appDataDir(), pathOptions.path)
        if (!current()) return
        const metadataKey = await getSyncMetadataKey(activeFilePath, platform)
        const proofKey = await getFileSyncProofKey(activeFilePath, platform)
        if (!proofKey) throw new Error(a('changed'))
        if (!current()) return
        const metadata = await getRemoteFileMetadata(activeFilePath, 'workspace', platform)
        if (!current()) return
        const remote = metadata ? await readNoteSnapshot(activeFilePath, platform) : null
        if (!current()) return
        const local = callbacksRef.current.getMarkdown?.()
          ?? callbacksRef.current.localMarkdown
          ?? editor.getMarkdown()
        const content = remote ? decodeSyncText(activeFilePath, remote.content) : ''
        if (content === undefined) throw new Error(a('unreadable'))
        let suggestion: MergePlan | undefined
        if (remote?.writable && /\.md$/i.test(activeFilePath)) {
          try {
            const { planNoteMerge } = await import('@/lib/sync/note-merge')
            const disk = await readFile(absolutePath)
            if (current() && sameFileBytes(disk, syncContentBytes(local))) {
              suggestion = await planNoteMerge(activeFilePath, platform, proofKey, disk, remote)
            }
          } catch { /* An unavailable base must not block manual resolution. */ }
        }
        if (!current()) return
        setPreview({
          suggestion,
          content, version: remote?.version ?? '', missing: !remote,
          writable: remote ? remote.writable : platform !== 'cloudFolder',
          localContent: local, platform, workspacePath, proofKey, metadataKey, absolutePath,
        })
      } catch (error) {
        if (current()) setLoadError(isSyncStaleError(error) ? c('stale') : a('retryHint'))
      } finally {
        if (current()) setIsLoading(false)
      }
    }
    void fetchContents()
    return () => { cancelled = true }
  }, [open, activeFilePath, editor, isCurrent, t, a, c, revision])

  const { text: merged, changed, edit } = useMergeDraft(
    preview?.proofKey ?? '', preview?.localContent ?? '', preview?.content ?? '', preview?.suggestion?.result,
  )

  const handleKeepLocal = async (choice: 'local' | 'both' | 'merge') => {
    if (!activeFilePath || !preview?.writable || operationRef.current || !isCurrent()) return
    if (prepareExternalAction && !prepareExternalAction()) return
    operationRef.current = true
    setOperating(true)
    setIsLoading(true)
    let installed = false
    let started = false
    const complete = (uploadedVersion: string) => {
      if (preview.platform === 's3') useSyncStore.getState().updateS3FileEtag(activeFilePath, uploadedVersion)
      if (preview.platform === 'webdav') useSyncStore.getState().updateWebDAVFileEtag(activeFilePath, uploadedVersion)
      updateTransfer(activeFilePath, 'push', 'synced')
      started = false
      emitter.emit('sync-push-completed', { path: activeFilePath, success: true, sha: uploadedVersion })
      updateMergeDraft(preview.proofKey)
      onResolved()
      onOpenChange(false)
    }
    const assertCurrent = () => {
      if (!isCurrent() || useSettingStore.getState().workspacePath !== preview.workspacePath) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, check: 'configuration' })
      }
      if (readMarkdown() !== preview.localContent && !(installed && readMarkdown() === merged)) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'local', check: 'content' })
      }
    }
    try {
      assertCurrent()
      if (!await prepareActiveEditorDeactivationDurably(activeFilePath)) return
      assertCurrent()
      await useArticleStore.getState().flushPendingArticleSave(activeFilePath)
      assertCurrent()
      const content = choice === 'merge' ? merged : preview.localContent
      if (await readTextFile(preview.absolutePath) !== preview.localContent) {
        throw syncStaleError({ stage: 'apply', path: activeFilePath, source: 'local', check: 'content' })
      }
      assertCurrent()
      if (preview.proofKey !== await getFileSyncProofKey(activeFilePath, preview.platform)) throw new Error(a('changed'))
      if (choice === 'merge' && preview.suggestion && content === preview.suggestion.result) {
        const { applyNoteMerge } = await import('@/lib/sync/note-merge')
        const entry = useSyncActivity.getState().files.get(activeFilePath)
        const valid = () => isCurrent() && useSyncActivity.getState().files.get(activeFilePath) === entry
          && readMarkdown() === (installed ? content : preview.localContent)
        assertCurrent()
        started = true
        emitter.emit('sync-push-started', { path: activeFilePath })
        const version = await applyNoteMerge(preview.suggestion, preview.platform, valid, async (text, version) => {
          if (!valid()) return false
          installed = await callbacksRef.current.onKeepRemote({ content: text, version }, preview.localContent, true, true)
          return installed
        })
        if (!valid()) throw new Error(c('stale'))
        complete(version)
        return
      }
      const localWriteGuard = await captureWorkspaceRemoteWriteGuard(activeFilePath, preview.platform, true, preview.localContent)
      if (preview.missing) {
        if (choice !== 'local' || await getRemoteFileMetadata(activeFilePath, 'workspace', preview.platform)) {
          throw new Error(c('stale'))
        }
      } else {
        const latest = await readNoteSnapshot(activeFilePath, preview.platform)
        if (!latest.writable || latest.version !== preview.version || decodeSyncText(activeFilePath, latest.content) !== preview.content) {
          throw new Error(c('stale'))
        }
        assertCurrent()
        const copy = await saveNoteCopy(activeFilePath, preview.content, choice === 'both' ? a('remote') : a('backup'), isCurrent)
        if (choice === 'both') emitter.emit('article-saved', { path: copy, content: preview.content })
        toast({ title: a('copied', { path: copy }) })
      }
      if (choice === 'merge' && content !== preview.localContent) {
        await saveNoteCopy(activeFilePath, preview.localContent, a('local'), isCurrent)
      }
      const beforeWrite = async () => {
        assertCurrent()
        await localWriteGuard?.()
        assertCurrent()
      }
      await beforeWrite()
      await syncReferencedAssets(activeFilePath, content)
      assertCurrent()
      const needsCommit = ['github', 'gitee', 'gitlab', 'gitea'].includes(preview.platform)
      const message = needsCommit ? await generateGitSyncCommitMessage(activeFilePath, content) : ''
      assertCurrent()
      started = true
      emitter.emit('sync-push-started', { path: activeFilePath })
      // The user's choice authorizes this preview's remote version only. A
      // newer remote version must fail the existing conditional-write guard.
      const uploadedVersion = await uploadGuardedWorkspaceFile(
        activeFilePath, content, preview.platform, preview.missing ? null : preview.version, message, preview.metadataKey, beforeWrite,
      )
      assertCurrent()
      if (choice === 'merge' && content !== preview.localContent) {
        if (!await callbacksRef.current.onKeepRemote({ content, version: uploadedVersion }, preview.localContent, true)) {
          throw new Error(c('stale'))
        }
        installed = true
      } else {
        await setLocalRecordedSha(activeFilePath, uploadedVersion, preview.metadataKey)
        await recordFileSyncProof(preview.proofKey, content, uploadedVersion, isCurrent, activeFilePath)
      }
      assertCurrent()
      await updateFileSyncTime(activeFilePath, preview.metadataKey)
      assertCurrent()
      complete(uploadedVersion)
    } catch (error) {
      if (isCurrent()) {
        updateTransfer(activeFilePath, 'push', 'conflict', error)
        toast({ title: t('failed'), description: isSyncStaleError(error) ? c('stale') : syncErrorText(error), variant: 'destructive' })
      }
    } finally {
      if (started && useSettingStore.getState().workspacePath === preview.workspacePath) {
        emitter.emit('sync-push-completed', { path: activeFilePath, success: false, conflict: true, superseded: !isCurrent() })
      }
      operationRef.current = false
      setOperating(false)
      if (mountedRef.current) setIsLoading(false)
    }
  }

  const handleKeepRemote = async () => {
    if (!activeFilePath || !preview || preview.missing || operationRef.current || !isCurrent()) return
    if (prepareExternalAction && !prepareExternalAction()) return
    operationRef.current = true
    setOperating(true)
    setIsLoading(true)
    try {
      if (preview.proofKey !== await getFileSyncProofKey(activeFilePath, preview.platform)) throw new Error(a('changed'))
      const didSave = await callbacksRef.current.onKeepRemote(
        { content: preview.content, version: preview.version }, preview.localContent,
      )
      if (!didSave || !isCurrent()) return
      updateMergeDraft(preview.proofKey)
      onResolved()
      onOpenChange(false)
    } catch (error) {
      if (isCurrent()) toast({ title: t('failed'), description: isSyncStaleError(error) ? c('stale') : syncErrorText(error), variant: 'destructive' })
    } finally {
      operationRef.current = false
      setOperating(false)
      if (mountedRef.current) setIsLoading(false)
    }
  }

  async function saveRemoteCopy() {
    if (!activeFilePath || !preview || preview.missing || operationRef.current || !isCurrent()) return
    operationRef.current = true
    setOperating(true)
    setIsLoading(true)
    try {
      const copy = await saveNoteCopy(activeFilePath, preview.content, a('remote'), isCurrent)
      toast({ title: a('copied', { path: copy }) })
    } catch (error) {
      if (isCurrent()) toast({ title: t('failed'), description: String(error), variant: 'destructive' })
    } finally {
      operationRef.current = false
      setOperating(false)
      if (mountedRef.current) setIsLoading(false)
    }
  }

  function dismissMissing() {
    if (!activeFilePath || !isCurrent() || !preview?.missing) return
    const item = useSyncActivity.getState().files.get(activeFilePath)
    if (item?.phase === 'conflict') dismissTransfer(item)
    onResolved()
    onOpenChange(false)
  }

  const localContent = preview?.localContent ?? ''
  const remoteContent = preview?.content ?? ''
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!operationRef.current) onOpenChange(nextOpen) }}>
      <DialogContent
        showCloseButton={false}
        className="sync-conflict-dialog flex min-h-0 min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl [&>[data-slot=drawer-scroll-area]]:overflow-hidden"
        style={{ height: 'min(46rem, calc(var(--mobile-viewport-height, 100dvh) - env(safe-area-inset-top) - 1rem))', maxHeight: 'calc(var(--mobile-viewport-height, 100dvh) - env(safe-area-inset-top) - 1rem)' }}
      >
        <DialogHeader className="max-h-[40%] shrink-0 gap-2 overflow-y-auto overscroll-contain p-4 text-left">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle>{c('title')}</DialogTitle>
            <Button type="button" variant="ghost" size="icon-sm" disabled={operating} aria-label={c('close')} onClick={() => onOpenChange(false)}><X /></Button>
          </div>
          <DialogDescription>{preview?.missing ? a(preview.writable ? 'remoteGone' : 'noRemote') : a(preview && !preview.writable ? 'unsupported' : preview?.suggestion && merged === preview.suggestion.result ? 'mergeBackupHint' : 'copyHint')}</DialogDescription>
          <p className="line-clamp-2 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]" title={activeFilePath ?? undefined}>{activeFilePath}</p>
        </DialogHeader>
        <div data-vaul-no-drag className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
          {isLoading && !preview ? <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status"><Spinner />{c('loading')}</div> : null}
          {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
          {preview?.suggestion && !changed && merged === preview.suggestion.result && (
            <p className="mb-2 text-sm text-muted-foreground" role="status">{a('mergeSuggestion')}</p>
          )}
          {changed && preview?.writable && !preview.missing && <p role="alert" className="text-sm">
            {c('draftChanged')} <Button size="sm" variant="outline" disabled={isLoading} onClick={() => edit(merged)}>{c('reviewDraft')}</Button>
          </p>}
          {preview?.missing ? <pre className="whitespace-pre-wrap text-xs">{localContent}</pre> : preview ? <SyncContentComparison key={activeFilePath} localContent={localContent} remoteContent={remoteContent} localLabel={c('local')} remoteLabel={c('remote')}
            mergeLabel={c('merged')} mergePanel={preview.writable && <MergeEditor local={localContent} remote={remoteContent}
              value={merged} onChange={edit} disabled={isLoading} />} /> : null}
        </div>
        {mobile && open && preview ? <MobileConflictActions
          key={preview.proofKey + ':' + revision}
          local={localContent} remote={remoteContent} merged={merged}
          busy={isLoading} disabled={isLoading || !!loadError} changed={changed}
          refresh={() => setRevision(v => v + 1)}
          actions={preview.missing ? {
            dismiss: dismissMissing,
            recreate: preview.writable ? () => void handleKeepLocal('local') : undefined,
          } : !preview.writable ? { copy: saveRemoteCopy, remote: handleKeepRemote } : {
            both: () => void handleKeepLocal('both'),
            merge: () => void handleKeepLocal('merge'),
            local: () => void handleKeepLocal('local'),
            remote: handleKeepRemote,
          }}
        /> : <DialogFooter className="m-0 grid max-h-[40%] shrink-0 grid-cols-2 gap-2 overflow-y-auto overscroll-contain border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex sm:flex-row sm:flex-wrap [&>button]:h-auto [&>button]:min-h-9 [&>button]:min-w-0 [&>button]:whitespace-normal [&>button]:[overflow-wrap:anywhere]">
          <Button variant="ghost" disabled={isLoading} onClick={() => setRevision(v => v + 1)}>{c('refresh')}</Button>
          {preview?.missing ? <>
            <Button variant="outline" disabled={isLoading} onClick={dismissMissing}>{a('dismiss')}</Button>
            {preview.writable && <Button disabled={isLoading} onClick={() => void handleKeepLocal('local')}>{a('recreate')}</Button>}
          </> : preview && <>
            <Button variant="outline" disabled={isLoading} onClick={handleKeepRemote}>{c('keepRemote')}</Button>
            {!preview.writable
              ? <Button disabled={isLoading} onClick={() => void saveRemoteCopy()}>{a('remoteCopy')}</Button>
              : <>
                <Button variant="outline" disabled={isLoading} onClick={() => void handleKeepLocal('local')}>{c('keepLocal')}</Button>
                <Button variant="outline" disabled={isLoading || changed} onClick={() => void handleKeepLocal('merge')}>{c('saveMerge')}</Button>
                <Button disabled={isLoading} onClick={() => void handleKeepLocal('both')}>{a('both')}</Button>
              </>}
          </>}
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
