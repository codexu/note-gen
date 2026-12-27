'use client'

import { useTabReselect } from '../components/mobile-navigation'
import { resultIdentity, restoreMobileSearch, useMobileSearch, useSearchBackPreview } from '@/stores/mobile-search'

import { useMobileSplitView } from '@/hooks/use-mobile'
import { MobileEmptyPane } from '../components/mobile-empty-pane'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { previewMedia } from '@/stores/mobile-preview'
import { appDataDir } from '@tauri-apps/api/path'
import { platform } from '@tauri-apps/plugin-os'
import { openPath, openUrl } from '@tauri-apps/plugin-opener'
import { useMobileEditorInput } from '@/components/mobile-viewport'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { useTrashRecords } from '@/app/core/main/mark/use-trash-records'
import type { MarkdownChangeHandler, MarkdownFlushRef } from '@/app/core/main/editor/markdown/tiptap-editor'
import { getRecordBodyMarkdown, replaceRecordBodyMarkdown } from '@/app/core/main/mark/mark-list-item-content'
import { getMarkOpenAction } from '@/app/core/main/mark/mark-open-path'
import { getRecordTabName, getRecordTabPath } from '@/app/core/main/mark/mark-record-tab'
import { getRecordImageCaption, isImageRecord } from '@/app/core/main/mark/image-record-status'
import type { RecordImageView } from '@/app/core/main/mark/record-image-view-switch'
import { canEditRecordImage, RecordImageWorkspace } from '@/app/core/main/mark/record-image-workspace'
import { TodoRecordDetails } from '@/app/core/main/mark/todo-record-details'
import { readRecordAfterPendingWrites, useRecordDetailSave } from '@/app/core/main/mark/use-record-detail-save'
import { AudioPlayer } from '@/components/audio-player'
import { MobileBackButton } from '@/components/mobile-back-button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { MobileLoading, MobileState } from '../components/mobile-feedback'
import { SwipeBack, type SwipeBackHandle } from '@/components/ui/swipe-back'
import { delMarkForever, restoreMark, type Mark } from '@/db/marks'
import { toast } from '@/hooks/use-toast'
import emitter from '@/lib/emitter'
import { MobileRecordExtraction } from './mobile-record-extraction'
import { cn, isHttpUrl } from '@/lib/utils'
import useChatStore from '@/stores/chat'
import useMarkStore from '@/stores/mark'
import useTagStore from '@/stores/tag'
import { MobileRecordContent } from './mobile-record-content'
import { MobileRecordDetailHeader } from './mobile-record-detail-header'
import { MobileRecordStream } from './mobile-record-stream'

interface MobileRecordWorkspaceProps {
  markId: number | null
  isActive: boolean
}

type BackGuard = () => boolean | Promise<boolean>
type RecordAction = 'leaving' | 'recognition' | 'delete' | 'restore'

const RecordMarkdownEditor = dynamic(
  () => import('@/app/core/main/editor/markdown/tiptap-editor').then(module => module.TipTapEditor),
  { ssr: false, loading: () => <MobileLoading layout="document" /> },
)

export function MobileRecordWorkspace({ markId, isActive }: MobileRecordWorkspaceProps) {
  const split = useMobileSplitView()
  const listRef = useRef<HTMLDivElement>(null)
  const pendingSelection = useRef<number | null>(null)
  const selectOnReturn = useCallback((id: number) => {
    pendingSelection.current = id
  }, [])
  const takePendingSelection = useCallback(() => {
    const id = pendingSelection.current
    pendingSelection.current = null
    return id
  }, [])
  const preview = !split && markId !== null
  const fromSearch = useMobileSearch(state => state.destination?.identity === resultIdentity('record', markId))
  const router = useRouter()
  const beforeBackRef = useRef<BackGuard | null>(null)

  useEffect(() => {
    if (!isActive || markId !== null) return
    useMarkStore.getState().clearActiveMark()
    useChatStore.getState().setMobileActiveContexts({ markId: null })
  }, [isActive, markId])

  async function openRecord(id: number) {
    if (!isActive || id === markId) return
    const guard = beforeBackRef.current
    if (guard && !await guard()) return
    router.replace('/mobile/record/detail?id=' + id, { scroll: false })
  }

  return (
    <div id="mobile-record" className={cn('h-full w-full overflow-hidden bg-background',
      split ? 'mobile-split-view' : 'grid grid-cols-1 grid-rows-1')}>
      {isActive && (!preview || !fromSearch) ? (
        <div ref={listRef} className="isolate col-start-1 row-start-1 min-h-0 min-w-0"
          inert={preview} aria-hidden={preview}>
          <MobileRecordStream preview={preview} selectedId={split ? markId : null}
            takePendingSelection={takePendingSelection} onOpenRecord={openRecord} />
        </div>
      ) : null}
      {markId !== null ? (
        <MobileRecordDetailScreen
          key={markId}
          markId={markId}
          isActive={isActive}
          split={split}
          fromSearch={fromSearch}
          listRef={listRef}
          selectOnReturn={selectOnReturn}
          beforeBackRef={beforeBackRef}
        />
      ) : split ? <MobileEmptyPane kind="record" /> : null}
    </div>
  )
}

function MobileRecordDetailScreen({ markId, isActive, split, fromSearch, listRef, beforeBackRef, selectOnReturn }: {
  markId: number
  isActive: boolean
  split: boolean
  fromSearch: boolean
  listRef: RefObject<HTMLDivElement | null>
  selectOnReturn: (id: number) => void
  beforeBackRef: RefObject<BackGuard | null>
}) {
  const t = useTranslations()
  const router = useRouter()
  const fetchTags = useTagStore(state => state.fetchTags)
  const [mark, setMark] = useState<Mark | null | undefined>(undefined)
  const [readFailed, setReadFailed] = useState(false)
  const activeRef = useRef(isActive)
  const swipeBackRef = useRef<SwipeBackHandle>(null)
  const selecting = useRef(false)

  useLayoutEffect(() => {
    activeRef.current = isActive
    if (!isActive) {
      selecting.current = false
      swipeBackRef.current?.reset()
    }
    return () => { activeRef.current = false }
  }, [isActive])

  useEffect(() => {
    if (!isActive) return
    useMarkStore.getState().setActiveMarkId(markId)
    useChatStore.getState().setMobileActiveContexts({ markId })
  }, [isActive, markId])

  const searchIdentity = resultIdentity('record', markId)
  const searchPreview = useSearchBackPreview(searchIdentity)
  const navigateBack = useCallback(() => {
    if (!activeRef.current) return
    const records = useMarkStore.getState()
    if (records.activeMarkId === markId) records.clearActiveMark()
    const chat = useChatStore.getState()
    if (chat.mobileActiveContexts.markId === markId) chat.setMobileActiveContexts({ markId: null })
    if (restoreMobileSearch(searchIdentity, router)) return
    if (selecting.current) selectOnReturn(markId)
    router.replace('/mobile/record', { scroll: false })
  }, [markId, router, searchIdentity, selectOnReturn])

  useEffect(() => {
    if (!isActive || mark !== undefined || readFailed) return
    let cancelled = false
    void fetchTags().catch(error => console.error('Failed to load record tags:', error))
    void readRecordAfterPendingWrites(markId).then(saved => {
      if (cancelled) return
      setMark(saved ?? null)
    }).catch(error => {
      if (cancelled) return
      console.error('Unable to load record', error)
      setReadFailed(true)
    })
    return () => { cancelled = true }
  }, [fetchTags, isActive, mark, markId, readFailed])

  const onBack = () => swipeBackRef.current?.back()
  useTabReselect('record', isActive, onBack)

  return (
    <SwipeBack
      ref={swipeBackRef}
      backIdentity={String(markId)}
      beforeBack={async () => {
        let allowed = false
        try {
          allowed = await (beforeBackRef.current?.() ?? true)
          return allowed
        } finally {
          if (!allowed) selecting.current = false
        }
      }}
      onBack={navigateBack}
      enabled={isActive}
      inPlace={split || fromSearch}
      className={split ? 'col-start-2' : 'col-start-1 row-start-1 z-10 bg-transparent'}
      backdrop={split ? null : searchPreview}
      backdropRef={listRef}
    >
      <div id="mobile-record-detail" className="mobile-detail-surface flex h-full min-h-0 w-full flex-col bg-background">
        {mark ? (
          <MobileRecordDetailEditor
            mark={mark}
            isActive={isActive}
            onMarkChange={setMark}
            onBack={onBack}
            onSelect={fromSearch ? undefined : () => {
              selecting.current = true
              onBack()
            }}
            navigateBack={navigateBack}
            beforeBackRef={beforeBackRef}
          />
        ) : (
          <>
            <header className="mobile-page-header flex w-full shrink-0 items-center gap-2 border-b bg-background px-2 text-sm">
              <MobileBackButton label={t('common.back')} className="size-11" onClick={onBack} />
              <span className="min-w-0 truncate font-medium">{t('record.mark.list.title')}</span>
            </header>
            {readFailed ? <MobileState kind="error" title={t('mobileFeedback.record')} onAction={() => setReadFailed(false)} />
              : mark === undefined ? <MobileLoading layout="document" />
              : <MobileState kind="records" title={t('record.mark.detail.notFound')} action={t('common.back')} onAction={onBack} />}
          </>
        )}
      </div>
    </SwipeBack>
  )
}

function MobileRecordDetailEditor({
  mark,
  isActive,
  onMarkChange,
  onBack,
  onSelect,
  navigateBack,
  beforeBackRef,
}: {
  mark: Mark
  isActive: boolean
  onMarkChange: (mark: Mark | null) => void
  onBack: () => void
  onSelect?: () => void
  navigateBack: () => void
  beforeBackRef: RefObject<BackGuard | null>
}) {
  const t = useTranslations()
  const tags = useTagStore(state => state.tags)
  const { draft, save, status, retry, getStatus, replaceBodyIfUnchanged } = useRecordDetailSave(mark, onMarkChange)
  const [toolsTarget, setToolsTarget] = useState<HTMLDivElement | null>(null)
  const [imageToolbarTarget, setImageToolbarTarget] = useState<HTMLDivElement | null>(null)
  const [imageSaveTarget, setImageSaveTarget] = useState<HTMLDivElement | null>(null)
  const [pendingAction, setPendingAction] = useState<RecordAction | null>(null)
  const pendingActionRef = useRef<RecordAction | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const [confirmation, setConfirmation] = useState<'delete' | 'discard' | null>(null)
  const trashRecords = useTrashRecords()
  const [extraction, setExtraction] = useState<Mark | null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const editingBody = useMobileEditorInput(mainRef, isActive)
  const [markdownDirty, setMarkdownDirty] = useState(false)
  const [imageView, setImageView] = useState<RecordImageView | null>(null)
  const markdownDirtyRef = useRef(false)
  const markdownFlushRef: MarkdownFlushRef = useRef(null)
  const [editorRevision, setEditorRevision] = useState(0)
  const activeRef = useRef(isActive)
  const wasInactive = useRef(false)
  const discarding = useRef(false)
  const committedMark = useRef(mark)
  useLayoutEffect(() => {
    committedMark.current = mark
  })
  const isReadOnly = draft.deleted === 1
  const body = getRecordBodyMarkdown(draft)
  const hasBody = Boolean(body.trim())
  const imageRecord = isImageRecord(draft)
  const editableImage = canEditRecordImage(draft)
  const showImageWorkspace = editableImage && imageView !== 'body'
  const canRecognize = !isReadOnly && !!draft.url && (imageRecord
    || (draft.type === 'file' && !isHttpUrl(draft.url))
    || (draft.type === 'recording' && /^recordings\/[^/\\]+$/.test(draft.url)))

  const beginAction = useCallback((action: RecordAction) => {
    if (pendingActionRef.current || !activeRef.current) return false
    pendingActionRef.current = action
    setPendingAction(action)
    return true
  }, [])

  const endAction = useCallback(() => {
    pendingActionRef.current = null
    setPendingAction(null)
  }, [])

  function showError(error: unknown) {
    toast({ title: t('common.error'), description: String(error), variant: 'destructive' })
  }

  const flushPending = useCallback(async () => {
    if (markdownFlushRef.current?.() === false || markdownDirtyRef.current) return false
    return await retry()
  }, [retry])

  function changeImageView(value: RecordImageView) {
    if (value === 'image' && imageView === 'body' && markdownFlushRef.current?.() === false) return
    setImageView(value)
  }

  useLayoutEffect(() => {
    const beforeBack = async () => {
      if (confirmation || !beginAction('leaving')) return false
      let leaving = false
      try {
        const focused = document.activeElement
        if (focused instanceof HTMLElement && focused.closest('#mobile-record-detail')) focused.blur()
        leaving = await flushPending() && activeRef.current
        if (leaving) return true
        if (getStatus() === 'failed' && activeRef.current) setConfirmation('discard')
        return false
      } finally {
        if (!leaving) endAction()
      }
    }
    beforeBackRef.current = beforeBack
    return () => {
      if (beforeBackRef.current === beforeBack) beforeBackRef.current = null
    }
  }, [beforeBackRef, beginAction, confirmation, endAction, flushPending, getStatus])

  if (useInputsChanged([isActive]) && !isActive) {
    setConfirmation(null)
    setExtraction(null)
    if (pendingAction === 'leaving') setPendingAction(null)
  }

  useLayoutEffect(() => {
    activeRef.current = isActive
    if (!isActive) {
      wasInactive.current = true
      if (pendingActionRef.current === 'leaving') pendingActionRef.current = null
      if (!discarding.current) void flushPending()
    }
    return () => { activeRef.current = false }
  }, [endAction, flushPending, isActive])

  const refreshRecord = useCallback(async () => {
    if (!activeRef.current || pendingActionRef.current || markdownDirtyRef.current || getStatus() !== 'idle') return
    const before = committedMark.current
    try {
      const saved = await readRecordAfterPendingWrites(before.id)
      if (!activeRef.current || pendingActionRef.current || markdownDirtyRef.current
        || getStatus() !== 'idle' || committedMark.current !== before) return
      if (saved && (saved.deleted !== before.deleted || getRecordBodyMarkdown(saved) !== getRecordBodyMarkdown(before))) {
        setEditorRevision(revision => revision + 1)
      }
      onMarkChange(saved ?? null)
    } catch (error) {
      console.error('Failed to refresh the record:', error)
    }
  }, [getStatus, onMarkChange])

  useEffect(() => {
    if (!isActive) return
    if (wasInactive.current) {
      wasInactive.current = false
      void refreshRecord()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') void flushPending()
      else void refreshRecord()
    }
    const onRecordsChanged = () => { void refreshRecord() }
    const onTranscript = (id: number) => {
      if (id === committedMark.current.id) void refreshRecord()
    }
    emitter.on('record-transcribed', onTranscript)
    document.addEventListener('visibilitychange', onVisibilityChange)
    emitter.on('plugin-records-changed', onRecordsChanged)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      emitter.off('record-transcribed', onTranscript)
      emitter.off('plugin-records-changed', onRecordsChanged)
    }
  }, [flushPending, isActive, refreshRecord])

  const onMarkdownChange: MarkdownChangeHandler = (value) => {
    markdownDirtyRef.current = false
    setMarkdownDirty(false)
    if (!isReadOnly) void save(latest => replaceRecordBodyMarkdown(latest, value), { debounce: true })
  }

  function updateDescription(saved: Mark) {
    onMarkChange({ ...committedMark.current, desc: saved.desc })
  }

  function updateImage(saved: Mark) {
    onMarkChange({ ...committedMark.current, url: saved.url })
  }

  function updateTags(saved: Mark) {
    onMarkChange({
      ...committedMark.current,
      tagId: saved.tagId,
      tagIds: saved.tagIds,
      tagUpdatedAt: saved.tagUpdatedAt,
    })
  }

  async function changeTrash(action: 'delete' | 'restore') {
    if (!beginAction(action)) return
    try {
      if (!await flushPending()) return
      if (action === 'restore') await restoreMark(mark.id)
      else if (isReadOnly) await delMarkForever(mark.id)
      else if (!await trashRecords([mark.id])) return

      const records = useMarkStore.getState()
      const tagStore = useTagStore.getState()
      void Promise.all([
        records.trashState ? records.fetchTrashMarkPreviews() : records.fetchMarkPreviews(true),
        tagStore.fetchTags(),
      ]).then(tagStore.getCurrentTag).catch(showError)
      navigateBack()
    } catch (error) {
      showError(error)
    } finally {
      endAction()
    }
  }

  async function copySource() {
    if (!draft.url) return
    try {
      await navigator.clipboard.writeText(draft.url)
      toast({ title: t('record.mark.toolbar.copied'), mobile: true })
    } catch (error) {
      showError(error)
    }
  }

  async function openSource() {
    const url = draft.url?.trim()
    if (!url) return
    try {
      if (isHttpUrl(url)) {
        await openUrl(url)
        return
      }
      const filePlatform = draft.type === 'file' ? platform() : undefined
      if (filePlatform === 'android' || filePlatform === 'ios') {
        previewMedia([{ path: url, name: url.startsWith('content://') ? draft.desc || undefined : undefined }])
      } else {
        const action = getMarkOpenAction(draft, await appDataDir(), 'file')
        if (action?.path) await openPath(action.path)
      }
    } catch (error) {
      showError(error)
    }
  }

  async function finishEditing() {
    const field = document.activeElement
    if (field instanceof HTMLElement && mainRef.current?.contains(field)) field.blur()
    if (await flushPending()) mobileHaptic('selection')
  }

  async function applyExtraction(text: string) {
    if (!extraction || !beginAction('recognition')) return
    try {
      if (!await flushPending()) return
      const original = getRecordBodyMarkdown(extraction)
      if (await replaceBodyIfUnchanged(original, text, () => activeRef.current, extraction.url)) {
        setEditorRevision(revision => revision + 1)
        if (editableImage) setImageView('body')
        setExtraction(null)
        mobileHaptic('success')
      } else {
        toast({ title: t('record.mark.detail.recognitionChanged'), variant: 'destructive' })
      }
    } catch (error) {
      showError(error)
    } finally {
      endAction()
    }
  }

  const busy = pendingAction !== null
  const audioPath = draft.type === 'recording' ? (draft.url?.trim() ?? '') : ''
  const bodyPlaceholder = isReadOnly ? t('record.mark.detail.emptyContent')
    : draft.type === 'todo' ? t('record.mark.detail.todoNotesPlaceholder')
    : imageRecord ? t('record.capture.screenshotOcrContent')
    : t('record.mark.content')
  const hasUrl = Boolean(draft.url?.trim())
  const imageCaption = imageRecord && hasUrl ? getRecordImageCaption(draft, {
    pending: t('record.capture.screenshotRecognitionPending'),
    failed: t('record.capture.screenshotRecognitionFailed'),
    noText: t('record.capture.screenshotNoText'),
    savedOnly: t('record.capture.screenshotSavedOnly'),
  }) : ''
  const hasContentHeader = (draft.type === 'link' && (!isReadOnly || hasUrl))
    || (hasUrl && imageRecord && !editableImage)
  const contentHeader = draft.type === 'todo' ? (
    <TodoRecordDetails mark={draft} save={save} disabled={busy} />
  ) : hasContentHeader ? (
    <MobileRecordContent
      mark={draft}
      imageCaption={imageCaption}
      isActive={isActive}
      busy={busy}
      save={save}
    />
  ) : undefined

  return (
    <>
      {isActive ? (
        <MobileRecordDetailHeader
          moreButtonRef={moreButtonRef}
          mark={draft}
          tags={tags}
          saving={markdownDirty || status === 'pending' || status === 'saving' || pendingAction === 'leaving'}
          saveFailed={status === 'failed'}
          busy={busy}
          onFinishEditing={editingBody ? () => void finishEditing() : undefined}
          onBack={onBack}
          onSelect={onSelect}
          onRetrySave={() => void flushPending()}
          onDelete={() => setConfirmation('delete')}
          onRestore={() => void changeTrash('restore')}
          onCopySource={() => void copySource()}
          onOpenSource={() => void openSource()}
          onRecognize={canRecognize ? () => setExtraction(draft) : undefined}
          recognizeAgain={hasBody}
          showImageToolbar={showImageWorkspace}
          imageView={imageView ?? 'image'}
          onImageViewChange={editableImage ? changeImageView : undefined}
          onDescriptionSaved={updateDescription}
          onTagsSaved={updateTags}
          toolsRef={setToolsTarget}
          imageToolsRef={setImageToolbarTarget}
          imageSaveRef={setImageSaveTarget}
        />
      ) : null}
      <main ref={mainRef} className="flex min-h-0 min-w-0 flex-1 flex-col" data-record-audio-player={audioPath ? '' : undefined}>
        {editableImage ? (
          <div className={cn('min-h-0 min-w-0 flex-1', !showImageWorkspace && 'hidden')}>
            <RecordImageWorkspace
              mark={draft}
              caption={imageCaption}
              isActive={isActive && showImageWorkspace}
              toolbarTarget={showImageWorkspace ? imageToolbarTarget : null}
              saveTarget={showImageWorkspace ? imageSaveTarget : null}
              onSaved={updateImage}
            />
          </div>
        ) : null}
        {!editableImage || imageView !== null ? (
          <div
            className={cn('min-h-0 min-w-0 flex-1 px-2.5 [&_.tiptap-editor-content-header:empty]:hidden', showImageWorkspace && 'hidden')}
            data-allow-text-selection
          >
            <RecordMarkdownEditor
              key={editorRevision}
              initialContent={body}
              activeFilePath={getRecordTabPath(draft.id)}
              contentHeader={contentHeader}
              placeholder={bodyPlaceholder}
              onChange={onMarkdownChange}
              onContentDirty={() => {
                markdownDirtyRef.current = true
                setMarkdownDirty(true)
              }}
              markdownFlushRef={markdownFlushRef}
              editable={!isReadOnly && !busy}
              readOnly={isReadOnly || busy}
              showFooterBar={false}
              mobileMode
              enableLargeDocumentMode
              applyLayoutPreferences
              isActive={isActive && !showImageWorkspace}
              exposeToPluginHost={false}
              recordExportName={getRecordTabName(draft, t(`record.mark.type.${draft.type}`))}
              recordToolsTarget={showImageWorkspace ? null : toolsTarget}
            />
          </div>
        ) : null}
      </main>
      {audioPath ? (
        <footer
          data-swipe-back-ignore
          className="shrink-0 border-t bg-background px-3 pb-[var(--mobile-safe-bottom)]"
        >
          <AudioPlayer
            audioPath={audioPath}
            variant="detail"
            className="min-h-11 [.mobile-keyboard-compact_&]:py-0"
          />
        </footer>
      ) : null}
      {isActive && extraction && (
        <MobileRecordExtraction
          mark={extraction}
          saving={pendingAction === 'recognition'}
          onApply={applyExtraction}
          onClose={() => setExtraction(null)}
        />
      )}
      <AlertDialog open={confirmation !== null} onOpenChange={open => { if (!open) setConfirmation(null) }}>
        <AlertDialogContent onCloseAutoFocus={event => {
          if (!activeRef.current || !moreButtonRef.current || discarding.current) return
          event.preventDefault()
          moreButtonRef.current.focus({ preventScroll: true })
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(confirmation === 'discard' ? 'record.mark.detail.discardTitle'
                : isReadOnly ? 'record.mark.toolbar.deleteForever' : 'record.mark.toolbar.delete')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(confirmation === 'discard' ? 'record.mark.detail.discardDescription'
                : isReadOnly ? 'record.trash.syncWarning' : 'record.mark.toolbar.deleteConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive" className="min-h-11"
              onClick={() => {
                if (confirmation === 'discard') {
                  discarding.current = true
                  navigateBack()
                } else void changeTrash('delete')
              }}
            >
              {t(confirmation === 'discard' ? 'record.mark.detail.discard'
                : isReadOnly ? 'record.mark.toolbar.deleteForever' : 'record.mark.toolbar.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
