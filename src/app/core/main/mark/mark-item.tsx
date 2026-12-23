'use client'
import { useTrashRecords } from './use-trash-records'
import React from "react"
import { delMarkForever, Mark, restoreMark, updateMark } from "@/db/marks";
import { useTranslations } from 'next-intl';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent
} from "@/components/ui/enhanced-context-menu"
import dayjs from "dayjs";
import relativeTime from 'dayjs/plugin/relativeTime'
import { useCallback, useMemo, useRef, useState } from "react";
import useMarkStore from "@/stores/mark";
import useTagStore from "@/stores/tag";
import { fetchAiDesc } from "@/lib/ai/description";
import { appDataDir } from "@tauri-apps/api/path";
import { AlertCircle, ImageUp, LoaderCircle, Pencil, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { confirm } from "@tauri-apps/plugin-dialog";
import { AudioPlayer } from "@/components/audio-player";
import { ImageViewer } from "@/components/image-viewer";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MarkMobileActions } from "./mark-mobile-actions";
import { markToMarkdown } from "@/lib/mark-to-markdown";
import { selectedSttId } from "@/lib/speech/preferences"
import useSettingStore from "@/stores/setting";
import { TodoItemContent } from "./todo-item-content";
import { useIsMobileApp } from "@/hooks/use-mobile";
import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { useRouter } from "next/navigation";
import { NO_TRANSCRIPTION_MESSAGE, transcribeRecording, transcriptionErrorKey } from "@/lib/audio";
import { cn, isHttpUrl } from "@/lib/utils";
import { getMarkTypeListBadgeClasses } from "./mark-type-meta";
import { useReadAloud } from '@/components/read-aloud-button'
import { canEditRecordDescription, getMarkListItemContent, parseTodoMarkContent } from "./mark-list-item-content";
import { canOpenMarkSource, getMarkOpenAction } from "./mark-open-path";
import { useSidebarStore } from "@/stores/sidebar";
import useArticleStore from "@/stores/article";
import { createRecordTab } from "./mark-record-tab";
import { RecordDescriptionDialog } from "./record-description-dialog";
import { getRecordImageSrc } from "./record-image-asset";
import { getImageRecordDisplayText, getImageRecordStatus, type ImageRecordStatusLabels, isImageRecord } from "./image-record-status";
import { useSettingsDialogStore } from "@/stores/settings-dialog";
import { CANVAS_MARK_DRAG_TYPE } from "@/lib/canvas/drag-data";
import {
  getDocumentParseMessageKey,
  normalizeDocumentParseError,
  parseLocalDocument,
} from "@/lib/document-parser";

dayjs.extend(relativeTime)

// Memoize line height mapping function
const getLineHeight = (textSize: string): string => {
  const heightMap: Record<string, string> = {
    'xs': 'leading-3',
    'sm': 'leading-4',
    'md': 'leading-5',
    'lg': 'leading-6',
    'xl': 'leading-7'
  }
  return heightMap[textSize] || 'leading-4'
}

const compactRecordText = (value?: string): string => {
  return value?.replace(/\s+/g, ' ').trim() || ''
}

const MarkDetailTrigger = React.memo(({
  mark,
  content,
  className,
  clampLines,
  interactive = true,
}: {
  mark: Mark
  content: string
  className?: string
  clampLines?: number
  interactive?: boolean
}) => {
  const t = useTranslations('record.mark.type')
  const {
    activeMarkId,
    isMultiSelectMode,
    setActiveMarkId,
  } = useMarkStore()
  const openTabs = useArticleStore((state) => state.openTabs)
  const addTab = useArticleStore((state) => state.addTab)
  const setActiveTabId = useArticleStore((state) => state.setActiveTabId)
  const setActiveFilePath = useArticleStore((state) => state.setActiveFilePath)
  const { centerPanelVisible, showCenterPanel } = useSidebarStore()
  const { recordTextSize } = useSettingStore()
  const lineHeight = useMemo(() => getLineHeight(recordTextSize), [recordTextSize])

  const fallbackClassName = `mt-2 max-w-full line-clamp-2 ${lineHeight} text-${recordTextSize} break-words [overflow-wrap:anywhere]`

  const openDetail = useCallback(async () => {
    if (isMultiSelectMode) {
      return
    }

    setActiveMarkId(mark.id)
    const recordTab = createRecordTab(mark, t(mark.type))
    const existingTab = openTabs.find(tab => tab.path === recordTab.path)
    if (existingTab) {
      await setActiveTabId(existingTab.id)
    } else {
      await addTab(recordTab)
    }
    await setActiveFilePath('')
    if (!centerPanelVisible) {
      await showCenterPanel()
    }
  }, [addTab, centerPanelVisible, isMultiSelectMode, mark, openTabs, setActiveFilePath, setActiveMarkId, setActiveTabId, showCenterPanel, t])

  const contentClassName = className || fallbackClassName
  const triggerClassName = "w-full min-w-0 max-w-full overflow-hidden text-left transition-colors hover:underline"
  const label = content || t(mark.type)
  const clampStyle: React.CSSProperties | undefined = clampLines
    ? {
      display: '-webkit-box',
      WebkitBoxOrient: 'vertical',
      WebkitLineClamp: clampLines,
      overflow: 'hidden',
    }
    : undefined

  if (clampLines) {
    return (
      <div
        className={cn(
          "group relative w-full min-w-0 max-w-full overflow-hidden text-left",
          activeMarkId === mark.id && "text-primary"
        )}
      >
        <span
          className={cn(
            "w-full min-w-0 max-w-full overflow-hidden transition-colors",
            interactive && "group-hover:underline",
            contentClassName
          )}
          style={clampStyle}
        >
          {label}
        </span>
        {interactive ? (
          <Button
            type="button"
            variant="ghost"
            data-mark-detail-trigger="true"
            aria-label={label}
            aria-pressed={activeMarkId === mark.id}
            onClick={openDetail}
            className="absolute inset-0 h-auto w-full rounded-none bg-transparent p-0 hover:bg-transparent"
          />
        ) : null}
      </div>
    )
  }

  if (!interactive) {
    return (
      <span
        className={cn("w-full min-w-0 max-w-full overflow-hidden", contentClassName)}
      >
        {label}
      </span>
    )
  }

  return (
    <Button
      type="button"
      variant="link"
      data-mark-detail-trigger="true"
      aria-pressed={activeMarkId === mark.id}
      onClick={openDetail}
      className={cn(
        'h-auto justify-start p-0 font-normal',
        triggerClassName,
        activeMarkId === mark.id && "text-primary"
      )}
    >
      <span
        className={cn("w-full min-w-0 max-w-full overflow-hidden", contentClassName)}
      >
        {label}
      </span>
    </Button>
  )
})
MarkDetailTrigger.displayName = 'MarkDetailTrigger'

export type MarkItemVariant = 'list' | 'compact' | 'cards'

function ImageRecordStatusBadge({
  status,
  label,
  compact = false,
}: {
  status: string | null
  label: string
  compact?: boolean
}) {
  if (!status || !label) {
    return null
  }

  const icon = status === 'pending'
    ? <LoaderCircle className="size-3 animate-spin" />
    : status === 'failed'
      ? <AlertCircle className="size-3" />
      : null

  return (
    <Badge
      variant={status === 'failed' ? 'destructive' : status === 'pending' ? 'outline' : 'secondary'}
      className={cn(compact && "h-4 px-1.5 text-[10px]")}
    >
      {icon}
      <span className="max-w-28 truncate">{label}</span>
    </Badge>
  )
}

export const MarkWrapper = React.memo(({mark, variant = 'list', interactive = true}: {mark: Mark, variant?: MarkItemVariant, interactive?: boolean}) => {
  const t = useTranslations('record.mark.type');
  const captureT = useTranslations('record.capture');
  const recordingT = useTranslations('recording');
  const { isMultiSelectMode, selectedMarkIds, toggleMarkSelection } = useMarkStore();
  const recordTextSize = useSettingStore(state => state.recordTextSize);
  const sttModel = useSettingStore(selectedSttId);
  const { fetchMarks } = useMarkStore();
  const router = useRouter();
  const isMobile = useIsMobileApp();
  const [isRetryingTranscription, setIsRetryingTranscription] = useState(false);
  const [isReparsingFile, setIsReparsingFile] = useState(false);
  const imageStatusLabels: ImageRecordStatusLabels = useMemo(() => ({
    pending: captureT('screenshotRecognitionPending'),
    failed: captureT('screenshotRecognitionFailed'),
    noText: captureT('screenshotNoText'),
    savedOnly: captureT('screenshotSavedOnly'),
  }), [captureT])
  const imageStatus = useMemo(() => getImageRecordStatus(mark, imageStatusLabels), [imageStatusLabels, mark])
  const imageStatusText = useMemo(() => getImageRecordDisplayText(mark, imageStatusLabels), [imageStatusLabels, mark])
  const imageSrc = getRecordImageSrc(mark)

  const lineHeight = useMemo(() => getLineHeight(recordTextSize), [recordTextSize])
  const shouldShowRecordingAction = mark.type === 'recording' && (
    mark.content === NO_TRANSCRIPTION_MESSAGE ||
    mark.content === recordingT('noContentDetected') ||
    mark.content === recordingT('transcriptionError') ||
    mark.content === recordingT('pendingTranscription')
  )
  const itemContent = useMemo(() => getMarkListItemContent(mark), [mark])
  const titleTextClassName = `text-${recordTextSize} font-semibold`
  const compactTitleTextClassName = `text-${recordTextSize} font-medium`
  const previewTextClassName = `${lineHeight} text-${recordTextSize} text-muted-foreground`
  const listTitleClassName = cn('block max-w-full truncate', titleTextClassName, interactive && 'hover:underline')
  const listPreviewClassName = cn('max-w-full break-words [overflow-wrap:anywhere]', previewTextClassName)
  const cardPreviewClampLines = 6

  const handleCheckboxChange = useCallback(() => {
    toggleMarkSelection(mark.id);
  }, [mark.id, toggleMarkSelection]);

  const handleRecordingAction = useCallback(async () => {
    if (!sttModel) {
      if (isMobile) {
        router.replace('/mobile/setting/pages/audio')
      } else {
        useSettingsDialogStore.getState().openSettings('audio')
      }
      return
    }

    if (!mark.url || isRetryingTranscription) {
      return
    }

    try {
      setIsRetryingTranscription(true)
      const fileData = await readFile(mark.url, { baseDir: BaseDirectory.AppData })
      const extension = mark.url.split('.').pop()?.toLowerCase()
      const mimeType = extension === 'wav' ? 'audio/wav' :
        extension === 'mp3' ? 'audio/mpeg' :
        extension === 'm4a' || extension === 'mp4' ? 'audio/mp4' :
        extension === 'ogg' ? 'audio/ogg' :
        extension === 'webm' ? 'audio/webm' :
        'audio/webm'
      const buffer = fileData.buffer.slice(fileData.byteOffset, fileData.byteOffset + fileData.byteLength) as ArrayBuffer
      const audioBlob = new Blob([buffer], { type: mimeType })
      const transcription = await transcribeRecording(audioBlob)

      if (!transcription.trim()) {
        toast({
          title: recordingT('error'),
          description: recordingT('transcriptionEmpty'),
          variant: 'destructive',
        })
        return
      }

      await updateMark({
        ...mark,
        desc: transcription.substring(0, 100),
        content: transcription,
      })
      await fetchMarks()

      toast({
        title: recordingT('success'),
        description: recordingT('retrySuccess'),
      })
    } catch (error) {
      console.error('重新识别录音失败:', error)
      toast({
        title: recordingT('error'),
        description: recordingT(transcriptionErrorKey(error)),
        variant: 'destructive',
      })
    } finally {
      setIsRetryingTranscription(false)
    }
  }, [fetchMarks, isMobile, isRetryingTranscription, mark, recordingT, router, sttModel])

  const handleFileReparse = useCallback(async () => {
    if (mark.type !== 'file' || !mark.url || isReparsingFile) return
    try {
      setIsReparsingFile(true)
      const parsed = await parseLocalDocument(mark.url, mark.desc || mark.url)
      await updateMark({ ...mark, content: parsed.markdown })
      await fetchMarks()
      toast({ title: captureT('fileReparseSuccess') })
    } catch (error) {
      const normalized = normalizeDocumentParseError(error)
      toast({
        title: captureT('fileUnsupportedSaved'),
        description: captureT(getDocumentParseMessageKey(normalized.code)),
        variant: 'destructive',
      })
    } finally {
      setIsReparsingFile(false)
    }
  }, [captureT, fetchMarks, isReparsingFile, mark])

  if (mark.type === 'todo') {
    const selectionMode = interactive && isMultiSelectMode
    return (
      <div className={cn(
        'flex w-full min-w-0 items-start gap-2',
        variant === 'list' && 'p-2',
        interactive && isMobile && 'pr-14',
      )}>
        {selectionMode ? (
          <div className="shrink-0 pt-1">
            <Checkbox
              checked={selectedMarkIds.has(mark.id)}
              onCheckedChange={handleCheckboxChange}
            />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <TodoItemContent
            mark={mark}
            variant={variant}
            titleClassName={variant === 'compact' ? compactTitleTextClassName : titleTextClassName}
            previewClassName={previewTextClassName}
            interactive={interactive}
            selectionMode={selectionMode}
          />
        </div>
      </div>
    )
  }

  const renderListTextBlock = (title: string, preview?: string, contentOnly = false) => {
    const displayTitle = compactRecordText(title) || imageStatusText || t(mark.type)
    const displayPreview = compactRecordText(preview)
    const shouldShowPreview = Boolean(displayPreview && displayPreview !== displayTitle)

    if (contentOnly) {
      return (
        <div className="mt-2 w-full min-w-0 max-w-full overflow-hidden">
          <MarkDetailTrigger
            mark={mark}
            content={displayTitle}
            className={listPreviewClassName}
            clampLines={3}
            interactive={interactive}
          />
        </div>
      )
    }

    return (
      <div className="mt-2 flex w-full min-w-0 max-w-full flex-col gap-1.5 overflow-hidden">
        <MarkDetailTrigger
          mark={mark}
          content={displayTitle}
          className={listTitleClassName}
          interactive={interactive}
        />
        {shouldShowPreview ? (
          <MarkDetailTrigger
            mark={mark}
            content={displayPreview}
            className={listPreviewClassName}
            clampLines={3}
            interactive={interactive}
          />
        ) : null}
      </div>
    )
  }

  if (variant === 'compact') {
    return (
      <div className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden">
        {interactive && isMultiSelectMode && (
          <div className="shrink-0 pr-1">
            <Checkbox
              checked={selectedMarkIds.has(mark.id)}
              onCheckedChange={handleCheckboxChange}
            />
          </div>
        )}
        <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
          {t(mark.type)}
        </span>
        {isImageRecord(mark) ? (
          <ImageRecordStatusBadge status={imageStatus} label={imageStatusText} compact />
        ) : null}
        <div className="w-full min-w-0 max-w-full flex-1 overflow-hidden">
          <MarkDetailTrigger
            mark={mark}
            content={itemContent.title || itemContent.preview || imageStatusText || t(mark.type)}
            className={cn('block max-w-full truncate', compactTitleTextClassName, interactive && 'hover:underline')}
            interactive={interactive}
          />
        </div>
        {mark.type === 'recording' && mark.url ? (
          <AudioPlayer audioPath={mark.url} variant="compact" />
        ) : null}
        <span className="shrink-0 text-xs text-muted-foreground">{dayjs(mark.createdAt).fromNow()}</span>
      </div>
    )
  }

  if (variant === 'cards') {
    const isImageCard = mark.type === 'image' || mark.type === 'scan'

    return (
      <div className="flex w-full min-w-0 max-w-full flex-col gap-2.5 overflow-hidden">
        <div className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground">
          {interactive && isMultiSelectMode && (
            <div className="shrink-0 pr-1">
              <Checkbox
                checked={selectedMarkIds.has(mark.id)}
                onCheckedChange={handleCheckboxChange}
              />
            </div>
          )}
          <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
            {t(mark.type)}
          </span>
          {interactive && !isMobile && mark.type === 'file' && mark.url ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-muted-foreground"
              onClick={handleFileReparse}
              disabled={isReparsingFile}
              title={isReparsingFile ? captureT('reparsingFile') : captureT('reparseFile')}
            >
              <RefreshCw className={isReparsingFile ? 'animate-spin' : undefined} />
            </Button>
          ) : null}
          <span className="ml-auto shrink-0 text-xs">{dayjs(mark.createdAt).fromNow()}</span>
        </div>
        {imageSrc ? (
          <div className="relative w-full min-w-0 max-w-full overflow-hidden rounded-md bg-muted">
            <ImageViewer
              url={imageSrc}
              imageClassName="h-auto max-h-56 w-full object-cover"
              interactive={interactive}
            />
            {imageStatus ? (
              <div className="absolute left-2 top-2">
                <ImageRecordStatusBadge status={imageStatus} label={imageStatusText} />
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="flex w-full min-w-0 max-w-full flex-col gap-1.5 overflow-hidden">
        {mark.type === 'text' ? (
          <MarkDetailTrigger
            mark={mark}
            content={itemContent.title || t(mark.type)}
            className={`max-w-full break-words text-${recordTextSize} ${lineHeight} text-muted-foreground [overflow-wrap:anywhere]`}
            clampLines={cardPreviewClampLines}
            interactive={interactive}
          />
        ) : (
            <MarkDetailTrigger
              mark={mark}
              content={itemContent.title || itemContent.preview || imageStatusText || t(mark.type)}
              className={`block max-w-full truncate text-${recordTextSize} font-semibold ${interactive ? 'hover:underline' : ''}`}
              interactive={interactive}
            />
        )}
          {!isImageCard && itemContent.preview && mark.type !== 'file' ? (
            <MarkDetailTrigger
              mark={mark}
              content={itemContent.preview}
              className={`max-w-full break-words text-${recordTextSize} ${lineHeight} text-muted-foreground [overflow-wrap:anywhere]`}
              clampLines={cardPreviewClampLines}
              interactive={interactive}
            />
          ) : null}
          {!isImageCard && mark.type === 'link' && mark.url ? interactive ? (
            <a
              href={mark.url}
              target="_blank"
              rel="noopener noreferrer"
              className="block max-w-full truncate text-xs text-primary hover:underline"
            >
              {mark.url}
            </a>
          ) : (
            <span className="block max-w-full truncate text-xs text-primary">
              {mark.url}
            </span>
          ) : null}
          {!isImageCard && mark.type === 'recording' && mark.url ? (
            <div className="w-full min-w-0 max-w-full overflow-hidden pt-1">
              <AudioPlayer audioPath={mark.url} />
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  const renderContent = () => {
    switch (mark.type) {
    case 'scan':
    return (
        <div className={`min-w-0 max-w-full flex-1 overflow-hidden text-${recordTextSize} ${lineHeight} pr-10 md:pr-2`}>
          <div className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground">
            <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
              {t(mark.type)}
            </span>
            <ImageRecordStatusBadge status={imageStatus} label={imageStatusText} compact />
            <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
          </div>
          {renderListTextBlock(itemContent.title || mark.desc || imageStatusText || t(mark.type), itemContent.preview, true)}
        </div>
    )
    case 'image':
    return (
        <div className={`min-w-0 max-w-full flex-1 overflow-hidden text-${recordTextSize} ${lineHeight} pr-10 md:pr-2`}>
          <div className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground">
            <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
              {t(mark.type)}
            </span>
            <ImageRecordStatusBadge status={imageStatus} label={imageStatusText} compact />
            {isHttpUrl(mark.url) ? <ImageUp className="size-3 text-muted-foreground" /> : null}
            <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
          </div>
          {renderListTextBlock(itemContent.title || mark.desc || imageStatusText || t(mark.type), itemContent.preview, true)}
        </div>
    )
    case 'link':
    return (
        <div className="min-w-0 max-w-full flex-1 overflow-hidden pr-10 md:pr-0">
          <div className={`flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground text-${recordTextSize} ${lineHeight}`}>
            <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
              {t(mark.type)}
            </span>
            <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
          </div>
          {renderListTextBlock(itemContent.title || mark.desc || t(mark.type), mark.content || itemContent.preview)}
          <div className="mt-1 min-w-0 max-w-full overflow-hidden">
            {interactive ? (
              <a
                href={mark.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`block max-w-full truncate text-${recordTextSize} text-primary hover:underline`}
              >
                {mark.url}
              </a>
            ) : (
              <span className={`block max-w-full truncate text-${recordTextSize} text-primary`}>
                {mark.url}
              </span>
            )}
          </div>
        </div>
    )
    case 'text':
      return (
          <div className="min-w-0 max-w-full flex-1 overflow-hidden pr-10 md:pr-0">
            <div className={`flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground text-${recordTextSize} ${lineHeight}`}>
              <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
                {t(mark.type)}
              </span>
              <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
            </div>
            {renderListTextBlock(itemContent.title || t(mark.type), undefined, true)}
          </div>
      )
    case 'recording':
      return (
          <div className="min-w-0 max-w-full flex-1 overflow-hidden pr-10 md:pr-0">
            <div className={`flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground text-${recordTextSize} ${lineHeight}`}>
              <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
                {t(mark.type)}
              </span>
              {interactive && shouldShowRecordingAction && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 text-muted-foreground"
                  onClick={handleRecordingAction}
                  disabled={isRetryingTranscription}
                  title={sttModel
                    ? (isRetryingTranscription ? recordingT('retrying') : recordingT('retryTranscription'))
                    : recordingT('configureModel')}
                >
                  {sttModel ? (
                    <RefreshCw className={isRetryingTranscription ? 'animate-spin' : undefined} />
                  ) : (
                    <Settings2 />
                  )}
                </Button>
              )}
              <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
            </div>
            {renderListTextBlock(itemContent.title || t(mark.type), itemContent.preview)}
            {mark.url && (
              <div className="mt-2 w-full min-w-0 max-w-full overflow-hidden">
                <AudioPlayer audioPath={mark.url} />
              </div>
            )}
          </div>
      )
    case 'file':
      return (
          <div className="min-w-0 max-w-full flex-1 overflow-hidden pr-10 md:pr-0">
            <div className={`flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden text-muted-foreground text-${recordTextSize} ${lineHeight}`}>
              <span className={cn(getMarkTypeListBadgeClasses(mark.type, 'xs'), 'shrink-0')}>
                {t(mark.type)}
              </span>
              {interactive && !isMobile && mark.url ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 text-muted-foreground"
                  onClick={handleFileReparse}
                  disabled={isReparsingFile}
                  title={isReparsingFile ? captureT('reparsingFile') : captureT('reparseFile')}
                >
                  <RefreshCw className={isReparsingFile ? 'animate-spin' : undefined} />
                </Button>
              ) : null}
              <span className={`ml-auto shrink-0 text-${recordTextSize}`}>{dayjs(mark.createdAt).fromNow()}</span>
            </div>
            {renderListTextBlock(itemContent.title || t(mark.type), itemContent.preview)}
          </div>
      )
    default:
      return null
    }
  }

  return (
    <div className="flex w-full min-w-0 max-w-full items-start overflow-hidden p-2">
      {interactive && isMultiSelectMode && (
        <div className="flex shrink-0 items-start pr-2 pt-1">
          <Checkbox
            checked={selectedMarkIds.has(mark.id)}
            onCheckedChange={handleCheckboxChange}
          />
        </div>
      )}
      <div className="w-full min-w-0 max-w-full flex-1 overflow-hidden">
        {renderContent()}
      </div>
      {imageSrc ? (
        <div className="ml-2 flex shrink-0 items-center justify-center overflow-hidden bg-zinc-900">
          <ImageViewer url={imageSrc} interactive={interactive} />
        </div>
      ) : null}
    </div>
  )
})
MarkWrapper.displayName = 'MarkWrapper'

export const MarkItem = React.memo(({
  mark,
  variant = 'list',
  interactive = true,
  grouped = false,
}: {
  mark: Mark
  variant?: MarkItemVariant
  interactive?: boolean
  grouped?: boolean
}) => {
  const trashRecords = useTrashRecords()
  const t = useTranslations();
  const isMobile = useIsMobileApp()
  const {
    marks,
    fetchMarks,
    trashState,
    fetchAllTrashMarks,
    isMultiSelectMode,
    selectedMarkIds,
    clearSelection,
    highlightedMarkId,
    activeMarkId,
    clearActiveMark,
  } = useMarkStore()
  const { tags, currentTagId, fetchTags, getCurrentTag } = useTagStore()
  const card = useRef<HTMLDivElement>(null)
  const openDescriptionOnMenuClose = useRef(false)
  const [editingDescription, setEditingDescription] = useState(false)
  const readable = !trashState && !isMultiSelectMode && mark.content !== NO_TRANSCRIPTION_MESSAGE
    && Boolean(mark.content?.trim() || mark.desc?.trim())
  const reading = useReadAloud(`record:${mark.id}`, () => {
    if (mark.type !== 'todo') return mark.content?.trim() || mark.desc || ''
    const { title, description } = parseTodoMarkContent(mark)
    return [title, description].filter(Boolean).join('\n')
  })
  const canEditDescription = !isMobile && interactive && !trashState && canEditRecordDescription(mark)

  const shouldClearActiveMark = useCallback(() => {
    if (!activeMarkId) {
      return false
    }

    return activeMarkId === mark.id || (isMultiSelectMode && selectedMarkIds.has(activeMarkId))
  }, [activeMarkId, isMultiSelectMode, mark.id, selectedMarkIds])
  const dragStartedRef = useRef(false)

  const openRecordDetail = useCallback(async () => {
    const markStore = useMarkStore.getState()
    const articleStore = useArticleStore.getState()
    markStore.setActiveMarkId(mark.id)
    const recordTab = createRecordTab(mark, t(`record.mark.type.${mark.type}`))
    const existingTab = articleStore.openTabs.find(tab => tab.path === recordTab.path)
    if (existingTab) {
      await articleStore.setActiveTabId(existingTab.id)
    } else {
      await articleStore.addTab(recordTab)
    }
    await articleStore.setActiveFilePath('')
    if (!useSidebarStore.getState().centerPanelVisible) {
      await useSidebarStore.getState().showCenterPanel()
    }
  }, [mark, t])

  const handleMarkCardClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (dragStartedRef.current || !interactive || isMultiSelectMode || isMobile) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button, a, input, textarea, select, [role="button"], [data-mark-detail-trigger], [data-mark-no-open]')) return
    void openRecordDetail()
  }, [interactive, isMobile, isMultiSelectMode, openRecordDetail])

  const handleDragStart = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!interactive || isMultiSelectMode) {
      e.preventDefault()
      return
    }
    dragStartedRef.current = true

    const markdownContent = markToMarkdown(mark);
    e.dataTransfer.setData('text/plain', markdownContent);
    e.dataTransfer.setData('application/json', JSON.stringify(mark));
    e.dataTransfer.setData(CANVAS_MARK_DRAG_TYPE, JSON.stringify(mark));
    e.dataTransfer.effectAllowed = 'copy';

    // 添加拖拽时的视觉反馈
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '0.5'
    }
  }, [interactive, isMultiSelectMode, mark]);

  const handleDragEnd = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '1'
    }
    window.setTimeout(() => { dragStartedRef.current = false })
  }, []);

  const handleDelMark = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    const targets = isMultiSelectMode && selectedMarkIds.size > 0 ? Array.from(selectedMarkIds) : [mark.id]
    const list = isMobile ? null : card.current?.closest<HTMLElement>('[data-record-list]')
    const rows = list ? Array.from(list.querySelectorAll<HTMLElement>('[data-mark-id]')) : []
    const position = rows.findIndex(row => row === card.current)
    const removed = new Set(targets)
    const next = rows.slice(position + 1).concat(rows.slice(0, position).reverse())
      .find(row => !removed.has(Number(row.dataset.markId)))
    if (!await trashRecords(targets)) return
    if (isMultiSelectMode) clearSelection()
    await fetchMarks()
    if (list) requestAnimationFrame(() => {
      if (document.activeElement !== document.body || !list.isConnected) return
      const target = next?.isConnected ? next : list
      target.focus({ preventScroll: true })
    })
    await fetchTags()
    getCurrentTag()
    if (shouldClearActiveMark()) {
      clearActiveMark()
    }
  }, [trashRecords, isMobile, isMultiSelectMode, selectedMarkIds, clearSelection, fetchMarks, fetchTags, getCurrentTag, mark.id, shouldClearActiveMark, clearActiveMark])

  const handleDelForever = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    const accepted = await confirm(`${t('record.mark.toolbar.deleteForever')}?\n${t('record.trash.syncWarning')}`, {
      title: t('record.trash.title'),
      kind: 'warning',
    })
    if (!accepted) return

    if (isMultiSelectMode && selectedMarkIds.size > 0) {
      // 多选永久删除
      const selectedMarks = Array.from(selectedMarkIds)
      for (const markId of selectedMarks) {
        await delMarkForever(markId)
      }
      clearSelection()
    } else {
      // 单个永久删除
      await delMarkForever(mark.id)
    }
    await fetchAllTrashMarks()
    if (shouldClearActiveMark()) {
      clearActiveMark()
    }
  }, [isMultiSelectMode, selectedMarkIds, clearSelection, fetchAllTrashMarks, mark.id, shouldClearActiveMark, clearActiveMark, t])

  const handleRestore = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    await restoreMark(mark.id)
    if (trashState) {
      await fetchAllTrashMarks()
    } else {
      await fetchMarks()
    }
    if (activeMarkId === mark.id) {
      clearActiveMark()
    }
  }, [mark.id, trashState, fetchAllTrashMarks, fetchMarks, activeMarkId, clearActiveMark])

  const handleTransfer = useCallback(async (tagId: number, e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (isMultiSelectMode && selectedMarkIds.size > 0) {
      // 多选转移 - 只处理选中的记录
      const selectedMarks = Array.from(selectedMarkIds)
      for (const markId of selectedMarks) {
        // 获取完整的mark对象并更新tagId
        const existingMark = marks.find((m: Mark) => m.id === markId)
        if (existingMark) {
          await updateMark({ ...existingMark, tagId })
        }
      }
      clearSelection()
    } else {
      // 单个转移
      await updateMark({ ...mark, tagId })
    }
    await fetchTags()
    getCurrentTag()
    fetchMarks()
    if (shouldClearActiveMark()) {
      clearActiveMark()
    }
  }, [isMultiSelectMode, selectedMarkIds, clearSelection, marks, mark, fetchTags, getCurrentTag, fetchMarks, shouldClearActiveMark, clearActiveMark])

  const regenerateDesc = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    const desc = await fetchAiDesc(mark.content || '') || ''
    await updateMark({ ...mark, desc })
    fetchMarks()
  }, [mark, fetchMarks])

  const handelShowInFolder = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    try {
      const appDir = await appDataDir()
      const action = getMarkOpenAction(mark, appDir, 'folder')

      if (!action?.path) {
        return
      }

      if (action.mode === 'reveal') {
        await revealItemInDir(action.path)
        return
      }

      await openPath(action.path)
    } catch (error) {
      console.error('Failed to open source folder:', error)
    }
  }, [mark])

  const handelShowInFile = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    try {
      const appDir = await appDataDir()
      const action = getMarkOpenAction(mark, appDir, 'file')

      if (!action?.path) {
        return
      }

      await openPath(action.path)
    } catch (error) {
      console.error('Failed to open source file:', error)
    }
  }, [mark])

  const handleCopyLink = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    await navigator.clipboard.writeText(mark.url)
    toast({
      title: t('record.mark.toolbar.copied')
    })
  }, [mark.url, t])

  // Memoize filtered tags to prevent unnecessary re-renders
  const filteredTags = useMemo(() =>
    tags.filter(tag => tag.id !== currentTagId),
    [tags, currentTagId]
  )

  const markCard = (
    <div
      ref={card}
      tabIndex={interactive ? -1 : undefined}
      data-mark-item="true"
      data-mark-id={mark.id}
      className={cn(
        "relative transition-colors",
        variant === 'cards'
          ? cn(
              'w-full min-w-0 max-w-full overflow-hidden rounded-md p-2.5',
              grouped ? 'bg-muted/35' : 'border border-border/70 bg-background'
            )
          : variant === 'compact'
            ? cn(
                'w-full min-w-0 max-w-full overflow-hidden py-1.5',
                grouped ? 'px-2' : 'px-3'
              )
            : 'w-full min-w-0 max-w-full overflow-hidden border-b border-l-2 border-b-border/60 border-l-transparent bg-background last:border-b-0',
        highlightedMarkId === mark.id && (
          variant === 'list'
            ? 'record-search-highlight bg-primary/8 dark:bg-primary/15'
            : 'record-search-highlight bg-primary/8 dark:bg-primary/15'
        ),
        activeMarkId === mark.id && (
          variant === 'list'
            ? 'border-l-2 border-l-primary bg-accent/45'
            : grouped
              ? 'bg-accent/50 ring-1 ring-primary/40'
              : 'bg-accent'
        ),
        interactive ? (
          variant === 'list'
            ? (isMobile ? 'cursor-default active:bg-accent/35' : 'cursor-move hover:bg-muted/45')
            : (isMobile ? 'cursor-default active:bg-accent' : 'cursor-move hover:bg-accent')
        ) : 'cursor-default'
      )}
      draggable={interactive && !isMultiSelectMode && !isMobile}
      onDragStart={interactive ? handleDragStart : undefined}
      onDragEnd={interactive ? handleDragEnd : undefined}
      onClick={handleMarkCardClick}
    >
      <MarkWrapper mark={mark} variant={variant} interactive={interactive} />
      {interactive ? (
        <div className="absolute top-2 right-2">
          <MarkMobileActions
            mark={mark}
            tags={tags}
            currentTagId={currentTagId}
            trashState={trashState}
            isMultiSelectMode={isMultiSelectMode}
            selectedMarkIds={selectedMarkIds}
            onTransfer={handleTransfer}
            reading={readable ? reading : undefined}
            onCopyLink={handleCopyLink}
            onRegenerateDesc={regenerateDesc}
            onShowInFolder={handelShowInFolder}
            onShowInFile={handelShowInFile}
            onRestore={handleRestore}
            onDelete={handleDelMark}
            onDeleteForever={handleDelForever}
          />
        </div>
      ) : null}
    </div>
  )

  if (isMobile || !interactive) {
    return markCard
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {markCard}
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={(event) => {
        if (openDescriptionOnMenuClose.current) {
          event.preventDefault()
          openDescriptionOnMenuClose.current = false
          setEditingDescription(true)
        }
      }}>
        {
          trashState ? null :
          <ContextMenuSub>
            <ContextMenuSubTrigger inset menuType="record">
              {isMultiSelectMode && selectedMarkIds.size > 0
                ? t('record.mark.toolbar.moveSelectedTags', { count: selectedMarkIds.size })
                : t('record.mark.toolbar.moveTag')
              }
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {
                filteredTags.map((tag) => (
                  <ContextMenuItem
                    disabled={tag.id === currentTagId}
                    key={tag.id}
                    onClick={() => handleTransfer(tag.id)}
                    menuType="record"
                  >
                    {tag.name}
                  </ContextMenuItem>
                ))
              }
            </ContextMenuSubContent>
          </ContextMenuSub>
        }
        <ContextMenuItem inset disabled={isMultiSelectMode || true} menuType="record">
          {t('record.mark.toolbar.convertTo', { type: mark.type === 'scan' ? t('record.mark.type.image') : t('record.mark.type.screenshot') })}
        </ContextMenuItem>
        {readable && (
          <ContextMenuItem inset onSelect={() => void reading.toggle()} menuType="record">
            {reading.label}
          </ContextMenuItem>
        )}
        <ContextMenuItem inset disabled={isMultiSelectMode || !mark.url} onClick={handleCopyLink} menuType="record">
          {t('record.mark.toolbar.copyLink')}
        </ContextMenuItem>
        {canEditDescription ? (
          <ContextMenuItem disabled={isMultiSelectMode} onSelect={() => { openDescriptionOnMenuClose.current = true }} menuType="record">
            <Pencil aria-hidden="true" />
            {t('record.mark.detail.editDescription')}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem inset disabled={isMultiSelectMode || mark.type === 'text'} onClick={regenerateDesc} menuType="record">
          {t('record.mark.toolbar.regenerateDesc')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem inset disabled={isMultiSelectMode || !canOpenMarkSource(mark)} onClick={handelShowInFolder} menuType="record">
          {t('record.mark.toolbar.viewFolder')}
        </ContextMenuItem>
        <ContextMenuItem inset disabled={isMultiSelectMode || !canOpenMarkSource(mark)} onClick={handelShowInFile} menuType="record">
          {t('record.mark.toolbar.viewFile')}
        </ContextMenuItem>
        {
          trashState ? 
          <>
            <ContextMenuItem inset disabled={isMultiSelectMode} onClick={handleRestore} menuType="record">
              {t('record.mark.toolbar.restore')}
            </ContextMenuItem>
            <ContextMenuItem variant="destructive" inset onClick={handleDelForever} menuType="record">
                {isMultiSelectMode && selectedMarkIds.size > 0 
                  ? t('record.mark.toolbar.deleteSelectedForever', { count: selectedMarkIds.size })
                  : t('record.mark.toolbar.deleteForever')
                }
            </ContextMenuItem>
          </> :
          <ContextMenuItem variant="destructive" inset onClick={handleDelMark} menuType="record">
              {isMultiSelectMode && selectedMarkIds.size > 0 
                ? t('record.mark.toolbar.deleteSelected', { count: selectedMarkIds.size })
                : t('record.mark.toolbar.delete')
              }
          </ContextMenuItem>
        }
      </ContextMenuContent>
      {canEditDescription ? (
        <RecordDescriptionDialog
          mark={mark}
          open={editingDescription}
          onOpenChange={setEditingDescription}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            card.current?.focus({ preventScroll: true })
          }}
        />
      ) : null}
    </ContextMenu>
  )
})
MarkItem.displayName = 'MarkItem'
