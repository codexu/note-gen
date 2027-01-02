'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { ReadAloudButton } from '@/components/read-aloud-button'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import { useEditor, EditorContent, type Editor as TipTapReactEditor } from '@tiptap/react'
import { createUploadPlaceholder, hasPendingEditorUploads, trackEditorRange, type UploadPreview } from './async-editor-operations'
import { hasEmptyParagraph, serializeMarkdownSelection } from './markdown-selection'
import { normalizeTextColor } from './color-marks'
import { toggleCodeLineStyle } from './code-line-decorations'
import Image from '@tiptap/extension-image'
import type { SourceHistory } from './source-markdown-editor'
import { useWritingModes } from './use-writing-modes'
import { moveBlock, formatCjk } from './writing-actions'
import { mapViewSelection, scrollFraction } from './view-position'
import { useEditorPersistence } from './use-editor-persistence'
import { rememberMarkdown, restoreMarkdownSnapshot } from './markdown-snapshot'
import { parseEditorMarkdown } from './schema-markdown'
import { prepareMarkdownTokens, type PreparedMarkdownTokens } from './markdown-lexer-async'
import { Extension, nodeInputRule, type Editor as CoreEditor } from '@tiptap/core'
import { EditorState, NodeSelection, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import { closeHistory, isHistoryTransaction, redoDepth, undoDepth } from '@tiptap/pm/history'
import { StepMap } from '@tiptap/pm/transform'
import 'katex/dist/katex.min.css'
import {
  InlineMath, BlockMath, EscapedDollar, MathEditing, MathDraftContent, closeMathEditor, isEditingMath, openMathEditor,
} from './math-extension'
import { MermaidDiagram } from './mermaid-extension'
import { WikiMetadata } from './wiki-metadata-extension'
import { WikiCitations } from './wiki-citation-extension'
import type { WikiTopicCitation } from '@/types/wiki'
import { SearchReplacePanel } from './search-replace-panel'
import { useEffect, useId, useLayoutEffect, useRef, useCallback, useMemo, useState, type CSSProperties, type ReactNode, type RefObject, type UIEvent as ReactUIEvent } from 'react'
import { createPortal } from 'react-dom'
import { openUrl } from '@tauri-apps/plugin-opener'
import { open } from '@tauri-apps/plugin-dialog'
import { BaseDirectory, readFile } from '@tauri-apps/plugin-fs'
import { handleImageUpload, saveImageToEditor, type ImageUploadStage } from '@/lib/image-handler'
import useArticleStore from '@/stores/article'
import { cn, convertImage, convertImageByWorkspace } from '@/lib/utils'
import { resolveImagePathFromMarkdown } from '@/lib/markdown-image-path'
import { ensureLocalLibraryFile } from '@/lib/sync/remote-library'
import { getDefaultArticleAbsolutePath, getWorkspacePath } from '@/lib/workspace'
import { isMobileDevice } from '@/lib/check'
import { pickImagesFromPhotoLibrary } from '@/lib/image-picker'
import { useTranslations } from 'next-intl'
import { replaceLinesInRange } from '@/lib/agent/react-diff-helpers'
import { agentDebugLog } from '@/lib/agent/debug-log'
import { buildEditorTextEdits, EDITOR_EDIT_SKIPPED, EditorEditSkipped } from '@/lib/agent/editor-adapter'
import { buildAgentMarkdownEdit, buildAgentRangeEdit, buildAgentRangeMarkdown, applyAgentDocumentEdit, applyAgentSnapshotRestore, assertAgentMarkdownChangeLocal } from './agent-markdown-edit'
import { BubbleMenu as BubbleMenuComponent } from './bubble-menu'
import { previewEditorImage } from '@/stores/mobile-preview'
import { ImageBubbleMenu } from './image-bubble-menu'
import { toast } from '@/hooks/use-toast'
import { TableContextToolbar } from './table-context-toolbar'
import { TableScrollbar } from './table-scrollbar'
import { useMobileEditorInput } from '@/components/mobile-viewport'
import { useMobileCaret } from './use-mobile-caret'
import { AgentDiffNavigation } from './agent-diff-navigation'
import { PluginEditorInlineViews } from '@/components/plugins/plugin-embedded-views'
import { FooterBar } from './footer-bar/index'
import { MobileRecordEditorTools, RecordEditorHistory } from './footer-bar/record-editor-tools'
import { Outline } from './outline'
import { exitSuggestion, SuggestionPluginKey } from '@tiptap/suggestion'
import { SlashCommand } from './slash-command'
import { SlashCommandPortal } from './slash-command/slash-command-portal'
import { useEditorAi } from './use-editor-ai'
import { fetchAiPolishStream, fetchAiConciseStream, fetchAiExpandStream } from '@/lib/ai/rewrite'
import { fetchAiTranslateStream } from '@/lib/ai/translate'
import { AISuggestion } from './ai-suggestion'
import { AISuggestionFloating } from './ai-suggestion-floating'
import { AiSuggestionHighlight } from './ai-suggestion-highlight'
import { AgentDiffPreview, agentDiffPreviewPluginKey } from './agent-diff-preview-extension'
import { buildTextEdits } from '@/lib/agent/text-diff'
import { cancelPendingAgentAction } from '../../chat/agent-approval-actions'
import { Alert, AlertDescription } from '@/components/ui/alert'
import emitter, { type Events } from '@/lib/emitter'
import { registerPluginEditor } from '@/lib/plugins/editor-bridge'
import {
  editorPathsReferToSameFile,
  getCurrentEditorWorkspaceRoot,
  markEditorPathMutation,
  workspaceRootsReferToSameLocation,
} from '@/lib/editor-deactivation'
import { QuoteMark } from './quote-mark'
import { stripUnsupportedMarkdownControlCharacters } from './markdown-paragraph'
import { shouldTransformImageSrcToWorkspaceAsset } from './image-src'
import useSettingStore from '@/stores/setting'
import { useEditorOutlineStore } from '@/stores/editor-outline'
import useSyncStore from '@/stores/sync'
import useChatStore, { type PendingQuote } from '@/stores/chat'
import { ArrowUp, Eye, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { buildMobileSelectionContext, getMobileActiveFormats, getMobileContextPrimaryActions, isMobileSelectionContextStale } from './mobile-selection-context'
import { MobileEditorContextBar } from './mobile-editor-context-bar'
import { MobileEditorMoreSheet } from './mobile-editor-more-sheet'
import { MobileWritingToolbar } from './mobile-writing-toolbar'
import { shouldRestorePendingQuote } from './quote-session'
import {
  DEFAULT_EDITOR_CONTENT_WIDTH,
  EDITOR_LINE_HEIGHT_VALUES,
  getEditorContentContainerClass,
  type EditorViewMode,
} from '@/lib/editor-layout-styles'
import { getCanvasDragId, hasCanvasDragData } from '@/lib/canvas/canvas-dnd'
import { canvasDocumentToPngFile } from '@/lib/canvas/static-export'
import { isRecordTabPath, SOURCE_PREFIX } from '@/app/core/main/mark/mark-record-tab'
import { getCanvasProject } from '@/db/canvases'
import useCanvasStore from '@/stores/canvas'
import { useSidebarStore } from '@/stores/sidebar'
import { createCanvasTab } from '../../canvas/canvas-tab'
import { getResultIndexToFocus } from './search-navigation'
import {
  DEFAULT_OUTLINE_WIDTH,
  getOutlineContentPadding,
  isOutlineOnLeft,
  type OutlinePosition,
} from '@/lib/outline-preferences'
import { EditorShortcutsExtension } from './editor-shortcuts-extension'
import { HeadingFolding, setHeadingsFolded } from './heading-folding'
import useEditorShortcutStore from '@/stores/editor-shortcut'
import { useReadingModeShortcut } from './use-reading-mode-shortcut'
import type { EditorShortcutCommandId } from '@/config/editor-shortcuts'
import { isAiSuggestionShortcutVisible } from '@/lib/ai-suggestion-shortcut-state'
import { hasFileManagerDragData } from '@/app/core/main/file/file-dnd'
import { getMarkLocalAssetPath, type Mark } from '@/db/marks'
import { SmartFileLink } from './smart-file-link'
import { isLargeMarkdownDocument } from './large-markdown'
import {
  activateImageSource as activateDeferredImageSource,
  createImageNodeView,
} from './image-node-view'
import type {
  SourceMarkdownEditorController,
  SourceMarkdownEditorViewState,
} from './source-markdown-editor'
import { BlockHandleControls } from './block-handle-controls'
import dynamic from 'next/dynamic'
import {
  openMarkdownCollaboration,
  type MarkdownCollaborationController,
} from '@/lib/self-hosted-sync/markdown-collaboration'
import './style.css'
import { MainStatusBarPortal } from '../../main-status-bar'
import { SelfHostedNoteConflicts } from './sync/self-hosted-note-conflicts'
import { EditorDiskReload, type EditorDiskBinding } from './editor-disk-reload'
import { PluginEditorContextMenu } from '@/components/plugins/plugin-editor-context-menu'
import { EditorScrollbar } from './editor-scrollbar'
import {
  registerBlockHandle,
  type EditorBlockTarget,
  getEditorBlockTextSelection,
  getEditorBlockActiveType,
  openEditorBlockInsertMenu,
  duplicateEditorBlock,
  canMoveEditorBlock,
  moveEditorBlockByOffset,
  copyEditorBlockContent,
  copyEditorBlockMarkdown,
  clearEditorBlockFormatting,
  deleteEditorBlock,
  convertEditorBlock,
  clearEditorNativeDropCursor
} from './block-drag'
import {
  INTERNAL_IMAGE_FILE_PATH_RE,
  getLinkProtocol,
  normalizeLocalFilePath,
  getFilePathFromFileUrl,
  escapeMarkdownText,
  normalizePathForCompare,
  getFileUrlsFromDataTransfer,
  getDroppedFileMarkdownLinks,
  resolveLocalLinkPath,
  isInternalFilePath,
  openLocalPathWithDefaultApp
} from './editor-file-links'
import {
  PasteMarkdown,
  getPlainTextTableClipboardContent
} from './editor-clipboard'
import {
  type SelfHostedRemoteCursor,
  SelfHostedRemoteCursors,
  updateSelfHostedRemoteCursors,
  projectRemoteCursor,
  getEditorPresenceSelection,
  mergeCollaborationSetupMarkdown,
  isFullDocumentRange,
  isFullDocumentSelection,
  isFocusWithinEditor,
  BlurSelectionHighlight
} from './editor-presence'
import { editorExtensions } from './editor-extensions'

const ImageGenerationDialog = dynamic(() => import('../../canvas/image-generation-dialog').then(module => module.ImageGenerationDialog), { ssr: false })
const OrganizeSourcesDialog = dynamic(
  () => import('@/app/core/main/mark/organize-sources-dialog').then(module => module.OrganizeSourcesDialog),
  { ssr: false },
)
const WikiCitationDialog = dynamic(
  () => import('@/components/wiki/wiki-citation-dialog').then(module => module.WikiCitationDialog),
  { ssr: false }
)
const SourceMarkdownEditor = dynamic(
  () => import('./source-markdown-editor').then((module) => module.SourceMarkdownEditor),
  {
    ssr: false,
    loading: () => <Skeleton className="h-full min-h-64 w-full" />,
  }
)

// Defer visual rendering when tokenization alone has already been slow.
const SLOW_MARKDOWN_LEX_MS = 350

const MOBILE_SCROLL_TOP_THRESHOLD = 160
function getEditorImageMimeType(fileName: string) {
  const extension = fileName.split('.').pop()?.toLowerCase()

  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  if (extension === 'webp') return 'image/webp'
  if (extension === 'gif') return 'image/gif'
  if (extension === 'svg') return 'image/svg+xml'
  return 'image/png'
}

function getEditorPositionRect(targetEditor: TipTapReactEditor, position: number) {
  const safePosition = clampSelectionPosition(position, targetEditor.state.doc.content.size)
  const coords = targetEditor.view.coordsAtPos(safePosition)
  return {
    top: coords.top,
    left: coords.left,
    right: coords.right,
    bottom: coords.bottom,
  }
}

function getInsertedContentRange(targetEditor: TipTapReactEditor, from: number, docSizeBeforeInsert: number) {
  const insertedSize = Math.max(0, targetEditor.state.doc.content.size - docSizeBeforeInsert)

  return {
    from,
    to: from + insertedSize,
  }
}

function parseImageDimension(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null
  }

  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()
  if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) {
    return null
  }

  const parsed = Number.parseInt(trimmed.replace(/px$/i, ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function getImageDimensionFromElement(element: HTMLElement, name: 'width' | 'height'): number | null {
  return (
    parseImageDimension(element.getAttribute(name)) ||
    parseImageDimension(element.style[name])
  )
}

function runDeferredEditorCommand(onSuccess: () => void, onError: (error: unknown) => void) {
  setTimeout(() => {
    try {
      onSuccess()
    } catch (error) {
      if (!(error instanceof EditorEditSkipped)) {
        console.error('[TipTap Editor] Deferred editor command failed:', error)
      }
      onError(error)
    }
  }, 0)
}

export type MarkdownFlushRef = RefObject<((snapshot?: (markdown: string) => void) => boolean) | null>
export type MarkdownChangeHandler = (content: string) => void

interface TipTapEditorProps {
  initialContent: string
  diskBinding?: EditorDiskBinding
  onChange?: MarkdownChangeHandler
  onContentDirty?: () => void
  markdownFlushRef?: MarkdownFlushRef
  placeholder?: string
  editable?: boolean
  readOnly?: boolean
  activeFilePath?: string
  standalone?: boolean
  onReady?: () => void
  onEditorReady?: (editor: TipTapReactEditor) => void
  onVisualEditorChange?: (editor: TipTapReactEditor | null) => void
  outlineOpen?: boolean
  outlinePosition?: OutlinePosition
  outlineWidth?: number
  outlineInLayout?: boolean
  onToggleOutline?: () => void
  autoScroll?: boolean
  showOverlay?: boolean
  showFooterBar?: boolean
  contentHeader?: ReactNode
  recordExportName?: string
  recordToolsTarget?: HTMLElement | null
  scrollable?: boolean
  mobileMode?: boolean
  applyLayoutPreferences?: boolean
  enableLargeDocumentMode?: boolean
  isActive?: boolean
  exposeToPluginHost?: boolean
  onTerminate?: () => void
}

type MobileSelectionContext =
  | {
      mode: 'text'
      from: number
      to: number
      previewText: string
      actions: string[]
    }
  | {
      mode: 'image'
      pos: number
      src: string
      alt: string
      actions: string[]
    }
  | {
      mode: 'table'
      from: number
      actions: string[]
    }
  | null

type MobileSheetMode =
  | 'insert'
  | 'format'
  | 'ai'
  | 'ai-write'
  | 'ai-custom'
  | 'mobile-more'
  | 'image-src'
  | 'image-alt'
  | 'table-align'
  | 'table-more'
  | null

function clampSelectionPosition(value: number, docSize: number): number {
  return Math.max(0, Math.min(value, docSize))
}

function getMarkdownLineAtPosition(markdown: string, position: number): number {
  const safePosition = Math.max(0, Math.min(position, markdown.length))
  let line = 1
  for (let index = 0; index < safePosition; index++) {
    if (markdown.charCodeAt(index) === 10) line++
  }
  return line
}

// The mobile caret controller handles scrolling after a command. A second
// scrollIntoView would also pan the window during the keyboard animation.
function mobileChain(editor: CoreEditor) {
  return editor.chain().focus(undefined, { scrollIntoView: false })
}

function getEditorUndoRedoState(editor: CoreEditor): { undo: boolean; redo: boolean } {
  if (!editor.isEditable) return { undo: false, redo: false }
  return {
    undo: undoDepth(editor.state) > 0,
    redo: redoDepth(editor.state) > 0,
  }
}

function emitEditorUndoRedoState(editor: CoreEditor): void {
  emitter.emit('editor-undo-redo-changed', getEditorUndoRedoState(editor))
}

function resetEditorHistory(editor: CoreEditor): void {
  // Loading into a fresh editor cannot leave undo/redo entries. Recreating its
  // state would only initialize every plugin and rebuild their views again.
  if (undoDepth(editor.state) === 0 && redoDepth(editor.state) === 0) return
  const { state } = editor
  const nextState = EditorState.create({
    doc: state.doc,
    selection: state.selection,
    storedMarks: state.storedMarks,
    plugins: state.plugins,
  })

  editor.view.updateState(nextState)
}

export function TipTapEditor({
  initialContent,
  diskBinding,
  onChange,
  onContentDirty,
  markdownFlushRef,
  placeholder,
  editable: editingAllowed = true,
  readOnly: inheritedReadOnly = false,
  activeFilePath = '',
  standalone = false,
  onReady,
  onEditorReady,
  onVisualEditorChange,
  outlineOpen,
  outlinePosition = 'right',
  outlineWidth = DEFAULT_OUTLINE_WIDTH,
  outlineInLayout = false,
  onToggleOutline,
  autoScroll = false,
  showOverlay = false,
  showFooterBar = true,
  contentHeader,
  recordExportName,
  recordToolsTarget,
  scrollable = true,
  mobileMode,
  applyLayoutPreferences = false,
  enableLargeDocumentMode = applyLayoutPreferences,
  isActive = true,
  exposeToPluginHost = true,
  onTerminate,
}: TipTapEditorProps) {
  const isRecordDocument = isRecordTabPath(activeFilePath)
  const editorRenderStartedAtRef = useRef(
    typeof performance === 'undefined' ? Date.now() : performance.now(),
  )
  const [editorRenderDurationMs, setEditorRenderDurationMs] = useState<number | null>(null)
  const t = useTranslations('editor')
  const tTools = useTranslations('mobile.editorTools')
  const tOrganize = useTranslations('record.chat.note')
  const aiGenerationStatus = useArticleStore(state =>
    showOverlay && state.aiGeneratingFilePath === activeFilePath ? state.aiGenerationStatus : '')
  const tSelfHosted = useTranslations('settings.sync.selfHosted')
  const tMermaid = useTranslations('editor.mermaid.templates')
  const tImage = useTranslations('editor.image')
  const tSourceMode = useTranslations('settings.editor.sourceMode')
  const tAgentDiff = useTranslations('agentDiffNavigation')
  const tCitation = useTranslations('wiki.citation')
  const [recordSources, setRecordSources] = useState<string>()
  const [wikiCitation, setWikiCitation] = useState<{
    citation: WikiTopicCitation; filePath: string; trigger: HTMLElement
  } | null>(null)
  const pendingQuote = useChatStore((state) => state.pendingQuote)
  const pendingSearchKeyword = useArticleStore(state => state.pendingSearchPath === activeFilePath ? state.pendingSearchKeyword : '')
  const setPendingSearchKeyword = useArticleStore((state) => state.setPendingSearchKeyword)
  const setEditorViewState = useArticleStore((state) => state.setEditorViewState)
  const getEditorViewState = useArticleStore((state) => state.getEditorViewState)
  const recordEditorMode = useArticleStore((state) => (
    recordToolsTarget !== undefined ? state.editorViewStates[activeFilePath]?.recordEditorMode : undefined
  ))
  // This is an editor-session reading preference, not a filesystem permission.
  const readingWorkspacePath = useSettingStore(state => state.workspacePath)
  if (useInputsChanged([activeFilePath, isActive, readingWorkspacePath])) {
    setWikiCitation(null)
    setRecordSources(undefined)
  }
  const fileReadOnly = useEditorReadingStore(state => Boolean(
    state.readOnlyFiles[readingKey(readingWorkspacePath, activeFilePath)],
  ))
  const readOnly = inheritedReadOnly || fileReadOnly
  const [agentReviewActive, setAgentReviewActive] = useState(false)
  const agentReviewActiveRef = useRef(false)
  const [agentFileMutationPath, setAgentFileMutationPath] = useState<string>()
  const agentFileMutationActive = Boolean(agentFileMutationPath
    && normalizePathForCompare(agentFileMutationPath) === normalizePathForCompare(activeFilePath))
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly || agentFileMutationActive
  const editable = editingAllowed && !readOnly && !agentReviewActive && !agentFileMutationActive
  const applyingReadOnlySnapshotRef = useRef(false)
  const isEditorUnmountingRef = useRef(false)

  const initialEditorViewState = activeFilePath
    ? getEditorViewState(activeFilePath)
    : null

  const isMobile = mobileMode ?? isMobileDevice()
  const [isRestoringMobileView, setIsRestoringMobileView] = useState(isMobile)
  const [sourceMarkdown, setSourceMarkdown] = useState(initialContent)
  const sourceMarkdownRef = useRef(initialContent)
  const sourceSelectionRef = useRef({
    from: initialEditorViewState?.sourceSelectionFrom ?? 0,
    to: initialEditorViewState?.sourceSelectionTo ?? 0,
  })
  const sourceEditorControllerRef = useRef<SourceMarkdownEditorController | null>(null)
  const [sourceRange, setSourceRange] = useState<{ from: number; to: number } | null>(null)
  const sourceHistory = useRef<SourceHistory | null>(null)
  const sourceProgress = useRef<number | undefined>(undefined)
  const visualProgress = useRef<number | undefined>(undefined)
  const modeBookmark = useRef<{
    doc: CoreEditor['state']['doc']
    visual: CoreEditor['state']['selection']
    source: { from: number; to: number }
  } | null>(null)
  const localSourceEdit = useRef(false)
  const pendingSourceSearchRef = useRef(false)
  const [markdownParseError, setMarkdownParseError] = useState<string | null>(null)
  const [isLargeDocument, setIsLargeDocument] = useState(
    () => enableLargeDocumentMode && isLargeMarkdownDocument(initialContent, isMobile)
  )
  const isLargeDocumentRef = useRef(isLargeDocument)
  isLargeDocumentRef.current = isLargeDocument
  const [hasUnparsedSourceChanges, setHasUnparsedSourceChanges] = useState(false)
  const [largeDocumentVisualOverride, setLargeDocumentVisualOverride] = useState(
    () => Boolean(initialEditorViewState?.largeDocumentVisualOverride)
  )
  const [isPreparingLargeDocumentVisual, setIsPreparingLargeDocumentVisual] = useState(false)

  // Use ref for autoScroll to avoid infinite re-render loop
  const autoScrollRef = useRef(autoScroll)
  autoScrollRef.current = autoScroll
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive

  const [hasPendingSuggestion, setHasPendingSuggestion] = useState(false)
  const handleAiSuggestionPendingChange = useCallback((pending: boolean) => {
    setHasPendingSuggestion(pending)
  }, [])

  useEffect(() => () => {
    isEditorUnmountingRef.current = true
  }, [])
  const activeFilePathRef = useRef(activeFilePath)
  activeFilePathRef.current = activeFilePath
  const uploadPreviewsRef = useRef(new Map<string, Array<() => UploadPreview>>())
  const imageSourceContextSubscribersRef = useRef(new Set<() => void>())

  useEffect(() => {
    for (const notifyContextChanged of imageSourceContextSubscribersRef.current) {
      notifyContextChanged()
    }
  }, [activeFilePath])

  const {
    contentTextScale,
    editorContentWidth,
    editorLineHeight,
    editorViewMode,
    showSourceLineNumbers,
    editorSourceWrap,
    showEditorUndoRedo,
    showMobileEditorToolbar,
    showSelectionToolbar,
    enableSlashCommand,
    showBlockHandle,
    showImageToolbar,
    showTableToolbar,
    enableOutline,
    outlinePlacement,
    primaryBackupMethod,
    workspacePath,
    setEditorViewMode,
    developerMode,
    developerPerformanceInfo,
  } = useSettingStore()
  const selfHostedRuntimeReady = useSyncStore((state) => state.selfHostedRuntimeReady)
  const hasRecordTools = recordToolsTarget !== undefined && recordExportName !== undefined
  const hasMobileRecordFormat = isMobile && hasRecordTools
  const [toolbarHistory, setToolbarHistory] = useState({ undo: false, redo: false })
  const publishUndoRedoState = useCallback((state: ReturnType<typeof getEditorUndoRedoState>) => {
    if (hasRecordTools || isMobile) {
      setToolbarHistory(current => current.undo === state.undo && current.redo === state.redo ? current : state)
    }
    emitter.emit('editor-undo-redo-changed', state)
  }, [hasRecordTools, isMobile])
  const viewMode: EditorViewMode = hasRecordTools
    ? recordEditorMode ?? 'visual'
    : applyLayoutPreferences ? editorViewMode : 'visual'
  const changeViewMode = useCallback((mode: EditorViewMode) => {
    if (hasRecordTools) {
      setEditorViewState(activeFilePath, { recordEditorMode: mode })
    } else if (applyLayoutPreferences) {
      void setEditorViewMode(mode)
    }
  }, [activeFilePath, applyLayoutPreferences, hasRecordTools, setEditorViewMode, setEditorViewState])
  const [deferLargeFile, setDeferLargeFile] = useState(isLargeDocument)
  const useLargeDocumentSourceFallback = enableLargeDocumentMode && deferLargeFile
  const shouldDeferVisualParsing = useLargeDocumentSourceFallback && !largeDocumentVisualOverride
  const shouldDeferVisualParsingRef = useRef(shouldDeferVisualParsing)
  shouldDeferVisualParsingRef.current = shouldDeferVisualParsing
  const documentViewMode: EditorViewMode = useLargeDocumentSourceFallback
    ? largeDocumentVisualOverride ? 'visual' : 'source'
    : viewMode
  const effectiveViewMode: EditorViewMode = (
    markdownParseError
    || shouldDeferVisualParsing
    || isPreparingLargeDocumentVisual
    || hasUnparsedSourceChanges
  ) ? 'source' : documentViewMode
  const isSourceView = effectiveViewMode === 'source'
  if (useInputsChanged([activeFilePath, developerMode, developerPerformanceInfo]) && developerMode && developerPerformanceInfo) {
    setEditorRenderDurationMs(null)
  }

  useEffect(() => {
    if (!developerMode || !developerPerformanceInfo) return
    editorRenderStartedAtRef.current = performance.now()
  }, [activeFilePath, developerMode, developerPerformanceInfo])
  const isSourceViewRef = useRef(isSourceView)
  isSourceViewRef.current = isSourceView
  const previousViewModeRef = useRef<EditorViewMode>(documentViewMode)

  // 编辑器容器 ref，用于应用字体缩放
  const editorContainerRef = useRef<HTMLDivElement>(null)
  useReadingModeShortcut(editorContainerRef, readingWorkspacePath, activeFilePath, isSourceView,
    isActive && !isMobile && !standalone && !isRecordDocument && editingAllowed
    && !inheritedReadOnly && !agentReviewActive && !agentFileMutationActive)
  const mobileEditorInput = useMobileEditorInput(editorContainerRef, isMobile && isActive && editable)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContainerId = useId()

  useEffect(() => {
    sourceMarkdownRef.current = sourceMarkdown
  }, [sourceMarkdown])

  // Search and replace panel state
  const [searchReplaceOpen, setSearchReplaceOpen] = useState(false)
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  const mobileHitTimer = useRef<number | undefined>(undefined)
  const openSearchReplace = useCallback(() => {
    // Explicit Find takes ownership of the current highlight.
    window.clearTimeout(mobileHitTimer.current)
    setSearchReplaceOpen(true)
    setSearchFocusRequest((request) => request + 1)
  }, [])
  const [mobileContext, setMobileContext] = useState<MobileSelectionContext>(null)
  const [mobileSheetMode, setMobileSheetMode] = useState<MobileSheetMode>(null)
  const [mobileWritingActiveActions, setMobileWritingActiveActions] = useState<string[]>([])
  const mobileSheetSelection = useRef<Pick<EditorState, 'doc' | 'selection'> | null>(null)
  const [mobileOutlineOpen, setMobileOutlineOpen] = useState(isMobile && !hasMobileRecordFormat && enableOutline)
  if (useInputsChanged([hasMobileRecordFormat, isActive, isSourceView, activeFilePath]) && isMobile) {
    setMobileSheetMode(null)
    setMobileContext(null)
    if (hasMobileRecordFormat && (!isActive || isSourceView)) {
      setMobileOutlineOpen(false)
      setSearchReplaceOpen(false)
    }
  }
  const [showMobileScrollTop, setShowMobileScrollTop] = useState(false)
  const [imageSrcDraft, setImageSrcDraft] = useState('')
  const [imageAltDraft, setImageAltDraft] = useState('')
  const [customAiInstruction, setCustomAiInstruction] = useState('')
  const [isCanvasDragOver, setIsCanvasDragOver] = useState(false)
  const [isCanvasDropPending, setIsCanvasDropPending] = useState(false)
  const [selfHostedCollaborators, setSelfHostedCollaborators] = useState<SelfHostedRemoteCursor[]>([])
  const [selfHostedSessionRevision, setSelfHostedSessionRevision] = useState(0)
  const aiActionHandlersRef = useRef({
    polish: async () => {},
    concise: async () => {},
    expand: async () => {},
    translate: async (targetLanguage: string) => {
      void targetLanguage
    },
  })

  const isInitializedRef = useRef(false)
  const [isInitializingVisualContent, setIsInitializingVisualContent] = useState(true)
  const isInitializingVisualContentRef = useRef(true)
  const initializedForPathRef = useRef<string | null>(null)
  const externalUpdateCounterRef = useRef(0)
  const pendingSyncUpdateRef = useRef<Events['sync-content-updated'] | null>(null)
  const selfHostedCollaborationRef = useRef<MarkdownCollaborationController | null>(null)
  const canonicalExternalUpdateSequenceRef = useRef(0)
  const restoredViewPathRef = useRef<string | null>(null)
  const lastViewStateRef = useRef<{
    path: string
    selectionFrom: number
    selectionTo: number
    scrollTop: number
  } | null>(null)

  // Bug fix: Track when editor is ready (has caught up with content)
  const isReadyRef = useRef(false)
  // Bug fix: Track if this is the first onUpdate after initialization
  const isFirstUpdateRef = useRef(true)

  // Content version ref for race condition prevention between editor and agent
  const contentVersionRef = useRef(0)
  const agentCoordinateModeRef = useRef(isSourceView)
  useEffect(() => {
    if (agentCoordinateModeRef.current !== isSourceView) {
      contentVersionRef.current++
      agentCoordinateModeRef.current = isSourceView
    }
  }, [isSourceView])
  const sourceSelectionQuoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const needsVisualMarkdownStateRef = useRef(false)
  needsVisualMarkdownStateRef.current = selfHostedCollaborators.length > 0
    || Boolean(developerMode && developerPerformanceInfo)
  const onChangeRef = useRef(onChange)
  const classifyCanonicalMarkdownRef = useRef<(value: string) => boolean>(() => false)
  const viewStatePersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editorDragHandleTargetRef = useRef<EditorBlockTarget | null>(null)
  const editorBlockMenuTargetRef = useRef<EditorBlockTarget | null>(null)
  const blockHandleRef = useRef<ReturnType<typeof registerBlockHandle> | null>(null)
  const [editorDragHandleElement, setEditorDragHandleElement] = useState<HTMLElement | null>(null)
  const editorShortcuts = useEditorShortcutStore((state) => state.shortcuts)
  const editorShortcutsRef = useRef(editorShortcuts)
  const editorShortcutHandlersRef = useRef<Partial<Record<EditorShortcutCommandId, (targetEditor: CoreEditor) => boolean>>>({})
  const [openAiMenuSignal, setOpenAiMenuSignal] = useState(0)
  const [openTranslateMenuSignal, setOpenTranslateMenuSignal] = useState(0)
  const [openLinkInputSignal, setOpenLinkInputSignal] = useState(0)

  useEffect(() => {
    editorShortcutsRef.current = editorShortcuts
  }, [editorShortcuts])

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  const onContentDirtyRef = useRef(onContentDirty)
  useEffect(() => {
    onContentDirtyRef.current = onContentDirty
  }, [onContentDirty])

  const {
    hasPendingMarkdownChangeRef, visualMarkdownSnapshotRef, getVisualMarkdownSnapshot,
    flushMarkdownChange, scheduleMarkdownChange, flushCollaborationChange, scheduleCollaborationChange,
  } = useEditorPersistence({
    sourceMarkdownRef, setSourceMarkdown, isLargeDocumentRef, classifyCanonicalMarkdownRef,
    isSourceViewRef, needsVisualMarkdownStateRef, onChangeRef, selfHostedCollaborationRef, externalUpdateCounterRef,
  })

  const runEditorShortcutCommand = useCallback((id: EditorShortcutCommandId, targetEditor: CoreEditor) => {
    return editorShortcutHandlersRef.current[id]?.(targetEditor) ?? false
  }, [])

  // When file path changes, reset initialization state to avoid old file content overwriting new file
  useEffect(() => {
    if (initializedForPathRef.current !== activeFilePath && activeFilePath) {
      isInitializedRef.current = false
      isReadyRef.current = false
      isInitializingVisualContentRef.current = true
      setIsInitializingVisualContent(true)
      isFirstUpdateRef.current = true
      initializedForPathRef.current = activeFilePath
      pendingSyncUpdateRef.current = null
      restoredViewPathRef.current = null
      sourceMarkdownRef.current = initialContent
      sourceProgress.current = undefined
      visualProgress.current = undefined
      localSourceEdit.current = false
      modeBookmark.current = null
      const savedViewState = getEditorViewState(activeFilePath)
      sourceSelectionRef.current = {
        from: savedViewState?.sourceSelectionFrom ?? 0,
        to: savedViewState?.sourceSelectionTo ?? 0,
      }
      setSourceMarkdown(initialContent)
      const nextIsLargeDocument = enableLargeDocumentMode
        && isLargeMarkdownDocument(initialContent, isMobile)
      isLargeDocumentRef.current = nextIsLargeDocument
      setIsLargeDocument(nextIsLargeDocument)
      setDeferLargeFile(nextIsLargeDocument)
      setHasUnparsedSourceChanges(false)
      setLargeDocumentVisualOverride(Boolean(savedViewState?.largeDocumentVisualOverride))
      setIsPreparingLargeDocumentVisual(false)
      setIsRestoringMobileView(isMobile)
    }
  }, [activeFilePath, enableLargeDocumentMode, getEditorViewState, initialContent, isMobile])

  const placeholderText = placeholder || t(enableSlashCommand ? 'placeholder' : 'writingPlaceholder')
  const placeholderRef = useRef(placeholderText)
  placeholderRef.current = placeholderText
  const writingExtensions = useMemo(
    () => editorExtensions(() => placeholderRef.current, () => !isSourceViewRef.current, exposeToPluginHost && !isMobile),
    [exposeToPluginHost, isMobile],
  )
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      EditorShortcutsExtension.configure({
        getShortcuts: () => editorShortcutsRef.current,
        runCommand: runEditorShortcutCommand,
      }),
      HeadingFolding.configure({
        label: (collapsed) => t(collapsed ? 'headingFolding.expand' : 'headingFolding.collapse'),
      }),
      ...writingExtensions,
      SlashCommand,
      QuoteMark,
      AISuggestion,
      AiSuggestionHighlight,
      AgentDiffPreview.configure({
        resolveImageSource: async (source: string) => {
          const filePath = activeFilePathRef.current || useArticleStore.getState().activeFilePath
          if (!filePath) throw new Error('Image context unavailable')
          if (isRecordTabPath(filePath)) return convertImage(source.replace(/^\.?\//, ''))
          const relativePath = resolveImagePathFromMarkdown(filePath, source)
          if (await ensureLocalLibraryFile(relativePath)) useArticleStore.getState().markFileLocal(relativePath)
          return convertImageByWorkspace(relativePath)
        },
        labels: {
          inserted: tAgentDiff('inserted'), removed: tAgentDiff('removed'),
          attributes: tAgentDiff('attributes'), before: tAgentDiff('before'), after: tAgentDiff('after'),
          imageLoading: tAgentDiff('imageLoading'), imageError: tAgentDiff('imageError'),
          linkUrl: tAgentDiff('linkUrl'), imageSource: tAgentDiff('imageSource'),
          imageDescription: tAgentDiff('imageDescription'), title: tAgentDiff('title'),
        },
      }),
      MathEditing,
      EscapedDollar,
      InlineMath,
      BlockMath,
      MermaidDiagram,
      WikiMetadata,
      WikiCitations.configure({
        label: number => tCitation('title', { number }),
        open: (citation, trigger) => {
          const filePath = activeFilePathRef.current
          if (filePath && isActiveRef.current) setWikiCitation({ citation, filePath, trigger })
        },
      }),
      Image.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            relativeSrc: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-relative-src'),
              renderHTML: (attributes) => {
                return {
                  'data-relative-src': attributes.relativeSrc,
                }
              },
            },
          }
        },
        parseHTML() {
          return [
            {
              tag: 'img[src]',
              getAttrs: (element) => {
                const src = element.getAttribute('src')
                const relativeSrc = element.getAttribute('data-relative-src') || src
                const width = getImageDimensionFromElement(element, 'width')
                const height = getImageDimensionFromElement(element, 'height')
                const uploading = element.getAttribute('data-uploading') === 'true'
                // 如果是相对路径（非 http/https/asset://），转换为 asset://
                if (shouldTransformImageSrcToWorkspaceAsset(src)) {
                  // 这里不能直接调用 async 函数，需要在后续处理
                  return {
                    src, // 先保持原样，后续通过其他方式处理
                    relativeSrc: src,
                    alt: element.getAttribute('alt') || '',
                    title: element.getAttribute('title') || null,
                    width,
                    height,
                    uploading,
                  }
                }
                return {
                  src,
                  relativeSrc,
                  alt: element.getAttribute('alt') || '',
                  title: element.getAttribute('title') || null,
                  width,
                  height,
                  uploading,
                }
              },
            },
          ]
        },
        renderHTML({ node }) {
          const width = parseImageDimension(node.attrs.width)
          const height = parseImageDimension(node.attrs.height)
          const style = [
            width ? `width: ${width}px` : null,
            height ? `height: ${height}px` : null,
          ].filter(Boolean).join('; ')

          return ['img', {
            src: node.attrs.src,
            alt: node.attrs.alt || '',
            title: node.attrs.title || null,
            class: 'max-w-full rounded-lg',
            loading: 'lazy',
            decoding: 'async',
            width,
            height,
            style: style || null,
            'data-relative-src': node.attrs.relativeSrc || null,
          }]
        },
        parseMarkdown(token, helpers) {
          const src = token.href || ''

          return helpers.createNode('image', {
            src,
            title: token.title,
            alt: token.text,
            relativeSrc: src,
          })
        },
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        renderMarkdown(node, _helpers) {
          // 优先使用 relativeSrc，其次使用 src
          const attrs = node.attrs || {}
          let src = attrs.relativeSrc || attrs.src || ''
          // 如果是 asset:// 或 tauri:// 路径，提取实际路径
          src = src.replace(/^(tauri|asset|http):\/\/localhost\//, '')
          const width = parseImageDimension(attrs.width)
          const height = parseImageDimension(attrs.height)

          if (!width && !height) {
            return attrs.title
              ? `![${attrs.alt || ''}](${src} "${attrs.title}")`
              : `![${attrs.alt || ''}](${src})`
          }

          const htmlAttributes = [
            `src="${escapeHtmlAttribute(src)}"`,
            `alt="${escapeHtmlAttribute(attrs.alt || '')}"`,
            attrs.title ? `title="${escapeHtmlAttribute(attrs.title)}"` : null,
            width ? `width="${width}"` : null,
            height ? `height="${height}"` : null,
          ].filter(Boolean).join(' ')

          return `<img ${htmlAttributes}>`
        },
        addNodeView() {
          if (!this.options.resize || !this.options.resize.enabled || typeof document === 'undefined') {
            return null
          }

          const { minWidth, minHeight, alwaysPreserveAspectRatio } = this.options.resize

          return createImageNodeView({
            minWidth,
            minHeight,
            alwaysPreserveAspectRatio,
            takeUploadPreview: src => uploadPreviewsRef.current.get(src)?.shift()?.(),
            getSourceContextKey: () => activeFilePathRef.current || '',
            subscribeSourceContextChange: (callback) => {
              imageSourceContextSubscribersRef.current.add(callback)
              return () => imageSourceContextSubscribersRef.current.delete(callback)
            },
            activateImageSource: async (image) => {
              const currentFilePath = activeFilePathRef.current
                || useArticleStore.getState().activeFilePath
              if (!currentFilePath) return

              await activateDeferredImageSource(image, async (relativeSource) => {
                if (isRecordTabPath(currentFilePath)) {
                  return await convertImage(relativeSource.replace(/^\.?\//, ''))
                }

                const fullRelativePath = resolveImagePathFromMarkdown(
                  currentFilePath,
                  relativeSource
                )
                if (await ensureLocalLibraryFile(fullRelativePath)) {
                  useArticleStore.getState().markFileLocal(fullRelativePath)
                }
                return await convertImageByWorkspace(fullRelativePath)
              })
            },
          })
        },
        addInputRules() {
          return [
            nodeInputRule({
              find: /!\[(.*?)\]\((.*?)(?:\s+"(.*?)")?\)$/,
              type: this.type,
              getAttributes: (match) => {
                const [, alt, src, title] = match
                // 规范化路径：去掉 ./ 前缀
                const normalizedSrc = src.replace(/^\.\//, '')
                return { src: normalizedSrc, alt, title, relativeSrc: normalizedSrc }
              },
            }),
          ]
        },
      }).configure({
        inline: true,
        allowBase64: true,
        resize: {
          enabled: true,
          minWidth: 48,
          minHeight: 48,
          alwaysPreserveAspectRatio: true,
        },
        HTMLAttributes: {
          class: 'max-w-full rounded-lg',
        },
      }),
      Extension.create({
        name: 'readingMode',
        addProseMirrorPlugins() {
          return [new Plugin({
            // setEditable alone does not stop toolbar/node-view transactions.
            filterTransaction: transaction => !transaction.docChanged
              || (!readOnlyRef.current && !isInitializingVisualContentRef.current)
              || applyingReadOnlySnapshotRef.current,
          })]
        },
      }),
      // 自定义粘贴 Markdown 扩展
      PasteMarkdown,
      BlurSelectionHighlight,
      SelfHostedRemoteCursors,
    ],
    // Parse after initialization so malformed or unsupported Markdown cannot
    // throw during React render and take down the entire editor tab.
    content: '',
    contentType: 'markdown',
    editable: editable && !isInitializingVisualContent,
    onTransaction: ({ editor, transaction }) => {
      if (!transaction.docChanged || !isHistoryTransaction(transaction) || !restoreMarkdownSnapshot(editor)) return
      // An edit such as replacing **bold** with __bold__ does not trigger
      // Tiptap's update event. Undo and redo still change the Markdown file.
      if (transaction.before.eq(editor.state.doc) && isReadyRef.current && !externalUpdateCounterRef.current) {
        markEditorPathMutation(activeFilePathRef.current)
        onContentDirtyRef.current?.()
        contentVersionRef.current++
        scheduleMarkdownChange(editor)
      }
    },
    onUpdate: ({ editor }) => {
      // Bug fix: Only trigger onChange if editor is ready (not during initialization)
      // Using counter to handle rapid successive updates
      if (externalUpdateCounterRef.current === 0 && isReadyRef.current) {
        markEditorPathMutation(activeFilePathRef.current)
        selfHostedCollaborationRef.current?.markLocalActivity()
        onContentDirtyRef.current?.()
        scheduleCollaborationChange(editor)
        scheduleMarkdownChange(editor)
        // Mark that we've processed the first update
        isFirstUpdateRef.current = false
        // Increment version on user content changes
        contentVersionRef.current++
      } else if (isFirstUpdateRef.current) {
        // Skip the very first update during initialization
      } else {
        // Skip other updates (counter > 0 means external update)
      }
    },
  })

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (!enableSlashCommand && SuggestionPluginKey.getState(editor.state)?.active) {
      exitSuggestion(editor.view)
    } else {
      // Refresh placeholder decorations without editing the document or resetting history.
      editor.view.updateState(editor.state)
    }
  }, [editor, enableSlashCommand, placeholderText])

  useWritingModes(editor, scrollContainerRef, isActive && editable && !isSourceView
    && scrollable && applyLayoutPreferences && !isInitializingVisualContent, isMobile)

  const editorOperationEpochRef = useRef(0)
  const editorRequestsRef = useRef(new Set<AbortController>())
  const editorOperationCleanupsRef = useRef(new Set<() => void>())

  if (useInputsChanged([editor, activeFilePath, isActive, isSourceView])) {
    setIsCanvasDropPending(false)
    setIsCanvasDragOver(false)
  }

  useEffect(() => {
    editorOperationEpochRef.current += 1
    const invalidate = () => {
      editorOperationEpochRef.current += 1
      for (const controller of editorRequestsRef.current) controller.abort()
      editorRequestsRef.current.clear()
      for (const cleanup of editorOperationCleanupsRef.current) cleanup()
      editorOperationCleanupsRef.current.clear()
    }
    editor?.on('destroy', invalidate)
    editor?.on('unmount', invalidate)
    return () => {
      invalidate()
      editor?.off('destroy', invalidate)
      editor?.off('unmount', invalidate)
    }
  }, [editor, activeFilePath, isActive, isSourceView])

  const captureEditorOperation = useCallback((controller?: AbortController) => {
    const epoch = editorOperationEpochRef.current
    const path = activeFilePathRef.current
    const sourceView = isSourceViewRef.current
    if (controller) editorRequestsRef.current.add(controller)
    return () => Boolean(editor && !editor.isDestroyed && isActiveRef.current
      && (sourceView || !isInitializingVisualContentRef.current)
      && epoch === editorOperationEpochRef.current && path === activeFilePathRef.current
      && sourceView === isSourceViewRef.current)
  }, [editor])

  // Agent writes can be far from the selection. Move only this editor's
  // viewport, leaving keyboard focus in chat and the document selection intact.
  const revealVisualChange = useCallback((position: number | undefined) => {
    if (!editor || position === undefined) return
    const isCurrent = captureEditorOperation()
    const doc = editor.state.doc
    requestAnimationFrame(() => {
      const viewport = scrollContainerRef.current
      if (!viewport?.clientHeight || !isCurrent() || editor.state.doc !== doc) return
      const pos = Math.max(0, Math.min(position, doc.content.size))
      const dom = editor.view.nodeDOM(pos)
      const image = dom instanceof HTMLImageElement ? dom
        : dom instanceof HTMLElement && doc.nodeAt(pos)?.type.name === 'image' ? dom.querySelector('img') : null
      const reveal = () => {
        const rect = image?.getBoundingClientRect() ?? editor.view.coordsAtPos(pos)
        const offset = rect.top - viewport.getBoundingClientRect().top - viewport.clientTop
        const inset = image ? Math.max(12, (viewport.clientHeight - image.offsetHeight) / 2) : viewport.clientHeight * 0.3
        viewport.scrollTo({ top: viewport.scrollTop + offset - inset, behavior: 'instant' })
      }
      reveal()
      // Lazy images need an initial scroll to begin loading. Re-measure once
      // the image has its final height unless the user has moved on.
      if (image && (!image.complete || image.getAttribute('aria-busy') === 'true')) {
        const top = viewport.scrollTop
        image.addEventListener('load', () => requestAnimationFrame(() => {
          if (isCurrent() && editor.state.doc === doc && viewport.contains(image)
            && Math.abs(viewport.scrollTop - top) < 2) reveal()
        }), { once: true })
      }
    })
  }, [captureEditorOperation, editor])

  useEffect(() => {
    if (!editor || !developerMode || !developerPerformanceInfo) return
    const frame = requestAnimationFrame(() => {
      setEditorRenderDurationMs(performance.now() - editorRenderStartedAtRef.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [activeFilePath, developerMode, developerPerformanceInfo, editor])

  const selfHostedMarkdownCursors = useMemo(() => {
    const markdownLength = sourceMarkdownRef.current.length
    const proseMirrorLength = editor?.state.doc.content.size ?? markdownLength
    return selfHostedCollaborators.map(cursor => projectRemoteCursor(
      cursor,
      'markdown',
      markdownLength,
      proseMirrorLength,
    ))
  }, [editor, isSourceView, selfHostedCollaborators, sourceMarkdown])
  const selfHostedProseMirrorCursors = useMemo(() => {
    const markdownLength = sourceMarkdownRef.current.length
    const proseMirrorLength = editor?.state.doc.content.size ?? markdownLength
    return selfHostedCollaborators.map(cursor => projectRemoteCursor(
      cursor,
      'prosemirror',
      markdownLength,
      proseMirrorLength,
    ))
  }, [editor, isSourceView, selfHostedCollaborators, sourceMarkdown])

  const trySetMarkdownContent = useCallback((
    targetEditor: CoreEditor,
    content: string,
    options: { emitUpdate?: boolean; resetHistory?: boolean; preserveViewState?: boolean; preparedTokens?: PreparedMarkdownTokens | null } = {}
  ): boolean => {
    const previousState = options.preserveViewState ? targetEditor.state : null
    const scrollPositions = options.preserveViewState
      ? [scrollContainerRef.current, targetEditor.view.dom]
        .filter((element): element is HTMLElement => element !== null)
        .map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }))
      : []
    applyingReadOnlySnapshotRef.current = true
    try {
      if (agentReviewActiveRef.current) {
        const pending = useChatStore.getState().agentState.pendingConfirmation
        emitter.emit('editor-agent-diff-stale', { filePath: activeFilePathRef.current, version: pending?.version })
        emitter.emit('editor-agent-diff-clear')
        // This also covers updates arriving while event listeners are rebinding.
        targetEditor.view.dispatch(targetEditor.state.tr.setMeta(agentDiffPreviewPluginKey, { type: 'clear' }))
        agentReviewActiveRef.current = false
        setAgentReviewActive(false)
      }
      const { json: editorContent, blocks } = parseEditorMarkdown(targetEditor, content, options.preparedTokens)
      const chain = targetEditor.chain()
      let contentTransaction: Transaction | undefined
      if (options.resetHistory || localSourceEdit.current) {
        chain.command(({ tr }) => {
          closeHistory(tr)
          return true
        })
        if (options.resetHistory) chain.setMeta('addToHistory', false)
      }
      chain
        .setContent(editorContent, {
          contentType: 'json',
          emitUpdate: options.emitUpdate,
        })
        .command(({ tr }) => {
          contentTransaction = tr
          if (!previousState) return true
          const start = previousState.doc.content.findDiffStart(tr.doc.content)
          const end = previousState.doc.content.findDiffEnd(tr.doc.content)
          let mapping = StepMap.empty
          if (start !== null && end) {
            // Repeated text can make the common prefix and suffix overlap.
            const overlap = Math.max(0, start - Math.min(end.a, end.b))
            mapping = new StepMap([start, end.a + overlap - start, end.b + overlap - start])
          }
          // Restore in the same transaction so no listener sees a cursor
          // temporarily mapped to the end by the full-document replacement.
          tr.setSelection(previousState.selection.getBookmark().map(mapping).resolve(tr.doc))
          return true
        })

      // Plugins may append valid changes, such as a trailing paragraph after
      // a list. Observe acceptance of the root transaction instead of comparing
      // its document with the final, normalized document. Filtered transactions
      // do not emit Tiptap's transaction event.
      let contentApplied = false
      const handleContentTransaction = ({ transaction }: { transaction: Transaction }) => {
        if (transaction === contentTransaction) contentApplied = true
      }
      let commandsSucceeded = false
      targetEditor.on('transaction', handleContentTransaction)
      try {
        commandsSucceeded = chain.run()
      } finally {
        targetEditor.off('transaction', handleContentTransaction)
      }
      if (!commandsSucceeded || !contentApplied) {
        throw new Error('The editor did not accept the Markdown content')
      }
      if (options.resetHistory) {
        resetEditorHistory(targetEditor)
        emitEditorUndoRedoState(targetEditor)
      }
      // An unchanged visual document must retain its original source, including
      // syntax that the visual schema can only partially represent.
      rememberMarkdown(targetEditor, content, blocks)
      visualMarkdownSnapshotRef.current = { doc: targetEditor.state.doc, markdown: content }
      setMarkdownParseError(null)
      setHasUnparsedSourceChanges(false)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('Markdown 可视化解析失败，已切换到源码模式:', error)
      sourceMarkdownRef.current = content
      setSourceMarkdown(content)
      setMarkdownParseError(message)
      setHasUnparsedSourceChanges(true)
      return false
    } finally {
      for (const { element, top, left } of scrollPositions) {
        element.scrollTop = top
        element.scrollLeft = left
      }
      applyingReadOnlySnapshotRef.current = false
    }
  }, [])

  const classifyCanonicalMarkdown = useCallback((value: string) => {
    const nextIsLargeDocument = enableLargeDocumentMode
      && isLargeMarkdownDocument(value, isMobile)
    if (nextIsLargeDocument === isLargeDocumentRef.current) {
      return nextIsLargeDocument
    }

    isLargeDocumentRef.current = nextIsLargeDocument
    setIsLargeDocument(nextIsLargeDocument)
    // Never change modes underneath a writer who just crossed a threshold.
    return nextIsLargeDocument
  }, [enableLargeDocumentMode, isMobile])
  classifyCanonicalMarkdownRef.current = classifyCanonicalMarkdown

  const handleSourceMarkdownChange = useCallback((value: string) => {
    if (readOnlyRef.current || agentReviewActiveRef.current) return
    const normalizedValue = stripUnsupportedMarkdownControlCharacters(value)
    markEditorPathMutation(activeFilePathRef.current)
    selfHostedCollaborationRef.current?.markLocalActivity()
    localSourceEdit.current = true
    sourceMarkdownRef.current = normalizedValue
    setSourceMarkdown(normalizedValue)
    setHasUnparsedSourceChanges(true)
    contentVersionRef.current++
    onChangeRef.current?.(normalizedValue)
    selfHostedCollaborationRef.current?.applyLocal(normalizedValue)
  }, [])

  useEffect(() => {
    let disposed = false
    const rootPromise = getCurrentEditorWorkspaceRoot().catch(() => null)
    const resetSession = async (event: Events['self-hosted-note-collaboration-reset']) => {
      if (!editorPathsReferToSameFile(activeFilePath, event.path, event.workspaceRoot)) return
      const root = await rootPromise
      if (!disposed && root && workspaceRootsReferToSameLocation(root, event.workspaceRoot)) {
        setSelfHostedSessionRevision(value => value + 1)
      }
    }
    emitter.on('self-hosted-note-collaboration-reset', resetSession)
    return () => {
      disposed = true
      emitter.off('self-hosted-note-collaboration-reset', resetSession)
    }
  }, [activeFilePath, workspacePath])

  useEffect(() => {
    let cancelled = false
    let stopPresence: (() => void) | null = null
    const setup = async () => {
      if (standalone || isRecordDocument || primaryBackupMethod !== 'selfHosted' || !selfHostedRuntimeReady
        || !isActive || !activeFilePath || !editor) return
      const workspace = await getWorkspacePath()
      const workspaceRoot = workspace.isCustom
        ? workspace.path
        : await getDefaultArticleAbsolutePath('')
      const normalizedRoot = workspaceRoot.normalize('NFC').replaceAll('\\', '/').replace(/\/$/, '')
      const normalizedPath = activeFilePath.normalize('NFC').replaceAll('\\', '/')
      const relativePath = normalizedPath.startsWith(`${normalizedRoot}/`)
        ? normalizedPath.slice(normalizedRoot.length + 1)
        : normalizedPath
      const setupContentVersion = contentVersionRef.current
      const setupBaseMarkdown = sourceMarkdownRef.current
      let setupMergeBaseMarkdown = setupBaseMarkdown
      let setupAuthoritativeMarkdown = setupBaseMarkdown
      let controllerReady = false
      let setupFailed = false
      let pendingController: MarkdownCollaborationController | null = null
      let preservingConflict = false
      const applyAuthoritativeMarkdown = (markdown: string) => {
        externalUpdateCounterRef.current++
        sourceMarkdownRef.current = markdown
        setSourceMarkdown(markdown)
        if (!isSourceViewRef.current && !isInitializingVisualContentRef.current) {
          trySetMarkdownContent(editor, markdown, { resetHistory: true, preserveViewState: true })
        }
        onChangeRef.current?.(markdown)
        queueMicrotask(() => {
          externalUpdateCounterRef.current = Math.max(0, externalUpdateCounterRef.current - 1)
        })
      }
      try {
        const controller = await openMarkdownCollaboration(
          workspaceRoot,
          relativePath,
          setupBaseMarkdown,
          markdown => {
            setupAuthoritativeMarkdown = markdown
            if (!controllerReady && contentVersionRef.current === setupContentVersion) {
              setupMergeBaseMarkdown = markdown
            }
            if (cancelled || setupFailed || markdown === sourceMarkdownRef.current) return
            if (!controllerReady && contentVersionRef.current !== setupContentVersion) return
            applyAuthoritativeMarkdown(markdown)
          },
        )
        if (!controller) return
        pendingController = controller
        if (cancelled) await controller.close()
        else {
          // Rebase edits made while the asynchronous session was opening onto
          // the authoritative baseline. Never replace that baseline wholesale
          // with the stale source ref captured before visual-editor debounce.
          if (contentVersionRef.current !== setupContentVersion) {
            let conflictCopy: string | null = null
            for (;;) {
              const localVersion = contentVersionRef.current
              const remoteMarkdown = setupAuthoritativeMarkdown
              const setupLocalMarkdown = isSourceViewRef.current
                ? sourceMarkdownRef.current
                : getVisualMarkdownSnapshot(editor)
              const mergedMarkdown = mergeCollaborationSetupMarkdown(
                setupMergeBaseMarkdown,
                setupLocalMarkdown,
                remoteMarkdown,
              )
              if (mergedMarkdown === null) {
                preservingConflict = true
                conflictCopy = await controller.preserveLocalConflict(setupLocalMarkdown, setupMergeBaseMarkdown)
                preservingConflict = false
                if (cancelled) { await controller.close(); return }
                // Editing and remote polling continue while the copy is saved.
                // Update the same durable copy until both candidates are stable;
                // never replace text entered during that asynchronous save.
                if (contentVersionRef.current !== localVersion || setupAuthoritativeMarkdown !== remoteMarkdown) continue
              } else if (mergedMarkdown !== remoteMarkdown) {
                controller.applyLocal(mergedMarkdown)
              }
              const nextMarkdown = mergedMarkdown ?? remoteMarkdown
              if (nextMarkdown !== setupLocalMarkdown) {
                applyAuthoritativeMarkdown(nextMarkdown)
              } else if (sourceMarkdownRef.current !== nextMarkdown) {
                sourceMarkdownRef.current = nextMarkdown
                setSourceMarkdown(nextMarkdown)
                onChangeRef.current?.(nextMarkdown)
              }
              break
            }
            if (conflictCopy) {
              toast({ title: tSelfHosted('keepLocalCopy'), description: conflictCopy })
              void useArticleStore.getState().loadFileTree({ skipRemoteSync: true }).catch(error => {
                console.warn('[self-hosted-sync] Unable to refresh preserved conflict copy:', error)
              })
            }
          }
          controllerReady = true
          selfHostedCollaborationRef.current = controller
          stopPresence = controller.subscribePresence(message => {
            const deviceId = typeof message.deviceId === 'string' ? message.deviceId : null
            if (!deviceId) return
            if (message.type === 'presence.cleared') {
              setSelfHostedCollaborators(current => current.filter(item => item.deviceId !== deviceId))
            } else if (message.type === 'presence.updated') {
              const label = typeof message.label === 'string' ? message.label : 'NoteGen'
              const anchor = typeof message.anchor === 'number' ? message.anchor : 0
              const head = typeof message.head === 'number' ? message.head : anchor
              const coordinateSpace = message.coordinateSpace === 'markdown'
                ? 'markdown'
                : 'prosemirror'
              setSelfHostedCollaborators(current => [
                ...current.filter(item => item.deviceId !== deviceId),
                { deviceId, label, anchor, head, coordinateSpace },
              ])
            }
          })
          if (isSourceViewRef.current) {
            if (sourceEditorControllerRef.current?.isFocused()) {
              controller.updatePresence(
                sourceSelectionRef.current.from,
                sourceSelectionRef.current.to,
                isMobile ? '移动端' : '桌面端',
                'markdown',
              )
            }
          } else if (editor.isFocused) {
            const selection = getEditorPresenceSelection(editor)
            controller.updatePresence(
              selection.anchor,
              selection.head,
              isMobile ? '移动端' : '桌面端',
              'prosemirror',
            )
          }
        }
      } catch (error) {
        setupFailed = true
        if (pendingController) {
          if (selfHostedCollaborationRef.current === pendingController) selfHostedCollaborationRef.current = null
          await pendingController.close().catch(closeError => {
            console.warn('[self-hosted-sync] Unable to close failed document setup:', closeError)
          })
        }
        if (preservingConflict && !cancelled) {
          toast({ title: tSelfHosted('conflictsTitle'),
            description: error instanceof Error ? error.message : String(error), variant: 'destructive' })
        }
        console.warn('[self-hosted-sync] Collaborative document is unavailable:', error)
      }
    }
    void setup()
    return () => {
      cancelled = true
      stopPresence?.()
      setSelfHostedCollaborators([])
      flushCollaborationChange()
      void selfHostedCollaborationRef.current?.close().catch(error => {
        console.warn('[self-hosted-sync] Unable to persist closing collaborative document:', error)
      })
      selfHostedCollaborationRef.current = null
    }
  }, [
    activeFilePath,
    editor,
    flushCollaborationChange,
    isActive,
    isMobile,
    primaryBackupMethod,
    selfHostedRuntimeReady,
    isRecordDocument,
    selfHostedSessionRevision,
    standalone,
    tSelfHosted,
    trySetMarkdownContent,
  ])

  useEffect(() => {
    if (!editor) return
    updateSelfHostedRemoteCursors(
      editor,
      isSourceView ? [] : selfHostedProseMirrorCursors,
    )
  }, [editor, isSourceView, selfHostedProseMirrorCursors])

  useEffect(() => {
    if (!editor) return
    const updatePresence = () => {
      if (isSourceViewRef.current || !editor.isFocused) return
      const selection = getEditorPresenceSelection(editor)
      selfHostedCollaborationRef.current?.updatePresence(
        selection.anchor,
        selection.head,
        isMobile ? '移动端' : '桌面端',
        'prosemirror',
      )
    }
    const clearPresence = () => {
      if (isSourceViewRef.current) return
      selfHostedCollaborationRef.current?.clearPresence()
    }
    editor.on('selectionUpdate', updatePresence)
    editor.on('focus', updatePresence)
    editor.on('blur', clearPresence)
    return () => {
      editor.off('selectionUpdate', updatePresence)
      editor.off('focus', updatePresence)
      editor.off('blur', clearPresence)
    }
  }, [activeFilePath, editor, isMobile])

  useEffect(() => {
    const controller = selfHostedCollaborationRef.current
    if (!controller || !editor) return
    if (isSourceView) {
      if (!sourceEditorControllerRef.current?.isFocused()) {
        controller.clearPresence()
        return
      }
      controller.updatePresence(
        sourceSelectionRef.current.from,
        sourceSelectionRef.current.to,
        isMobile ? '移动端' : '桌面端',
        'markdown',
      )
      return
    }
    if (editor.isFocused) {
      const selection = getEditorPresenceSelection(editor)
      controller.updatePresence(
        selection.anchor,
        selection.head,
        isMobile ? '移动端' : '桌面端',
        'prosemirror',
      )
    } else {
      controller.clearPresence()
    }
  }, [editor, isMobile, isSourceView])

  const getCurrentMarkdownSnapshot = useCallback(() => {
    if (isSourceView || !isReadyRef.current || !editor || editor.isDestroyed) return sourceMarkdownRef.current

    flushMarkdownChange(editor)
    return getVisualMarkdownSnapshot(editor)
  }, [editor, flushMarkdownChange, getVisualMarkdownSnapshot, isSourceView])

  const getReadingText = useCallback(() => {
    if (isSourceView) {
      const { from, to } = sourceSelectionRef.current
      const markdown = getCurrentMarkdownSnapshot()
      return from !== to ? markdown.slice(from, to) : markdown
    }
    if (editor && !editor.isDestroyed && !editor.state.selection.empty) {
      const { from, to } = editor.state.selection
      return editor.state.doc.textBetween(from, to, '\n', '\n')
    }
    return getCurrentMarkdownSnapshot()
  }, [editor, getCurrentMarkdownSnapshot, isSourceView])

  useLayoutEffect(() => {
    if (!markdownFlushRef) return
    const flush = (snapshot?: (markdown: string) => void) => {
      if (sourceEditorControllerRef.current?.isComposing() || (editor && !editor.isDestroyed && editor.view.composing)) return false
      try {
        const markdown = getCurrentMarkdownSnapshot()
        snapshot?.(markdown)
        return true
      } catch (error) {
        console.error('Failed to flush Markdown:', error)
        return false
      }
    }
    markdownFlushRef.current = flush
    return () => {
      if (markdownFlushRef.current === flush) markdownFlushRef.current = null
    }
  }, [editor, getCurrentMarkdownSnapshot, markdownFlushRef])

  useEffect(() => {
    if (!isActive) return

    const handlePrepareDeactivate = ({
      resolve,
    }: {
      resolve: (canDeactivate: boolean) => void
    }) => {
      try {
        // Visual Tiptap keeps Markdown serialization behind a local 500 ms
        // timer. Flush that timer synchronously before the durable step drains
        // the article store queue. Source mode already updates its canonical
        // ref and onChange bridge on every CodeMirror transaction.
        getCurrentMarkdownSnapshot()
        resolve(true)
      } catch (error) {
        console.error('Failed to flush the editor before changing files:', error)
        resolve(false)
      }
    }

    emitter.on('editor-prepare-deactivate', handlePrepareDeactivate)
    return () => {
      emitter.off('editor-prepare-deactivate', handlePrepareDeactivate)
    }
  }, [getCurrentMarkdownSnapshot, isActive])

  useEffect(() => {
    if (!activeFilePath) return
    const handleReadingMode = (event: Events['editor-reading-mode']) => {
      if (event.path !== activeFilePath || event.workspacePath !== readingWorkspacePath) return
      if (event.phase === 'prepare') {
        if (event.readOnly && (!editingAllowed || hasPendingSuggestion || editor?.view.composing
          || (editor && (isEditingMath(editor) || hasPendingEditorUploads(editor)))
          || sourceEditorControllerRef.current?.isComposing())) {
          event.resolve(false)
          return
        }
        try {
          // Preserve pending serialization before any instance becomes read-only.
          getCurrentMarkdownSnapshot()
          event.resolve(true)
        } catch {
          event.resolve(false)
        }
        return
      }
      readOnlyRef.current = inheritedReadOnly || event.readOnly || agentFileMutationActive
      editor?.setEditable(editingAllowed && !readOnlyRef.current && !agentReviewActiveRef.current && !isInitializingVisualContentRef.current, false)
      sourceEditorControllerRef.current?.setEditable(editingAllowed && !readOnlyRef.current && !agentReviewActiveRef.current)
      if (event.readOnly) {
        editor?.commands.blur()
        setMobileSheetMode(null)
        if (editor) closeMathEditor(editor)
      }
    }
    emitter.on('editor-reading-mode', handleReadingMode)
    return () => emitter.off('editor-reading-mode', handleReadingMode)
  }, [activeFilePath, editingAllowed, editor, getCurrentMarkdownSnapshot,
    hasPendingSuggestion, readingWorkspacePath, inheritedReadOnly, agentFileMutationActive])

  const handleSourceSelectionChange = useCallback((selection: { from: number; to: number }) => {
    sourceSelectionRef.current = selection
    setSourceRange(selection.from === selection.to ? null : selection)
    if (!isActive) return
    if (!sourceEditorControllerRef.current?.isFocused()) return

    selfHostedCollaborationRef.current?.updatePresence(
      selection.from,
      selection.to,
      isMobile ? '移动端' : '桌面端',
      'markdown',
    )

    if (sourceSelectionQuoteTimerRef.current) {
      clearTimeout(sourceSelectionQuoteTimerRef.current)
      sourceSelectionQuoteTimerRef.current = null
    }

    if (selection.from === selection.to) {
      useChatStore.getState().setEditorSelectionQuote(null)
      return
    }

    sourceSelectionQuoteTimerRef.current = setTimeout(() => {
      sourceSelectionQuoteTimerRef.current = null
      if (
        sourceSelectionRef.current.from !== selection.from
        || sourceSelectionRef.current.to !== selection.to
      ) {
        return
      }

      const markdown = sourceMarkdownRef.current
      const from = Math.max(0, Math.min(selection.from, markdown.length))
      const to = Math.max(from, Math.min(selection.to, markdown.length))
      const quote = markdown.slice(from, to)
      if (!quote.trim()) {
        useChatStore.getState().setEditorSelectionQuote(null)
        return
      }

      useChatStore.getState().setEditorSelectionQuote({
        quote,
        fullContent: quote,
        fileName: activeFilePath?.split('/').pop() || '',
        startLine: getMarkdownLineAtPosition(markdown, from),
        endLine: getMarkdownLineAtPosition(markdown, to),
        from,
        to,
        articlePath: activeFilePath || '',
      })
    }, 120)
  }, [activeFilePath, isActive, isMobile])

  const handleSourceFocusChange = useCallback((focused: boolean) => {
    const controller = selfHostedCollaborationRef.current
    if (!controller || !isActive || !isSourceViewRef.current) return
    if (!focused) {
      controller.clearPresence()
      return
    }
    controller.updatePresence(
      sourceSelectionRef.current.from,
      sourceSelectionRef.current.to,
      isMobile ? '移动端' : '桌面端',
      'markdown',
    )
  }, [isActive, isMobile])

  const handleSourceControllerChange = useCallback((controller: SourceMarkdownEditorController | null) => {
    sourceEditorControllerRef.current = controller
    if (!controller) return
    controller.setEditable(editingAllowed && !readOnlyRef.current && !agentReviewActiveRef.current)

    const pending = useArticleStore.getState()
    const pendingKeyword = isActiveRef.current && pending.pendingSearchPath === activeFilePathRef.current
      ? pending.pendingSearchKeyword.trim() : ''
    if (pendingKeyword) {
      controller.find(pendingKeyword)
      setPendingSearchKeyword('')
      pendingSourceSearchRef.current = false
      return
    }

    if (!pendingSourceSearchRef.current) return

    pendingSourceSearchRef.current = false
    const path = activeFilePathRef.current
    window.requestAnimationFrame(() => {
      if (isEditorUnmountingRef.current || !isActiveRef.current
        || path !== activeFilePathRef.current || sourceEditorControllerRef.current !== controller) return
      controller.openSearch()
    })
  }, [editingAllowed, setPendingSearchKeyword])

  const handleSourceUndoRedoChange = useCallback((state: { undo: boolean; redo: boolean }) => {
    if (!isActive) return
    publishUndoRedoState(readOnlyRef.current ? { undo: false, redo: false } : state)
  }, [isActive, publishUndoRedoState])

  const handleSourceViewStateChange = useCallback((state: SourceMarkdownEditorViewState) => {
    sourceSelectionRef.current = state.selection
    if (isSourceViewRef.current && sourceEditorControllerRef.current?.isFocused()) {
      selfHostedCollaborationRef.current?.updatePresence(
        state.selection.from,
        state.selection.to,
        isMobile ? '移动端' : '桌面端',
        'markdown',
      )
    }
    if (!activeFilePath) return

    setEditorViewState(activeFilePath, {
      sourceSelectionFrom: state.selection.from,
      sourceSelectionTo: state.selection.to,
      sourceScrollTop: state.scrollTop,
    })
  }, [activeFilePath, isMobile, setEditorViewState])

  useEffect(() => {
    return () => {
      if (sourceSelectionQuoteTimerRef.current) {
        clearTimeout(sourceSelectionQuoteTimerRef.current)
        sourceSelectionQuoteTimerRef.current = null
      }
    }
  }, [activeFilePath, isActive])

  useEffect(() => {
    if (!isActive || !isSourceView) return

    handleSourceUndoRedoChange(
      sourceEditorControllerRef.current?.getUndoRedoState() ?? { undo: false, redo: false }
    )
    handleSourceSelectionChange(sourceSelectionRef.current)
  }, [
    handleSourceSelectionChange,
    handleSourceUndoRedoChange,
    isActive,
    isSourceView,
  ])

  const handleEnterVisualMode = useCallback(() => {
    if (!editor || !isActive || isPreparingLargeDocumentVisual || sourceEditorControllerRef.current?.isComposing()) return

    setIsPreparingLargeDocumentVisual(true)
  }, [editor, isActive, isPreparingLargeDocumentVisual])

  if (!isActive && editor && isPreparingLargeDocumentVisual) setIsPreparingLargeDocumentVisual(false)

  useEffect(() => {
    if (!editor || !isPreparingLargeDocumentVisual) return
    if (!isActive) return

    const currentPath = activeFilePath
    const controller = new AbortController()
    const parseTimer = window.setTimeout(async () => {
      if (
        activeFilePathRef.current !== currentPath
        || editor.isDestroyed
        || !isActiveRef.current
      ) {
        setIsPreparingLargeDocumentVisual(false)
        return
      }

      const source = sourceMarkdownRef.current
      const snapshot = visualMarkdownSnapshotRef.current
      const reuse = isReadyRef.current && snapshot?.doc === editor.state.doc && snapshot.markdown === source
      const prepared = reuse ? null : await prepareMarkdownTokens(currentPath, source, controller.signal).catch(() => null)
      if (controller.signal.aborted || editor.isDestroyed || currentPath !== activeFilePathRef.current) return
      if (source !== sourceMarkdownRef.current || sourceEditorControllerRef.current?.isComposing()) {
        setIsPreparingLargeDocumentVisual(false)
        return
      }
      classifyCanonicalMarkdown(source)
      const keepHistory = isReadyRef.current && localSourceEdit.current
      if (keepHistory && !reuse && snapshot?.doc === editor.state.doc) {
        rememberMarkdown(editor, snapshot.markdown)
      }
      isReadyRef.current = false
      const didLoadVisualContent = reuse || trySetMarkdownContent(editor, source, {
        resetHistory: !keepHistory, preparedTokens: prepared, emitUpdate: false,
      })
      setIsPreparingLargeDocumentVisual(false)
      if (!didLoadVisualContent) {
        setIsRestoringMobileView(false)
        return
      }

      isInitializedRef.current = true
      isReadyRef.current = true
      isInitializingVisualContentRef.current = false
      setIsInitializingVisualContent(false)
      onReady?.()
      onEditorReady?.(editor)
      localSourceEdit.current = false
      setHasUnparsedSourceChanges(false)
      setMarkdownParseError(null)
      restoredViewPathRef.current = currentPath
      const { doc, tr } = editor.state
      const bookmark = modeBookmark.current
      const range = sourceSelectionRef.current
      if (reuse && bookmark?.doc === doc && bookmark.source.from === range.from && bookmark.source.to === range.to) {
        editor.view.dispatch(tr.setSelection(bookmark.visual))
      } else {
        const mapped = mapViewSelection(doc, source, range, false)
        editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(mapped.from), doc.resolve(mapped.to))))
      }
      modeBookmark.current = null
      if (keepHistory && !reuse) editor.view.dispatch(closeHistory(editor.state.tr))
      visualProgress.current = sourceEditorControllerRef.current?.progress()
      setIsRestoringMobileView(false)
      if (useLargeDocumentSourceFallback) {
        setLargeDocumentVisualOverride(true)
        setEditorViewState(currentPath, { largeDocumentVisualOverride: true })
      }
      previousViewModeRef.current = 'visual'
      changeViewMode('visual')
    }, 0)

    return () => { controller.abort(); window.clearTimeout(parseTimer) }
  }, [
    activeFilePath,
    changeViewMode,
    classifyCanonicalMarkdown,
    editor,
    isActive,
    useLargeDocumentSourceFallback,
    isPreparingLargeDocumentVisual,
    onEditorReady,
    onReady,
    setEditorViewState,
    trySetMarkdownContent,
  ])

  useEffect(() => {
    if (!editor || previousViewModeRef.current === documentViewMode) return

    if (documentViewMode === 'source' && !markdownParseError
      && !hasUnparsedSourceChanges && isInitializedRef.current && isReadyRef.current) {
      flushMarkdownChange(editor)
      const nextSourceMarkdown = getVisualMarkdownSnapshot(editor)
      sourceMarkdownRef.current = nextSourceMarkdown
      setSourceMarkdown(nextSourceMarkdown)
      setHasUnparsedSourceChanges(false)
      if (useLargeDocumentSourceFallback) {
        // With the large-document fallback, source mode already implies no visual override.
        if (activeFilePath) {
          setEditorViewState(activeFilePath, { largeDocumentVisualOverride: false })
        }
      }
    }

    previousViewModeRef.current = documentViewMode
  }, [
    editor,
    activeFilePath,
    flushMarkdownChange,
    getVisualMarkdownSnapshot,
    hasUnparsedSourceChanges,
    useLargeDocumentSourceFallback,
    markdownParseError,
    setEditorViewState,
    documentViewMode,
  ])

  const handleToggleViewMode = useCallback(() => {
    if (isSourceView) {
      handleEnterVisualMode()
      return
    }

    if (!editor || editor.view.composing) return
    if (isEditingMath(editor)) {
      editor.view.dom.querySelector<HTMLTextAreaElement>('[data-editing-math] textarea')?.focus()
      toast({ title: t('controls.finishMath') })
      return
    }
    if (hasPendingEditorUploads(editor)) {
      toast({ title: tImage('waitForUpload') })
      return
    }
    const nextSourceMarkdown = getCurrentMarkdownSnapshot()
    sourceSelectionRef.current = mapViewSelection(editor.state.doc, nextSourceMarkdown, editor.state.selection, true)
    modeBookmark.current = { doc: editor.state.doc, visual: editor.state.selection, source: sourceSelectionRef.current }
    sourceProgress.current = scrollFraction(scrollContainerRef.current)
    sourceMarkdownRef.current = nextSourceMarkdown
    setSourceMarkdown(nextSourceMarkdown)
    setHasUnparsedSourceChanges(false)
    if (useLargeDocumentSourceFallback) {
      setLargeDocumentVisualOverride(false)
      if (activeFilePath) {
        setEditorViewState(activeFilePath, { largeDocumentVisualOverride: false })
      }
      previousViewModeRef.current = 'source'
      return
    }
    previousViewModeRef.current = 'source'
    changeViewMode('source')
  }, [
    activeFilePath,
    editor,
    getCurrentMarkdownSnapshot,
    handleEnterVisualMode,
    useLargeDocumentSourceFallback,
    isSourceView,
    changeViewMode,
    setEditorViewState,
    t,
    tImage,
  ])

  useEffect(() => {
    if (!editor) return

    const handleBlur = () => {
      if (!markdownParseError) flushMarkdownChange(editor)
    }
    editor.on('blur', handleBlur)

    return () => {
      editor.off('blur', handleBlur)
      if (!markdownParseError) flushMarkdownChange(editor)
    }
  }, [editor, flushMarkdownChange, markdownParseError])

  useEffect(() => {
    if (!showBlockHandle || !editor || editor.isDestroyed || !isActive || isSourceView || isMobile || readOnly) return
    const handle = registerBlockHandle(editor, target => { editorDragHandleTargetRef.current = target })
    blockHandleRef.current = handle
    setEditorDragHandleElement(handle.element)
    return () => {
      blockHandleRef.current = null
      editorDragHandleTargetRef.current = null
      editorBlockMenuTargetRef.current = null
      handle.destroy()
      setEditorDragHandleElement(null)
    }
  }, [editor, isActive, isSourceView, isMobile, readOnly, showBlockHandle])

  const persistEditorViewState = useCallback(() => {
    if (!editor || !activeFilePath || !scrollContainerRef.current) {
      return
    }

    if (restoredViewPathRef.current !== activeFilePath) {
      return
    }

    const { selection } = editor.state
    const docSize = editor.state.doc.content.size
    const previousState = lastViewStateRef.current
    let selectionFrom = selection.from
    let selectionTo = selection.to

    if (isFullDocumentSelection(selection, docSize)) {
      if (
        previousState?.path === activeFilePath &&
        !isFullDocumentRange(previousState.selectionFrom, previousState.selectionTo, docSize)
      ) {
        selectionFrom = previousState.selectionFrom
        selectionTo = previousState.selectionTo
      } else {
        selectionFrom = clampSelectionPosition(selection.to, docSize)
        selectionTo = selectionFrom
      }
    }

    const nextState = {
      path: activeFilePath,
      selectionFrom,
      selectionTo,
      scrollTop: scrollContainerRef.current.scrollTop,
    }

    if (
      previousState &&
      previousState.path === nextState.path &&
      previousState.selectionFrom === nextState.selectionFrom &&
      previousState.selectionTo === nextState.selectionTo &&
      previousState.scrollTop === nextState.scrollTop
    ) {
      return
    }

    lastViewStateRef.current = nextState
    setEditorViewState(activeFilePath, {
      selectionFrom,
      selectionTo,
      scrollTop: nextState.scrollTop,
    })
  }, [activeFilePath, editor, setEditorViewState])

  const handleEditorScroll = useCallback((event: ReactUIEvent<HTMLDivElement>) => {
    if (viewStatePersistTimerRef.current) {
      clearTimeout(viewStatePersistTimerRef.current)
    }
    viewStatePersistTimerRef.current = setTimeout(() => {
      viewStatePersistTimerRef.current = null
      persistEditorViewState()
    }, 150)

    if (!isMobile) {
      return
    }

    setShowMobileScrollTop(event.currentTarget.scrollTop > MOBILE_SCROLL_TOP_THRESHOLD)
  }, [isMobile, persistEditorViewState])

  if (useInputsChanged([isMobile, editor, activeFilePath])) setShowMobileScrollTop(false)

  useEffect(() => {
    if (!isMobile || !editor || editor.isDestroyed) return

    const scrollContainer = scrollContainerRef.current
    const proseMirror = editor.view.dom
    const scrollTargets = [scrollContainer, proseMirror].filter((target): target is HTMLElement => !!target)

    if (!scrollTargets.length) return

    let animationFrame: number | null = null

    const updateScrollTopVisibility = () => {
      animationFrame = null
      const scrollTop = Math.max(...scrollTargets.map((target) => target.scrollTop))
      setShowMobileScrollTop(scrollTop > MOBILE_SCROLL_TOP_THRESHOLD)
    }

    const scheduleUpdate = () => {
      if (animationFrame !== null) {
        return
      }
      animationFrame = window.requestAnimationFrame(updateScrollTopVisibility)
    }

    scheduleUpdate()
    scrollTargets.forEach((target) => {
      target.addEventListener('scroll', scheduleUpdate, { passive: true })
    })

    return () => {
      scrollTargets.forEach((target) => {
        target.removeEventListener('scroll', scheduleUpdate)
      })
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame)
      }
    }
  }, [isMobile, editor, activeFilePath])

  useEffect(() => {
    if (!editor || !activeFilePath) {
      return
    }

    const handleBlur = () => {
      if (viewStatePersistTimerRef.current) {
        clearTimeout(viewStatePersistTimerRef.current)
        viewStatePersistTimerRef.current = null
      }
      persistEditorViewState()
    }

    editor.on('blur', handleBlur)
    return () => {
      editor.off('blur', handleBlur)
    }
  }, [activeFilePath, editor, persistEditorViewState])

  useEffect(() => {
    return () => {
      if (viewStatePersistTimerRef.current) {
        clearTimeout(viewStatePersistTimerRef.current)
        viewStatePersistTimerRef.current = null
      }
      persistEditorViewState()
    }
  }, [persistEditorViewState])

  const restoreEditorViewState = useCallback((path: string, attempt: number = 0) => {
    if (!editor || editor.isDestroyed || !path || path !== activeFilePathRef.current || !scrollContainerRef.current) {
      return
    }

    if (restoredViewPathRef.current === path) {
      return
    }

    const isCurrentOperation = captureEditorOperation()
    const savedViewState = getEditorViewState(path)

    if (!savedViewState) {
      const initialScrollTop = isMobile ? 0 : scrollContainerRef.current.scrollTop

      if (isMobile) {
        scrollContainerRef.current.scrollTop = initialScrollTop
        requestAnimationFrame(() => {
          if (!isCurrentOperation() || editor.isFocused) return
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = initialScrollTop
          }
        })
        setIsRestoringMobileView(false)
      }

      restoredViewPathRef.current = path
      lastViewStateRef.current = {
        path,
        selectionFrom: editor.state.selection.from,
        selectionTo: editor.state.selection.to,
        scrollTop: initialScrollTop,
      }
      return
    }

    const docSize = editor.state.doc.content.size
    let selectionFrom = clampSelectionPosition(savedViewState.selectionFrom, docSize)
    let selectionTo = clampSelectionPosition(savedViewState.selectionTo, docSize)
    const wantedSelection = Math.max(savedViewState.selectionFrom, savedViewState.selectionTo)
    const normalizedFullDocumentSelection = isFullDocumentRange(selectionFrom, selectionTo, docSize)

    if (normalizedFullDocumentSelection) {
      selectionFrom = clampSelectionPosition(selectionTo, docSize)
      selectionTo = selectionFrom
    }

    if (docSize < wantedSelection && attempt < 5) {
      setTimeout(() => {
        if (!isCurrentOperation()) return
        restoreEditorViewState(path, attempt + 1)
      }, 16)
      return
    }

    requestAnimationFrame(() => {
      if (!isCurrentOperation()) return
      if (!scrollContainerRef.current) {
        return
      }

      if (isMobile) {
        editor.commands.setTextSelection({
          from: selectionFrom,
          to: selectionTo,
        })
      } else {
        editor.chain().focus().setTextSelection({
          from: selectionFrom,
          to: selectionTo,
        }).run()
      }

      requestAnimationFrame(() => {
        if (!isCurrentOperation()) return
        if (!scrollContainerRef.current) {
          return
        }

        if (!isMobile || !editor.isFocused) {
          scrollContainerRef.current.scrollTop = savedViewState.scrollTop
        }
        setIsRestoringMobileView(false)
        if (isMobile) {
          // Once editing starts the live caret owns scrolling.
          const restoreScroll = () => {
            if (!isCurrentOperation() || editor.isFocused) return
            if (scrollContainerRef.current && restoredViewPathRef.current === path) {
              scrollContainerRef.current.scrollTop = savedViewState.scrollTop
            }
          }
          window.setTimeout(restoreScroll, 0)
          window.setTimeout(restoreScroll, 50)
        }
        restoredViewPathRef.current = path
        lastViewStateRef.current = {
          path,
          selectionFrom,
          selectionTo,
          scrollTop: savedViewState.scrollTop,
        }
        if (normalizedFullDocumentSelection) {
          setEditorViewState(path, {
            selectionFrom,
            selectionTo,
            scrollTop: savedViewState.scrollTop,
          })
        }
      })
    })
  }, [captureEditorOperation, editor, getEditorViewState, isMobile, setEditorViewState])

  useEffect(() => {
    if (!isActive || isSourceView || !isReadyRef.current || !activeFilePath) return
    const progress = visualProgress.current
    if (progress === undefined) return restoreEditorViewState(activeFilePath)
    const frame = requestAnimationFrame(() => {
      const scroller = scrollContainerRef.current
      if (!scroller || !editor || editor.isDestroyed) return
      visualProgress.current = undefined
      scroller.scrollTop = progress * (scroller.scrollHeight - scroller.clientHeight)
      if (!editor.state.selection.empty) editor.commands.scrollIntoView()
    })
    return () => cancelAnimationFrame(frame)
  }, [activeFilePath, editor, isActive, isSourceView, restoreEditorViewState])

  const followMobileCaret = useMobileCaret(useCallback(() => {
    const scroller = scrollContainerRef.current
    if (!isMobile || !isActive || !editable || isSourceView || !scroller || !editor || editor.isDestroyed) {
      return null
    }

    const isCurrent = captureEditorOperation()
    const view = editor.view
    return {
      scroller,
      content: view.dom,
      canFollow: () => isCurrent() && editor.isEditable && !view.isDestroyed
        && !externalUpdateCounterRef.current && !applyingReadOnlySnapshotRef.current,
      isComposing: () => view.composing,
      readCaret: () => {
        const { selection } = view.state
        if (!selection.empty) return null
        return view.coordsAtPos(selection.head)
      },
    }
  }, [activeFilePath, captureEditorOperation, editable, editor, isActive, isMobile, isSourceView]))

  useEffect(() => {
    if (!editor || !isMobile || !isActive || !editable || isSourceView) return
    editor.on('selectionUpdate', followMobileCaret)
    editor.on('update', followMobileCaret)
    return () => {
      editor.off('selectionUpdate', followMobileCaret)
      editor.off('update', followMobileCaret)
    }
  }, [editable, editor, followMobileCaret, isActive, isMobile, isSourceView])

  // 普通点击编辑链接；组合键点击直接打开链接。
  useEffect(() => {
    if (!editor || !editorContainerRef.current) return

    const editorElement = editorContainerRef.current

    const openFileInApp = async (path: string) => {
      await useArticleStore.getState().setActiveFilePath(
        path,
        true,
        isMobile ? undefined : { tabOpenMode: 'preview' },
      )
    }

    const editLink = (anchor: HTMLAnchorElement, href: string) => {
      const label = anchor.textContent ?? ''
      if (!label) return

      const from = editor.view.posAtDOM(anchor, 0)
      const to = from + label.length
      document.dispatchEvent(new CustomEvent('tiptap-link-edit', {
        detail: { editor, from, to, label, href },
      }))
    }

    const openLink = async (href: string) => {
      if (href.startsWith(SOURCE_PREFIX)) {
        setRecordSources(href)
        return
      }
      if (href.startsWith('#')) return

      const protocol = getLinkProtocol(href)

      if (protocol === 'file') {
        const filePath = normalizeLocalFilePath(getFilePathFromFileUrl(href))

        if (!filePath) return

        if (isInternalFilePath(filePath)) {
          await openFileInApp(filePath)
          return
        }

        await openLocalPathWithDefaultApp(filePath)
        return
      }

      if (protocol) {
        await openUrl(href)
        return
      }

      const filePath = isRecordTabPath(activeFilePathRef.current) ? '' : useArticleStore.getState().activeFilePath
      const localPath = resolveLocalLinkPath(href, filePath)

      if (!localPath) return

      if (isInternalFilePath(localPath)) {
        await openFileInApp(localPath)
        return
      }

      await openLocalPathWithDefaultApp(localPath)
    }

    let modifiedPointerHandled = false

    const handleModifiedMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || (!event.metaKey && !event.ctrlKey)) return

      const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a')
      if (!anchor || !editor.view.dom.contains(anchor)) return
      const href = anchor.getAttribute('href')?.trim()
      if (!href || href.startsWith('#')) return

      event.preventDefault()
      event.stopPropagation()
      modifiedPointerHandled = true
      void openLink(href).catch(() => {})
    }

    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      const anchor = target.closest<HTMLAnchorElement>('a')
      if (!anchor || !editor.view.dom.contains(anchor)) return
      const href = anchor.getAttribute('href')?.trim()
      if (!href) return
      // Some touch keyboards synthesize a click at the end of a long press.
      // A range crossing a link must retain the native copy/paste controls.
      const selection = isMobile ? editor.view.dom.ownerDocument.getSelection() : null
      if (selection && !selection.isCollapsed && selection.containsNode(anchor, true)
        && !event.metaKey && !event.ctrlKey) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (href.startsWith(SOURCE_PREFIX)) {
        event.preventDefault()
        event.stopPropagation()
        setRecordSources(href)
        return
      }
      const modifiedClick = event.metaKey || event.ctrlKey

      if (modifiedClick) {
        if (href.startsWith('#')) return

        event.preventDefault()
        event.stopPropagation()

        if (!modifiedPointerHandled) {
          void openLink(href).catch(() => {})
        }
        modifiedPointerHandled = false
        return
      }

      const opensLink = isMobile || !editor.isEditable
      if (opensLink && href.startsWith('#')) return

      event.preventDefault()
      event.stopPropagation()

      if (opensLink) {
        void openLink(href).catch(() => {})
      } else {
        editLink(anchor, href)
      }
    }

    const handleCurrentLinkOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ editor?: unknown; href?: unknown }>).detail
      if (!detail || detail.editor !== editor) return
      const href = detail.href
      if (typeof href !== 'string' || !href.trim()) return
      void openLink(href.trim()).catch(() => {})
    }

    editorElement.addEventListener('mousedown', handleModifiedMouseDown, true)
    editorElement.addEventListener('click', handleClick)
    document.addEventListener('tiptap-current-link-open', handleCurrentLinkOpen)

    return () => {
      editorElement.removeEventListener('mousedown', handleModifiedMouseDown, true)
      editorElement.removeEventListener('click', handleClick)
      document.removeEventListener('tiptap-current-link-open', handleCurrentLinkOpen)
    }
  }, [editor, isMobile])

  // Native selection handles can move backwards. Keep the original anchor,
  // head and selection type instead of reconstructing a sorted text range.
  const hasMobileContextSelection = useCallback((context: MobileSelectionContext = mobileContext) => {
    if (!editor || editor.isDestroyed || !editor.isEditable || editor.view.composing || !context) return false
    const { doc, selection } = editor.state
    const saved = mobileSheetSelection.current
    if (saved && (saved.doc !== doc || !saved.selection.eq(selection))) return false
    if (isMobileSelectionContextStale(context, doc.content.size)) return false
    if (context.mode === 'image') {
      return selection instanceof NodeSelection && selection.from === context.pos && selection.node.type.name === 'image'
    }
    if (context.mode === 'table') return selection.from === context.from && editor.isActive('table')
    return selection.from === context.from && selection.to === context.to
  }, [editor, mobileContext])

  useLayoutEffect(() => {
    if (!mobileSheetMode || !editor || editor.isDestroyed) {
      mobileSheetSelection.current = null
      return
    }
    const { doc, selection } = editor.state
    mobileSheetSelection.current = { doc, selection }
  }, [editor, mobileSheetMode])

  const updateMobileContext = useCallback(() => {
    if (!editor || editor.isDestroyed || !isMobile || !isActive || isSourceView || editor.view.composing) return
    const { doc, selection } = editor.state
    const saved = mobileSheetSelection.current
    if (saved) {
      if (saved.doc === doc && selection.eq(saved.selection)) return
      setMobileSheetMode(null)
    }
    const { from, to } = selection
    const selectedNode = selection instanceof NodeSelection ? selection.node : null
    const actions = getMobileActiveFormats(editor.state)
    setMobileWritingActiveActions(previous =>
      previous.length === actions.length && actions.every((action, index) => previous[index] === action)
        ? previous : actions)

    if (selectedNode?.type.name === 'image') {
      const nextContext = buildMobileSelectionContext({
        mode: 'image',
        pos: from,
        src: selectedNode.attrs.relativeSrc || selectedNode.attrs.src || '',
        alt: selectedNode.attrs.alt || '',
      }) as MobileSelectionContext
      setImageSrcDraft(selectedNode.attrs.relativeSrc || selectedNode.attrs.src || '')
      setImageAltDraft(selectedNode.attrs.alt || '')
      setMobileContext(nextContext)
      return
    }

    // Bound the preview work while dragging across a long document.
    const previewText = selection instanceof TextSelection && !selection.empty
      ? doc.textBetween(from, Math.min(to, from + 128), ' ').trim() : ''
    if (from !== to && previewText) {
      const nextContext = buildMobileSelectionContext({
        mode: 'text',
        from,
        to,
        previewText,
      }) as MobileSelectionContext
      setMobileContext(nextContext)
      return
    }

    if (editor.isActive('table')) {
      const nextContext = buildMobileSelectionContext({
        mode: 'table',
        from,
      }) as MobileSelectionContext
      setMobileContext(nextContext)
      return
    }

    setMobileContext(null)
  }, [editor, isActive, isMobile, isSourceView])

  const runMobileWritingAction = useCallback((action: string) => {
    if (!editor || editor.isDestroyed || !editor.isEditable || editor.view.composing || !isActiveRef.current) return

    const closeSheet = () => setMobileSheetMode(null)
    const openSheet = (mode: Exclude<MobileSheetMode, null>) => {
      setMobileSheetMode(mode)
    }
    const runCommand = (command: () => boolean) => {
      command()
      closeSheet()
      updateMobileContext()
    }

    const colorAction = /^(text-color|highlight-color):(.+)$/.exec(action)
    if (colorAction) {
      const mark = colorAction[1] === 'text-color' ? 'textColor' : 'highlight'
      const color = normalizeTextColor(colorAction[2])
      if (colorAction[2] !== 'clear' && !color) return
      const saved = mobileSheetSelection.current
      if (!saved || saved.doc !== editor.state.doc || !saved.selection.eq(editor.state.selection)) {
        closeSheet()
        return
      }
      runCommand(() => {
        const chain = mobileChain(editor)
        return color ? chain.setMark(mark, { color }).run() : chain.unsetMark(mark).run()
      })
      return
    }

    switch (action) {
      case 'open-insert':
        openSheet('insert')
        return
      case 'open-ai-write':
        openSheet('ai-write')
        return
      case 'open-ai-custom':
        openSheet('ai-custom')
        return
      case 'open-mobile-more':
        openSheet('mobile-more')
        return
      case 'open-format-sheet':
        openSheet('format')
        return
      case 'undo':
        runCommand(() => hasMobileRecordFormat ? editor.commands.undo() : mobileChain(editor).undo().run())
        return
      case 'redo':
        runCommand(() => hasMobileRecordFormat ? editor.commands.redo() : mobileChain(editor).redo().run())
        return
      case 'toggle-heading-2':
      case 'insert-heading-2':
      case 'format-heading-2':
        runCommand(() => mobileChain(editor).toggleHeading({ level: 2 }).run())
        return
      case 'format-heading-1':
        runCommand(() => mobileChain(editor).toggleHeading({ level: 1 }).run())
        return
      case 'format-heading-3':
        runCommand(() => mobileChain(editor).toggleHeading({ level: 3 }).run())
        return
      case 'format-paragraph':
        runCommand(() => mobileChain(editor).setParagraph().run())
        return
      case 'toggle-task-list':
      case 'insert-task-list':
        runCommand(() => mobileChain(editor).toggleTaskList().run())
        return
      case 'toggle-blockquote':
      case 'insert-blockquote':
        runCommand(() => mobileChain(editor).toggleBlockquote().run())
        return
      case 'insert-bullet-list':
        runCommand(() => mobileChain(editor).toggleBulletList().run())
        return
      case 'insert-ordered-list':
        runCommand(() => mobileChain(editor).toggleOrderedList().run())
        return
      case 'insert-code-block':
        runCommand(() => mobileChain(editor).toggleCodeBlock().run())
        return
      case 'insert-horizontal-rule':
        runCommand(() => mobileChain(editor).setHorizontalRule().run())
        return
      case 'insert-table':
        runCommand(() => mobileChain(editor).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())
        return
      case 'insert-image':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-image', { detail: { editor } }))
        return
      case 'format-bold':
        runCommand(() => mobileChain(editor).toggleBold().run())
        return
      case 'format-italic':
        runCommand(() => mobileChain(editor).toggleItalic().run())
        return
      case 'format-highlight':
        runCommand(() => mobileChain(editor).toggleHighlight().run())
        return
      case 'ai-continue':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-ai-continue', { detail: { suppressKeyboard: true } }))
        return
      case 'ai-generate-section':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-ai-generate', { detail: { action: 'section', suppressKeyboard: true } }))
        return
      case 'ai-generate-summary':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-ai-generate', { detail: { action: 'summary', suppressKeyboard: true } }))
        return
      case 'ai-generate-custom':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-ai-generate', {
          detail: { action: 'custom', instruction: customAiInstruction, suppressKeyboard: true },
        }))
        return
      case 'open-search-replace':
        closeSheet()
        openSearchReplace()
        return
      case 'toggle-outline':
        closeSheet()
        setMobileOutlineOpen((prev) => !prev)
        return
      case 'insert-inline-math':
      case 'insert-block-math':
        closeSheet()
        openMathEditor(editor, action === 'insert-inline-math' ? 'inline' : 'block')
        return
      case 'insert-mermaid':
      case 'insert-mermaid-flowchart':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'flowchart' } }))
        return
      case 'insert-mermaid-sequence':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'sequence' } }))
        return
      case 'insert-mermaid-gantt':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'gantt' } }))
        return
      case 'insert-mermaid-class':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'classDiagram' } }))
        return
      case 'insert-mermaid-state':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'stateDiagram' } }))
        return
      case 'insert-mermaid-pie':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'pie' } }))
        return
      case 'insert-mermaid-er':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'er' } }))
        return
      case 'insert-mermaid-journey':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'journey' } }))
        return
      default:
        return
    }
  }, [
    customAiInstruction,
    editor,
    hasMobileRecordFormat,
    openSearchReplace,
    updateMobileContext,
  ])

  const submitMobileCustomAiInstruction = useCallback(() => {
    runMobileWritingAction('ai-generate-custom')
  }, [runMobileWritingAction])

  const runMobileEditorAction = useCallback((action: string) => {
    if (!editor || editor.isDestroyed || !editor.isEditable || !isActiveRef.current || isSourceViewRef.current) return
    if (editor.view.composing) {
      toast({ title: tTools('composition') })
      return
    }
    const saved = mobileSheetSelection.current
    if (saved && (saved.doc !== editor.state.doc || !saved.selection.eq(editor.state.selection))) {
      setMobileSheetMode(null)
      return
    }

    if (mobileContext && !hasMobileContextSelection() && action !== 'undo' && action !== 'redo') return
    switch (action) {
      case 'bold':
        mobileChain(editor).toggleBold().run()
        return
      case 'highlight':
        mobileChain(editor).toggleHighlight().run()
        return
      case 'ai':
        if (!hasMobileRecordFormat) setMobileSheetMode(mobileContext ? 'ai' : 'ai-write')
        return
      case 'more':
        setMobileSheetMode(mobileContext?.mode === 'table' ? 'table-more' : 'mobile-more')
        return
      case 'image-preview':
        if (mobileContext?.mode === 'image') {
          const node = editor.view.nodeDOM(mobileContext.pos)
          if (node instanceof Element) previewEditorImage(editor.view.dom, node)
        }
        return
      case 'image-src':
        setMobileSheetMode('image-src')
        return
      case 'image-alt':
        setMobileSheetMode('image-alt')
        return
      case 'delete-image':
        if (mobileContext?.mode === 'image') {
          mobileChain(editor).deleteRange({ from: mobileContext.pos, to: mobileContext.pos + 1 }).run()
          updateMobileContext()
        }
        return
      case 'add-row':
        if (hasMobileContextSelection()) {
          mobileChain(editor).addRowAfter().run()
          updateMobileContext()
        }
        return
      case 'add-column':
        if (hasMobileContextSelection()) {
          mobileChain(editor).addColumnAfter().run()
          updateMobileContext()
        }
        return
      case 'align':
        setMobileSheetMode('table-align')
        return
      case 'ai-polish':
        if (hasMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.polish()
        }
        return
      case 'ai-concise':
        if (hasMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.concise()
        }
        return
      case 'ai-expand':
        if (hasMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.expand()
        }
        return
      case 'italic':
        mobileChain(editor).toggleItalic().run()
        return
      case 'underline':
        mobileChain(editor).toggleUnderline().run()
        return
      case 'strike':
        mobileChain(editor).toggleStrike().run()
        return
      case 'code':
        mobileChain(editor).toggleCode().run()
        return
      case 'blockquote':
        mobileChain(editor).toggleBlockquote().run()
        return
      case 'bulletList':
        mobileChain(editor).toggleBulletList().run()
        return
      case 'orderedList':
        mobileChain(editor).toggleOrderedList().run()
        return
      case 'taskList':
        mobileChain(editor).toggleTaskList().run()
        return
      case 'codeBlock':
        mobileChain(editor).toggleCodeBlock().run()
        return
      case 'align-left':
        if (hasMobileContextSelection()) mobileChain(editor).setCellAttribute('align', 'left').run()
        return
      case 'align-center':
        if (hasMobileContextSelection()) mobileChain(editor).setCellAttribute('align', 'center').run()
        return
      case 'align-right':
        if (hasMobileContextSelection()) mobileChain(editor).setCellAttribute('align', 'right').run()
        return
      case 'add-row-before':
        if (hasMobileContextSelection()) mobileChain(editor).addRowBefore().run()
        return
      case 'add-row-after':
        if (hasMobileContextSelection()) mobileChain(editor).addRowAfter().run()
        return
      case 'add-column-before':
        if (hasMobileContextSelection()) mobileChain(editor).addColumnBefore().run()
        return
      case 'add-column-after':
        if (hasMobileContextSelection()) mobileChain(editor).addColumnAfter().run()
        return
      case 'delete-row':
        if (hasMobileContextSelection()) mobileChain(editor).deleteRow().run()
        return
      case 'delete-column':
        if (hasMobileContextSelection()) mobileChain(editor).deleteColumn().run()
        return
      case 'delete-table':
        if (hasMobileContextSelection()) mobileChain(editor).deleteTable().run()
        return
      default:
        runMobileWritingAction(action)
        return
    }
  }, [
    editor,
    hasMobileRecordFormat,
    mobileContext,
    runMobileWritingAction,
    tTools,
    hasMobileContextSelection,
    updateMobileContext,
  ])

  const submitMobileImageSrc = useCallback(() => {
    if (!editor || !mobileContext || mobileContext.mode !== 'image') return
    if (!hasMobileContextSelection(mobileContext)) return

    mobileChain(editor).updateAttributes('image', {
      src: imageSrcDraft.trim(),
      relativeSrc: imageSrcDraft.trim(),
    }).run()
    setMobileSheetMode(null)
    updateMobileContext()
  }, [editor, imageSrcDraft, mobileContext, hasMobileContextSelection, updateMobileContext])

  const submitMobileImageAlt = useCallback(() => {
    if (!editor || !mobileContext || mobileContext.mode !== 'image') return
    if (!hasMobileContextSelection(mobileContext)) return

    mobileChain(editor).updateAttributes('image', {
      alt: imageAltDraft.trim(),
    }).run()
    setMobileSheetMode(null)
    updateMobileContext()
  }, [editor, imageAltDraft, mobileContext, hasMobileContextSelection, updateMobileContext])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !isMobile || !isActive || isSourceView) return
    const dom = editor.view.dom
    let frame = 0
    const refresh = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        updateMobileContext()
      })
    }
    refresh()
    editor.on('transaction', refresh)
    dom.addEventListener('compositionend', refresh)
    return () => {
      cancelAnimationFrame(frame)
      editor.off('transaction', refresh)
      dom.removeEventListener('compositionend', refresh)
    }
  }, [activeFilePath, editor, isActive, isMobile, isSourceView, updateMobileContext])

  useEffect(() => {
    if (!editor || isSourceView) return

    const quoteMarkType = editor.state.schema.marks.quote
    if (!quoteMarkType) return

    let tr = editor.state.tr
    let changed = false

    editor.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (node.marks.some((mark) => mark.type === quoteMarkType)) {
        tr = tr.removeMark(pos, pos + node.nodeSize, quoteMarkType)
        changed = true
      }
      return true
    })

    const quoteToRestore = pendingQuote
    if (quoteToRestore && shouldRestorePendingQuote(quoteToRestore, activeFilePath, editor.state.doc.content.size)) {
      tr = tr.addMark(quoteToRestore.from, quoteToRestore.to, quoteMarkType.create())
      changed = true
    }

    if (changed) {
      editor.view.dispatch(tr)
    }
  }, [editor, pendingQuote, activeFilePath, isSourceView])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !isMobile) return

    const editorDom = editor.view.dom
    const handleMobileImageClick = (event: Event) => {
      const selection = editorDom.ownerDocument.getSelection()
      if (selection && !selection.isCollapsed && !(editor.state.selection instanceof NodeSelection)) return
      const target = event.target as HTMLElement | null
      if (!target || target.tagName !== 'IMG' || target.closest('a')) return
      if (!editor.isEditable || (event instanceof MouseEvent && event.detail === 2)) {
        previewEditorImage(editorDom, target)
        return
      }

      const pos = editor.view.posAtDOM(target, 0)
      if (editor.view.composing || editor.state.doc.nodeAt(pos)?.type.name !== 'image') return
      editor.commands.setNodeSelection(pos)
      updateMobileContext()
    }

    editorDom.addEventListener('click', handleMobileImageClick)
    return () => {
      editorDom.removeEventListener('click', handleMobileImageClick)
    }
  }, [editor, isMobile, updateMobileContext])

  // Auto scroll to bottom when content changes and autoScroll is enabled
  useEffect(() => {
    if (!editor) return

    // Use requestAnimationFrame to avoid infinite loop
    let isScrolling = false
    let frame: number | null = null
    const isCurrentOperation = captureEditorOperation()

    const scrollToBottom = () => {
      if (!isCurrentOperation() || !autoScrollRef.current || isScrolling) return
      isScrolling = true

      frame = requestAnimationFrame(() => {
        frame = null
        try {
          if (!isCurrentOperation()) return
          const scrollContainer = scrollContainerRef.current
          if (scrollContainer) {
            scrollContainer.scrollTop = scrollContainer.scrollHeight
          }
          if (editorContainerRef.current) {
            const proseMirror = editorContainerRef.current.querySelector('.ProseMirror') as HTMLElement
            if (proseMirror) {
              proseMirror.scrollTop = proseMirror.scrollHeight
            }
          }
        } finally {
          isScrolling = false
        }
      })
    }

    // Listen to editor updates
    editor.on('update', scrollToBottom)

    return () => {
      editor.off('update', scrollToBottom)
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [activeFilePath, captureEditorOperation, editor, isActive])

  const uploadEditorImages = useCallback(async (
    placeholder: ReturnType<typeof createUploadPlaceholder>,
    files: File[],
    isCurrent: () => boolean,
    options?: { localOnly?: boolean; alt?: string; replace?: boolean },
  ) => {
    if (!isCurrent() || !editor?.isEditable || placeholder.position() === undefined) return
    const path = activeFilePathRef.current
    const uploads = await Promise.allSettled(files.map(async file => {
      const preview = placeholder.preview(file, tImage('preparing'))
      const report = (stage: ImageUploadStage) => preview.update(tImage(stage))
      while (true) {
        try {
          const result = options?.localOnly && path
            ? await saveImageToEditor(file, path, report)
            : await handleImageUpload(file, path, report)
          preview.update(tImage('done'), 'done')
          return { result, take: preview.take, alt: options?.alt ?? file.name }
        } catch (error) {
          preview.update(tImage('failed'), 'failed')
          if (files.length !== 1 || !isCurrent() || !editor.isEditable
            || !await preview.offerRetry(tImage('retry'), tImage('dismiss'))
            || !isCurrent() || !editor.isEditable || placeholder.position() === undefined) throw error
          preview.update(tImage('preparing'))
        }
      }
    }))

    const completed = uploads.flatMap(upload => upload.status === 'fulfilled' ? [upload.value] : [])
    // Inserting mid-composition splits the IME's history and makes undo
    // restore provisional text. Keep the mapped preview until the IME settles.
    while (completed.length && isCurrent() && editor.view.composing) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }
    if (!isCurrent() || !editor.isEditable) return
    const position = placeholder.position()
    if (position === undefined) return
    const replacement = placeholder.replacement()
    if (options?.replace && !replacement) return
    const previousImage = options?.replace && replacement ? editor.state.doc.nodeAt(replacement.from) : null
    if (options?.replace && previousImage?.type.name !== 'image') return
    if (completed.length) {
      // Hand previews to the node views during this dispatch only.
      // The document and its undo history only receive permanent URLs.
      try {
        for (const { result, take } of completed) {
          const queue = uploadPreviewsRef.current.get(result.src) ?? []
          queue.push(take)
          uploadPreviewsRef.current.set(result.src, queue)
        }
        const inserted = editor.chain()
          .command(placeholder.removeOnInsert)
          .insertContentAt(replacement ?? position, completed.map(({ result, alt }) => ({
            type: 'image',
            attrs: {
              src: result.src,
              relativeSrc: result.relativePath,
              alt: previousImage?.attrs.alt || alt,
              ...(previousImage ? { width: previousImage.attrs.width, title: previousImage.attrs.title } : {}),
            },
          })), { updateSelection: false })
          .run()
        if (!inserted) throw new Error(tImage('uploadFailed'))
        editor.view.dispatch(closeHistory(editor.state.tr))
      } finally {
        uploadPreviewsRef.current.clear()
      }
    }
    const failure = uploads.find(upload => upload.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
    return completed[0]?.result
  }, [editor, tImage])

  // Handle image paste and file drop
  useEffect(() => {
    // Check if editor is fully initialized
    if (!editor || editor.isDestroyed) return

    const handlePaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !editor.isEditable) return
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="false"]')) return
      const isCurrentOperation = captureEditorOperation()
      if (!isCurrentOperation()) return
      const clipboardData = event.clipboardData
      if (!clipboardData) return

      // Spreadsheet apps commonly attach a bitmap preview alongside the HTML table.
      // Prefer the editable table instead of treating that preview as an image paste.
      if (/<table(?:\s|>)/i.test(clipboardData.getData('text/html'))) return
      if (editor.state.selection.$from.parent.type.spec.code && clipboardData.getData('text/plain')) return

      const files = clipboardData.files
      if (files.length === 0) return

      const imageFiles = Array.from(files).filter(file => file.type.startsWith('image/'))
      if (imageFiles.length === 0) return

      // Handle file data before ProseMirror can also insert the HTML image.
      event.preventDefault()
      event.stopImmediatePropagation()
      const { from, to } = editor.state.selection
      const placeholder = createUploadPlaceholder(editor, from, to)
      editorOperationCleanupsRef.current.add(placeholder.remove)

      void uploadEditorImages(placeholder, imageFiles, isCurrentOperation)
        .catch(error => {
          if (!isCurrentOperation()) return
          toast({
            title: tImage('failed'),
            description: error instanceof Error ? error.message : undefined,
            variant: 'destructive',
          })
        })
        .finally(() => {
          placeholder.remove()
          editorOperationCleanupsRef.current.delete(placeholder.remove)
        })
    }

    const handleDrop = (event: DragEvent) => {
      const isCurrentOperation = captureEditorOperation()
      if (!isCurrentOperation()) return
      const targetFilePath = activeFilePathRef.current
      const dataTransfer = event.dataTransfer
      if (!dataTransfer) return

      const hasCanvas = hasCanvasDragData(dataTransfer)
      const hasDroppedFiles =
        hasCanvas ||
        hasFileManagerDragData(dataTransfer) ||
        dataTransfer.files.length > 0 ||
        getFileUrlsFromDataTransfer(dataTransfer).length > 0
      if (!hasDroppedFiles) return

      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      clearEditorNativeDropCursor(editor)

      const droppedFiles = Array.from(dataTransfer.files || [])
      const droppedImageFiles = droppedFiles.filter(file =>
        file.type.startsWith('image/') || INTERNAL_IMAGE_FILE_PATH_RE.test(file.name)
      )
      const pos = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
      const insertPos = pos?.pos || editor.state.selection.from

      if (hasCanvas) {
        setIsCanvasDragOver(false)
        setIsCanvasDropPending(true)
      }
      const placeholder = createUploadPlaceholder(editor, insertPos)
      editorOperationCleanupsRef.current.add(placeholder.remove)

      void (async () => {
        if (hasCanvas) {
          const canvasId = getCanvasDragId(dataTransfer)
          const project = canvasId ? await getCanvasProject(canvasId) : null
          if (!isCurrentOperation()) return
          const activeFilePath = targetFilePath
          if (!project || !activeFilePath) throw new Error('无法读取画布或当前 Markdown 文件')
          const safeTitle = project.title.replace(/[\\/:*?"<>|]/g, '-').trim() || 'NoteGen-Canvas'
          const imageFile = await canvasDocumentToPngFile(project.document, `${safeTitle}.png`)
          if (!isCurrentOperation()) return
          setIsCanvasDropPending(false)
          const result = await uploadEditorImages(placeholder, [imageFile], isCurrentOperation, {
            localOnly: true, alt: project.title,
          })
          if (!result || !isCurrentOperation()) return
          toast({
            title: t('canvasDrop.success'),
            description: t('canvasDrop.successDescription', { path: result.relativePath }),
          })
          return
        }

        if (droppedImageFiles.length > 0 && droppedImageFiles.length === droppedFiles.length) {
          await uploadEditorImages(placeholder, droppedImageFiles, isCurrentOperation)
          return
        }

        const links = await getDroppedFileMarkdownLinks(dataTransfer, targetFilePath)
        if (!isCurrentOperation()) return
        const position = placeholder.position()
        if (position === undefined) return
        placeholder.remove()
        const droppedFileNames = droppedFiles
          .map(file => file.name.trim())
          .filter(Boolean)

        if (links.length === 0) {
          if (droppedFileNames.length > 0) {
            editor.chain()
              .focus()
              .insertContentAt(
                position,
                droppedFileNames.map(escapeMarkdownText).join('\n'),
                { contentType: 'markdown' }
              )
              .run()
            return
          }

          toast({
            title: '无法获取文件路径',
            description: '当前拖拽来源没有提供真实文件路径，无法生成可打开的链接。',
            variant: 'destructive',
          })
          return
        }

        const markdown = links.join('\n')

        editor.chain()
          .focus()
          .insertContentAt(position, markdown, { contentType: 'markdown' })
          .run()
      })().catch(error => {
        if (!isCurrentOperation()) return
        toast({
          title: hasCanvas
            ? t('canvasDrop.failed')
            : droppedImageFiles.length > 0
              ? tImage('failed')
              : '插入文件链接失败',
          description: error instanceof Error ? error.message : undefined,
          variant: 'destructive',
        })
      }).finally(() => {
        placeholder.remove()
        editorOperationCleanupsRef.current.delete(placeholder.remove)
        if (hasCanvas && isCurrentOperation()) setIsCanvasDropPending(false)
      })
    }

    // Add event listeners to editor DOM element
    // Check if editor is fully initialized first
    if (editor.isDestroyed) return
    const dom = editor.view.dom
    dom.addEventListener('paste', handlePaste as EventListener, true)
    dom.addEventListener('drop', handleDrop as EventListener, true)

    return () => {
      dom.removeEventListener('paste', handlePaste as EventListener, true)
      dom.removeEventListener('drop', handleDrop as EventListener, true)
    }
  }, [captureEditorOperation, editor, t, tImage, uploadEditorImages])

  // Use the same Markdown clipboard content for copy and cut.
  useEffect(() => {
    // Check if editor is fully initialized
    if (!editor || editor.isDestroyed) return

    const handleCopyOrCut = (event: ClipboardEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-editing-math]')) return
      if (editor.isDestroyed) return
      const isCut = event.type === 'cut'
      if (isCut) {
        if (event.defaultPrevented || !editor.isEditable) return
        // Embedded inputs and non-editable node views own their native selection.
        const target = event.target
        if (target instanceof Element && target.closest('input, textarea, [contenteditable="false"]')) return
      }
      const { selection } = editor.state
      const { from, to } = selection

      // If there's no selection, let browser handle the default copy
      if (from === to) {
        return
      }

      // Check if markdown extension is available
      if (!editor.markdown) {
        return
      }

      const slice = editor.state.doc.slice(from, to)
      const plainTextTable = getPlainTextTableClipboardContent(slice)
      const clipboardText = plainTextTable ?? serializeMarkdownSelection(editor.markdown, selection, slice)

      // Write Markdown to clipboard
      if (event.clipboardData) {
        // Copy already has ProseMirror's HTML. Cut runs in capture phase
        // before the native handler, so supply the same slice ourselves.
        if (isCut && plainTextTable === null && hasEmptyParagraph(slice)) {
          try {
            const { dom } = editor.view.serializeForClipboard(selection.content())
            event.clipboardData.setData('text/html', dom.innerHTML)
          } catch {
            // Continue with Markdown if the webview rejects rich clipboard data.
          }
        }
        event.clipboardData.setData('text/plain', clipboardText)
        event.preventDefault()
        if (isCut) {
          editor.view.dispatch(
            editor.state.tr.deleteSelection().setMeta('uiEvent', 'cut').scrollIntoView()
          )
        }
      }
    }

    const dom = editor.view.dom
    dom.addEventListener('copy', handleCopyOrCut as EventListener)
    // Run before ProseMirror's default cut handler deletes the selected content.
    dom.addEventListener('cut', handleCopyOrCut as EventListener, true)

    return () => {
      dom.removeEventListener('copy', handleCopyOrCut as EventListener)
      dom.removeEventListener('cut', handleCopyOrCut as EventListener, true)
    }
  }, [editor])

  // Leave the original selection intact until a complete result can replace it
  // in one transaction. Cancelling or leaving the note never needs a late write.
  const suggestionRequestRef = useRef<AbortController | null>(null)
  const runSelectionAiAction = useCallback(async (
    type: 'polish' | 'concise' | 'expand' | 'translate',
    request: (text: string, onChunk: (chunk: string) => void, signal: AbortSignal, onThinking: (text: string) => void) => Promise<void>,
  ) => {
    if (!editor || editor.isDestroyed || editor.view.composing || !editor.isEditable || !isActiveRef.current) return
    const { from, to } = editor.state.selection
    const selectedText = editor.state.doc.textBetween(from, to)
    if (!selectedText.trim()) return
    suggestionRequestRef.current?.abort()
    const controller = new AbortController()
    suggestionRequestRef.current = controller
    const dom = editor.view.dom
    const cancel = () => controller.abort()
    dom.addEventListener('compositionstart', cancel)
    const isCurrentOperation = captureEditorOperation(controller)
    const target = trackEditorRange(editor, from, to, () => controller.abort())
    editorOperationCleanupsRef.current.add(target.dispose)
    let accumulatedResult = ''
    let completed = false
    try {
      const initialCoords = editor.view.coordsAtPos(to)
      emitter.emit('start-ai-streaming', {
        originalText: selectedText, originalPreserved: true, type, position: initialCoords, controller,
      })
      await request(selectedText, chunk => {
        if (controller.signal.aborted || !isCurrentOperation()) return
        const range = target.range()
        if (!range) { controller.abort(); return }
        accumulatedResult += chunk
        emitter.emit('update-ai-streaming-content', {
          suggestedText: accumulatedResult, position: editor.view.coordsAtPos(range.to),
        })
      }, controller.signal, thinkingText => {
        if (!controller.signal.aborted && isCurrentOperation()) {
          emitter.emit('update-ai-thinking-content', { thinkingText, position: initialCoords })
        }
      })
      if (controller.signal.aborted || !isCurrentOperation() || editor.view.composing) return
      const range = target.range()
      if (!range || !accumulatedResult.trim()) return
      target.dispose()
      const before = editor.state.doc
      const sizeWithoutSelection = before.content.size - (range.to - range.from)
      const replaced = editor.chain()
        .command(({ tr }) => { closeHistory(tr); return true })
        .insertContentAt(range, accumulatedResult, { contentType: 'markdown' })
        .run()
      if (!replaced) return
      editor.view.dispatch(closeHistory(editor.state.tr))
      const generatedRange = getInsertedContentRange(editor, range.from, sizeWithoutSelection)
      completed = true
      emitter.emit('ai-streaming-complete', {
        before, originalText: selectedText, suggestedText: accumulatedResult, type,
        position: getEditorPositionRect(editor, generatedRange.to), generatedRange,
      })
    } catch (error) {
      if (isCurrentOperation() && !controller.signal.aborted) console.error('Selection AI request failed:', error)
    } finally {
      dom.removeEventListener('compositionstart', cancel)
      target.dispose()
      editorOperationCleanupsRef.current.delete(target.dispose)
      editorRequestsRef.current.delete(controller)
      // An empty/failed/cancelled response closes the streaming UI without
      // touching the preserved original. Successful suggestions keep their UI.
      if (suggestionRequestRef.current === controller) {
        suggestionRequestRef.current = null
        if (!completed && isCurrentOperation()) emitter.emit('ai-streaming-complete')
      }
    }
  }, [captureEditorOperation, editor])

  const handleAIPolish = useCallback(() => runSelectionAiAction('polish', fetchAiPolishStream), [runSelectionAiAction])
  const handleAIConcise = useCallback(() => runSelectionAiAction('concise', fetchAiConciseStream), [runSelectionAiAction])
  const handleAIExpand = useCallback(() => runSelectionAiAction('expand', fetchAiExpandStream), [runSelectionAiAction])
  const handleAITranslate = useCallback((language: string) => runSelectionAiAction('translate',
    (text, onChunk, signal, onThinking) => fetchAiTranslateStream(text, language, onChunk, signal, onThinking)), [runSelectionAiAction])

  useEffect(() => {
    aiActionHandlersRef.current = {
      polish: handleAIPolish,
      concise: handleAIConcise,
      expand: handleAIExpand,
      translate: handleAITranslate,
    }
  }, [handleAIPolish, handleAIConcise, handleAIExpand, handleAITranslate])

  useEffect(() => {
    if (!editor || !editable || !isActive || isSourceView || !/\.md$/i.test(activeFilePath)) return
    const insert = (request: Events['editor-insert-generated-images']) => {
      if (request.inserted || request.path !== activeFilePath || editor.isDestroyed || !editor.isEditable) return
      const position = request.position === 'start' ? 0 : request.position === 'end'
        ? editor.state.doc.content.size : editor.state.selection.from
      editor.view.dispatch(closeHistory(editor.state.tr))
      const before = editor.state.doc
      let firstImage: number | undefined
      request.inserted = editor.chain()
        .insertContentAt(position, request.images.map(attrs => ({ type: 'image', attrs })), { updateSelection: false })
        .command(({ tr }) => {
          // At document boundaries ProseMirror wraps inline images in a paragraph.
          tr.mapping.maps[0]?.forEach((_oldFrom, _oldTo, from, to) => {
            tr.doc.nodesBetween(from, to, (node, pos) => {
              if (node.type.name === 'image') firstImage ??= pos
              return firstImage === undefined
            })
          })
          return true
        })
        .run() && editor.state.doc !== before
      editor.view.dispatch(closeHistory(editor.state.tr))
      if (request.inserted) revealVisualChange(firstImage ?? position)
    }
    emitter.on('editor-insert-generated-images', insert)
    return () => emitter.off('editor-insert-generated-images', insert)
  }, [activeFilePath, editable, editor, isActive, isSourceView, revealVisualChange])

  const [generationPanel, setGenerationPanel] = useState<{ path: string; minimized: boolean }>()
  useEffect(() => {
    if (!isActive || !editor || !editable) return
    const open = (event: Event) => {
      if ((event as CustomEvent<CoreEditor>).detail === editor) {
        setGenerationPanel({ path: activeFilePath, minimized: false })
      }
    }
    document.addEventListener('tiptap-generate-image', open)
    return () => document.removeEventListener('tiptap-generate-image', open)
  }, [editor, isActive, editable, activeFilePath])

  const insertImageAtSelection = useCallback(async (replace = false) => {
    if (!editor || editor.isDestroyed) return
    const isCurrentOperation = captureEditorOperation()
    if (!isCurrentOperation()) return

    const { from, to } = editor.state.selection
    const placeholder = createUploadPlaceholder(editor, from, replace ? to : from)
    editorOperationCleanupsRef.current.add(placeholder.remove)

    try {
      let fileObject: File | null = null

      if (isMobile) {
        fileObject = (await pickImagesFromPhotoLibrary())[0] || null
      } else {
        const file = await open({
          multiple: false,
          filters: [
            {
              name: 'Images',
              extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'],
            },
          ],
        })

        if (!isCurrentOperation()) return
        if (typeof file === 'string') {
          const fileData = await readFile(file)
          const ext = file.split('.').pop() || 'png'
          const fileName = file.split(/[\\/]/).pop() || `image.${ext}`
          const arrayBuffer = new Uint8Array(fileData).buffer
          fileObject = new File([arrayBuffer], fileName, { type: getEditorImageMimeType(fileName) })
        }
      }

      if (!isCurrentOperation()) return
      if (fileObject) await uploadEditorImages(placeholder, [fileObject], isCurrentOperation, { replace })
    } catch (error) {
      if (!isCurrentOperation()) return
      toast({
        title: tImage('failed'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      })
    } finally {
      placeholder.remove()
      editorOperationCleanupsRef.current.delete(placeholder.remove)
    }
  }, [captureEditorOperation, editor, isMobile, tImage, uploadEditorImages])

  useEffect(() => {
    if (!isActive) return

    const handleInsertImage = (event: Event) => {
      const target = (event as CustomEvent<{ editor?: CoreEditor }>).detail?.editor
      if (target && target !== editor) return
      void insertImageAtSelection()
    }

    document.addEventListener('tiptap-insert-image', handleInsertImage)
    return () => {
      document.removeEventListener('tiptap-insert-image', handleInsertImage)
    }
  }, [editor, insertImageAtSelection, isActive])

  useEffect(() => {
    editorShortcutHandlersRef.current = {
      undo: (targetEditor) => targetEditor.chain().focus().undo().run(),
      redo: (targetEditor) => targetEditor.chain().focus().redo().run(),
      moveBlockUp: targetEditor => moveBlock(targetEditor, -1),
      moveBlockDown: targetEditor => moveBlock(targetEditor, 1),
      formatCjk,
      setParagraph: (targetEditor) => targetEditor.chain().focus().setParagraph().run(),
      toggleHeading1: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 1 }).run(),
      toggleHeading2: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 2 }).run(),
      toggleHeading3: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 3 }).run(),
      toggleHeading4: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 4 }).run(),
      toggleHeading5: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 5 }).run(),
      toggleHeading6: (targetEditor) => targetEditor.chain().focus().toggleHeading({ level: 6 }).run(),
      openSearch: () => {
        openSearchReplace()
        return true
      },
      openSlashCommand: (targetEditor) => targetEditor.commands.triggerSlashCommand(),
      toggleOutline: () => {
        if (isMobile) {
          setMobileOutlineOpen((prev) => !prev)
        } else {
          onToggleOutline?.()
        }
        return true
      },
      collapseAllHeadings: (targetEditor) => setHeadingsFolded(targetEditor, true),
      expandAllHeadings: (targetEditor) => setHeadingsFolded(targetEditor, false),
      toggleBold: (targetEditor) => targetEditor.chain().focus().toggleBold().run(),
      toggleItalic: (targetEditor) => targetEditor.chain().focus().toggleItalic().run(),
      toggleStrike: (targetEditor) => targetEditor.chain().focus().toggleStrike().run(),
      toggleUnderline: (targetEditor) => targetEditor.chain().focus().toggleUnderline().run(),
      toggleInlineCode: (targetEditor) => targetEditor.chain().focus().toggleCode().run(),
      toggleHighlight: (targetEditor) => toggleCodeLineStyle(targetEditor) || targetEditor.chain().focus().toggleHighlight().run(),
      openLinkInput: () => {
        setOpenLinkInputSignal((value) => value + 1)
        return true
      },
      toggleBlockquote: (targetEditor) => targetEditor.chain().focus().toggleBlockquote().run(),
      toggleBulletList: (targetEditor) => targetEditor.chain().focus().toggleBulletList().run(),
      toggleOrderedList: (targetEditor) => targetEditor.chain().focus().toggleOrderedList().run(),
      toggleTaskList: (targetEditor) => targetEditor.chain().focus().toggleTaskList().run(),
      toggleCodeBlock: (targetEditor) => targetEditor.chain().focus().toggleCodeBlock().run(),
      openAiMenu: () => {
        setOpenAiMenuSignal((value) => value + 1)
        return true
      },
      aiContinue: () => {
        document.dispatchEvent(new CustomEvent('tiptap-ai-continue'))
        return true
      },
      aiPolish: () => {
        void aiActionHandlersRef.current.polish()
        return true
      },
      aiConcise: () => {
        void aiActionHandlersRef.current.concise()
        return true
      },
      aiExpand: () => {
        void aiActionHandlersRef.current.expand()
        return true
      },
      aiTranslate: () => {
        setOpenTranslateMenuSignal((value) => value + 1)
        return true
      },
      acceptAiSuggestion: () => {
        if (!isAiSuggestionShortcutVisible()) {
          return false
        }
        emitter.emit('accept-ai-suggestion')
        return true
      },
      rejectAiSuggestion: () => {
        if (!isAiSuggestionShortcutVisible()) {
          return false
        }
        emitter.emit('reject-ai-suggestion')
        return true
      },
      abortAiGeneration: () => {
        if (onTerminate) {
          onTerminate()
        } else {
          emitter.emit('abort-ai-streaming')
        }
        return true
      },
      insertTable: (targetEditor) => targetEditor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      addColumnBefore: (targetEditor) => targetEditor.chain().focus().addColumnBefore().run(),
      addColumnAfter: (targetEditor) => targetEditor.chain().focus().addColumnAfter().run(),
      addRowBefore: (targetEditor) => targetEditor.chain().focus().addRowBefore().run(),
      addRowAfter: (targetEditor) => targetEditor.chain().focus().addRowAfter().run(),
      deleteColumn: (targetEditor) => targetEditor.chain().focus().deleteColumn().run(),
      deleteRow: (targetEditor) => targetEditor.chain().focus().deleteRow().run(),
      deleteTable: (targetEditor) => targetEditor.chain().focus().deleteTable().run(),
      alignLeft: (targetEditor) => {
        if (targetEditor.isActive('table')) {
          return targetEditor.chain().focus().setCellAttribute('align', 'left').run()
        }
        return targetEditor.chain().focus().setTextAlign('left').run()
      },
      alignCenter: (targetEditor) => {
        if (targetEditor.isActive('table')) {
          return targetEditor.chain().focus().setCellAttribute('align', 'center').run()
        }
        return targetEditor.chain().focus().setTextAlign('center').run()
      },
      alignRight: (targetEditor) => {
        if (targetEditor.isActive('table')) {
          return targetEditor.chain().focus().setCellAttribute('align', 'right').run()
        }
        return targetEditor.chain().focus().setTextAlign('right').run()
      },
      insertImage: () => {
        void insertImageAtSelection()
        return true
      },
      insertInlineMath: targetEditor => openMathEditor(targetEditor, 'inline'),
      insertBlockMath: targetEditor => openMathEditor(targetEditor, 'block'),
      insertMermaid: () => {
        document.dispatchEvent(new CustomEvent('tiptap-insert-mermaid', { detail: { type: 'flowchart' } }))
        return true
      },
      insertHorizontalRule: (targetEditor) => targetEditor.chain().focus().setHorizontalRule().run(),
    }
  }, [
    insertImageAtSelection,
    isMobile,
    openSearchReplace,
    onTerminate,
    onToggleOutline,
  ])

  // Read-time prefetch runs alongside creation of this single editor. Only the
  // matching canonical source may commit after background tokenization ends.
  useEffect(() => {
    if (!editor || !activeFilePath || !isActive || isInitializedRef.current) return

    const currentPath = activeFilePath
    const controller = new AbortController()
    let cancelled = false
    const isCurrentInitialization = () => !cancelled
      && !controller.signal.aborted
      && !editor.isDestroyed
      && activeFilePathRef.current === currentPath
      && isActiveRef.current
      && !isInitializedRef.current
    const finishLoading = () => {
      isInitializingVisualContentRef.current = false
      setIsInitializingVisualContent(false)
    }

    const initialize = async () => {
      if (!isCurrentInitialization()) return
      isReadyRef.current = false
      isInitializingVisualContentRef.current = true
      setIsInitializingVisualContent(true)
      editor.setEditable(false, false)

      if (shouldDeferVisualParsing) {
        isInitializedRef.current = true
        finishLoading()
        setIsRestoringMobileView(false)
        onReady?.()
        return
      }

      while (isCurrentInitialization()) {
        const nextContent = sourceMarkdownRef.current
        const version = contentVersionRef.current
        const externalSequence = canonicalExternalUpdateSequenceRef.current
        let preparedTokens: PreparedMarkdownTokens | null = null
        try {
          preparedTokens = await prepareMarkdownTokens(currentPath, nextContent, controller.signal)
        } catch (error) {
          if (!isCurrentInitialization() || (error instanceof Error && error.name === 'AbortError')) return
          console.warn('Background Markdown tokenization failed; using the editor parser:', error)
        }
        if (!isCurrentInitialization()) return
        // Source edits and remote/Agent updates can arrive while the worker is
        // busy. Re-prepare the latest text rather than applying an old result.
        if (sourceMarkdownRef.current !== nextContent
          || contentVersionRef.current !== version
          || canonicalExternalUpdateSequenceRef.current !== externalSequence) continue

        if (enableLargeDocumentMode && !largeDocumentVisualOverride
          && preparedTokens && preparedTokens.durationMs > SLOW_MARKDOWN_LEX_MS) {
          setDeferLargeFile(true)
          setSourceMarkdown(nextContent)
          isInitializedRef.current = true
          finishLoading()
          setIsRestoringMobileView(false)
          onReady?.()
          return
        }
        const didLoadVisualContent = trySetMarkdownContent(editor, nextContent, {
          resetHistory: true,
          preparedTokens,
        })
        setIsPreparingLargeDocumentVisual(false)
        finishLoading()
        if (!didLoadVisualContent) {
          setIsRestoringMobileView(false)
          return
        }

        isInitializedRef.current = true
        isReadyRef.current = true
        onReady?.()
        onEditorReady?.(editor)
        restoreEditorViewState(currentPath)
        return
      }
    }

    // Keep synchronous NodeView mounting outside React's render/effect flush.
    const initializeTimer = window.setTimeout(() => { void initialize() }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(initializeTimer)
      controller.abort()
    }
  }, [
    activeFilePath,
    editor,
    initialContent,
    isActive,
    onEditorReady,
    onReady,
    restoreEditorViewState,
    enableLargeDocumentMode,
    largeDocumentVisualOverride,
    shouldDeferVisualParsing,
    trySetMarkdownContent,
    viewMode,
  ])

  // Only the active desktop Markdown pane supplies the shared sidebar outline.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !isActive || isMobile || isSourceView
      || !onToggleOutline || !activeFilePath || outlinePlacement !== 'sidebar') return

    const unregister = useEditorOutlineStore.getState().register({
      editor,
      documentKey: `${workspacePath}:${activeFilePath}`,
    })
    editor.on('destroy', unregister)
    editor.on('unmount', unregister)
    return () => {
      editor.off('destroy', unregister)
      editor.off('unmount', unregister)
      unregister()
    }
  }, [activeFilePath, editor, isActive, isMobile, isSourceView, onToggleOutline, outlinePlacement, workspacePath])

  // Listen to editor transactions and notify header/tab bar about undo/redo state
  useEffect(() => {
    if (!editor || !isActive || isSourceView) return

    let frameId: number | null = null

    const emitUndoRedoState = () => {
      publishUndoRedoState(getEditorUndoRedoState(editor))
    }

    emitUndoRedoState()
    const handleTransaction = () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }

      frameId = requestAnimationFrame(() => {
        emitUndoRedoState()
        frameId = null
      })
    }

    editor.on('transaction', handleTransaction)
    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
      editor.off('transaction', handleTransaction)
    }
  }, [activeFilePath, editor, isActive, isSourceView, publishUndoRedoState])

  const openEditorSearch = useCallback(() => {
    if (isSourceView) {
      const sourceController = sourceEditorControllerRef.current
      if (sourceController) {
        sourceController.openSearch()
      } else {
        pendingSourceSearchRef.current = true
      }
      return
    }

    openSearchReplace()
  }, [isSourceView, openSearchReplace])

  useEffect(() => {
    if (!onVisualEditorChange) return
    onVisualEditorChange(isSourceView ? null : editor)
    return () => onVisualEditorChange(null)
  }, [editor, isSourceView, onVisualEditorChange])

  // Listen for search trigger from layout (Ctrl+F / Cmd+F)
  useEffect(() => {
    if (!isActive) return

    const handleSearchTrigger = (target: void | { filePath: string }) => {
      if (target && target.filePath !== activeFilePathRef.current) return
      openEditorSearch()
    }

    emitter.on('editor-search-trigger', handleSearchTrigger)
    return () => {
      emitter.off('editor-search-trigger', handleSearchTrigger)
    }
  }, [isActive, openEditorSearch])

  useEffect(() => {
    if (
      !isActive
      || !activeFilePath
      || !pendingSearchKeyword.trim()
    ) {
      return
    }

    const isCurrentSearch = () => {
      const pending = useArticleStore.getState()
      return isActiveRef.current && activeFilePathRef.current === activeFilePath
        && pending.pendingSearchPath === activeFilePath && pending.pendingSearchKeyword === pendingSearchKeyword
    }
    if (!isCurrentSearch()) return

    if (isSourceView) {
      const sourceController = sourceEditorControllerRef.current
      if (sourceController) {
        sourceController.find(pendingSearchKeyword)
        setPendingSearchKeyword('')
      }
      return
    }

    if (!editor) return

    let cancelled = false
    let readyRetryTimer: ReturnType<typeof setTimeout> | null = null
    let focusTimer: ReturnType<typeof setTimeout> | null = null
    let readyAttempts = 0
    const maxReadyAttempts = 20

    const applyPendingSearch = () => {
      if (cancelled || editor.isDestroyed || !isCurrentSearch()) return

      if (!isInitializedRef.current || !isReadyRef.current) {
        if (readyAttempts >= maxReadyAttempts) {
          setPendingSearchKeyword('')
          return
        }
        readyAttempts += 1
        readyRetryTimer = setTimeout(applyPendingSearch, 50)
        return
      }

      const storage = editor.storage.searchAndReplace
      if (!storage) {
        setPendingSearchKeyword('')
        return
      }

      storage.searchTerm = pendingSearchKeyword
      storage.caseSensitive = false
      editor.view.dispatch(editor.state.tr)
      if (!storage.results.length) {
        storage.searchTerm = ''
        editor.view.dispatch(editor.state.tr)
        setPendingSearchKeyword('')
        return
      }
      // A global result is a reading destination. Opening Find on mobile
      // would immediately cover the hit with another drawer and keyboard.
      if (!isMobile && !hasMobileRecordFormat) openSearchReplace()

      focusTimer = setTimeout(() => {
        if (cancelled || editor.isDestroyed || !isCurrentSearch()) return

        const results = storage.results || []
        const resultIndex = getResultIndexToFocus(results, 0)

        if (resultIndex === -1) {
          setPendingSearchKeyword('')
          return
        }

        storage.resultIndex = resultIndex
        const result = results[resultIndex]
        if (!result) {
          setPendingSearchKeyword('')
          return
        }

        const selection = TextSelection.near(editor.state.doc.resolve(result.from))
        editor.view.dispatch(editor.state.tr.setSelection(selection))
        editor.commands.scrollIntoView()

        if (isMobile) {
          const root = scrollContainerRef.current
          if (root && root.scrollHeight > root.clientHeight) {
            const hit = editor.view.coordsAtPos(result.from)
            root.scrollTop += hit.top - root.getBoundingClientRect().top - root.clientHeight / 3
          }
          window.clearTimeout(mobileHitTimer.current)
          mobileHitTimer.current = window.setTimeout(() => {
            if (editor.isDestroyed || storage.searchTerm !== pendingSearchKeyword) return
            storage.searchTerm = ''
            storage.results = []
            storage.resultIndex = 0
            editor.view.dispatch(editor.state.tr)
          }, 3200)
          setPendingSearchKeyword('')
          return
        }

        const documentSnapshot = editor.state.doc
        setTimeout(() => {
          if (cancelled || editor.isDestroyed || editor.state.doc !== documentSnapshot || result.from > documentSnapshot.content.size) return
          const domPos = editor.view.domAtPos(result.from)
          if (domPos.node instanceof Element) {
            domPos.node.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } else if (domPos.node.parentElement) {
            domPos.node.parentElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }, 0)

        setPendingSearchKeyword('')
      }, 0)
    }

    applyPendingSearch()

    return () => {
      cancelled = true
      if (readyRetryTimer) clearTimeout(readyRetryTimer)
      if (focusTimer) clearTimeout(focusTimer)
    }
  }, [
    editor,
    activeFilePath,
    pendingSearchKeyword,
    isMobile,
    setPendingSearchKeyword,
    initialContent,
    hasMobileRecordFormat,
    isActive,
    isSourceView,
    openSearchReplace,
  ])

  useEffect(() => () => {
    window.clearTimeout(mobileHitTimer.current)
  }, [editor])

  // Handle remote file pull updates via event (instead of initialContent change).
  // All canonical update channels share a sequence so a delayed older event
  // can never overwrite a newer Agent or sync result.
  useEffect(() => {
    if (!isActive || hasMobileRecordFormat) return

    const handleRemoteContentUpdate = (event: { content: string }) => {
      if (!editor || typeof event?.content !== 'string') return
      if (sourceMarkdownRef.current !== event.content) {
        markEditorPathMutation(activeFilePathRef.current)
      }
      const sequence = ++canonicalExternalUpdateSequenceRef.current
      const applyUpdate = () => {
        if (sequence !== canonicalExternalUpdateSequenceRef.current) return
        const newContent = event.content
        const sourceChanged = sourceMarkdownRef.current !== newContent
        sourceMarkdownRef.current = newContent
        setSourceMarkdown(newContent)
        if (sourceChanged) contentVersionRef.current++
        classifyCanonicalMarkdown(newContent)
        if (isInitializingVisualContentRef.current) return
        if (shouldDeferVisualParsingRef.current || isSourceViewRef.current) {
          if (sourceChanged) { localSourceEdit.current = false; setHasUnparsedSourceChanges(true) }
          return
        }

        const currentContent = getVisualMarkdownSnapshot(editor)
        if (newContent !== currentContent) {
          isReadyRef.current = false
          externalUpdateCounterRef.current++
          try {
            if (sequence !== canonicalExternalUpdateSequenceRef.current) {
              return
            }
            trySetMarkdownContent(editor, newContent, { preserveViewState: true })
          } finally {
            isReadyRef.current = true
            externalUpdateCounterRef.current = Math.max(0, externalUpdateCounterRef.current - 1)
          }
        }
      }
      applyUpdate()
    }

    emitter.on('editor-content-from-remote', handleRemoteContentUpdate as any)
    return () => {
      emitter.off('editor-content-from-remote', handleRemoteContentUpdate as any)
    }
  }, [
    editor,
    activeFilePath,
    classifyCanonicalMarkdown,
    hasMobileRecordFormat,
    isActive,
    trySetMarkdownContent,
  ])

  // Apply accepted snapshots directly to this instance. A disk reload must not
  // broadcast a sync event to other editors or enqueue the text for saving.
  const applySnapshot = useCallback((event: Events['sync-content-updated'], fromDisk = false) => {
    if (!editor || editor.isDestroyed) return false
    if (fromDisk && isSourceViewRef.current
      && !sourceEditorControllerRef.current?.applyDiskSnapshot(sourceMarkdownRef.current, event.content)) {
      return false
    }
    const sourceChanged = sourceMarkdownRef.current !== event.content
    if (sourceChanged) {
      markEditorPathMutation(event.path, event.workspaceRoot)
      contentVersionRef.current++
    }
    const sequence = ++canonicalExternalUpdateSequenceRef.current
    sourceMarkdownRef.current = event.content
    setSourceMarkdown(event.content)
    classifyCanonicalMarkdown(event.content)
    if (isInitializingVisualContentRef.current) return true
    if (shouldDeferVisualParsingRef.current || isSourceViewRef.current) {
      if (sourceChanged) { localSourceEdit.current = false; setHasUnparsedSourceChanges(true) }
      return true
    }

    if (!fromDisk && getVisualMarkdownSnapshot(editor) === event.content) return true
    pendingSyncUpdateRef.current = event
    isReadyRef.current = false
    externalUpdateCounterRef.current++
    try {
      if (sequence !== canonicalExternalUpdateSequenceRef.current) return false
      // On parse failure trySetMarkdownContent keeps the exact text in source mode.
      trySetMarkdownContent(editor, event.content, {
        preserveViewState: true,
        // Streaming snapshots are already saved. Keep them out of the user's undo history.
        resetHistory: fromDisk || autoScrollRef.current,
        ...(fromDisk && { emitUpdate: false }),
      })
      return true
    } finally {
      isReadyRef.current = true
      if (pendingSyncUpdateRef.current === event) pendingSyncUpdateRef.current = null
      externalUpdateCounterRef.current = Math.max(0, externalUpdateCounterRef.current - 1)
    }
  }, [classifyCanonicalMarkdown, editor, trySetMarkdownContent])

  useEffect(() => {
    let disposed = false
    let syncEventSequence = 0
    const currentWorkspaceRootPromise = getCurrentEditorWorkspaceRoot()
      .catch(() => null)

    const handleSyncContentUpdated = async (event: Events['sync-content-updated']) => {
      if (!event || !editorPathsReferToSameFile(event.path, activeFilePath, event.workspaceRoot)) return
      const eventSequence = ++syncEventSequence
      const sourceMarkdownBeforeRootCheck = sourceMarkdownRef.current
      if (event.workspaceRoot) {
        const currentWorkspaceRoot = await currentWorkspaceRootPromise
        if (
          disposed
          || eventSequence !== syncEventSequence
          || !currentWorkspaceRoot
          || !workspaceRootsReferToSameLocation(
            currentWorkspaceRoot,
            event.workspaceRoot,
          )
          || (
            sourceMarkdownRef.current !== sourceMarkdownBeforeRootCheck
            && sourceMarkdownRef.current !== event.content
          )
        ) {
          return
        }
      }
      applySnapshot(event)
    }

    emitter.on('sync-content-updated', handleSyncContentUpdated)
    return () => {
      disposed = true
      emitter.off('sync-content-updated', handleSyncContentUpdated)
    }
  }, [
    activeFilePath,
    applySnapshot,
    workspacePath,
  ])

  // Handle external content updates (e.g., from Agent tools).
  useEffect(() => {
    if (!isActive || hasMobileRecordFormat) return
    let retryTimer: number | null = null

    const handleExternalUpdate = (newContent: string) => {
      if (!editor) return
      if (sourceMarkdownRef.current !== newContent) {
        markEditorPathMutation(activeFilePathRef.current)
      }
      const sequence = ++canonicalExternalUpdateSequenceRef.current
      const applyUpdate = () => {
        if (sequence !== canonicalExternalUpdateSequenceRef.current) return
        if (externalUpdateCounterRef.current !== 0) {
          if (retryTimer !== null) window.clearTimeout(retryTimer)
          retryTimer = window.setTimeout(applyUpdate, 100)
          return
        }
        if (retryTimer !== null) {
          window.clearTimeout(retryTimer)
          retryTimer = null
        }

        const sourceChanged = sourceMarkdownRef.current !== newContent
        sourceMarkdownRef.current = newContent
        setSourceMarkdown(newContent)
        if (sourceChanged) contentVersionRef.current++
        classifyCanonicalMarkdown(newContent)
        if (isInitializingVisualContentRef.current) return
        if (shouldDeferVisualParsingRef.current || isSourceViewRef.current) {
          if (sourceChanged) { localSourceEdit.current = false; setHasUnparsedSourceChanges(true) }
          return
        }

        const currentContent = getVisualMarkdownSnapshot(editor)
        if (currentContent === newContent) return
        isReadyRef.current = false
        externalUpdateCounterRef.current++
        try {
          if (sequence !== canonicalExternalUpdateSequenceRef.current) {
            return
          }
          trySetMarkdownContent(editor, newContent)
        } finally {
          isReadyRef.current = true
          externalUpdateCounterRef.current = Math.max(0, externalUpdateCounterRef.current - 1)
        }
      }
      applyUpdate()
    }

    emitter.on('external-content-update', handleExternalUpdate as any)
    return () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      emitter.off('external-content-update', handleExternalUpdate as any)
    }
  }, [
    classifyCanonicalMarkdown,
    editor,
    hasMobileRecordFormat,
    isActive,
    trySetMarkdownContent,
  ])

  // Set editable state
  useEffect(() => {
    editor?.setEditable(editable && !isInitializingVisualContent, false)
    if (!isActive) return
    const historyState = !editable || (!isSourceView && isInitializingVisualContent)
      ? { undo: false, redo: false }
      : isSourceView
        ? sourceEditorControllerRef.current?.getUndoRedoState() ?? { undo: false, redo: false }
        : editor
          ? getEditorUndoRedoState(editor)
          : { undo: false, redo: false }
    publishUndoRedoState(historyState)
  }, [editable, editor, isActive, isInitializingVisualContent, isSourceView, publishUndoRedoState])

  useEditorAi({
    editor, mobile: isMobile, requests: editorRequestsRef, suggestion: suggestionRequestRef,
    enabled: isActive && editable && !isSourceView && !hasMobileRecordFormat,
    capture: captureEditorOperation, getMarkdown: getVisualMarkdownSnapshot,
  })

  // Handle drag and drop from marks
  const handleEditorDrop = useCallback((e: React.DragEvent) => {
    const stillActive = captureEditorOperation()
    const sequence = canonicalExternalUpdateSequenceRef.current
    const isCurrentOperation = () => stillActive() && canonicalExternalUpdateSequenceRef.current === sequence
    if (!editor || !isCurrentOperation()) return
    if (hasCanvasDragData(e.dataTransfer)) {
      setIsCanvasDragOver(false)
    }
    const markData = e.dataTransfer.getData('application/json')
    if (markData) {
      e.preventDefault()
      e.stopPropagation()
      e.nativeEvent.stopImmediatePropagation()
      if (editor) {
        clearEditorNativeDropCursor(editor)
      }

      const dropPos = editor?.view.posAtCoords({
        left: e.clientX,
        top: e.clientY,
      })?.pos

      try {
        const mark = JSON.parse(markData) as Mark
        if (mark && mark.id !== undefined) {
          if ((mark.type === 'image' || mark.type === 'scan') && mark.url) {
            void (async () => {
              const position = dropPos ?? editor.state.selection.from
              const alt = mark.desc || 'image'
              if (/^https?:\/\//i.test(mark.url)) {
                editor.chain().focus().insertContentAt(position, {
                  type: 'image',
                  attrs: { src: mark.url, alt, relativeSrc: mark.url },
                }).run()
              } else {
                const localAssetPath = getMarkLocalAssetPath(mark)
                if (!localAssetPath) throw new Error('无法获取图片记录的本地文件路径')
                const placeholder = createUploadPlaceholder(editor, position)
                editorOperationCleanupsRef.current.add(placeholder.remove)
                try {
                  const bytes = await readFile(localAssetPath, { baseDir: BaseDirectory.AppData })
                  if (!isCurrentOperation()) return
                  const fileName = localAssetPath.split('/').pop() || mark.url
                  const file = new File([bytes], fileName, { type: getEditorImageMimeType(fileName) })
                  const result = await uploadEditorImages(placeholder, [file], isCurrentOperation, { alt })
                  if (!result || !isCurrentOperation()) return
                } finally {
                  placeholder.remove()
                  editorOperationCleanupsRef.current.delete(placeholder.remove)
                }
              }

              toast({
                title: '已插入记录',
                description: mark.desc || '图片记录',
              })
            })().catch(error => {
              if (!isCurrentOperation()) return
              toast({
                title: tImage('failed'),
                description: error instanceof Error ? error.message : undefined,
                variant: 'destructive',
              })
            })
            return
          }

          import('@/lib/mark-to-markdown').then(({ markToMarkdown }) => {
            if (!isCurrentOperation()) return
            const markdown = markToMarkdown(mark)
            if (dropPos !== undefined) {
              editor?.commands.insertContentAt(dropPos, markdown, { contentType: 'markdown' })
            } else {
              editor?.commands.insertContent(markdown, { contentType: 'markdown' })
            }
            toast({
              title: '已插入记录',
              description: mark.type === 'todo' ? markdown.split('\n', 1)[0] : mark.desc || mark.content?.slice(0, 50) || '记录内容'
            })
          }).catch(error => {
            if (isCurrentOperation()) console.error('Failed to insert dropped mark:', error)
          })
        }
      } catch (error) {
        console.error('Failed to parse dropped mark:', error)
      }
    }
  }, [captureEditorOperation, editor, tImage, uploadEditorImages])

  useEffect(() => {
    if (editor && (!editable || !isActive || isSourceView)) closeMathEditor(editor)
  }, [editable, editor, isActive, isSourceView])

  const handleEditorDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!hasCanvasDragData(event.dataTransfer)) return
    event.dataTransfer.dropEffect = 'copy'
    setIsCanvasDragOver(true)
  }, [])

  const handleEditorDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
    setIsCanvasDragOver(false)
  }, [])

  // Editor tools event handlers for Agent integration
  useEffect(() => {
    let lastEditorSelectionQuote: PendingQuote | null = null
    let quoteSyncTimer: ReturnType<typeof setTimeout> | null = null
    let quoteSelectionSnapshot: {
      doc: CoreEditor['state']['doc']
      from: number
      to: number
      quote: PendingQuote | null
    } | null = null
    let disposePluginEditor: (() => void) | undefined

    const buildQuoteDataFromRange = (from: number, to: number): PendingQuote | null => {
      if (isSourceView) {
        const markdown = sourceMarkdownRef.current
        const safeFrom = Math.max(0, Math.min(from, markdown.length))
        const safeTo = Math.max(safeFrom, Math.min(to, markdown.length))
        const quote = markdown.slice(safeFrom, safeTo)
        if (!quote.trim()) return null

        const fileName = activeFilePath?.split('/').pop() || ''
        const startLine = getMarkdownLineAtPosition(markdown, safeFrom)
        const endLine = getMarkdownLineAtPosition(markdown, safeTo)

        return {
          quote,
          fullContent: quote,
          fileName,
          startLine,
          endLine,
          from: safeFrom,
          to: safeTo,
          articlePath: activeFilePath || '',
        }
      }

      if (!editor) {
        return null
      }

      if (from === to) {
        return null
      }

      const quote = editor.state.doc.textBetween(from, to)
      if (!quote.trim()) {
        return null
      }

      let selectedMarkdown = quote
      if (editor.markdown) {
        try {
          const slice = editor.state.doc.slice(from, to)
          const json = { type: 'doc', content: slice.content.toJSON() }
          selectedMarkdown = editor.markdown.serialize(json).trim() || quote
        } catch {
          selectedMarkdown = quote
        }
      }

      const fileName = activeFilePath?.split('/').pop() || ''
      const textBeforeFrom = editor.state.doc.textBetween(0, from, '\n', '\n')
      const startLine = (textBeforeFrom.match(/\n/g)?.length || 0) + 1

      const textBeforeTo = editor.state.doc.textBetween(0, to, '\n', '\n')
      const endLine = (textBeforeTo.match(/\n/g)?.length || 0) + 1

      return {
        quote,
        fullContent: selectedMarkdown,
        fileName,
        startLine,
        endLine,
        from,
        to,
        articlePath: activeFilePath || '',
      }
    }

    const buildCurrentQuoteData = (): PendingQuote | null => {

      if (isSourceView) {
        const { from, to } = sourceSelectionRef.current
        return buildQuoteDataFromRange(from, to)
      }

      if (!editor) {
        return null
      }

      const { from, to } = editor.state.selection
      const doc = editor.state.doc
      if (quoteSelectionSnapshot?.doc === doc
        && quoteSelectionSnapshot.from === from && quoteSelectionSnapshot.to === to) {
        return quoteSelectionSnapshot.quote
      }
      const quote = buildQuoteDataFromRange(from, to)
      quoteSelectionSnapshot = { doc, from, to, quote }
      return quote
    }

    const syncEditorSelectionQuote = () => {
      if (!editor) {
        useChatStore.getState().setEditorSelectionQuote(null)
        return
      }

      const quoteData = buildCurrentQuoteData()
      if (quoteData) {
        lastEditorSelectionQuote = quoteData
        useChatStore.getState().setEditorSelectionQuote(quoteData)
        return
      }

      if (isMobile && !isFocusWithinEditor(editor.view) && lastEditorSelectionQuote) {
        useChatStore.getState().setEditorSelectionQuote(lastEditorSelectionQuote)
        return
      }

      lastEditorSelectionQuote = null
      useChatStore.getState().setEditorSelectionQuote(null)
    }

    const flushSelectionQuote = () => {
      if (quoteSyncTimer === null) return
      clearTimeout(quoteSyncTimer)
      quoteSyncTimer = null
      if (editor && !editor.isDestroyed) syncEditorSelectionQuote()
    }

    const scheduleSelectionQuote = () => {
      if (quoteSyncTimer !== null) clearTimeout(quoteSyncTimer)
      quoteSyncTimer = null
      if (!editor || editor.isDestroyed) return
      if (editor.state.selection.empty) {
        syncEditorSelectionQuote()
        return
      }
      // Dragging can emit many selection updates in a single frame. Build the
      // Markdown quote after selection settles, or immediately on release.
      quoteSyncTimer = setTimeout(() => {
        quoteSyncTimer = null
        if (!editor.isDestroyed) syncEditorSelectionQuote()
      }, 120)
    }

    const getCurrentEditorSelection = () => {

      if (isSourceView) {
        const markdown = sourceMarkdownRef.current
        const selection = sourceSelectionRef.current
        const from = Math.max(0, Math.min(selection.from, markdown.length))
        const to = Math.max(from, Math.min(selection.to, markdown.length))
        const startLine = getMarkdownLineAtPosition(markdown, from)
        const endLine = getMarkdownLineAtPosition(markdown, to)

        return {
          text: markdown.slice(from, to),
          from,
          to,
          startLine,
          endLine,
        }
      }

      if (!editor) {
        return { text: '', from: 0, to: 0, startLine: 1, endLine: 1 }
      }

      const { from, to } = editor.state.selection
      const text = editor.state.doc.textBetween(from, to, '\n', '\n')
      const textBeforeFrom = editor.state.doc.textBetween(0, from, '\n', '\n')
      const startLine = (textBeforeFrom.match(/\n/g)?.length || 0) + 1
      const textBeforeTo = editor.state.doc.textBetween(0, to, '\n', '\n')
      const endLine = (textBeforeTo.match(/\n/g)?.length || 0) + 1

      return { text, from, to, startLine, endLine }
    }

    // Get editor selection
    const handleGetSelection = ({ resolve }: { resolve: (data: { text: string; from: number; to: number; html?: string; startLine?: number; endLine?: number }) => void }) => {
      if (!editor) {
        resolve({ text: '', from: 0, to: 0, startLine: 1, endLine: 1 })
        return
      }

      const selection = getCurrentEditorSelection()

      resolve({
        ...selection,
        html: isSourceView ? undefined : editor.getHTML(),
      })
    }

    // Get editor content
    const handleGetContent = ({ resolve }: { resolve: (data: { markdown: string; text: string; wordCount: number; charCount: number; totalLines?: number; numberedLines?: string; version: number; selection?: { text: string; from: number; to: number; startLine: number; endLine: number } }) => void }) => {
      if (!editor) {
        resolve({ markdown: '', text: '', wordCount: 0, charCount: 0, totalLines: 1, numberedLines: '1 | ', version: 0 })
        return
      }

      const markdown = getCurrentMarkdownSnapshot()
      const text = isSourceView ? markdown : editor.getText()
      agentDebugLog('editor_snapshot_emitted', {
        filePath: activeFilePath,
        sourceView: isSourceView,
        ready: isReadyRef.current,
        version: contentVersionRef.current,
        charCount: markdown.length,
        markdownTail: markdown.slice(-1000),
      })
      const markdownLines = markdown.split('\n')
      const totalLines = markdownLines.length
      const lineNumberWidth = String(totalLines).length
      const numberedLines = markdownLines
        .map((line, index) => `${String(index + 1).padStart(lineNumberWidth)} | ${line}`)
        .join('\n')

      resolve({
        markdown,
        text,
        wordCount: text.split(/\s+/).filter(w => w).length,
        charCount: text.length,
        totalLines,
        numberedLines,
        version: contentVersionRef.current,
        selection: getCurrentEditorSelection(),
      })
    }

    const handleOrganizeAnchor = (resolve: Events['editor-organize-anchor']) => {
      if (!editor || !editingAllowed || !isActiveRef.current || readOnlyRef.current || agentReviewActiveRef.current
        || (isSourceView ? sourceEditorControllerRef.current?.isComposing() !== false
          : !isReadyRef.current || !editor.isEditable || editor.isDestroyed || editor.view.composing)) return
      const markdown = getCurrentMarkdownSnapshot()
      resolve({
        path: activeFilePath, version: contentVersionRef.current, position: getCurrentEditorSelection().to,
        markdown, source: isSourceView, instance: editor,
      })
    }

    // Insert content at cursor
    const handleInsert = ({
      revealChange,
      isCancelled,
      onApplied,
      requireEditable,
      filePath,
      content,
      position,
      replaceSelection = false,
      expectedVersion,
      expectedSelection,
      resolve,
    }: Events['editor-insert']) => {
      const cannotEdit = () => requireEditable && (
        !editingAllowed || !isActiveRef.current || agentReviewActiveRef.current
        || (isSourceView ? sourceEditorControllerRef.current?.isComposing() !== false
          : !isReadyRef.current || !editor?.isEditable || editor.isDestroyed || editor.view.composing)
      )
      if (
        !editor
        || normalizePathForCompare(filePath) !== normalizePathForCompare(activeFilePath)
        || (expectedVersion !== undefined && expectedVersion !== contentVersionRef.current)
      ) {
        resolve({ success: false, insertedLength: 0 })
        return
      }
      if (cannotEdit() || readOnlyRef.current || (!isSourceView && isInitializingVisualContentRef.current)) {
        resolve({ success: false, insertedLength: 0 })
        return
      }

      if (isSourceView) {
        const markdown = sourceMarkdownRef.current
        const currentSelection = sourceSelectionRef.current
        const insertFrom = Math.max(
          0,
          Math.min(
            typeof position === 'number'
              ? position
              : replaceSelection
                ? currentSelection.from
                : currentSelection.to,
            markdown.length
          )
        )
        const insertTo = typeof position === 'number' || !replaceSelection
          ? insertFrom
          : Math.max(insertFrom, Math.min(currentSelection.to, markdown.length))
        if (replaceSelection && typeof position !== 'number' && expectedSelection !== undefined
          && expectedSelection !== markdown.slice(insertFrom, insertTo)) {
          resolve({ success: false, insertedLength: 0 })
          return
        }
        const nextSelection = {
          from: insertFrom + content.length,
          to: insertFrom + content.length,
        }
        const sourceController = sourceEditorControllerRef.current
        try {
          if (!sourceController) throw new Error('源码编辑器未就绪，已取消写入。')
          if (insertFrom === 0 && insertTo === markdown.length && markdown.length > 0) {
            throw new EditorEditSkipped('本次源码编辑会替换全文，已拒绝执行；请拆分为局部修改。')
          }
          if (isCancelled?.()) throw new Error('编辑操作已取消，未写入。')
          sourceController.applyEdits([{ from: insertFrom, to: insertTo, text: content }],
            revealChange ? { from: insertFrom, cursor: nextSelection.from } : undefined)
          onApplied?.(markdown.slice(0, insertFrom) + content + markdown.slice(insertTo))
          if (!revealChange) sourceController.setSelection(nextSelection.from, nextSelection.to)
          sourceSelectionRef.current = nextSelection
        } catch (error) {
          resolve({ success: false, insertedLength: 0, error: error instanceof EditorEditSkipped ? EDITOR_EDIT_SKIPPED : String(error) })
          return
        }
        resolve({
          success: true,
          insertedLength: content.length,
          newCursorPosition: insertFrom + content.length,
        })
        return
      }

      try {
        // Insert content with markdown parsing
        // Wrap in setTimeout to avoid React lifecycle flushSync conflict
        const isCurrentOperation = captureEditorOperation()
        runDeferredEditorCommand(() => {
          if (isCancelled?.()) throw new Error('The editor operation was cancelled before the edit')
          if (!isCurrentOperation()) throw new Error('The editor context changed before the edit')
          if (cannotEdit() || readOnlyRef.current) throw new Error('Editor is read-only')
          if (isInitializingVisualContentRef.current) throw new Error('The editor is not ready')
          if (expectedVersion !== undefined && expectedVersion !== contentVersionRef.current) {
            throw new Error('The editor revision changed before the edit')
          }
          if (replaceSelection && typeof position !== 'number' && expectedSelection !== undefined) {
            const selection = getCurrentEditorSelection()
            if (expectedSelection !== selection.text) {
              throw new Error('The editor selection changed before the edit')
            }
          }
          if (typeof position === 'number') {
            const insertPosition = clampSelectionPosition(position, editor.state.doc.content.size)
            editor.commands.setTextSelection({ from: insertPosition, to: insertPosition })
          } else if (!replaceSelection && !editor.state.selection.empty) {
            editor.commands.setTextSelection(editor.state.selection.to)
          }

          const currentMarkdown = getCurrentMarkdownSnapshot()
          const insertionScope = { from: editor.state.selection.from, to: editor.state.selection.to }
          const transaction = buildAgentRangeEdit(editor, content, insertionScope, true)
          const updatedMarkdown = buildAgentRangeMarkdown(editor, currentMarkdown, transaction.doc)
          editor.view.dispatch(transaction)
          if (!editor.state.doc.eq(transaction.doc)) throw new EditorEditSkipped('改动未应用。')
          onApplied?.(updatedMarkdown)
          rememberMarkdown(editor, updatedMarkdown)
          visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: updatedMarkdown }
          if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
          flushMarkdownChange(editor)

          if (revealChange && transaction.docChanged) revealVisualChange(transaction.mapping.map(insertionScope.from, -1))
          // Use the actual cursor position after transaction
          const newPosition = editor.state.selection.from

          resolve({
            success: true,
            insertedLength: content.length,
            newCursorPosition: newPosition,
          })
        }, (error) => {
          resolve({ success: false, insertedLength: 0, versionMismatch: String(error).includes('revision changed'), error: error instanceof EditorEditSkipped ? EDITOR_EDIT_SKIPPED : undefined })
        })
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      } catch (error) {
        resolve({ success: false, insertedLength: 0 })
      }
    }

    // Replace content in range
    const handleReplace = ({
      isCancelled,
      filePath,
      content,
      range,
      searchContent,
      occurrence,
      startLine,
      endLine,
      expectedVersion,
      resolve,
    }: {
      isCancelled?: () => boolean
      filePath: string
      content?: string
      range?: { from: number; to: number }
      searchContent?: string
      occurrence?: number
      startLine?: number
      endLine?: number
      expectedVersion?: number
      resolve: (result: { success: boolean; insertedLength: number; message?: string; error?: string; newCursorPosition?: number; versionMismatch?: boolean }) => void
    }) => {
      if (
        !editor
        || normalizePathForCompare(filePath) !== normalizePathForCompare(activeFilePath)
      ) {
        resolve({ success: false, insertedLength: 0, error: 'Editor not initialized' })
        return
      }
      if (readOnlyRef.current || (!isSourceView && isInitializingVisualContentRef.current)) {
        resolve({ success: false, insertedLength: 0 })
        return
      }

      const markdownSnapshot = sourceMarkdownRef.current

      // Verify version if provided
      if (expectedVersion !== undefined && expectedVersion !== contentVersionRef.current) {
        resolve({ success: false, versionMismatch: true, insertedLength: 0, error: 'Content has changed, please get editor content again' })
        return
      }

      if (isSourceView) {
        try {
          const markdown = markdownSnapshot
          const newContent = content || ''
          let nextMarkdown: string
          let replacedLength = 0
          let newCursorPosition: number | undefined

          if (range) {
            if (
              !Number.isInteger(range.from)
              || !Number.isInteger(range.to)
              || range.from < 0
              || range.to < range.from
              || range.to > markdown.length
            ) {
              resolve({ success: false, insertedLength: 0, error: '无效或不可用的 Markdown 范围' })
              return
            }
            const from = range.from
            const to = range.to
            if (from === 0 && to === markdown.length && markdown.length > 0) {
              throw new EditorEditSkipped('本次源码编辑会替换全文，已拒绝执行；请拆分为局部修改。')
            }
            nextMarkdown = `${markdown.slice(0, from)}${newContent}${markdown.slice(to)}`
            replacedLength = to - from
            newCursorPosition = from + newContent.length
          } else if (searchContent) {
            const targetOccurrence = Math.max(1, occurrence || 1)
            const haystack = markdown.toLocaleLowerCase()
            const needle = searchContent.toLocaleLowerCase()
            let searchFrom = 0
            let foundIndex = -1

            for (let index = 0; index < targetOccurrence; index++) {
              foundIndex = haystack.indexOf(needle, searchFrom)
              if (foundIndex === -1) break
              searchFrom = foundIndex + Math.max(1, needle.length)
            }

            if (foundIndex === -1) {
              resolve({ success: false, insertedLength: 0, error: `找不到文本 "${searchContent}"` })
              return
            }

            nextMarkdown = `${markdown.slice(0, foundIndex)}${newContent}${markdown.slice(foundIndex + searchContent.length)}`
            replacedLength = searchContent.length
            newCursorPosition = foundIndex + newContent.length
          } else if (startLine !== undefined && endLine !== undefined) {
            nextMarkdown = replaceLinesInRange(
              markdown,
              startLine,
              endLine,
              newContent.split('\n')
            )
          } else if (content !== undefined) {
            const selection = sourceSelectionRef.current
            const from = Math.max(0, Math.min(selection.from, markdown.length))
            const to = Math.max(from, Math.min(selection.to, markdown.length))
            nextMarkdown = `${markdown.slice(0, from)}${newContent}${markdown.slice(to)}`
            replacedLength = to - from
            newCursorPosition = from + newContent.length
          } else {
            resolve({ success: false, insertedLength: 0, error: '请提供 content、range、searchContent 或 startLine/endLine 参数' })
            return
          }

          if (!range) assertAgentMarkdownChangeLocal(editor, markdown, nextMarkdown)
          const sourceController = sourceEditorControllerRef.current
          if (!sourceController) throw new Error('源码编辑器未就绪，已取消写入。')
          if (isCancelled?.()) throw new Error('编辑操作已取消，未写入。')
          const sourceEdits = buildEditorTextEdits(markdown, nextMarkdown)
          if (sourceEdits.length > 0) {
            sourceController.applyEdits(sourceEdits, { from: sourceEdits[0].from, cursor: newCursorPosition })
          }
          resolve({
            success: true,
            insertedLength: newContent.length,
            message: `成功替换 ${replacedLength} 个字符为 ${newContent.length} 个字符`,
            newCursorPosition,
          })
        } catch (error) {
          resolve({ success: false, insertedLength: 0, error: error instanceof EditorEditSkipped ? EDITOR_EDIT_SKIPPED : String(error) })
        }
        return
      }

      try {
        let { from, to } = editor.state.selection
        let replacementMode: 'range' | 'line' = 'range'

        // Mode 1: Position-based (use current selection if not specified)
        if (range) {
          from = range.from
          to = range.to
        }
        // Mode 2: Text-based search
        else if (searchContent) {
          // Try to find searchContent in the document using a more robust method
          const doc = editor.state.doc
          const content = editor.state.doc.textContent
          const searchLower = searchContent.toLowerCase()
          const contentLower = content.toLowerCase()

          // Count occurrences to find the target one
          let currentOccurrence = 0
          let searchFrom = 0
          let foundIndex = -1

          while (currentOccurrence < (occurrence || 1)) {
            foundIndex = contentLower.indexOf(searchLower, searchFrom)
            if (foundIndex === -1) {
              resolve({ success: false, insertedLength: 0, error: `找不到文本 "${searchContent}"` })
              return
            }
            currentOccurrence++
            searchFrom = foundIndex + 1
          }

          // Now find the exact position in the ProseMirror doc
          // Use ProseMirror's descendant traversal to find text position
          let foundFrom = -1
          let foundTo = -1

          doc.descendants((node, pos) => {
            if (foundFrom !== -1) return false // Already found, stop traversal

            if (node.isText && node.text) {
              const idxInNode = node.text.toLowerCase().indexOf(searchLower)
              if (idxInNode !== -1) {
                foundFrom = pos + idxInNode
                foundTo = foundFrom + searchContent.length
                return false // Stop traversal
              }
            }
          })

          if (foundFrom === -1) {
            // Fallback: use approximate position from markdown
            foundFrom = foundIndex
            foundTo = foundIndex + searchContent.length
          }

          from = foundFrom
          to = foundTo
        }
        // Mode 3: Line-based
        else if (startLine !== undefined && endLine !== undefined) {
          replacementMode = 'line'
        }
        // Fallback: use current selection (only if content is provided)
        else if (content) {
          // Don't change from/to, use current selection
        } else {
          resolve({ success: false, insertedLength: 0, error: '请提供 content、range、searchContent 或 startLine/endLine 参数' })
          return
        }

        const newContent = content || ''

        // Delete old content and insert new content with markdown parsing
        // Wrap in setTimeout to avoid React lifecycle flushSync conflict
        const isCurrentOperation = captureEditorOperation()
        runDeferredEditorCommand(() => {
          if (isCancelled?.()) throw new Error('The editor operation was cancelled before the edit')
          if (!isCurrentOperation()) throw new Error('The editor context changed before the edit')
          if (readOnlyRef.current) throw new Error('Editor is read-only')
          if (isInitializingVisualContentRef.current) throw new Error('The editor is not ready')
          if (expectedVersion !== undefined && expectedVersion !== contentVersionRef.current) {
            throw new Error('The editor revision changed before the edit')
          }
          if (replacementMode === 'line' && startLine !== undefined && endLine !== undefined) {
            const currentMarkdown = getCurrentMarkdownSnapshot()
            const updatedMarkdown = replaceLinesInRange(
              currentMarkdown,
              startLine,
              endLine,
              newContent.split('\n')
            )

            assertAgentMarkdownChangeLocal(editor, currentMarkdown, updatedMarkdown)
            classifyCanonicalMarkdown(updatedMarkdown)
            if (shouldDeferVisualParsingRef.current || isSourceViewRef.current) {
              sourceMarkdownRef.current = updatedMarkdown
              setSourceMarkdown(updatedMarkdown)
              setHasUnparsedSourceChanges(true)
              contentVersionRef.current++
              onChangeRef.current?.(updatedMarkdown)
              resolve({
                success: true,
                insertedLength: newContent.length,
                message: `成功替换第 ${startLine}-${endLine} 行内容`,
              })
              return
            }

            const updatedDoc = buildAgentMarkdownEdit(editor, currentMarkdown, updatedMarkdown)
            const documentChanged = !editor.state.doc.eq(updatedDoc)
            const firstChange = applyAgentDocumentEdit(editor, updatedDoc)
            revealVisualChange(firstChange)
            rememberMarkdown(editor, updatedMarkdown)
            visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: updatedMarkdown }
            if (!documentChanged) {
              // Equivalent Markdown (including EOF whitespace) still changes
              // the file even when ProseMirror has no document transaction.
              sourceMarkdownRef.current = updatedMarkdown
              setSourceMarkdown(updatedMarkdown)
              onChangeRef.current?.(updatedMarkdown)
            }
          } else {
            const currentMarkdown = getCurrentMarkdownSnapshot()
            const transaction = buildAgentRangeEdit(editor, newContent, { from, to })
            const updatedMarkdown = buildAgentRangeMarkdown(editor, currentMarkdown, transaction.doc)
            editor.view.dispatch(transaction)
            if (!editor.state.doc.eq(transaction.doc)) throw new EditorEditSkipped('改动未应用。')
            rememberMarkdown(editor, updatedMarkdown)
            visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: updatedMarkdown }
            if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
            flushMarkdownChange(editor)
            if (transaction.docChanged) revealVisualChange(transaction.mapping.map(from, -1))
          }

          // Increment version after successful replacement
          contentVersionRef.current++

          resolve({
            success: true,
            insertedLength: newContent.length,
            message: `成功替换 ${to - from} 个字符为 ${newContent.length} 个字符`,
            newCursorPosition: editor.state.selection.from,
          })
        }, (error) => {
          resolve({ success: false, insertedLength: 0, error: error instanceof EditorEditSkipped ? EDITOR_EDIT_SKIPPED : String(error) })
        })
      } catch (error) {
        resolve({ success: false, insertedLength: 0, error: error instanceof EditorEditSkipped ? EDITOR_EDIT_SKIPPED : String(error) })
      }
    }

    // Get quote from editor for chat
    const handleGetQuote = () => {
      const quoteData = buildCurrentQuoteData()
      if (quoteData) {
        useChatStore.getState().setPendingQuote(quoteData)
        emitter.emit('insert-quote', quoteData)
      }
    }

    // Track if listeners have been set up (for cleanup)
    let listenersSetup = false
    let editorListenersRegistered = false

    // Handle Mermaid diagram insertion
    const handleInsertMermaid = (event: CustomEvent) => {
      if (!editor) return
      const { type } = event.detail || {}

      // Get template from i18n
      const getTemplate = (diagramType: string) => {
        return tMermaid(diagramType) || tMermaid('flowchart')
      }

      const code = getTemplate(type || 'flowchart')

      // Insert mermaid diagram node
      editor.chain().focus().insertContent({
        type: 'mermaidDiagram',
        attrs: { code, type: type || 'flowchart' },
      }).run()
    }

    // Handle undo/redo from TabBar buttons
    const handleUndo = () => {
      if (readOnlyRef.current || agentReviewActiveRef.current) return
      if (isSourceView) {
        sourceEditorControllerRef.current?.undo()
        return
      }
      if (!editor) return
      editor.chain().focus().undo().run()
    }

    const handleRedo = () => {
      if (readOnlyRef.current || agentReviewActiveRef.current) return
      if (isSourceView) {
        sourceEditorControllerRef.current?.redo()
        return
      }
      if (!editor) return
      editor.chain().focus().redo().run()
    }

    const handleAgentDiffPreview = ({
      originalContent,
      modifiedContent,
      filePath,
      from,
      to,
      onSkipped,
      version,
      baseContent,
      parseInlineMarkdown,
    }: {
      originalContent: string
      modifiedContent: string
      filePath?: string
      from?: number
      to?: number
      onSkipped?: () => void
      version?: number
      baseContent?: string
      parseInlineMarkdown?: boolean
    }) => {
      agentDebugLog('editor_diff_event_received', {
        filePath,
        activeFilePath,
        hasEditor: Boolean(editor),
        isSourceView,
      })
      if (!editor || (filePath && activeFilePath && filePath !== activeFilePath)) {
        return
      }

      if ((version !== undefined && version !== contentVersionRef.current)
        || (baseContent !== undefined && baseContent !== getCurrentMarkdownSnapshot())) {
        emitter.emit('editor-agent-diff-stale', { filePath: activeFilePath, version })
        onSkipped?.()
        return
      }
      agentReviewActiveRef.current = true
      setAgentReviewActive(true)
      editor.setEditable(false, false)
      sourceEditorControllerRef.current?.setEditable(false)
      if (isSourceView) return // The same source diff is always available in the chat card.

      try {
        editor.view.dispatch(editor.state.tr.setMeta(agentDiffPreviewPluginKey, {
          type: 'show',
          payload: { originalContent, modifiedContent, from, to, parseInlineMarkdown },
        }))
      } catch (error) {
        agentDebugLog('editor_diff_preview_failed', { filePath, error: String(error) })
        // A rendering problem is reported in the review card, never as a red toast.
        onSkipped?.()
        return
      }

      const isCurrentPreview = captureEditorOperation()
      window.requestAnimationFrame(() => {
        if (!isCurrentPreview() || !agentReviewActiveRef.current || !scrollContainerRef.current) return

        const scrollContainer = scrollContainerRef.current
        const containerRect = scrollContainer.getBoundingClientRect()
        const diffElement = editor.view.dom.querySelector<HTMLElement>(
          '.agent-diff-preview-removed, .agent-diff-preview-inserted'
        )
        let targetTop: number | undefined

        if (diffElement) {
          targetTop = diffElement.getBoundingClientRect().top
        } else if (from !== undefined) {
          try {
            const position = clampSelectionPosition(from, editor.state.doc.content.size)
            targetTop = editor.view.coordsAtPos(position).top
          } catch {
            return
          }
        }

        if (targetTop === undefined) return

        const centeredScrollTop = scrollContainer.scrollTop
          + targetTop
          - containerRect.top
          - scrollContainer.clientHeight / 2
        const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight)

        scrollContainer.scrollTo({
          top: Math.max(0, Math.min(maxScrollTop, centeredScrollTop)),
          behavior: 'smooth',
        })
      })
    }

    const handleAgentDiffClear = () => {
      agentReviewActiveRef.current = false
      setAgentReviewActive(false)
      if (!editor || editor.isDestroyed) return
      editor.view.dispatch(editor.state.tr.setMeta(agentDiffPreviewPluginKey, { type: 'clear' }))
      editor.setEditable(editingAllowed && !readOnlyRef.current && !isInitializingVisualContentRef.current, false)
      sourceEditorControllerRef.current?.setEditable(editingAllowed && !readOnlyRef.current)
    }

    const handleAgentFileLock = ({ filePath, locked }: { filePath: string; locked: boolean }) => {
      if (normalizePathForCompare(filePath) !== normalizePathForCompare(activeFilePath)) return
      readOnlyRef.current = inheritedReadOnly || useEditorReadingStore.getState().readOnlyFiles[readingKey(readingWorkspacePath, activeFilePath)] === true || locked
      setAgentFileMutationPath(locked ? filePath : undefined)
      editor?.setEditable(editingAllowed && !readOnlyRef.current && !agentReviewActiveRef.current && !isInitializingVisualContentRef.current, false)
      sourceEditorControllerRef.current?.setEditable(editingAllowed && !readOnlyRef.current && !agentReviewActiveRef.current)
    }

    const handleAgentRestore = ({ filePath, expectedContent, content, resolve }: {
      filePath: string
      expectedContent: string
      content: string
      resolve: (result: { ok: boolean; reason?: 'changed' | 'unavailable' | 'failed' | 'busy' }) => void
    }) => {
      if (!editor || editor.isDestroyed || normalizePathForCompare(filePath) !== normalizePathForCompare(activeFilePath)) return
      if (readOnlyRef.current || agentReviewActiveRef.current || (!isSourceView && isInitializingVisualContentRef.current)) {
        resolve({ ok: false, reason: 'busy' })
        return
      }
      try {
        if (getCurrentMarkdownSnapshot() !== expectedContent) {
          resolve({ ok: false, reason: 'changed' })
          return
        }
        if (isSourceView) {
          const controller = sourceEditorControllerRef.current
          if (!controller) { resolve({ ok: false, reason: 'unavailable' }); return }
          controller.applyEdits(buildTextEdits(expectedContent, content))
        } else {
          applyAgentSnapshotRestore(editor, content)
          rememberMarkdown(editor, content)
          visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: content }
          flushMarkdownChange(editor)
          sourceMarkdownRef.current = content
          setSourceMarkdown(content)
          contentVersionRef.current++
          onChangeRef.current?.(content)
        }
        resolve({ ok: getCurrentMarkdownSnapshot() === content, reason: 'failed' })
      } catch {
        resolve({ ok: false, reason: 'unavailable' })
      }
    }

    const handleMobileToggleOutline = () => {
      if (!isMobile) return
      setMobileOutlineOpen((prev) => !prev)
    }

    // Handle query for undo/redo capability
    const handleCanUndoRedo = ({ resolve }: { resolve: (can: { undo: boolean; redo: boolean }) => void }) => {
      if (readOnlyRef.current || agentReviewActiveRef.current) {
        resolve({ undo: false, redo: false })
        return
      }
      if (isSourceView) {
        resolve(sourceEditorControllerRef.current?.getUndoRedoState() ?? { undo: false, redo: false })
        return
      }
      if (!editor) {
        resolve({ undo: false, redo: false })
        return
      }
      resolve(getEditorUndoRedoState(editor))
    }

    // Defer emitter and document listener registration to avoid flushSync conflict during React render
    const setupListeners = () => {
      // Check if editor is initialized before registering listeners
      if (!editor || !isActive || !activeFilePath) return

      emitter.on('editor-undo', handleUndo)
      emitter.on('editor-redo', handleRedo)
      emitter.on('editor-can-undo-redo', handleCanUndoRedo)
      if (!isSourceView) {
        emitter.on('mobile-editor-toggle-outline', handleMobileToggleOutline)
        document.addEventListener('tiptap-insert-mermaid', handleInsertMermaid as EventListener)
        listenersSetup = true
      }

      if (!exposeToPluginHost) return

      const pluginRegistration = registerPluginEditor({
        path: activeFilePath,
        getMode: () => isSourceView ? 'source' : 'visual',
        getRevision: () => contentVersionRef.current,
        getContentIdentity: () => isSourceView || !isReadyRef.current || editor.isDestroyed
          ? sourceMarkdownRef.current
          : editor.state.doc,
        isComposing: () => isSourceView ? sourceEditorControllerRef.current?.isComposing() ?? true : editor.view.composing,
        applyMarkdownEdits: edits => {
          if (readOnlyRef.current) throw new Error('Editor is read-only')
          const controller = sourceEditorControllerRef.current
          if (!isSourceView || !controller) throw new Error('The source editor is not ready')
          controller.applyEdits(edits)
        },
        setMarkdownSelection: (from, to) => {
          const controller = sourceEditorControllerRef.current
          if (!isSourceView || !controller) throw new Error('The source editor is not ready')
          controller.setSelection(from, to)
        },
        getCanonicalMarkdown: getCurrentMarkdownSnapshot,
        getSelection: () => {
          const selection = getCurrentEditorSelection()
          const hasCanonicalOffsets = isSourceView
            && Number.isSafeInteger(selection.from)
            && Number.isSafeInteger(selection.to)
            && selection.from >= 0
            && selection.to >= selection.from
          return {
            text: selection.text,
            ...(hasCanonicalOffsets ? { from: selection.from, to: selection.to } : {}),
            empty: selection.from === selection.to,
          }
        },
      })
      disposePluginEditor = pluginRegistration.dispose

      emitter.on('editor-agent-restore', handleAgentRestore)
      emitter.on('editor-organize-anchor', handleOrganizeAnchor)
      emitter.on('editor-agent-file-lock', handleAgentFileLock)
      emitter.on('editor-agent-diff-preview', handleAgentDiffPreview)
      emitter.on('editor-agent-diff-clear', handleAgentDiffClear)
      const pending = useChatStore.getState().agentState.pendingConfirmation
      if (pending?.kind !== 'file' && pending?.filePath === activeFilePath
        && pending.originalContent !== undefined && pending.modifiedContent !== undefined) {
        handleAgentDiffPreview({ ...pending, originalContent: pending.originalContent, modifiedContent: pending.modifiedContent })
      }

      if (isSourceView) {
        // Keep the Markdown-aware Agent bridge active in source mode.
        emitter.on('editor-get-selection', handleGetSelection)
        emitter.on('editor-get-content', handleGetContent)
        emitter.on('editor-insert', handleInsert)
        emitter.on('editor-replace', handleReplace)
        emitter.on('get-quote-from-editor', handleGetQuote)
        editorListenersRegistered = true
        return
      }

      emitter.on('editor-get-selection', handleGetSelection)
      emitter.on('editor-get-content', handleGetContent)
      emitter.on('editor-insert', handleInsert)
      emitter.on('editor-replace', handleReplace)
      emitter.on('get-quote-from-editor', handleGetQuote)
      editor.on('selectionUpdate', scheduleSelectionQuote)
      document.addEventListener('pointerup', flushSelectionQuote)
      editor.view.dom.addEventListener('keyup', flushSelectionQuote)
      syncEditorSelectionQuote()
      editorListenersRegistered = true
    }

    const cleanupListeners = () => {
      disposePluginEditor?.()
      disposePluginEditor = undefined
      emitter.off('editor-get-selection', handleGetSelection)
      emitter.off('editor-get-content', handleGetContent)
      emitter.off('editor-insert', handleInsert)
      emitter.off('editor-replace', handleReplace)
      emitter.off('get-quote-from-editor', handleGetQuote)
      emitter.off('editor-undo', handleUndo)
      emitter.off('editor-redo', handleRedo)
      emitter.off('editor-agent-diff-preview', handleAgentDiffPreview)
      emitter.off('editor-agent-diff-clear', handleAgentDiffClear)
      emitter.off('editor-agent-restore', handleAgentRestore)
      emitter.off('editor-organize-anchor', handleOrganizeAnchor)
      emitter.off('editor-agent-file-lock', handleAgentFileLock)
      handleAgentDiffClear()
      emitter.off('mobile-editor-toggle-outline', handleMobileToggleOutline)
      emitter.off('editor-can-undo-redo', handleCanUndoRedo)
      if (quoteSyncTimer !== null) clearTimeout(quoteSyncTimer)
      editor?.off('selectionUpdate', scheduleSelectionQuote)
      document.removeEventListener('pointerup', flushSelectionQuote)
      if (editor && !editor.isDestroyed) editor.view.dom.removeEventListener('keyup', flushSelectionQuote)
      if (editorListenersRegistered && !isMobile) {
        useChatStore.getState().clearEditorSelectionQuote()
      }
      editorListenersRegistered = false
      // Only remove event listener if it was actually added
      if (listenersSetup) {
        document.removeEventListener('tiptap-insert-mermaid', handleInsertMermaid as EventListener)
        listenersSetup = false
      }
    }

    // Register listeners synchronously
    if (editor) {
      setupListeners()
    }

    return cleanupListeners
  }, [
    captureEditorOperation,
    revealVisualChange,
    activeFilePath,
    classifyCanonicalMarkdown,
    editor,
    exposeToPluginHost,
    getCurrentMarkdownSnapshot,
    handleSourceMarkdownChange,
    flushMarkdownChange,
    editingAllowed,
    inheritedReadOnly,
    readingWorkspacePath,
    isActive,
    isSourceView,
    trySetMarkdownContent,
  ])

  if (!editor) {
    return null
  }

  const effectiveOutlineOpen = isMobile ? mobileOutlineOpen : outlineOpen
  const outlineContentPadding = `${getOutlineContentPadding(outlineWidth)}px`
  const contentColumnClassName = getEditorContentContainerClass({
    contentWidth: applyLayoutPreferences ? editorContentWidth : DEFAULT_EDITOR_CONTENT_WIDTH,
    blockControls: editable && !isSourceView,
    isMobile,
  })
  const handleOutlineToggle = () => {
    if (isMobile) {
      setMobileOutlineOpen((prev) => !prev)
      return
    }
    onToggleOutline?.()
  }

  const handleMobileScrollTop = () => {
    if (editor.isDestroyed) return
    scrollContainerRef.current?.scrollTo({
      top: 0,
      behavior: 'smooth',
    })
    editor.view.dom.scrollTo({
      top: 0,
      behavior: 'smooth',
    })
  }

  const handleCreateCanvasFromSelection = async (type: 'flowchart' | 'mindmap' | 'timeline' | 'tasks') => {
    const { from, to } = editor.state.selection
    const selectedText = editor.state.doc.textBetween(from, to, '\n', '\n').trim()
    if (!selectedText) return
    const labels = {
      flowchart: t('bubbleMenu.canvasFlowchart'),
      mindmap: t('bubbleMenu.canvasMindmap'),
      timeline: t('bubbleMenu.canvasTimeline'),
      tasks: t('bubbleMenu.canvasTasks'),
    }
    const titleSource = selectedText.split('\n').find(Boolean)?.slice(0, 32) || labels[type]
    const project = await useCanvasStore.getState().createProject('blank', titleSource)
    if (!project) return
    await useArticleStore.getState().addTab(createCanvasTab(project))
    await useSidebarStore.getState().setLeftSidebarTab('canvases')
    if (!useSidebarStore.getState().rightSidebarVisible) await useSidebarStore.getState().toggleRightSidebar()
    const instruction = t(`bubbleMenu.canvasPrompts.${type}`)
    useChatStore.getState().setCanvasPromptDraft(
      `${instruction}\n\n${t('bubbleMenu.canvasSource')}\n---\n${selectedText.slice(0, 12000)}\n---\n${t('bubbleMenu.canvasPromptSuffix')}`
    )
  }

  function runRecordHistoryAction(action: 'undo' | 'redo') {
    if (!isActiveRef.current || readOnlyRef.current || agentReviewActiveRef.current) return

    if (isSourceViewRef.current) {
      const controller = sourceEditorControllerRef.current
      if (controller && !controller.isComposing()) controller[action](!hasMobileRecordFormat)
      return
    }

    if (!editor || editor.isDestroyed || !editor.isEditable || editor.view.composing) return
    if (hasMobileRecordFormat) editor.commands[action]()
    else editor.chain().focus()[action]().run()
  }

  const showMobileContext = mobileContext?.mode === 'image' ? showImageToolbar
    : mobileContext?.mode === 'table' ? showTableToolbar
    : mobileContext?.mode === 'text' ? showSelectionToolbar
    : true
  const showInsertMenus = !isSourceView && !mobileContext
  const historyActions = showEditorUndoRedo ? ['undo', 'redo'] : []
  const textActions = mobileContext?.actions ?? getMobileContextPrimaryActions('text')
  const primaryActions = isSourceView ? ['cursorCharLeft', 'cursorCharRight', 'indentLess', 'indentMore']
    : !showMobileContext ? []
    : mobileContext && mobileContext.mode !== 'text' ? mobileContext.actions
    : mobileContext?.mode === 'text'
      ? ['bold', 'italic', 'highlight', 'open-format-sheet']
      : ['bold', 'italic', 'highlight']
  const trailingActions: string[] = !isSourceView && showMobileContext && (!mobileContext || mobileContext.mode === 'text')
    ? textActions.filter(action => !primaryActions.includes(action)
      && (action !== 'ai' || (!hasMobileRecordFormat && !showInsertMenus)))
    : []
  if (!isSourceView && !hasMobileRecordFormat && !showInsertMenus && showMobileContext
    && (!mobileContext || mobileContext.mode === 'text')) trailingActions.push('more')

  function handleToolbarAction(action: string) {
    if (!isActiveRef.current || readOnlyRef.current || agentReviewActiveRef.current) return
    if (isSourceViewRef.current) {
      const source = sourceEditorControllerRef.current
      if (!source) return
      if (source.isComposing()) {
        toast({ title: tTools('composition') })
        return
      }
      if (action === 'undo' || action === 'redo') source[action](false)
      else source.runToolbarAction(action)
      return
    }
    runMobileEditorAction(action)
  }

  function dismissEditorKeyboard() {
    const field = document.activeElement
    if (field instanceof HTMLElement && editorContainerRef.current?.contains(field)
      && field.matches('.ProseMirror, .cm-content')) field.blur()
  }

  const mobileToolbar = mobileEditorInput && (isSourceView || showMobileEditorToolbar) ? (
    <MobileWritingToolbar
      key={isSourceView ? 'source' : mobileContext?.mode ?? 'text'}
      activeActions={mobileWritingActiveActions}
      onAction={handleToolbarAction}
      recordHost={hasMobileRecordFormat}
      showMenus={showInsertMenus}
      onDismiss={dismissEditorKeyboard}
      trailing={trailingActions.length > 0 ? (
        <MobileEditorContextBar
          actions={trailingActions}
          pressed={mobileWritingActiveActions}
          history={toolbarHistory}
          onAction={handleToolbarAction}
        />
      ) : null}
    >
      <MobileEditorContextBar
        actions={[...historyActions, ...primaryActions]}
        pressed={mobileWritingActiveActions}
        history={toolbarHistory}
        onAction={handleToolbarAction}
      />
    </MobileWritingToolbar>
  ) : null

  return (
    <PluginEditorContextMenu enabled={exposeToPluginHost && !isMobile} editor={!isMobile && effectiveViewMode === 'visual' ? editor : null}>
      <div
        ref={editorContainerRef}
        id="aritcle-md-editor"
        data-editor-document-path={activeFilePath || undefined}
        data-mobile-record-editor={hasMobileRecordFormat || undefined}
        className={cn(
          "tiptap-editor relative flex select-none flex-col",
          scrollable ? "h-full" : "h-auto min-h-full",
          hasMobileRecordFormat && 'mobile-record-editor',
        )}
        data-editor-line-height={applyLayoutPreferences ? editorLineHeight : undefined}
        style={{
          '--editor-font-size': `calc(var(--content-base-size, 16px) * ${contentTextScale / 100})`,
          ...(applyLayoutPreferences ? {
            '--editor-line-height': EDITOR_LINE_HEIGHT_VALUES[editorLineHeight],
          } : {}),
        } as CSSProperties}
      >
      {isActive && recordSources && (
        <OrganizeSourcesDialog href={recordSources} mobile={isMobile} close={() => setRecordSources(undefined)} />
      )}
      {isActive && wikiCitation && wikiCitation.filePath === activeFilePath && (
        <WikiCitationDialog
          citation={wikiCitation.citation}
          filePath={wikiCitation.filePath}
          trigger={wikiCitation.trigger}
          standalone={standalone}
          onClose={() => setWikiCitation(null)}
        />
      )}
      {generationPanel && generationPanel.path === activeFilePath && (
        <ImageGenerationDialog mobile={isMobile} notePath={activeFilePath}
          minimized={generationPanel.minimized || !isActive}
          onMinimize={() => setGenerationPanel({ ...generationPanel, minimized: true })}
          onRestore={() => setGenerationPanel({ ...generationPanel, minimized: false })}
          onClose={() => setGenerationPanel(undefined)}
          onInsert={async records => {
            const { insertImagesInNote } = await import('@/lib/ai/image-library')
            return insertImagesInNote(activeFilePath, records)
          }} />
      )}
      {!standalone && !isRecordDocument && primaryBackupMethod === 'selfHosted' && (
        <SelfHostedNoteConflicts
          activeFilePath={activeFilePath}
          isActive={isActive}
          getMarkdown={getCurrentMarkdownSnapshot}
          disabled={readOnly || !editable || isInitializingVisualContent}
        />
      )}
      {developerMode && developerPerformanceInfo ? (
        <div className="pointer-events-none absolute left-3 top-3 z-40 rounded-md border bg-background/90 px-2.5 py-2 font-mono text-[11px] leading-5 text-muted-foreground shadow-sm backdrop-blur">
          <div>{t('developerPerformance.documentSize')}: {formatDeveloperDocumentSize(sourceMarkdown)}</div>
          <div>{t('developerPerformance.mode')}: {isLargeDocument ? t('developerPerformance.largeDocument') : t('developerPerformance.standardDocument')}</div>
          <div>{t('developerPerformance.view')}: {effectiveViewMode}</div>
          <div>{t('developerPerformance.renderTime')}: {editorRenderDurationMs === null ? '—' : `${editorRenderDurationMs.toFixed(1)} ms`}</div>
        </div>
      ) : null}
      {selfHostedCollaborators.length > 0 ? (
        <div className="absolute right-3 top-3 z-40 flex items-center gap-1 rounded-full border bg-background/90 px-2 py-1 shadow-sm backdrop-blur">
          {selfHostedCollaborators.slice(0, 3).map(collaborator => (
            <span key={collaborator.deviceId} className="grid size-6 place-items-center rounded-full bg-primary text-[10px] font-medium text-primary-foreground" title={collaborator.label}>
              {collaborator.label.slice(0, 1).toUpperCase()}
            </span>
          ))}
          <span className="text-xs text-muted-foreground">{selfHostedCollaborators.length}</span>
        </div>
      ) : null}

      {showTableToolbar && !isMobile && isActive && editable && effectiveViewMode === 'visual' && (
        <TableContextToolbar editor={editor} pluginsEnabled={exposeToPluginHost} />
      )}

      {/* Editor content - scrollable area */}
      {diskBinding && activeFilePath && (
        <EditorDiskReload
          key={JSON.stringify([workspacePath, activeFilePath])}
          path={activeFilePath}
          active={isActive}
          ready={!isInitializingVisualContent && editingAllowed}
          collaborating={!standalone && primaryBackupMethod === 'selfHosted' && selfHostedRuntimeReady}
          binding={diskBinding}
          getContent={() => sourceMarkdownRef.current}
          canReplace={() => {
            if (!isActiveRef.current || editor.isDestroyed || !editingAllowed
              || hasPendingMarkdownChangeRef.current || externalUpdateCounterRef.current
              || agentReviewActiveRef.current || agentFileMutationActive || hasPendingSuggestion
              || editorRequestsRef.current.size || editorOperationCleanupsRef.current.size
              || isPreparingLargeDocumentVisual || isInitializingVisualContentRef.current
              || mobileSheetMode || isCanvasDropPending || selfHostedCollaborationRef.current
              || blockHandleRef.current?.active) return false
            if (isSourceViewRef.current) return sourceEditorControllerRef.current?.isComposing() === false
            // Node views can still have uncommitted drafts after the editor loses focus.
            return isReadyRef.current && !editor.view.composing
              && !editorContainerRef.current?.querySelector('[data-editor-image-menu], [data-editor-bubble-menu] form')
              && !editor.view.dom.querySelector('.mermaid-editor, [data-editing-math], .markdown-alert-title-input:focus')
          }}
          replace={content => applySnapshot({ path: activeFilePath, content }, true)}
        />
      )}
      {agentReviewActive && <Alert className="shrink-0 rounded-none border-x-0">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{tAgentDiff('reviewing')}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => {
            cancelPendingAgentAction(useChatStore.getState().agentState.pendingConfirmation?.id)
            emitter.emit('editor-agent-diff-clear')
          }}>{tAgentDiff('returnToEditing')}</Button>
        </AlertDescription>
      </Alert>}
      <div className={cn('relative min-h-0', scrollable ? 'flex-1' : 'min-h-full')}>
        <div
          ref={scrollContainerRef}
          id={scrollContainerId}
          data-editor-viewport-root={scrollable ? 'true' : undefined}
          className={cn(
            "editor-scroll-container relative",
            scrollable && effectiveViewMode === 'source'
              ? "h-full overflow-x-hidden overflow-y-hidden overscroll-y-contain"
              : scrollable
                ? "h-full overflow-x-hidden overflow-y-auto overscroll-y-contain"
                : "overflow-x-clip overflow-y-visible",
            scrollable && !isMobile && "editor-scroll-container-custom",
            contentHeader && isSourceView && "flex flex-col",
            isMobile && (isRecordDocument ? 'mobile-record-editor-scroll' : 'mobile-writing-editor-scroll'),
            isMobile && activeFilePath && isRestoringMobileView && "opacity-0"
          )}
          onScroll={handleEditorScroll}
          onDragEnter={effectiveViewMode === 'visual' ? handleEditorDragOver : undefined}
          onDragOver={effectiveViewMode === 'visual' ? handleEditorDragOver : undefined}
          onDragLeave={effectiveViewMode === 'visual' ? handleEditorDragLeave : undefined}
          onDropCapture={effectiveViewMode === 'visual' ? handleEditorDrop : undefined}
        >
        {isSourceView && contentHeader ? (
          <div className="max-h-[40%] shrink-0 overflow-y-auto overscroll-contain">
            <div className={contentColumnClassName}>
              <div className="tiptap-editor-content-header pb-4">{contentHeader}</div>
            </div>
          </div>
        ) : null}
        {(isCanvasDragOver || isCanvasDropPending) && (
          <div className={cn(
            'pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-primary/60 bg-primary/5 transition-colors duration-150',
            isCanvasDropPending && 'border-transparent bg-transparent'
          )}>
            <div className="flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm text-foreground shadow-md backdrop-blur">
              {isCanvasDropPending && <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />}
              <span>{t(isCanvasDropPending ? 'canvasDrop.generating' : 'canvasDrop.hint')}</span>
            </div>
          </div>
        )}
        <div
          className={cn(
            isSourceView ? 'w-full' : contentColumnClassName,
            !isSourceView && contentHeader && 'flex flex-col',
            scrollable && !isSourceView && (contentHeader ? 'min-h-full' : 'h-full'),
            isSourceView && (contentHeader ? 'min-h-0 flex-1' : 'h-full min-h-0')
          )}
          style={
            !isMobile
            && effectiveViewMode !== 'source'
            && outlineOpen
            && !outlineInLayout
              ? {
                [isOutlineOnLeft(outlinePosition) ? 'paddingLeft' : 'paddingRight']: outlineContentPadding,
              }
              : undefined
          }
        >
        {!isSourceView && contentHeader ? (
          <div className="tiptap-editor-content-header shrink-0">{contentHeader}</div>
        ) : null}
        {effectiveViewMode === 'source' ? (
          <div className="flex h-full min-h-0 w-full flex-col">
            {markdownParseError ? (
              <div className="m-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-destructive">{t('markdownParseFallback.title')}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {t('markdownParseFallback.description')}
                  </p>
                  <p className="mt-1 max-h-12 overflow-auto break-words font-mono text-xs text-destructive">
                    {markdownParseError}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isPreparingLargeDocumentVisual}
                  onClick={handleEnterVisualMode}
                >
                  {isPreparingLargeDocumentVisual ? (
                    <Loader2 data-icon="inline-start" className="animate-spin" />
                  ) : null}
                  {t('markdownParseFallback.retry')}
                </Button>
              </div>
            ) : null}
            {useLargeDocumentSourceFallback && (shouldDeferVisualParsing || isPreparingLargeDocumentVisual) && !markdownParseError ? (
              <div className="m-3 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{t('largeMarkdownMode.title')}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('largeMarkdownMode.description')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isPreparingLargeDocumentVisual}
                  onClick={handleEnterVisualMode}
                >
                  {isPreparingLargeDocumentVisual ? (
                    <Loader2 data-icon="inline-start" className="animate-spin" />
                  ) : (
                    <Eye data-icon="inline-start" />
                  )}
                  {isPreparingLargeDocumentVisual
                    ? t('largeMarkdownMode.preparing')
                    : t('largeMarkdownMode.openVisual')}
                </Button>
              </div>
            ) : null}
            <SourceMarkdownEditor
              key={activeFilePath}
              documentPath={activeFilePath}
              historyRef={sourceHistory}
              initialProgress={sourceProgress.current}
              mobileActive={isMobile && isActive}
              value={sourceMarkdown}
              editable={editable}
              showLineNumbers={showSourceLineNumbers}
              lineWrapping={editorSourceWrap}
              fontSize={(14 * contentTextScale) / 100}
              lineHeight={EDITOR_LINE_HEIGHT_VALUES[editorLineHeight]}
              ariaLabel={tSourceMode('source')}
              className="min-w-0 flex-1 select-text"
              onChange={handleSourceMarkdownChange}
              onControllerChange={handleSourceControllerChange}
              onSelectionChange={handleSourceSelectionChange}
              onUndoRedoChange={handleSourceUndoRedoChange}
              onViewStateChange={handleSourceViewStateChange}
              onFocusChange={handleSourceFocusChange}
              initialScrollTop={initialEditorViewState?.sourceScrollTop ?? 0}
              selection={sourceSelectionRef.current}
              remoteCursors={selfHostedMarkdownCursors}
            />
          </div>
        ) : (
          <>
            {editable && editorDragHandleElement ? createPortal(
              <BlockHandleControls
                editor={editor}
                pluginsEnabled={exposeToPluginHost}
                getActiveType={() => getEditorBlockActiveType(
                  editorBlockMenuTargetRef.current ?? editorDragHandleTargetRef.current,
                )}
                canConvert={() => Boolean(getEditorBlockTextSelection(
                  editorBlockMenuTargetRef.current ?? editorDragHandleTargetRef.current,
                ))}
                getBlockCount={() => editorBlockMenuTargetRef.current?.blockCount ?? 1}
                canMoveUp={() => canMoveEditorBlock(editorBlockMenuTargetRef.current, -1)}
                canMoveDown={() => canMoveEditorBlock(editorBlockMenuTargetRef.current, 1)}
                prepareInsertBelow={() => {
                  const target = editorBlockMenuTargetRef.current
                  const anchor = editorDragHandleElement.getBoundingClientRect()
                  return () => openEditorBlockInsertMenu(target, anchor)
                }}
                onCopyContent={() => copyEditorBlockContent(editorBlockMenuTargetRef.current)}
                onCopyMarkdown={() => copyEditorBlockMarkdown(editorBlockMenuTargetRef.current)}
                onDuplicate={() => duplicateEditorBlock(editorBlockMenuTargetRef.current)}
                onMoveUp={() => moveEditorBlockByOffset(editorBlockMenuTargetRef.current, -1)}
                onMoveDown={() => moveEditorBlockByOffset(editorBlockMenuTargetRef.current, 1)}
                onClearFormatting={() => clearEditorBlockFormatting(editorBlockMenuTargetRef.current)}
                onDelete={() => deleteEditorBlock(editorBlockMenuTargetRef.current)}
                onConvert={(type) => convertEditorBlock(editorBlockMenuTargetRef.current, type)}
                onMenuOpenChange={(open) => {
                  const target = blockHandleRef.current?.lock(open)
                  editorBlockMenuTargetRef.current = open && target
                    ? { ...target, expectedDoc: target.editor.state.doc }
                    : null
                }}
              />,
              editorDragHandleElement,
            ) : null}
            <EditorContent editor={editor} className={cn(
              "relative select-text",
              scrollable && (contentHeader ? "flex flex-1 flex-col [&>.tiptap]:flex-1" : "h-full"),
            )}>
              <SmartFileLink editor={editor} activeFilePath={activeFilePath} />

              {editable && isActive && !isMobile && (
                <ImageBubbleMenu
                  key={`image-menu:${activeFilePath}:${showImageToolbar}`}
                  showOnClick={showImageToolbar}
                  editor={editor}
                  onReplace={() => void insertImageAtSelection(true)}
                  pluginsEnabled={exposeToPluginHost}
                />
              )}

              {editable && isActive && <AISuggestionFloating
                key={`ai-suggestion:${activeFilePath}`}
                editor={editor}
                onPendingChange={handleAiSuggestionPendingChange}
              />}

              {editable && !isMobile && exposeToPluginHost && <PluginEditorInlineViews editor={editor} />}

              {editable && !isMobile && (
                <BubbleMenuComponent
                  showOnSelection={showSelectionToolbar}
                  pluginsEnabled={exposeToPluginHost}
                  editor={editor}
                  onAIPolish={handleAIPolish}
                  onAIConcise={handleAIConcise}
                  onAIExpand={handleAIExpand}
                  onAITranslate={handleAITranslate}
                  onCreateCanvas={type => void handleCreateCanvasFromSelection(type)}
                  openAiMenuSignal={openAiMenuSignal}
                  openTranslateMenuSignal={openTranslateMenuSignal}
                  openLinkInputSignal={openLinkInputSignal}
                />
              )}
            </EditorContent>

            <SearchReplacePanel
              editor={editor}
              readOnly={!editable}
              open={searchReplaceOpen}
              focusRequest={searchFocusRequest}
              onOpenChange={setSearchReplaceOpen}
            />
          </>
        )}
        </div>
        </div>
        {isActive && scrollable && effectiveViewMode === 'visual' ? (
          <AgentDiffNavigation editor={editor} scrollContainerRef={scrollContainerRef} />
        ) : null}
        {scrollable && !isMobile && effectiveViewMode === 'visual' ? (
          <EditorScrollbar
            refreshKey={viewMode}
            scrollContainerId={scrollContainerId}
            scrollContainerRef={scrollContainerRef}
          />
        ) : null}
        {isActive && effectiveViewMode === 'visual' ? (
          <TableScrollbar editor={editor} scrollContainerRef={scrollContainerRef} />
        ) : null}
      </div>

      {isMobile && !hasMobileRecordFormat && showMobileScrollTop && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={tTools('backToTop')}
          className="mobile-scroll-top-button absolute right-4 size-11 rounded-full border-border/70 bg-background/90 text-foreground shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/75"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleMobileScrollTop}
        >
          <ArrowUp className="size-5" />
        </Button>
      )}

      {mobileToolbar}

      {editable && isMobile && (!hasMobileRecordFormat || isActive && !isSourceView) && (
        <MobileEditorMoreSheet
          editor={editor}
          pluginsEnabled={exposeToPluginHost}
          open={mobileSheetMode !== null}
          mode={mobileSheetMode}
          imageSrc={imageSrcDraft}
          imageAlt={imageAltDraft}
          customAiInstruction={customAiInstruction}
          onOpenChange={(open) => {
            if (!open) {
              setMobileSheetMode(null)
            }
          }}
          onImageSrcChange={setImageSrcDraft}
          onImageAltChange={setImageAltDraft}
          onCustomAiInstructionChange={setCustomAiInstruction}
          onSubmitImageSrc={submitMobileImageSrc}
          onSubmitImageAlt={submitMobileImageAlt}
          onSubmitCustomAiInstruction={submitMobileCustomAiInstruction}
          onAction={runMobileEditorAction}
        />
      )}

      {isMobile && (!hasMobileRecordFormat || isActive && !isSourceView) && (
        <Outline
          editor={editor}
          isOpen={mobileOutlineOpen}
          variant="drawer"
          onHeadingSelect={() => setMobileOutlineOpen(false)}
        />
      )}

      {/* AI Generation Overlay */}
      {showOverlay && (
        <div className="absolute inset-0 z-50 flex items-start justify-end p-4 bg-background/20 pointer-events-none">
          <div className="flex items-center gap-2 bg-background/90 border rounded-md px-3 py-2 shadow-md pointer-events-auto">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            <span role="status" className="text-xs text-muted-foreground">
              {aiGenerationStatus || tOrganize('generating')} · {t('readingMode.readOnly')}
            </span>
            {onTerminate && (
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                aria-label={tOrganize('stop')}
                title={tOrganize('stop')}
                onClick={onTerminate}
              >
                <X className="size-3" />
              </Button>
            )}
          </div>
        </div>
      )}

      {isActive && recordToolsTarget && recordExportName !== undefined ? createPortal(
        <>
          {editable && showEditorUndoRedo && !mobileEditorInput ? (
            <RecordEditorHistory {...toolbarHistory} onAction={runRecordHistoryAction} mobile={hasMobileRecordFormat} />
          ) : null}
          {hasMobileRecordFormat && <ReadAloudButton source={editor} getText={getReadingText} size="icon" />}
          {hasMobileRecordFormat ? (
            <MobileRecordEditorTools
              editor={editor}
              exportName={recordExportName}
              viewMode={effectiveViewMode}
              onToggleViewMode={handleToggleViewMode}
              outlineOpen={effectiveOutlineOpen}
              onToggleOutline={isSourceView ? undefined : handleOutlineToggle}
              onScrollToTop={!isSourceView && showMobileScrollTop ? handleMobileScrollTop : undefined}
              getMarkdown={getCurrentMarkdownSnapshot}
            />
          ) : null}
        </>,
        recordToolsTarget,
      ) : null}

      {showFooterBar && (!hasRecordTools || !isMobile) ? (
        <MainStatusBarPortal active={isActive} inline={isMobile || standalone}>
          <FooterBar
            documentPath={standalone ? undefined : activeFilePath}
            editor={editor}
            readOnly={!editable}
            outlineOpen={effectiveOutlineOpen}
            onToggleOutline={(isRecordDocument || standalone) && isSourceView ? undefined : handleOutlineToggle}
            viewMode={effectiveViewMode}
            onToggleViewMode={applyLayoutPreferences ? handleToggleViewMode : undefined}
            sourceRange={isSourceView ? sourceRange : null}
            sourceMarkdown={isSourceView ? sourceMarkdown : undefined}
            getMarkdown={getCurrentMarkdownSnapshot}
            onMarkdownChange={isSourceView ? handleSourceMarkdownChange : undefined}
            applyDiskSnapshot={content => applySnapshot({ path: activeFilePath, content }, true)}
            embedded={!isMobile && !standalone}
            recordExportName={recordExportName}
          />
        </MainStatusBarPortal>
      ) : null}

      {editable && isActive ? <SlashCommandPortal editor={editor} /> : null}

      {editable && isActive && !isSourceView ? <MathDraftContent editor={editor} /> : null}
      </div>
    </PluginEditorContextMenu>
  )
}

export default TipTapEditor

function formatDeveloperDocumentSize(markdown: string): string {
  const bytes = new TextEncoder().encode(markdown).byteLength
  const formattedBytes = bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${formattedBytes} · ${markdown.length.toLocaleString()}`
}
