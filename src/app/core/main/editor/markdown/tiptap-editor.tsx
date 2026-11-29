'use client'

import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'

import { useEditor, EditorContent, type Editor as TipTapReactEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { CurrentNodePlaceholder } from './current-node-placeholder'
import { PendingEditorUploads, createUploadPlaceholder, trackEditorRange } from './async-editor-operations'
import Link from '@tiptap/extension-link'
import { MarkdownListItem, MarkdownTaskItem } from './markdown-list-item'
import { MarkdownOrderedList } from './markdown-ordered-list'
import { MarkdownTaskList } from './markdown-task-list'
import CharacterCount from '@tiptap/extension-character-count'
import { ColorHighlight, TextColor, normalizeTextColor } from './color-marks'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import Typography from '@tiptap/extension-typography'
import Dropcursor from '@tiptap/extension-dropcursor'
import { getSelectionRanges } from '@tiptap/extension-node-range'
import { renderTableToMarkdown, Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import Image from '@tiptap/extension-image'
import { parsePreparedMarkdown, SchemaMarkdown } from './schema-markdown'
import { prepareMarkdownTokens, type PreparedMarkdownTokens } from './markdown-lexer-async'
import { SearchAndReplace } from '@sereneinserenade/tiptap-search-and-replace'
import { Extension, nodeInputRule, type Editor as CoreEditor, type JSONContent, type MarkdownToken } from '@tiptap/core'
import { Fragment, Slice, type Node as ProseMirrorNode, type NodeType } from '@tiptap/pm/model'
import { AllSelection, EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { closeHistory, redoDepth, undoDepth } from '@tiptap/pm/history'
import { StepMap } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import 'katex/dist/katex.min.css'
import { InlineMath, BlockMath } from './math-extension'
import { MermaidDiagram } from './mermaid-extension'
import { encodeFrontmatterForEditor, Frontmatter } from './frontmatter-extension'
import { FrontmatterCreateButton } from './frontmatter-create-button'
import { RecurringTask } from './recurring-task-extension'
import { Wikilink } from './wikilink-extension'
import { BasesBlock } from './bases-block-extension' // Fork (2-3b)：```base 區塊
import { withRawTableRoundtrip } from './table-raw-extension'
import { WikiMetadata } from './wiki-metadata-extension'
import { WikiCitations } from './wiki-citation-extension'
import type { WikiTopicCitation } from '@/types/wiki'
import { SearchReplacePanel } from './search-replace-panel'
import { useEffect, useId, useLayoutEffect, useRef, useCallback, useMemo, useState, type CSSProperties, type ReactNode, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type UIEvent as ReactUIEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { createPortal } from 'react-dom'
import { openPath, openUrl } from '@tauri-apps/plugin-opener'
import { open } from '@tauri-apps/plugin-dialog'
import { BaseDirectory, readFile } from '@tauri-apps/plugin-fs'
import { appDataDir, join } from '@tauri-apps/api/path'
import { handleImageUpload, saveImageToEditor } from '@/lib/image-handler'
import useArticleStore from '@/stores/article'
import { cn, convertImage, convertImageByWorkspace } from '@/lib/utils'
import { resolveImagePathFromMarkdown } from '@/lib/markdown-image-path'
import { ensureLocalLibraryFile } from '@/lib/sync/remote-library'
import {
  getDefaultArticleAbsolutePath,
  getFilePathOptions,
  getWorkspacePath,
  isAbsoluteFsPath,
} from '@/lib/workspace'
import { isMobileDevice } from '@/lib/check'
import { pickImagesFromPhotoLibrary } from '@/lib/image-picker'
import { useTranslations } from 'next-intl'
import { replaceLinesInRange } from '@/lib/agent/react-diff-helpers'
import { agentDebugLog } from '@/lib/agent/debug-log'
import { buildEditorTextEdits, EDITOR_EDIT_SKIPPED, EditorEditSkipped } from '@/lib/agent/editor-adapter'
import { buildAgentMarkdownEdit, buildAgentRangeEdit, buildAgentRangeMarkdown, applyAgentDocumentEdit, applyAgentSnapshotRestore, assertAgentMarkdownChangeLocal } from './agent-markdown-edit'
import { BubbleMenu as BubbleMenuComponent } from './bubble-menu'
import { ImageBubbleMenu } from './image-bubble-menu'
import { toast } from '@/hooks/use-toast'
import { TableContextToolbar } from './table-context-toolbar'
import { TableScrollbar } from './table-scrollbar'
import { AgentDiffNavigation } from './agent-diff-navigation'
import { PluginEditorInlineViews } from '@/components/plugins/plugin-embedded-views'
import { FooterBar } from './footer-bar/index'
import { MobileRecordEditorTools, RecordEditorHistory } from './footer-bar/record-editor-tools'
import { Outline } from './outline'
import { SlashCommand, suggestionOptions } from './slash-command'
import { SlashCommandPortal } from './slash-command/slash-command-portal'
import type { SlashCommandItem } from './slash-command/suggestion'
import {
  fetchCompletionStream,
  sanitizeCompletionOutput,
  fetchEditorAiGenerationStream,
  sanitizeEditorAiGenerationOutput,
  type EditorAiGenerationAction,
} from '@/lib/ai/completion'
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
import {
  MarkdownParagraph,
  normalizeMarkdownPlaceholders,
  stripUnsupportedMarkdownControlCharacters,
} from './markdown-paragraph'
import { GitHubAlertBlockquoteEditor } from './github-alert-blockquote-view'
import { BlockRoundtrip, BlockRoundtripDocument } from './block-roundtrip-extension' // Fork (2-4, Issue #18)
import { StableCodeBlockLowlight } from './code-block-extension'
import { shouldTransformImageSrcToWorkspaceAsset } from './image-src'
import useSettingStore from '@/stores/setting'
import { useEditorOutlineStore } from '@/stores/editor-outline'
import useSyncStore from '@/stores/sync'
import useChatStore, { type PendingQuote } from '@/stores/chat'
import { ArrowUp, Eye, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { buildMobileSelectionContext, getMobileContextPrimaryActions, isMobileSelectionContextStale } from './mobile-selection-context'
import { MobileEditorContextBar } from './mobile-editor-context-bar'
import { MobileEditorMoreSheet } from './mobile-editor-more-sheet'
import { MobileWritingToolbar } from './mobile-writing-toolbar'
import { BottomFormatToolbar } from './bottom-format-toolbar'
import { useUiV3 } from '@/lib/fork-ui'
import { shouldRestorePendingQuote } from './quote-session'
import {
  DEFAULT_EDITOR_CONTENT_WIDTH,
  EDITOR_LINE_HEIGHT_VALUES,
  getEditorContentContainerClass,
  CLASSIC_EDITOR_VIEW_PRESENTATIONS,
  EDITOR_VIEW_PRESENTATIONS,
  engineOfPresentation,
  resolveEditorViewPresentation,
  type EditorViewMode,
  type EditorViewPresentation,
} from '@/lib/editor-layout-styles'
import { FocusBlockExtension, useEditorFocusMode } from './editor-focus-mode'
import { FocusModeControls } from './focus-mode-controls'
import { getCanvasDragId, hasCanvasDragData } from '@/lib/canvas/canvas-dnd'
import { canvasDocumentToPngFile } from '@/lib/canvas/static-export'
import { isRecordTabPath } from '@/app/core/main/mark/mark-record-tab'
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
import type { EditorShortcutCommandId } from '@/config/editor-shortcuts'
import { isAiSuggestionShortcutVisible } from '@/lib/ai-suggestion-shortcut-state'
import { getFileManagerDragPath, hasFileManagerDragData } from '@/app/core/main/file/file-dnd'
import { getMarkLocalAssetPath, type Mark } from '@/db/marks'
import { SmartFileLink } from './smart-file-link'
import { WikilinkSuggest } from './wikilink-suggest'
import { isLargeMarkdownDocument } from './large-markdown'
import {
  activateImageSource as activateDeferredImageSource,
  createImageNodeView,
} from './image-node-view'
import type {
  SourceMarkdownEditorController,
  SourceMarkdownEditorViewState,
} from './source-markdown-editor'
import {
  BlockHandleControls,
  type EditorBlockConversionType,
} from './block-handle-controls'
import dynamic from 'next/dynamic'
import {
  openMarkdownCollaboration,
  type MarkdownCollaborationController,
} from '@/lib/self-hosted-sync/markdown-collaboration'
import './style.css'
import { MainStatusBarPortal } from '../../main-status-bar'
import { SelfHostedNoteConflicts } from './sync/self-hosted-note-conflicts'
import { PluginEditorContextMenu } from '@/components/plugins/plugin-editor-context-menu'

const MathEditorDialog = dynamic(
  () => import('./math-editor-dialog').then((module) => module.MathEditorDialog),
  { ssr: false }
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

const EDITOR_SCROLLBAR_MIN_THUMB_SIZE = 44
// Keep classification for diagnostics while measuring full-document visual loading.
const ENABLE_LARGE_DOCUMENT_SOURCE_FALLBACK = false

interface EditorScrollMetrics {
  clientHeight: number
  scrollHeight: number
  scrollTop: number
}

function EditorScrollbar({
  refreshKey,
  scrollContainerId,
  scrollContainerRef,
}: {
  refreshKey: EditorViewMode
  scrollContainerId: string
  scrollContainerRef: { current: HTMLDivElement | null }
}) {
  const dragStateRef = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null)
  const [metrics, setMetrics] = useState<EditorScrollMetrics>({
    clientHeight: 0,
    scrollHeight: 0,
    scrollTop: 0,
  })

  const updateMetrics = useCallback(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    setMetrics({
      clientHeight: scrollContainer.clientHeight,
      scrollHeight: scrollContainer.scrollHeight,
      scrollTop: scrollContainer.scrollTop,
    })
  }, [scrollContainerRef])

  useLayoutEffect(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    const resizeObserver = new ResizeObserver(updateMetrics)
    resizeObserver.observe(scrollContainer)
    if (scrollContainer.firstElementChild) {
      resizeObserver.observe(scrollContainer.firstElementChild)
    }
    const editorContent = scrollContainer.querySelector(
      '.ProseMirror, textarea'
    )
    if (editorContent) {
      resizeObserver.observe(editorContent)
    }

    scrollContainer.addEventListener('scroll', updateMetrics, { passive: true })
    updateMetrics()

    return () => {
      resizeObserver.disconnect()
      scrollContainer.removeEventListener('scroll', updateMetrics)
    }
  }, [refreshKey, scrollContainerRef, updateMetrics])

  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight)
  const thumbHeight = metrics.scrollHeight > 0
    ? Math.min(
      metrics.clientHeight,
      Math.max(EDITOR_SCROLLBAR_MIN_THUMB_SIZE, metrics.clientHeight ** 2 / metrics.scrollHeight)
    )
    : metrics.clientHeight
  const thumbTravel = Math.max(0, metrics.clientHeight - thumbHeight)
  const thumbTop = maxScrollTop > 0 ? metrics.scrollTop / maxScrollTop * thumbTravel : 0
  const hasOverflow = maxScrollTop > 1

  const scrollToThumbPosition = useCallback((thumbPosition: number) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || thumbTravel <= 0) return

    const clampedPosition = Math.max(0, Math.min(thumbTravel, thumbPosition))
    scrollContainer.scrollTop = clampedPosition / thumbTravel * maxScrollTop
  }, [maxScrollTop, scrollContainerRef, thumbTravel])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !hasOverflow) return

    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)

    const clickedThumb = event.target instanceof Element
      && event.target.closest('[data-editor-scrollbar-thumb]')

    if (!clickedThumb) {
      const trackRect = event.currentTarget.getBoundingClientRect()
      scrollToThumbPosition(event.clientY - trackRect.top - thumbHeight / 2)
    }

    dragStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startScrollTop: scrollContainerRef.current?.scrollTop ?? 0,
    }
  }, [hasOverflow, scrollContainerRef, scrollToThumbPosition, thumbHeight])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current
    const scrollContainer = scrollContainerRef.current
    if (!dragState || dragState.pointerId !== event.pointerId || !scrollContainer || thumbTravel <= 0) return

    event.preventDefault()
    const scrollDelta = (event.clientY - dragState.startY) / thumbTravel * maxScrollTop
    scrollContainer.scrollTop = Math.max(0, Math.min(maxScrollTop, dragState.startScrollTop + scrollDelta))
  }, [maxScrollTop, scrollContainerRef, thumbTravel])

  const handlePointerEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current?.pointerId !== event.pointerId) return
    dragStateRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || !hasOverflow) return

    const pageSize = Math.max(40, scrollContainer.clientHeight * 0.85)
    const scrollBy = event.key === 'ArrowUp'
      ? -40
      : event.key === 'ArrowDown'
        ? 40
        : event.key === 'PageUp'
          ? -pageSize
          : event.key === 'PageDown'
            ? pageSize
            : null

    if (scrollBy !== null) {
      event.preventDefault()
      scrollContainer.scrollBy({ top: scrollBy })
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      scrollContainer.scrollTo({ top: event.key === 'Home' ? 0 : maxScrollTop })
    }
  }, [hasOverflow, maxScrollTop, scrollContainerRef])

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || !hasOverflow || event.deltaY === 0) return

    event.preventDefault()
    const deltaY = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * scrollContainer.clientHeight
        : event.deltaY
    scrollContainer.scrollTop += deltaY
  }, [hasOverflow, scrollContainerRef])

  return (
    <div
      role="scrollbar"
      aria-label="编辑器滚动条"
      aria-controls={scrollContainerId}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(maxScrollTop)}
      aria-valuenow={Math.round(metrics.scrollTop)}
      tabIndex={hasOverflow ? 0 : -1}
      className={cn(
        'editor-custom-scrollbar absolute inset-y-0 right-0 z-30 w-3 touch-none select-none',
        !hasOverflow && 'pointer-events-none opacity-0'
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
    >
      <div
        data-editor-scrollbar-thumb
        className="editor-custom-scrollbar-thumb absolute left-0 right-0"
        style={{ height: thumbHeight, transform: `translateY(${thumbTop}px)` }}
      />
    </div>
  )
}

const AI_GENERATION_LOADING_TEXT = '···'
const MOBILE_SCROLL_TOP_THRESHOLD = 160
function createDragHandleElement(): HTMLElement {
  const element = document.createElement('div')
  element.className = 'tiptap-drag-handle'
  element.addEventListener('dragstart', (event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  })
  return element
}

type EditorBlockTarget = {
  editor: CoreEditor
  from: number
  to: number
  expectedDoc?: CoreEditor['state']['doc']
}

type EditorBlockDragState = EditorBlockTarget & {
  startDoc: CoreEditor['state']['doc']
  targetPos: number | null
  dropTransaction?: Transaction | null
}

type EditorBlockPointerDragState = EditorBlockDragState & {
  pointerId: number
  startX: number
  startY: number
  pointerX: number
  pointerY: number
  moved: boolean
  indicatorPos: number | null
  preview: HTMLDivElement
  previewSnapshot?: {
    dom: HTMLElement
    clones: Map<Node, Node>
    undo: { node: Node; parent: Node; nextSibling: Node | null }[]
  }
  indicator: HTMLDivElement
  handle: HTMLElement
  controls: HTMLElement
  controlsOffsetY: number
  controlsFixedLeft: number
  controlsPosition: string
  controlsLeft: string
  controlsTop: string
  tableFrom: number | null
  originalOpacity: string
}

type ResolvedEditorBlockTarget = EditorBlockTarget & {
  node: ProseMirrorNode
}

function resolveEditorBlockTarget(target: EditorBlockTarget | null): ResolvedEditorBlockTarget | null {
  if (
    !target
    || target.editor.isDestroyed
    || (target.expectedDoc && target.editor.state.doc !== target.expectedDoc)
  ) {
    return null
  }

  const { doc } = target.editor.state
  if (
    !Number.isInteger(target.from)
    || !Number.isInteger(target.to)
    || target.from < 0
    || target.to <= target.from
    || target.to > doc.content.size
  ) {
    return null
  }

  const node = doc.nodeAt(target.from)
  if (!node || target.to !== target.from + node.nodeSize) {
    return null
  }

  return { ...target, node }
}

function getEditorTablePositionForRow(editor: CoreEditor, rowFrom: number): number | null {
  const $position = editor.state.doc.resolve(rowFrom)
  for (let depth = $position.depth; depth > 0; depth -= 1) {
    if ($position.node(depth).type.name === 'table') return $position.before(depth)
  }
  return null
}

function getEditorBlockDragTarget(target: EditorBlockTarget): EditorBlockTarget | null {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return null
  }

  const { editor, from: targetFrom, to: targetTo } = resolvedTarget
  const { selection } = editor.state
  // A blurred editor can retain an old multi-block selection. The hovered
  // handle must still drag its own block instead of that stale selection.
  if (!editor.isFocused || selection.empty) {
    return target
  }

  const selectionRanges = getSelectionRanges(selection.$from, selection.$to, 0)
  if (selectionRanges.length < 2) {
    return target
  }

  const targetIsSelected = selectionRanges.some(({ $from, $to }) => (
    targetFrom === $from.pos && targetTo === $to.pos
  ))
  if (!targetIsSelected) {
    return target
  }

  return {
    editor,
    from: selectionRanges[0].$from.pos,
    to: selectionRanges[selectionRanges.length - 1].$to.pos,
  }
}

function getEditorBlockTextSelection(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return null
  }

  const { from, node } = resolvedTarget
  if ((node.type.name === 'paragraph' || node.type.name === 'heading') && node.isTextblock) {
    return {
      from: from + 1,
      to: from + node.nodeSize - 1,
    }
  }

  if (node.type.name !== 'listItem' && node.type.name !== 'taskItem') {
    return null
  }

  const firstChild = node.firstChild
  if (!firstChild?.isTextblock) {
    return null
  }

  const childFrom = from + 1
  return {
    from: childFrom + 1,
    to: childFrom + firstChild.nodeSize - 1,
  }
}

function getEditorBlockActiveType(target: EditorBlockTarget | null): EditorBlockConversionType | null {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return null
  }

  const $from = resolvedTarget.editor.state.doc.resolve(selection.from)
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const nodeName = $from.node(depth).type.name
    if (nodeName === 'bulletList' || nodeName === 'orderedList' || nodeName === 'taskList') {
      return nodeName
    }
  }

  const textBlock = $from.parent
  if (textBlock.type.name === 'heading') {
    const level = Number(textBlock.attrs.level)
    if (level >= 1 && level <= 6) {
      return `heading${level}` as EditorBlockConversionType
    }
  }

  return textBlock.type.name === 'paragraph' ? 'paragraph' : null
}

function dispatchIsolatedEditorBlockTransaction(editor: CoreEditor, tr: Transaction) {
  editor.view.dispatch(closeHistory(tr))
  if (!editor.isDestroyed) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

function insertEditorBlockBelow(target: EditorBlockTarget | null, command?: SlashCommandItem['command']) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to, node } = resolvedTarget
  const { doc, schema } = editor.state
  const $from = doc.resolve(from)
  const parent = $from.parent
  const insertIndex = $from.index() + 1
  let insertedNode: ProseMirrorNode | null = null

  if (node.type.name === 'listItem' || node.type.name === 'taskItem') {
    const attrs = node.type.name === 'taskItem' ? { checked: false } : undefined
    const listItem = node.type.createAndFill(attrs)
    if (listItem && parent.canReplace(insertIndex, insertIndex, Fragment.from(listItem))) {
      insertedNode = listItem
    }
  } else {
    const paragraph = schema.nodes.paragraph?.createAndFill()
    if (paragraph && parent.canReplace(insertIndex, insertIndex, Fragment.from(paragraph))) {
      insertedNode = paragraph
    }
  }

  if (!insertedNode) {
    return
  }

  const tr = editor.state.tr.insert(to, insertedNode)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(to + 1, tr.doc.content.size))))
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, tr.scrollIntoView())
  command?.({
    editor,
    range: {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    },
  })
}

function openEditorBlockInsertMenu(target: EditorBlockTarget | null, clientRect: DOMRect) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  if (resolvedTarget.node.type.name === 'tableRow') {
    resolvedTarget.editor.chain().focus().addRowAfter().run()
    return
  }

  const frozenTarget: EditorBlockTarget = {
    editor: resolvedTarget.editor,
    from: resolvedTarget.from,
    to: resolvedTarget.to,
    expectedDoc: resolvedTarget.editor.state.doc,
  }

  document.dispatchEvent(new CustomEvent('slash-command-show', {
    detail: {
      editor: resolvedTarget.editor,
      range: {
        from: resolvedTarget.editor.state.selection.from,
        to: resolvedTarget.editor.state.selection.to,
      },
      clientRect,
      query: '',
      onSelectItem: (item: SlashCommandItem) => {
        insertEditorBlockBelow(frozenTarget, item.command)
      },
    },
  }))
}

function duplicateEditorBlock(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to } = resolvedTarget
  const slice = editor.state.doc.slice(from, to)
  const tr = editor.state.tr.replaceRange(to, to, slice)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(to + 1, tr.doc.content.size))))
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, tr.scrollIntoView())
}

function canMoveEditorBlock(target: EditorBlockTarget | null, direction: -1 | 1) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return false
  }

  const $from = resolvedTarget.editor.state.doc.resolve(resolvedTarget.from)
  const index = $from.index()
  return direction < 0 ? index > 0 : index < $from.parent.childCount - 1
}

function moveEditorBlockByOffset(target: EditorBlockTarget | null, direction: -1 | 1) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to } = resolvedTarget
  const $from = editor.state.doc.resolve(from)
  const index = $from.index()
  if (direction < 0 ? index === 0 : index >= $from.parent.childCount - 1) {
    return
  }
  const sibling = $from.parent.child(index + direction)

  moveEditorBlock({
    editor,
    from,
    to,
    startDoc: editor.state.doc,
    targetPos: direction < 0 ? from - sibling.nodeSize : to + sibling.nodeSize,
  })
}

function getEditorBlockMarkdown(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return null
  }

  const { editor, from, to } = resolvedTarget
  if (!editor.markdown) {
    return null
  }

  return editor.markdown.serialize({
    type: 'doc',
    content: editor.state.doc.slice(from, to).content.toJSON(),
  })
}

function copyEditorBlockContent(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  const text = resolvedTarget.editor.state.doc.textBetween(
    resolvedTarget.from,
    resolvedTarget.to,
    '\n',
    '\n',
  )
  void navigator.clipboard.writeText(text)
}

function copyEditorBlockMarkdown(target: EditorBlockTarget | null) {
  const markdown = getEditorBlockMarkdown(target)
  if (markdown !== null) {
    void navigator.clipboard.writeText(markdown)
  }
}

function clearEditorBlockFormatting(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return
  }

  const { editor } = resolvedTarget
  const startDoc = editor.state.doc
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr)
      return true
    })
    .setTextSelection(selection)
    .unsetAllMarks()
    .clearNodes()
    .scrollIntoView()
    .run()

  if (!editor.isDestroyed && editor.state.doc !== startDoc) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

function deleteEditorBlock(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to } = resolvedTarget
  const tr = editor.state.tr.deleteRange(from, to)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))))
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, tr.scrollIntoView())
}

function convertEditorBlock(target: EditorBlockTarget | null, type: EditorBlockConversionType) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return
  }

  const { editor } = resolvedTarget
  const startDoc = editor.state.doc
  const chain = editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr)
      return true
    })
    .setTextSelection(selection)
    .clearNodes()

  if (type === 'paragraph') {
    chain.setParagraph().run()
  } else if (type.startsWith('heading')) {
    const level = Number(type.slice('heading'.length)) as 1 | 2 | 3 | 4 | 5 | 6
    chain.setHeading({ level }).run()
  } else if (type === 'bulletList') {
    chain.toggleBulletList().run()
  } else if (type === 'orderedList') {
    chain.toggleOrderedList().run()
  } else {
    chain.toggleTaskList().run()
  }

  if (!editor.isDestroyed && editor.state.doc !== startDoc) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

function createEditorBlockDropTransaction(state: EditorBlockDragState, targetPos: number) {
  const { editor, from, to, startDoc } = state
  if (editor.isDestroyed || editor.state.doc !== startDoc || (targetPos >= from && targetPos <= to)) return null
  const slice = startDoc.slice(from, to)
  const tr = editor.state.tr.deleteRange(from, to)
  const insertPos = tr.mapping.map(targetPos)
  const $insert = tr.doc.resolve(insertPos)
  if (!$insert.parent.canReplace($insert.index(), $insert.index(), slice.content)) return null
  tr.insert(insertPos, slice.content)
  tr.setSelection(Selection.near(tr.doc.resolve(insertPos)))
  return tr.setMeta('uiEvent', 'drop')
}

function moveEditorBlock(state: EditorBlockDragState) {
  const { editor, startDoc, targetPos } = state
  if (editor.isDestroyed || editor.state.doc !== startDoc || targetPos === null) return
  const transaction = state.dropTransaction ?? createEditorBlockDropTransaction(state, targetPos)
  if (!transaction) return
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, transaction)
}

type EditorBlockDragBounds = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

function getEditorBlockHandleGeometry(editor: CoreEditor, pos: number, dom: HTMLElement) {
  const bounds = dom.getBoundingClientRect()
  const node = editor.state.doc.nodeAt(pos)
  let left = bounds.left
  let top = bounds.top
  let bottom = bounds.bottom
  let lineDom = dom
  if (node?.type.name === 'listItem' || node?.type.name === 'taskItem') {
    // An li includes all its nested lists. Its handle belongs to its own first
    // paragraph, not to the entire descendant rectangle.
    const paragraph = editor.view.nodeDOM(pos + 1)
    if (paragraph instanceof HTMLElement) {
      lineDom = paragraph
      top = paragraph.getBoundingClientRect().top
    }
    if (node.firstChild && node.childCount > 1) {
      const followingBlock = editor.view.nodeDOM(pos + 1 + node.firstChild.nodeSize)
      if (followingBlock instanceof HTMLElement) bottom = followingBlock.getBoundingClientRect().top
    } else if (dom.nextElementSibling instanceof HTMLElement) {
      bottom = dom.nextElementSibling.getBoundingClientRect().top
    }
    // Include markers and indentation in the hit area, and keep every nesting
    // level on the same gutter as ordinary blocks.
    for (let parent = dom.parentElement; parent && parent !== editor.view.dom; parent = parent.parentElement) {
      if (parent.tagName === 'UL' || parent.tagName === 'OL') left = parent.getBoundingClientRect().left
    }
  }
  const lineHeight = Number.parseFloat(getComputedStyle(lineDom).lineHeight) || 24
  const handleTop = node?.type.name === 'tableRow'
    ? bounds.top + (bounds.height - 24) / 2
    : top + Math.max(0, (Math.min(lineHeight, bounds.height) - 24) / 2)
  return { left, right: bounds.right, top, bottom, handleTop }
}

// Hit-test the browser DOM, then inspect only the local ProseMirror path and
// adjacent blocks. Mouse movement must not measure every block in the document.
function getEditorBlockCandidatesAtPoint(editor: CoreEditor, clientX: number, clientY: number) {
  const editorDom = editor.view.dom
  const editorBounds = editorDom.getBoundingClientRect()
  if (editorBounds.width <= 0 || editorBounds.height <= 0) return []

  const findChildAtY = (element: Element): HTMLElement | null => {
    let left = 0
    let right = element.children.length - 1
    let nearest: HTMLElement | null = null
    let nearestDistance = Number.POSITIVE_INFINITY
    while (left <= right) {
      const middle = Math.floor((left + right) / 2)
      const child = element.children[middle]
      if (!(child instanceof HTMLElement)) break
      const bounds = child.getBoundingClientRect()
      const distance = Math.max(bounds.top - clientY, clientY - bounds.bottom, 0)
      if (bounds.height > 0 && distance < nearestDistance) {
        nearest = child
        nearestDistance = distance
      }
      if (bounds.bottom < clientY || bounds.height <= 0) left = middle + 1
      else if (bounds.top > clientY) right = middle - 1
      else break
    }
    return nearest
  }

  const ownerDocument = editorDom.ownerDocument
  const hitX = Math.max(editorBounds.left + 1, Math.min(clientX, editorBounds.right - 1))
  let element = ownerDocument.elementFromPoint(hitX, clientY)
  if (element === editorDom || !element || !editorDom.contains(element)) {
    // The handle gutter and block margins can fall outside a text node. Probe
    // inside the content before resolving a nearby top-level block by height.
    element = ownerDocument.elementFromPoint((editorBounds.left + editorBounds.right) / 2, clientY)
  }
  if (!(element instanceof HTMLElement) || element === editorDom || !editorDom.contains(element)) {
    element = findChildAtY(editorDom)
  }
  if (!(element instanceof HTMLElement)) return []

  // A list's marker/indentation hit targets its container rather than its text.
  // Its children are vertically ordered; table rows remain a complete unit.
  while (/^(UL|OL|LI|TABLE|THEAD|TBODY|TFOOT)$/.test(element.tagName)) {
    const child = findChildAtY(element)
    if (!child || child === element) break
    element = child
  }

  let position: number
  try {
    position = editor.view.posAtDOM(element, 0)
  } catch {
    return []
  }
  const doc = editor.state.doc
  const $position = doc.resolve(Math.max(0, Math.min(position, doc.content.size)))
  const candidates = new Set<number>()
  const addBoundary = (node: ProseMirrorNode | null, pos: number, last: boolean) => {
    while (node?.isBlock) {
      candidates.add(pos)
      if (node.isTextblock || node.childCount === 0) break
      const child: ProseMirrorNode = node.child(last ? node.childCount - 1 : 0)
      pos += 1 + (last ? node.content.size - child.nodeSize : 0)
      node = child
    }
  }

  if (!$position.parent.inlineContent) {
    addBoundary($position.nodeBefore, $position.pos - ($position.nodeBefore?.nodeSize ?? 0), true)
    addBoundary($position.nodeAfter, $position.pos, false)
  }
  for (let depth = 1; depth <= $position.depth; depth += 1) {
    const node = $position.node(depth)
    const pos = $position.before(depth)
    candidates.add(pos)
    const parent = $position.node(depth - 1)
    const index = $position.index(depth - 1)
    const previous = parent.maybeChild(index - 1)
    addBoundary(previous, pos - (previous?.nodeSize ?? 0), true)
    addBoundary(parent.maybeChild(index + 1), pos + node.nodeSize, false)
  }
  return [...candidates]
}

function getEditorBlockTargetAtPoint(editor: CoreEditor, clientX: number, clientY: number): EditorBlockTarget | null {
  let target: EditorBlockTarget | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (const pos of getEditorBlockCandidatesAtPoint(editor, clientX, clientY)) {
    const node = editor.state.doc.nodeAt(pos)
    if (!node?.isBlock || node.type.name === 'tableCell' || node.type.name === 'tableHeader') continue
    const $position = editor.state.doc.resolve(pos)
    if ($position.index() === 0 && ($position.parent.type.name === 'listItem' || $position.parent.type.name === 'taskItem')) continue
    // A table's nested drag unit is the complete row, including cell padding.
    let insideTableRow = false
    for (let depth = $position.depth; depth > 0; depth -= 1) {
      if ($position.node(depth).type.name === 'tableRow') insideTableRow = true
    }
    if (insideTableRow) continue
    const dom = editor.view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) continue
    const bounds = getEditorBlockHandleGeometry(editor, pos, dom)
    if (bounds.bottom <= bounds.top || bounds.right <= bounds.left) continue
    const distanceY = Math.max(bounds.top - clientY, clientY - bounds.bottom, 0)
    if (distanceY > 6) continue
    const isListItem = node.type.name === 'listItem' || node.type.name === 'taskItem'
    const hitLeft = isListItem ? bounds.left - 64 : bounds.left
    const distanceX = Math.max(hitLeft - clientX, clientX - bounds.right, 0)
    const rowGutterPenalty = node.type.name === 'tableRow' && clientX < bounds.left - 24 ? 2 : 0
    const score = distanceY * 1000 + distanceX * 2 - $position.depth + rowGutterPenalty
    if (score < bestScore) {
      bestScore = score
      target = { editor, from: pos, to: pos + node.nodeSize }
    }
  }
  return target
}

function getEditorBlockDragBounds(dom: HTMLElement): EditorBlockDragBounds {
  return dom.getBoundingClientRect()
}

function createEditorBlockDragPreviewDom() {
  const preview = document.createElement('div')
  preview.className = 'tiptap-block-drag-preview'
  preview.setAttribute('aria-hidden', 'true')
  return preview
}

function updateEditorBlockDragPreview(dragState: EditorBlockPointerDragState, clientX: number, clientY: number) {
  const { editor, from, to, startDoc, tableFrom } = dragState
  const editorDom = editor.view.dom
  const slice = startDoc.slice(from, to)
  const $source = startDoc.resolve(from)
  const clearPreview = () => {
    editorDom.style.opacity = dragState.originalOpacity
    dragState.dropTransaction = null
    dragState.targetPos = null
    dragState.indicatorPos = null
    dragState.preview.style.visibility = 'hidden'
    dragState.indicator.style.visibility = 'hidden'
  }
  type DropTarget = { pos: number; anchor: number; before: boolean; bounds: EditorBlockDragBounds; score: number }
  let best: DropTarget | null = null
  for (const pos of getEditorBlockCandidatesAtPoint(editor, clientX, clientY)) {
    const node = startDoc.nodeAt(pos)
    if (!node?.isBlock || node.type.name === 'tableCell' || node.type.name === 'tableHeader') continue
    if (pos >= from && pos < to) continue
    if (tableFrom !== null && (node.type.name !== 'tableRow' || getEditorTablePositionForRow(editor, pos) !== tableFrom)) continue
    const dom = editor.view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) continue
    const bounds = getEditorBlockDragBounds(dom)
    if (bounds.height <= 0 || bounds.width <= 0) continue
    const before = clientY < bounds.top + bounds.height / 2
    const dropPos = before ? pos : pos + node.nodeSize
    if (dropPos > from && dropPos < to) continue
    const $drop = startDoc.resolve(dropPos)
    let insideTable = false
    if (slice.content.firstChild?.type.name === 'table') {
      for (let depth = $drop.depth; depth > 0; depth -= 1) {
        if ($drop.node(depth).type.name === 'table') insideTable = true
      }
    }
    if (insideTable || !$drop.parent.canReplace($drop.index(), $drop.index(), slice.content)) continue
    const distanceY = Math.max(bounds.top - clientY, clientY - bounds.bottom, 0)
    const distanceX = Math.max(bounds.left - clientX, clientX - bounds.right, 0)
    const sourceType = slice.content.firstChild?.type.name
    if ((sourceType === 'tableRow' || sourceType === 'listItem' || sourceType === 'taskItem') && distanceY > 12) continue
    const score = distanceY * 1000 + distanceX * 2 - $drop.depth
    if (!best || score < best.score) {
      best = { pos: dropPos, anchor: pos, before, bounds, score }
    }
  }

  const target = best
  const editorBounds = editorDom.getBoundingClientRect()
  let insideEditor = clientX >= editorBounds.left - 64 && clientX <= editorBounds.right + 16
    && clientY >= editorBounds.top - 16 && clientY <= editorBounds.bottom + 16
  if (tableFrom !== null) {
    const tableDom = editor.view.nodeDOM(tableFrom)
    if (tableDom instanceof HTMLElement) {
      const tableBounds = getEditorBlockDragBounds(tableDom)
      insideEditor = insideEditor && clientY >= tableBounds.top - 8 && clientY <= tableBounds.bottom + 8
    }
  }
  if (!target || !insideEditor || (target.pos >= from && target.pos <= to)) {
    clearPreview()
    return
  }

  const transaction = createEditorBlockDropTransaction(dragState, target.pos)
  if (!transaction) {
    clearPreview()
    return
  }
  if (target.pos === dragState.indicatorPos) return

  // Keep one snapshot for this drag. Revert its previous move before placing
  // blocks at the next target, instead of cloning the entire editor per target.
  // The live editor retains its layout so hit testing cannot chase the preview.
  if (!dragState.previewSnapshot) {
    const snapshot = editorDom.cloneNode(true) as HTMLElement
    const clones = new Map<Node, Node>()
    const pairNodes = (original: Node, clone: Node) => {
      clones.set(original, clone)
      original.childNodes.forEach((child, index) => pairNodes(child, clone.childNodes[index]))
    }
    pairNodes(editorDom, snapshot)
    snapshot.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'))
    snapshot.contentEditable = 'false'
    snapshot.inert = true
    snapshot.setAttribute('aria-hidden', 'true')
    dragState.previewSnapshot = { dom: snapshot, clones, undo: [] }
  }
  const { dom: snapshot, clones, undo } = dragState.previewSnapshot
  for (let index = undo.length - 1; index >= 0; index -= 1) {
    const operation = undo[index]
    operation.parent.insertBefore(operation.node, operation.nextSibling)
  }
  undo.length = 0
  const rememberPosition = (node: Node) => {
    if (node.parentNode) undo.push({ node, parent: node.parentNode, nextSibling: node.nextSibling })
  }
  const originalBounds = editorDom.getBoundingClientRect()
  Object.assign(snapshot.style, {
    position: 'fixed', left: `${originalBounds.left}px`, top: `${originalBounds.top}px`,
    width: `${originalBounds.width}px`, height: 'auto', minHeight: '0',
    margin: '0', opacity: '1', pointerEvents: 'none', boxSizing: 'border-box',
  })
  const anchorDom = editor.view.nodeDOM(target.anchor)
  const anchor = anchorDom && clones.get(anchorDom)
  if (!(anchor instanceof HTMLElement) || !anchor.parentNode) {
    clearPreview()
    return
  }
  const parent = anchor.parentNode
  const reference = target.before ? anchor : anchor.nextSibling
  const moved: HTMLElement[] = []
  for (let pos = from; pos < to;) {
    const node = startDoc.nodeAt(pos)
    const dom = editor.view.nodeDOM(pos)
    const clone = dom && clones.get(dom)
    if (!node || !(clone instanceof HTMLElement)) {
      clearPreview()
      return
    }
    rememberPosition(clone)
    parent.insertBefore(clone, reference)
    clone.style.opacity = '0.72'
    moved.push(clone)
    pos += node.nodeSize
  }
  // deleteRange may also remove an emptied list/blockquote. Mirror exactly the
  // ancestors removed by that deletion, rather than leaving an empty container.
  const deletion = editor.state.tr.deleteRange(from, to)
  for (let depth = $source.depth; depth > 0; depth -= 1) {
    const ancestorPos = $source.before(depth)
    const mapped = deletion.mapping.mapResult(ancestorPos, 1)
    if (!mapped.deletedAcross && deletion.doc.nodeAt(mapped.pos)?.type === $source.node(depth).type) continue
    const dom = editor.view.nodeDOM(ancestorPos)
    const clone = dom && clones.get(dom)
    if (clone instanceof HTMLElement && !moved.some(element => clone.contains(element))) {
      rememberPosition(clone)
      clone.remove()
    }
  }
  const root = editorDom.closest('.tiptap-editor') ?? document.body
  if (dragState.preview.firstChild !== snapshot) dragState.preview.replaceChildren(snapshot)
  Object.assign(dragState.preview.style, {
    visibility: 'visible', left: '0', top: '0', width: '0', opacity: '1', filter: 'none',
  })
  if (!dragState.preview.isConnected) root.appendChild(dragState.preview)
  if (!dragState.indicator.isConnected) root.appendChild(dragState.indicator)
  const movedBounds = moved[0].getBoundingClientRect()
  Object.assign(dragState.indicator.style, {
    visibility: 'visible', left: `${movedBounds.left}px`, top: `${movedBounds.top}px`, width: `${movedBounds.width}px`,
  })
  // Clip to the editor's scrolling viewport, including when a tall code block
  // or a nested list is moved close to the visible window edge.
  for (let element = editorDom.parentElement; element; element = element.parentElement) {
    if (!/(auto|scroll)/.test(getComputedStyle(element).overflowY)) continue
    const viewport = element.getBoundingClientRect()
    dragState.preview.style.clipPath = `inset(${Math.max(0, viewport.top)}px ${Math.max(0, innerWidth - viewport.right)}px ${Math.max(0, innerHeight - viewport.bottom)}px ${Math.max(0, viewport.left)}px)`
    dragState.preview.style.width = '100vw'
    dragState.preview.style.height = '100vh'
    break
  }
  editorDom.style.opacity = '0'
  dragState.targetPos = target.pos
  dragState.dropTransaction = transaction
  dragState.indicatorPos = target.pos
}

function clearEditorNativeDropCursor(editor: CoreEditor) {
  if (!editor.isDestroyed) {
    editor.view.dom.dispatchEvent(new Event('dragend'))
  }
}

const INTERNAL_TEXT_FILE_PATH_RE = /\.(?:md|txt|markdown|py|js|ts|jsx|tsx|css|scss|less|html|xml|json|yaml|yml|sh|bash|java|c|cpp|h|go|rs|sql|rb|php|vue|svelte|astro|toml|ini|conf|cfg|gitignore|env|example|template)$/i
const INTERNAL_IMAGE_FILE_PATH_RE = /\.(?:jpg|jpeg|png|gif|bmp|webp|svg)$/i
const WINDOWS_ABSOLUTE_PATH_RE = /^[a-zA-Z]:[\\/]/

function getDroppedMarkImageMimeType(fileName: string) {
  const extension = fileName.split('.').pop()?.toLowerCase()

  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  if (extension === 'webp') return 'image/webp'
  if (extension === 'gif') return 'image/gif'
  if (extension === 'svg') return 'image/svg+xml'
  return 'image/png'
}

function isEditorAiGenerationAction(action: unknown): action is EditorAiGenerationAction {
  return action === 'section' || action === 'summary' || action === 'custom'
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

type DroppedFileWithPath = File & {
  path?: string
  webkitRelativePath?: string
}

type DroppedFileLink = {
  label: string
  path: string
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function getLinkProtocol(href: string): string | null {
  if (WINDOWS_ABSOLUTE_PATH_RE.test(href)) {
    return null
  }

  return href.match(/^([a-z][a-z0-9+.-]*):/i)?.[1].toLowerCase() ?? null
}

function stripLocalLinkFragment(href: string): string {
  const hashIndex = href.indexOf('#')
  return hashIndex >= 0 ? href.slice(0, hashIndex) : href
}

function normalizeLocalFilePath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/')
  const hasUncPrefix = normalized.startsWith('//')
  const hasLeadingSlash = normalized.startsWith('/')
  const segments: string[] = []

  normalized.split('/').forEach((segment) => {
    if (!segment || segment === '.') {
      return
    }

    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop()
      } else if (!hasLeadingSlash) {
        segments.push(segment)
      }
      return
    }

    segments.push(segment)
  })

  const normalizedPath = segments.join('/')
  if (hasUncPrefix) {
    return `//${normalizedPath}`
  }

  return hasLeadingSlash ? `/${normalizedPath}` : normalizedPath
}

function getFilePathFromFileUrl(href: string): string {
  try {
    const url = new URL(href)
    let pathname = safeDecodeURIComponent(url.pathname)

    if (url.hostname && url.hostname !== 'localhost') {
      pathname = `//${url.hostname}${pathname}`
    }

    if (pathname.startsWith('/') && WINDOWS_ABSOLUTE_PATH_RE.test(pathname.slice(1))) {
      return pathname.slice(1)
    }

    return pathname
  } catch {
    const withoutProtocol = href.replace(/^file:\/\//i, '')
    return safeDecodeURIComponent(stripLocalLinkFragment(withoutProtocol))
  }
}

function getPathName(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.split('/').filter(Boolean).pop() || normalized || path
}

function normalizeWorkspacePathSegments(path: string): string[] {
  const normalized = path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+/g, '/')

  if (!normalized) {
    return []
  }

  const segments: string[] = []

  normalized.split('/').forEach((segment) => {
    if (!segment || segment === '.') {
      return
    }

    if (segment === '..') {
      if (segments.length > 0) {
        segments.pop()
      }
      return
    }

    segments.push(segment)
  })

  return segments
}

function toMarkdownRelativePath(currentFilePath: string, targetWorkspacePath: string): string {
  const currentSegments = normalizeWorkspacePathSegments(currentFilePath)
  const currentDirSegments = currentSegments.slice(0, -1)
  const targetSegments = normalizeWorkspacePathSegments(targetWorkspacePath)

  let commonPrefixLength = 0
  while (
    commonPrefixLength < currentDirSegments.length &&
    commonPrefixLength < targetSegments.length &&
    currentDirSegments[commonPrefixLength] === targetSegments[commonPrefixLength]
  ) {
    commonPrefixLength += 1
  }

  const upwardSegments = new Array(currentDirSegments.length - commonPrefixLength).fill('..')
  const downwardSegments = targetSegments.slice(commonPrefixLength)
  return [...upwardSegments, ...downwardSegments].join('/') || getPathName(targetWorkspacePath)
}

function encodeLocalLinkHref(path: string): string {
  return encodeURI(path)
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
}

function toFileUrl(path: string): string {
  const normalized = normalizeLocalFilePath(path)
  const encodedPath = encodeLocalLinkHref(normalized)

  if (normalized.startsWith('//')) {
    return `file:${encodedPath}`
  }

  if (normalized.startsWith('/') || WINDOWS_ABSOLUTE_PATH_RE.test(normalized)) {
    return `file://${normalized.startsWith('/') ? '' : '/'}${encodedPath}`
  }

  return encodedPath
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]')
}

function escapeMarkdownText(text: string): string {
  return text.replace(/\\/g, '\\\\')
}

function createMarkdownLink(href: string, label: string): string {
  return `[${escapeMarkdownLinkText(label)}](${href})`
}

function getDroppedFilePath(file: File): string | null {
  const droppedFile = file as DroppedFileWithPath
  return droppedFile.path || droppedFile.webkitRelativePath || null
}

function normalizePathForCompare(path: string): string {
  const normalized = normalizeLocalFilePath(path).replace(/\/+$/, '')
  return WINDOWS_ABSOLUTE_PATH_RE.test(normalized) ? normalized.toLowerCase() : normalized
}

function getPathInsideRoot(path: string, root: string): string | null {
  const normalizedPath = normalizePathForCompare(path)
  const normalizedRoot = normalizePathForCompare(root)

  if (normalizedPath === normalizedRoot) {
    return ''
  }

  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) {
    return null
  }

  return normalizeLocalFilePath(path).slice(normalizeLocalFilePath(root).replace(/\/+$/, '').length + 1)
}

async function getWorkspaceRelativePathForAbsolutePath(path: string): Promise<string | null> {
  const workspace = await getWorkspacePath()

  if (workspace.isCustom) {
    return getPathInsideRoot(path, workspace.path)
  }

  const appDir = await appDataDir()
  const defaultWorkspacePath = await join(appDir, 'article')
  return getPathInsideRoot(path, defaultWorkspacePath)
}

async function getMarkdownHrefForDroppedPath(path: string, currentFilePath: string): Promise<string> {
  const normalizedPath = normalizeLocalFilePath(path)
  const markdownPath = isRecordTabPath(currentFilePath) ? '' : currentFilePath

  if (isAbsoluteFsPath(normalizedPath)) {
    const workspaceRelativePath = await getWorkspaceRelativePathForAbsolutePath(normalizedPath)

    if (workspaceRelativePath !== null) {
      return encodeLocalLinkHref(toMarkdownRelativePath(markdownPath, workspaceRelativePath))
    }

    return toFileUrl(normalizedPath)
  }

  return encodeLocalLinkHref(toMarkdownRelativePath(markdownPath, normalizedPath))
}

async function createMarkdownLinksForDroppedPaths(files: DroppedFileLink[], currentFilePath: string): Promise<string[]> {
  return await Promise.all(
    files.map(async (file) => {
      const href = await getMarkdownHrefForDroppedPath(file.path, currentFilePath)
      return createMarkdownLink(href, file.label)
    })
  )
}

function getFileUrlsFromDataTransfer(dataTransfer: DataTransfer): string[] {
  const uriList = dataTransfer.getData('text/uri-list')

  if (uriList) {
    return uriList
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#') && line.startsWith('file://'))
  }

  const plainText = dataTransfer.getData('text/plain') || dataTransfer.getData('text')
  if (!plainText) {
    return []
  }

  return plainText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('file://'))
}

async function getDroppedFileMarkdownLinks(dataTransfer: DataTransfer, currentFilePath: string): Promise<string[]> {
  const droppedFiles: DroppedFileLink[] = []

  if (hasFileManagerDragData(dataTransfer)) {
    const path = getFileManagerDragPath(dataTransfer).trim()
    if (path) {
      droppedFiles.push({ path, label: getPathName(path) })
    }
  } else {
    const fileUrls = getFileUrlsFromDataTransfer(dataTransfer)

    if (fileUrls.length > 0) {
      fileUrls.forEach((fileUrl) => {
        const path = normalizeLocalFilePath(getFilePathFromFileUrl(fileUrl))
        droppedFiles.push({ path, label: getPathName(path) })
      })
    } else {
      Array.from(dataTransfer.files || []).forEach((file) => {
        const path = getDroppedFilePath(file)
        if (path) {
          droppedFiles.push({ path, label: file.name || getPathName(path) })
        }
      })
    }
  }

  return await createMarkdownLinksForDroppedPaths(droppedFiles, currentFilePath)
}

function resolveLocalLinkPath(href: string, currentFilePath: string): string {
  const decodedPath = safeDecodeURIComponent(stripLocalLinkFragment(href)).trim()

  if (!decodedPath) {
    return ''
  }

  if (isAbsoluteFsPath(decodedPath)) {
    return normalizeLocalFilePath(decodedPath)
  }

  const parentDir = currentFilePath.includes('/')
    ? currentFilePath.substring(0, currentFilePath.lastIndexOf('/'))
    : ''
  return normalizeLocalFilePath(parentDir ? `${parentDir}/${decodedPath}` : decodedPath)
}

function isInternalFilePath(path: string): boolean {
  return INTERNAL_TEXT_FILE_PATH_RE.test(path) || INTERNAL_IMAGE_FILE_PATH_RE.test(path)
}

async function getOpenableLocalPath(path: string): Promise<string> {
  if (isAbsoluteFsPath(path)) {
    return path
  }

  const workspace = await getWorkspacePath()

  if (workspace.isCustom) {
    const pathOptions = await getFilePathOptions(path)
    return pathOptions.path
  }

  const appDir = await appDataDir()
  return await join(appDir, 'article', path)
}

async function openLocalPathWithDefaultApp(path: string) {
  await openPath(await getOpenableLocalPath(path))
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

function promoteFirstTableRowInMarkdown(node: JSONContent): JSONContent {
  const [firstRow, ...remainingRows] = node.content ?? []
  if (!firstRow?.content?.length) return node

  const hasHeader = firstRow.content.some(cell => cell.type === 'tableHeader')
  if (hasHeader) return node

  return {
    ...node,
    content: [
      {
        ...firstRow,
        content: firstRow.content.map(cell => (
          cell.type === 'tableCell' ? { ...cell, type: 'tableHeader' } : cell
        )),
      },
      ...remainingRows,
    ],
  }
}

// Fork (A-3): 沒動過的表格存檔時輸出原文；動過的才走上游的 parse/render（對齊、儲存格換行 <br>）
const MarkdownTable = withRawTableRoundtrip(Table.extend({
  parseMarkdown: (token, helpers) => {
    const tableToken = token as {
      header?: Array<{ tokens: MarkdownToken[] }>
      rows?: Array<Array<{ tokens: MarkdownToken[] }>>
      align?: Array<string | null>
    }
    const alignmentForColumn = (index: number) => {
      const alignment = tableToken.align?.[index]
      return alignment === 'left' || alignment === 'center' || alignment === 'right' ? alignment : null
    }
    const rows: JSONContent[] = []

    if (tableToken.header) {
      rows.push(helpers.createNode('tableRow', {}, tableToken.header.map((cell, index) => (
        helpers.createNode('tableHeader', { align: alignmentForColumn(index) }, [
          { type: 'paragraph', content: helpers.parseInline(cell.tokens) },
        ])
      ))))
    }

    tableToken.rows?.forEach(row => {
      rows.push(helpers.createNode('tableRow', {}, row.map((cell, index) => (
        helpers.createNode('tableCell', { align: alignmentForColumn(index) }, [
          { type: 'paragraph', content: helpers.parseInline(cell.tokens) },
        ])
      ))))
    })

    return helpers.createNode('table', undefined, rows)
  },
  renderMarkdown: (node, helpers) => {
    const promotedNode = promoteFirstTableRowInMarkdown(node)
    // Preserve cell breaks before the table renderer collapses whitespace.
    const markdown = renderTableToMarkdown(promotedNode, {
      ...helpers,
      renderChildren: (children, separator) => {
        if (!Array.isArray(children) && children.type === 'paragraph' && !children.content?.length) {
          return ''
        }
        return helpers.renderChildren(children, separator).replace(/ {2}\n|\n/g, '<br>')
      },
    }, { cellLineSeparator: '<br>' })
    const columnCount = Math.max(0, ...(promotedNode.content ?? []).map(row => row.content?.length ?? 0))
    if (columnCount === 0) return markdown

    const alignments = Array.from({ length: columnCount }, (_, columnIndex) => {
      for (const row of promotedNode.content ?? []) {
        const alignment = row.content?.[columnIndex]?.attrs?.align
        if (alignment === 'left' || alignment === 'center' || alignment === 'right') return alignment
      }
      return null
    })
    if (alignments.every(alignment => alignment === null)) return markdown

    const lines = markdown.split('\n')
    lines[2] = `| ${alignments.map(alignment => (
      alignment === 'left' ? ':---' : alignment === 'center' ? ':---:' : alignment === 'right' ? '---:' : '---'
    )).join(' | ')} |`
    return lines.join('\n')
  },
}))

function addTableCellAlignment() {
  return {
    align: {
      default: null,
      parseHTML: (element: HTMLElement) => {
        const value = element.getAttribute('data-align') ?? element.style.textAlign
        return value === 'left' || value === 'center' || value === 'right' ? value : null
      },
      renderHTML: (attributes: { align?: string | null }) => (
        attributes.align === 'left' || attributes.align === 'center' || attributes.align === 'right'
          ? { 'data-align': attributes.align }
          : {}
      ),
    },
  }
}

const MarkdownTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...addTableCellAlignment() }
  },
})

const MarkdownTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...addTableCellAlignment() }
  },
})

function normalizePastedTableNode(
  node: ProseMirrorNode,
  tableCellType: NodeType,
  tableHeaderType: NodeType
): ProseMirrorNode {
  if (node.type.name === 'table' && node.childCount > 0) {
    const firstRow = node.firstChild
    const isHeaderlessTable = firstRow
      && firstRow.childCount > 0
      && Array.from({ length: firstRow.childCount }, (_, index) => firstRow.child(index))
        .every(cell => cell.type === tableCellType)

    if (firstRow && isHeaderlessTable) {
      const headerCells = Array.from({ length: firstRow.childCount }, (_, index) => {
        const cell = firstRow.child(index)
        return tableHeaderType.create(cell.attrs, cell.content, cell.marks)
      })
      const rows = [firstRow.copy(Fragment.fromArray(headerCells))]

      for (let index = 1; index < node.childCount; index += 1) {
        rows.push(node.child(index))
      }

      return node.copy(Fragment.fromArray(rows))
    }
  }

  if (node.isLeaf) return node

  const content = normalizePastedTableFragment(node.content, tableCellType, tableHeaderType)
  return content.eq(node.content) ? node : node.copy(content)
}

function normalizePastedTableFragment(
  fragment: Fragment,
  tableCellType: NodeType,
  tableHeaderType: NodeType
): Fragment {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach(node => {
    nodes.push(normalizePastedTableNode(node, tableCellType, tableHeaderType))
  })
  return Fragment.fromArray(nodes)
}

function isInlineCodeOnlySelection(selection: Selection, slice: Slice): boolean {
  if (!selection.$from.sameParent(selection.$to)) return false

  let hasText = false
  let containsOnlyInlineCode = true

  slice.content.descendants(node => {
    if (node.isText) {
      hasText = true
      if (!node.marks.some(mark => mark.type.name === 'code')) {
        containsOnlyInlineCode = false
      }
    } else if (node.isInline) {
      containsOnlyInlineCode = false
    }

    return containsOnlyInlineCode
  })

  return hasText && containsOnlyInlineCode
}

// 自定义扩展：处理粘贴 Markdown 文本
const PasteMarkdown = Extension.create({
  name: 'pasteMarkdown',

  addProseMirrorPlugins() {
    const { editor } = this
    return [
      new Plugin({
        props: {
          transformPasted(slice) {
            const { tableCell, tableHeader } = editor.schema.nodes
            if (!tableCell || !tableHeader) return slice

            const content = normalizePastedTableFragment(slice.content, tableCell, tableHeader)
            return content.eq(slice.content)
              ? slice
              : new Slice(content, slice.openStart, slice.openEnd)
          },
          handlePaste(_view, event, _slice) {
            void _slice
            const rawText = (event as ClipboardEvent).clipboardData?.getData('text/plain')

            if (!rawText) {
              return false
            }

            const text = stripUnsupportedMarkdownControlCharacters(rawText)

            const { selection, schema } = _view.state
            const codeBlockType = schema.nodes.codeBlock
            const isPastingInsideCodeBlock =
              codeBlockType != null &&
              selection.$from.parent.type === codeBlockType &&
              selection.$to.parent.type === codeBlockType

            if (isPastingInsideCodeBlock) {
              _view.dispatch(_view.state.tr.insertText(text, selection.from, selection.to))
              return true
            }

            const table = parseStandaloneMarkdownTable(text)
            if (table) {
              editor.commands.insertContent(table)
              return true
            }

            // 检查文本是否看起来像 Markdown
            if (looksLikeMarkdown(text)) {
              // 使用 editor.commands.insertContent 插入 Markdown 内容
              editor.commands.insertContent(text, { contentType: 'markdown' })
              return true
            }

            return false
          },
        },
      }),
    ]
  },
})

interface BlurSelectionState {
  focused: boolean
  from: number
  to: number
}

interface SelfHostedRemoteCursor {
  deviceId: string
  label: string
  anchor: number
  head: number
  coordinateSpace: 'markdown' | 'prosemirror'
}

const selfHostedRemoteCursorPluginKey = new PluginKey<SelfHostedRemoteCursor[]>('selfHostedRemoteCursors')
const REMOTE_CURSOR_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2']

function remoteCursorColor(deviceId: string) {
  let hash = 0
  for (const character of deviceId) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0
  return REMOTE_CURSOR_COLORS[Math.abs(hash) % REMOTE_CURSOR_COLORS.length]!
}

function createRemoteCursorDecorations(
  doc: ProseMirrorNode,
  cursors: SelfHostedRemoteCursor[],
) {
  const decorations: Decoration[] = []
  const maxPosition = doc.content.size
  for (const cursor of cursors) {
    const anchor = Math.max(0, Math.min(cursor.anchor, maxPosition))
    const head = Math.max(0, Math.min(cursor.head, maxPosition))
    const color = remoteCursorColor(cursor.deviceId)
    if (anchor !== head) {
      decorations.push(Decoration.inline(Math.min(anchor, head), Math.max(anchor, head), {
        style: `background-color: color-mix(in srgb, ${color} 22%, transparent);`,
        class: 'self-hosted-remote-selection',
      }))
    }
    decorations.push(Decoration.widget(head, () => {
      const cursorElement = document.createElement('span')
      cursorElement.className = 'self-hosted-remote-cursor'
      cursorElement.style.borderColor = color
      cursorElement.setAttribute('aria-label', `${cursor.label} 的光标`)
      const label = document.createElement('span')
      label.className = 'self-hosted-remote-cursor-label'
      label.style.backgroundColor = color
      label.textContent = cursor.label
      cursorElement.append(label)
      return cursorElement
    }, { key: cursor.deviceId, side: 1 }))
  }
  return DecorationSet.create(doc, decorations)
}

const SelfHostedRemoteCursors = Extension.create({
  name: 'selfHostedRemoteCursors',

  addProseMirrorPlugins() {
    return [new Plugin<SelfHostedRemoteCursor[]>({
      key: selfHostedRemoteCursorPluginKey,
      state: {
        init: () => [],
        apply(transaction, current) {
          const next = transaction.getMeta(selfHostedRemoteCursorPluginKey) as SelfHostedRemoteCursor[] | undefined
          if (next) return next
          return current.map(cursor => ({
            ...cursor,
            anchor: transaction.mapping.map(cursor.anchor),
            head: transaction.mapping.map(cursor.head),
          }))
        },
      },
      props: {
        decorations(state) {
          return createRemoteCursorDecorations(
            state.doc,
            selfHostedRemoteCursorPluginKey.getState(state) ?? [],
          )
        },
      },
    })]
  },
})

function updateSelfHostedRemoteCursors(
  editor: TipTapReactEditor,
  cursors: SelfHostedRemoteCursor[],
) {
  editor.view.dispatch(editor.state.tr.setMeta(selfHostedRemoteCursorPluginKey, cursors))
}

function projectRemoteCursorPosition(position: number, fromLength: number, toLength: number) {
  const safePosition = Math.max(0, Math.min(position, fromLength))
  if (fromLength <= 0 || toLength <= 0) return 0
  return Math.round((safePosition / fromLength) * toLength)
}

function projectRemoteCursor(
  cursor: SelfHostedRemoteCursor,
  coordinateSpace: SelfHostedRemoteCursor['coordinateSpace'],
  markdownLength: number,
  proseMirrorLength: number,
): SelfHostedRemoteCursor {
  if (cursor.coordinateSpace === coordinateSpace) return cursor
  const [fromLength, toLength] = coordinateSpace === 'markdown'
    ? [proseMirrorLength, markdownLength]
    : [markdownLength, proseMirrorLength]
  return {
    ...cursor,
    anchor: projectRemoteCursorPosition(cursor.anchor, fromLength, toLength),
    head: projectRemoteCursorPosition(cursor.head, fromLength, toLength),
    coordinateSpace,
  }
}

function getEditorPresenceSelection(editor: TipTapReactEditor) {
  const selection = editor.state.selection
  if (isFullDocumentSelection(selection, editor.state.doc.content.size)) {
    return { anchor: selection.head, head: selection.head }
  }
  return { anchor: selection.anchor, head: selection.head }
}

interface TextReplacement {
  from: number
  to: number
  insert: string
}

function singleTextReplacement(base: string, next: string): TextReplacement {
  const prefixLimit = Math.min(base.length, next.length)
  let from = 0
  while (from < prefixLimit && base[from] === next[from]) from++

  const suffixLimit = Math.min(base.length, next.length) - from
  let suffix = 0
  while (suffix < suffixLimit
    && base[base.length - 1 - suffix] === next[next.length - 1 - suffix]) {
    suffix++
  }
  return {
    from,
    to: base.length - suffix,
    insert: next.slice(from, next.length - suffix),
  }
}

function mergeCollaborationSetupMarkdown(base: string, local: string, remote: string) {
  if (local === base) return remote
  if (remote === base || local === remote) return local

  const localChange = singleTextReplacement(base, local)
  const remoteChange = singleTextReplacement(base, remote)
  if (localChange.from === remoteChange.from
    && localChange.to === remoteChange.to
    && localChange.insert === remoteChange.insert) {
    return remote
  }

  if (localChange.to <= remoteChange.from) {
    return remote.slice(0, localChange.from)
      + localChange.insert
      + remote.slice(localChange.to)
  }
  if (remoteChange.to <= localChange.from) {
    const remoteOffset = remoteChange.insert.length - (remoteChange.to - remoteChange.from)
    const from = localChange.from + remoteOffset
    const to = localChange.to + remoteOffset
    return remote.slice(0, from) + localChange.insert + remote.slice(to)
  }
  return null
}

const blurSelectionPluginKey = new PluginKey<BlurSelectionState>('blurSelectionHighlight')

function isFullDocumentRange(from: number, to: number, docSize: number): boolean {
  const start = Math.min(from, to)
  const end = Math.max(from, to)

  if (start === end || docSize <= 0) {
    return false
  }

  if (start <= 0 && end >= docSize) {
    return true
  }

  return docSize > 2 && start <= 1 && end >= docSize - 1
}

function isFullDocumentSelection(selection: Selection, docSize: number): boolean {
  if (selection.empty) {
    return false
  }

  return selection instanceof AllSelection || isFullDocumentRange(selection.from, selection.to, docSize)
}

function isFocusWithinEditor(view: EditorView): boolean {
  const activeElement = view.dom.ownerDocument.activeElement

  return view.hasFocus() || Boolean(activeElement && view.dom.contains(activeElement))
}

const BlurSelectionHighlight = Extension.create({
  name: 'blurSelectionHighlight',

  addProseMirrorPlugins() {
    const { editor } = this
    let pendingBlurFrame: number | null = null
    let pendingBlurWindow: Window | null = null
    let pendingFocusFrame: number | null = null
    let pendingFocusWindow: Window | null = null
    let pointerSelecting = false

    const cancelPendingBlur = () => {
      if (pendingBlurFrame === null) {
        return
      }

      pendingBlurWindow?.cancelAnimationFrame(pendingBlurFrame)
      pendingBlurFrame = null
      pendingBlurWindow = null
    }

    const cancelPendingFocus = () => {
      if (pendingFocusFrame === null) return
      pendingFocusWindow?.cancelAnimationFrame(pendingFocusFrame)
      pendingFocusFrame = null
      pendingFocusWindow = null
    }

    const scheduleFocusedSelection = (view: EditorView) => {
      if (view.isDestroyed || pointerSelecting || !isFocusWithinEditor(view)) return
      cancelPendingBlur()
      if (pendingFocusFrame !== null) return
      pendingFocusWindow = view.dom.ownerDocument.defaultView
      if (!pendingFocusWindow) return

      pendingFocusFrame = pendingFocusWindow.requestAnimationFrame(() => {
        pendingFocusFrame = null
        pendingFocusWindow = null
        if (view.isDestroyed || view.composing || pointerSelecting || !isFocusWithinEditor(view)) return
        const current = blurSelectionPluginKey.getState(view.state)
        if (!current || (current.focused && current.from === current.to)) return

        const tr = view.state.tr
        // Removing decoration spans can write the model selection back to the
        // DOM. Read the completed pointer selection first so an old range
        // cannot replace the caret or range the browser has just placed.
        if (view.hasFocus() && tr.selection instanceof TextSelection) {
          const nativeSelection = view.dom.ownerDocument.getSelection()
          const anchorNode = nativeSelection?.anchorNode
          const focusNode = nativeSelection?.focusNode
          if (!nativeSelection || !anchorNode || !focusNode
            || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return

          try {
            const anchor = view.posAtDOM(anchorNode, nativeSelection.anchorOffset)
            const head = view.posAtDOM(focusNode, nativeSelection.focusOffset)
            if (anchor !== tr.selection.anchor || head !== tr.selection.head) {
              tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)))
            }
          } catch {
            return
          }
        }

        view.dispatch(tr.setMeta(blurSelectionPluginKey, {
          focused: true,
          from: 0,
          to: 0,
        }).setMeta('addToHistory', false))
      })
    }

    const setBlurredIfFocusLeftEditor = (view: EditorView) => {
      if (view.isDestroyed) return
      if (isFocusWithinEditor(view)) {
        return
      }

      const { selection } = view.state
      const { from, to } = selection
      const shouldKeepSelection = from !== to && !isFullDocumentSelection(selection, view.state.doc.content.size)
      view.dispatch(view.state.tr.setMeta(blurSelectionPluginKey, {
        focused: false,
        from: shouldKeepSelection ? from : 0,
        to: shouldKeepSelection ? to : 0,
      }))
    }

    return [
      new Plugin<BlurSelectionState>({
        key: blurSelectionPluginKey,
        view: view => {
          const ownerDocument = view.dom.ownerDocument
          const ownerWindow = ownerDocument.defaultView
          const finishPointerSelection = () => {
            if (!pointerSelecting) return
            pointerSelecting = false
            scheduleFocusedSelection(view)
          }
          const cancelPointerSelection = () => {
            pointerSelecting = false
            cancelPendingFocus()
          }
          ownerDocument.addEventListener('pointerup', finishPointerSelection, true)
          ownerDocument.addEventListener('pointercancel', finishPointerSelection, true)
          ownerWindow?.addEventListener('blur', cancelPointerSelection)

          return {
            destroy() {
              ownerDocument.removeEventListener('pointerup', finishPointerSelection, true)
              ownerDocument.removeEventListener('pointercancel', finishPointerSelection, true)
              ownerWindow?.removeEventListener('blur', cancelPointerSelection)
              cancelPendingBlur()
              cancelPendingFocus()
            },
          }
        },
        state: {
          init: () => ({
            focused: false,
            from: 0,
            to: 0,
          }),
          apply(tr, value) {
            const meta = tr.getMeta(blurSelectionPluginKey) as BlurSelectionState | undefined
            if (meta) return meta

            const focused = tr.selectionSet && editor.isFocused ? true : value.focused
            const keepRange = !focused && !tr.selection.empty
              && !isFullDocumentSelection(tr.selection, tr.doc.content.size)
            return {
              focused,
              from: keepRange ? tr.selection.from : 0,
              to: keepRange ? tr.selection.to : 0,
            }
          },
        },
        props: {
          decorations(state) {
            const pluginState = blurSelectionPluginKey.getState(state)
            if (!pluginState || pluginState.focused || pluginState.from === pluginState.to) {
              return DecorationSet.empty
            }

            const from = Math.max(0, Math.min(pluginState.from, state.doc.content.size))
            const to = Math.max(0, Math.min(pluginState.to, state.doc.content.size))
            if (from === to || isFullDocumentRange(from, to, state.doc.content.size)) {
              return DecorationSet.empty
            }

            return DecorationSet.create(state.doc, [
              Decoration.inline(Math.min(from, to), Math.max(from, to), {
                class: 'tiptap-blur-selection',
              }),
            ])
          },
          handleDOMEvents: {
            focus(view) {
              cancelPendingBlur()
              scheduleFocusedSelection(view)
              return false
            },
            pointerdown(_view, event) {
              if (event.button !== 0 || !event.isPrimary) return false
              pointerSelecting = true
              cancelPendingBlur()
              cancelPendingFocus()
              return false
            },
            blur(view) {
              cancelPendingFocus()
              cancelPendingBlur()
              pendingBlurWindow = view.dom.ownerDocument.defaultView

              if (!pendingBlurWindow) {
                setBlurredIfFocusLeftEditor(view)
                return false
              }

              pendingBlurFrame = pendingBlurWindow.requestAnimationFrame(() => {
                pendingBlurFrame = null
                pendingBlurWindow = null
                setBlurredIfFocusLeftEditor(view)
              })

              return false
            },
          },
        },
      }),
    ]
  },
})

const MARKDOWN_TABLE_SEPARATOR_CELL_RE = /^:?-+:?$/
const EMPTY_MARKDOWN_PLACEHOLDER_LINES = new Set(['&nbsp;', '&#x20;', '&#32;'])

function isEmptyMarkdownPlaceholderLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed === '' || EMPTY_MARKDOWN_PLACEHOLDER_LINES.has(trimmed)
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null

  return trimmed
    .slice(1, -1)
    .split('|')
    .map(cell => cell.trim())
}

function parseStandaloneMarkdownTable(markdown: string): JSONContent | null {
  const allLines = markdown.split(/\r?\n/)
  let firstContentLine = 0
  let lastContentLine = allLines.length

  while (firstContentLine < lastContentLine && isEmptyMarkdownPlaceholderLine(allLines[firstContentLine] ?? '')) {
    firstContentLine += 1
  }
  while (lastContentLine > firstContentLine && isEmptyMarkdownPlaceholderLine(allLines[lastContentLine - 1] ?? '')) {
    lastContentLine -= 1
  }

  const lines = allLines.slice(firstContentLine, lastContentLine)
  if (lines.length < 2) return null

  const header = splitMarkdownTableRow(lines[0] ?? '')
  const separator = splitMarkdownTableRow(lines[1] ?? '')
  if (
    !header
    || !separator
    || header.length === 0
    || header.length !== separator.length
    || !separator.every(cell => MARKDOWN_TABLE_SEPARATOR_CELL_RE.test(cell))
  ) {
    return null
  }

  const rows = lines.slice(2).map(splitMarkdownTableRow)
  if (rows.some(row => !row || row.length !== header.length)) return null

  const createCell = (type: 'tableHeader' | 'tableCell', text: string): JSONContent => ({
    type,
    content: [{
      type: 'paragraph',
      content: text ? [{ type: 'text', text }] : [],
    }],
  })

  return {
    type: 'table',
    content: [
      {
        type: 'tableRow',
        content: header.map(cell => createCell('tableHeader', cell)),
      },
      ...rows.map(row => ({
        type: 'tableRow',
        content: row!.map(cell => createCell('tableCell', cell)),
      })),
    ],
  }
}

function getPlainTextTableClipboardContent(slice: Slice): string | null {
  let isPlainText = true
  slice.content.descendants(node => {
    if (
      node.marks.length > 0
      || (node.type.name !== 'paragraph' && node.type.name !== 'text' && node.type.name !== 'hardBreak')
    ) {
      isPlainText = false
    }
    return isPlainText
  })
  if (!isPlainText) return null

  // Paragraph serialization adds blank lines between rows. Preserve the literal
  // line structure only when the complete plain-text selection forms a table.
  const text = slice.content.textBetween(0, slice.content.size, '\n', '\n')
  return parseStandaloneMarkdownTable(text) ? text : null
}

function containsMarkdownTable(text: string): boolean {
  const lines = text.split(/\r?\n/)

  return lines.some((line, index) => {
    // A table needs a header followed by a delimiter row. A pipe in prose
    // alone should not switch the paste to Markdown parsing.
    if (index === 0 || !lines[index - 1].includes('|') || !line.includes('|')) return false

    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
    return cells.every(cell => MARKDOWN_TABLE_SEPARATOR_CELL_RE.test(cell.trim()))
  })
}

// 简单的启发式函数：检查文本是否看起来像 Markdown
function looksLikeMarkdown(text: string): boolean {
  return (
    containsMarkdownTable(text) || // 表格，包括前后带正文的 Markdown
    /^#{1,6}\s/.test(text) || // 标题
    /\*\*[^*]+\*\*/.test(text) || // 粗体
    /\*[^*]+\*/.test(text) || // 斜体
    /\[.+\]\(.+\)/.test(text) || // 链接
    /^[-*+]\s/.test(text) || // 无序列表
    /^\d+\.\s/.test(text) || // 有序列表
    /^>\s/.test(text) || // 引用
    /^```[\s\S]*```$/.test(text) || // 代码块
    /`[^`]+`/.test(text) || // 行内代码
    /\$\$[\s\S]+?\$\$/.test(text) || // 块级公式
    /(^|[^\$])\$[^\$\n]+\$(?!\$)/.test(text) // 行内公式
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

export type MarkdownFlushRef = RefObject<(() => boolean) | null>
export type MarkdownChangeHandler = (content: string) => void

interface TipTapEditorProps {
  initialContent: string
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
  recordMobileFormatTarget?: HTMLDivElement | null
  scrollable?: boolean
  mobileMode?: boolean
  applyLayoutPreferences?: boolean
  enableLargeDocumentMode?: boolean
  isActive?: boolean
  exposeToPluginHost?: boolean
  onTerminate?: () => void
  /** Fork（almanac ALMNC-54.16）：放在內文上方、跟著內文捲動的區塊（V3 標題欄位）；原始碼模式不顯示。 */
  header?: ReactNode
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

function blurActiveEditableElement() {
  const activeElement = document.activeElement
  if (
    activeElement instanceof HTMLElement
    && activeElement.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
  ) {
    activeElement.blur()
  }
}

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

function useReadingViewLock(applyLayoutPreferences: boolean) {
  const isV3 = useUiV3()
  const presentation = useSettingStore((state) => state.editorViewPresentation)
  return applyLayoutPreferences && isV3 && presentation === 'reading'
}

export function TipTapEditor({
  initialContent,
  onChange,
  onContentDirty,
  markdownFlushRef,
  placeholder,
  editable: editingAllowedProp = true,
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
  recordMobileFormatTarget,
  scrollable = true,
  mobileMode,
  applyLayoutPreferences = false,
  enableLargeDocumentMode = applyLayoutPreferences,
  isActive = true,
  exposeToPluginHost = true,
  onTerminate,
  header,
}: TipTapEditorProps) {
  // Fork（almanac ALMNC-63）：閱讀檢視一律唯讀（只在 V3、主編輯器）
  const readingViewLocked = useReadingViewLock(applyLayoutPreferences)
  const editingAllowed = editingAllowedProp && !readingViewLocked
  const isRecordDocument = isRecordTabPath(activeFilePath)
  const editorRenderStartedAtRef = useRef(
    typeof performance === 'undefined' ? Date.now() : performance.now(),
  )
  const [editorRenderDurationMs, setEditorRenderDurationMs] = useState<number | null>(null)
  const t = useTranslations('editor')
  const tSelfHosted = useTranslations('settings.sync.selfHosted')
  const tMermaid = useTranslations('editor.mermaid.templates')
  const tImage = useTranslations('editor.image')
  const tSourceMode = useTranslations('settings.editor.sourceMode')
  const tAgentDiff = useTranslations('agentDiffNavigation')
  const tCitation = useTranslations('wiki.citation')
  const [wikiCitation, setWikiCitation] = useState<{
    citation: WikiTopicCitation; filePath: string; trigger: HTMLElement
  } | null>(null)
  const pendingQuote = useChatStore((state) => state.pendingQuote)
  const pendingSearchKeyword = useArticleStore((state) => state.pendingSearchKeyword)
  const setPendingSearchKeyword = useArticleStore((state) => state.setPendingSearchKeyword)
  const setEditorViewState = useArticleStore((state) => state.setEditorViewState)
  const getEditorViewState = useArticleStore((state) => state.getEditorViewState)
  const recordEditorMode = useArticleStore((state) => (
    recordToolsTarget !== undefined ? state.editorViewStates[activeFilePath]?.recordEditorMode : undefined
  ))
  // This is an editor-session reading preference, not a filesystem permission.
  const readingWorkspacePath = useSettingStore(state => state.workspacePath)
  useEffect(() => { setWikiCitation(null) }, [activeFilePath, isActive, readingWorkspacePath])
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

  const placeholderText = placeholder || t('placeholder')
  const isMobile = mobileMode ?? isMobileDevice()
  const hasMobileRecordFormat = isMobile && recordMobileFormatTarget !== undefined
  const [isRestoringMobileView, setIsRestoringMobileView] = useState(isMobile)
  const [sourceMarkdown, setSourceMarkdown] = useState(initialContent)
  const sourceMarkdownRef = useRef(initialContent)
  const sourceSelectionRef = useRef({
    from: initialEditorViewState?.sourceSelectionFrom ?? 0,
    to: initialEditorViewState?.sourceSelectionTo ?? 0,
  })
  const sourceEditorControllerRef = useRef<SourceMarkdownEditorController | null>(null)
  const pendingSourceSearchRef = useRef(false)
  const [markdownParseError, setMarkdownParseError] = useState<string | null>(null)
  const [isLargeDocument, setIsLargeDocument] = useState(
    () => enableLargeDocumentMode && isLargeMarkdownDocument(initialContent)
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
    editorViewPresentation,
    setEditorViewPresentation,
    showSourceLineNumbers,
    editorSourceWrap,
    showEditorUndoRedo,
    showMobileEditorToolbar,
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
  const [recordUndoRedo, setRecordUndoRedo] = useState({ undo: false, redo: false })
  const publishUndoRedoState = useCallback((state: ReturnType<typeof getEditorUndoRedoState>) => {
    if (hasRecordTools) {
      setRecordUndoRedo(current => current.undo === state.undo && current.redo === state.redo ? current : state)
    }
    emitter.emit('editor-undo-redo-changed', state)
  }, [hasRecordTools])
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
  const useLargeDocumentSourceFallback = ENABLE_LARGE_DOCUMENT_SOURCE_FALLBACK && isLargeDocument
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
  // Fork（almanac ALMNC-54.17）：V3 桌面版主編輯器（所見即所得、可編輯）底部的浮動格式列。
  const isV3 = useUiV3()
  const showBottomFormatToolbar = isV3 && !isMobile && applyLayoutPreferences && scrollable && isActive && editable && effectiveViewMode === 'visual'
  // Fork（almanac ALMNC-63）：五種檢視。effectiveViewMode 仍是底層引擎；viewPresentation 是使用者看到的檢視
  const extendedViewModes = isV3 && applyLayoutPreferences && !isMobile
  const viewPresentation: EditorViewPresentation = resolveEditorViewPresentation({
    preferred: editorViewPresentation,
    effectiveMode: effectiveViewMode,
    allowExtended: extendedViewModes,
  })
  const viewPresentations = extendedViewModes ? EDITOR_VIEW_PRESENTATIONS : CLASSIC_EDITOR_VIEW_PRESENTATIONS
  const isLivePreview = viewPresentation === 'live'
  const pendingVisualPresentationRef = useRef<EditorViewPresentation | null>(null)
  useEffect(() => {
    if (!developerMode || !developerPerformanceInfo) return
    editorRenderStartedAtRef.current = performance.now()
    setEditorRenderDurationMs(null)
  }, [activeFilePath, developerMode, developerPerformanceInfo])
  const isSourceViewRef = useRef(isSourceView)
  isSourceViewRef.current = isSourceView
  const previousViewModeRef = useRef<EditorViewMode>(documentViewMode)

  // 编辑器容器 ref，用于应用字体缩放
  const editorContainerRef = useRef<HTMLDivElement>(null)
  const focusModeActive = useEditorFocusMode({
    active: isActive && scrollable && !isMobile && applyLayoutPreferences && isV3,
    containerRef: editorContainerRef,
  })
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContainerId = useId()

  useEffect(() => {
    sourceMarkdownRef.current = sourceMarkdown
  }, [sourceMarkdown])

  // Math dialog state
  const [mathDialogOpen, setMathDialogOpen] = useState(false)
  const [mathType, setMathType] = useState<'inline' | 'block'>('inline')

  // Search and replace panel state
  const [searchReplaceOpen, setSearchReplaceOpen] = useState(false)
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  const openSearchReplace = useCallback(() => {
    setSearchReplaceOpen(true)
    setSearchFocusRequest((request) => request + 1)
  }, [])
  const [mobileContext, setMobileContext] = useState<MobileSelectionContext>(null)
  const [mobileSheetMode, setMobileSheetMode] = useState<MobileSheetMode>(null)
  const mobileColorSelectionRef = useRef<{ from: number; to: number; doc: CoreEditor['state']['doc'] } | null>(null)
  const [mobileOutlineOpen, setMobileOutlineOpen] = useState(isMobile && !hasMobileRecordFormat && enableOutline)
  useEffect(() => {
    if (hasMobileRecordFormat && (!isActive || isSourceView)) {
      setMobileSheetMode(null)
      setMobileOutlineOpen(false)
      setSearchReplaceOpen(false)
    }
  }, [hasMobileRecordFormat, isActive, isSourceView])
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
  const restoreEditorViewStateRef = useRef<(path: string, attempt?: number) => void>(() => {})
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
  const markdownChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const collaborationChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingCollaborationEditorRef = useRef<TipTapReactEditor | null>(null)
  const hasPendingMarkdownChangeRef = useRef(false)
  const visualMarkdownSnapshotRef = useRef<{
    doc: ProseMirrorNode
    markdown: string
  } | null>(null)
  const needsVisualMarkdownStateRef = useRef(false)
  needsVisualMarkdownStateRef.current = selfHostedCollaborators.length > 0
    || Boolean(developerMode && developerPerformanceInfo)
  const onChangeRef = useRef(onChange)
  const classifyCanonicalMarkdownRef = useRef<(value: string) => boolean>(() => false)
  const viewStatePersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editorDragHandleTargetRef = useRef<EditorBlockTarget | null>(null)
  const editorBlockMenuTargetRef = useRef<EditorBlockTarget | null>(null)
  const editorBlockPointerDragStateRef = useRef<EditorBlockPointerDragState | null>(null)
  const editorBlockMenuOpenRef = useRef(false)
  const editorDragHandleElementRef = useRef<HTMLElement | null>(null)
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

  const getVisualMarkdownSnapshot = useCallback((targetEditor: TipTapReactEditor) => {
    // ProseMirror documents are immutable; selection and metadata transactions
    // can share the canonical snapshot without walking the entire document.
    const doc = targetEditor.state.doc
    const cached = visualMarkdownSnapshotRef.current
    if (cached?.doc === doc) return cached.markdown

    const markdown = normalizeMarkdownPlaceholders(targetEditor.getMarkdown())
    visualMarkdownSnapshotRef.current = { doc, markdown }
    return markdown
  }, [])

  const flushMarkdownChange = useCallback((targetEditor: TipTapReactEditor) => {
    if (markdownChangeTimerRef.current) {
      clearTimeout(markdownChangeTimerRef.current)
      markdownChangeTimerRef.current = null
    }

    if (
      !hasPendingMarkdownChangeRef.current
      || targetEditor.isDestroyed
    ) {
      return
    }

    const markdown = getVisualMarkdownSnapshot(targetEditor)
    hasPendingMarkdownChangeRef.current = false
    sourceMarkdownRef.current = markdown
    const wasLargeDocument = isLargeDocumentRef.current
    const nextIsLargeDocument = classifyCanonicalMarkdownRef.current(markdown)
    // Visual mode reads the latest text from the canonical ref. Keep the full
    // string out of React updates unless a visible consumer actually needs it.
    if ((nextIsLargeDocument || wasLargeDocument !== nextIsLargeDocument)
      && (isSourceViewRef.current || ENABLE_LARGE_DOCUMENT_SOURCE_FALLBACK || needsVisualMarkdownStateRef.current)) {
      setSourceMarkdown(markdown)
    }
    onChangeRef.current?.(markdown)
    selfHostedCollaborationRef.current?.applyLocal(markdown)
  }, [getVisualMarkdownSnapshot])

  const scheduleMarkdownChange = useCallback((targetEditor: TipTapReactEditor) => {
    hasPendingMarkdownChangeRef.current = true
    if (markdownChangeTimerRef.current) {
      clearTimeout(markdownChangeTimerRef.current)
    }

    markdownChangeTimerRef.current = setTimeout(() => {
      markdownChangeTimerRef.current = null
      flushMarkdownChange(targetEditor)
    }, 500)
  }, [flushMarkdownChange])

  const flushCollaborationChange = useCallback(() => {
    if (collaborationChangeTimerRef.current) {
      clearTimeout(collaborationChangeTimerRef.current)
      collaborationChangeTimerRef.current = null
    }
    const targetEditor = pendingCollaborationEditorRef.current
    pendingCollaborationEditorRef.current = null
    if (!targetEditor || targetEditor.isDestroyed || externalUpdateCounterRef.current > 0) return
    selfHostedCollaborationRef.current?.applyLocal(getVisualMarkdownSnapshot(targetEditor))
  }, [getVisualMarkdownSnapshot])

  const scheduleCollaborationChange = useCallback((targetEditor: TipTapReactEditor) => {
    pendingCollaborationEditorRef.current = targetEditor
    if (collaborationChangeTimerRef.current) return
    collaborationChangeTimerRef.current = setTimeout(() => {
      collaborationChangeTimerRef.current = null
      flushCollaborationChange()
    }, 120)
  }, [flushCollaborationChange])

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
      const savedViewState = getEditorViewState(activeFilePath)
      sourceSelectionRef.current = {
        from: savedViewState?.sourceSelectionFrom ?? 0,
        to: savedViewState?.sourceSelectionTo ?? 0,
      }
      setSourceMarkdown(initialContent)
      const nextIsLargeDocument = enableLargeDocumentMode
        && isLargeMarkdownDocument(initialContent)
      isLargeDocumentRef.current = nextIsLargeDocument
      setIsLargeDocument(nextIsLargeDocument)
      setHasUnparsedSourceChanges(false)
      setLargeDocumentVisualOverride(Boolean(savedViewState?.largeDocumentVisualOverride))
      setIsPreparingLargeDocumentVisual(false)
      setIsRestoringMobileView(isMobile)
    }
  }, [activeFilePath, enableLargeDocumentMode, getEditorViewState, initialContent, isMobile])

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      FocusBlockExtension,
      EditorShortcutsExtension.configure({
        getShortcuts: () => editorShortcutsRef.current,
        runCommand: runEditorShortcutCommand,
      }),
      HeadingFolding.configure({
        label: (collapsed) => t(collapsed ? 'headingFolding.expand' : 'headingFolding.collapse'),
      }),
      GitHubAlertBlockquoteEditor,
      Frontmatter,
      BlockRoundtripDocument, // Fork (2-4, Issue #18)：取代 StarterKit 的 Document
      StarterKit.configure({
        document: false, // Fork (2-4, Issue #18)
        blockquote: false,
        listItem: false,
        orderedList: false,
        heading: {
          levels: [1, 2, 3, 4, 5, 6],
        },
        codeBlock: false,
        link: false,
        paragraph: false,
        underline: false,
        dropcursor: false,
      }),
      MarkdownParagraph,
      MarkdownListItem,
      MarkdownOrderedList,
      PendingEditorUploads,
      CurrentNodePlaceholder.configure({
        placeholder: placeholderText,
        showOnlyCurrent: true,
      }),
      Link.configure({
        openOnClick: false,
        protocols: ['file'],
      }),
      MarkdownTaskList,
      MarkdownTaskItem.configure({
        nested: true,
      }),
      RecurringTask,
      Wikilink,
      BasesBlock, // Fork (2-3b)
      StableCodeBlockLowlight.configure({
        shouldHighlight: () => !isSourceViewRef.current,
      }),
      CharacterCount,
      ColorHighlight.configure({
        multicolor: true,
      }),
      TextColor,
      Underline,
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      Typography,
      SearchAndReplace,
      Dropcursor,
      MarkdownTable.configure({
        resizable: true,
        renderWrapper: true,
      }),
      TableRow,
      MarkdownTableHeader,
      MarkdownTableCell,
      SchemaMarkdown.configure({
        indentation: {
          style: 'space',
          size: 2,
        },
      }),
      BlockRoundtrip, // Fork (2-4, Issue #18)：頂層區塊原文往返與區塊間空行
      SlashCommand.configure({
        suggestion: suggestionOptions,
      }),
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

  const editorOperationEpochRef = useRef(0)
  const editorRequestsRef = useRef(new Set<AbortController>())
  const editorOperationCleanupsRef = useRef(new Set<() => void>())

  useEffect(() => {
    editorOperationEpochRef.current += 1
    setIsCanvasDropPending(false)
    setIsCanvasDragOver(false)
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
      const parsedContent = options.preparedTokens?.source === content
        ? parsePreparedMarkdown(targetEditor, options.preparedTokens)
        : null
      // Fork (F1)：預先 tokenize 的路徑在 fork 會因 tokenizer 清單不同而停用（parsePreparedMarkdown 回傳 null），
      // 退回編輯器解析時必須先把 frontmatter 換成標記，否則 --- 會變成分隔線加標題。
      const editorContent = parsedContent ?? encodeFrontmatterForEditor(content)
      const chain = targetEditor.chain()
      let contentTransaction: Transaction | undefined
      if (options.resetHistory) {
        chain.command(({ tr }) => {
          closeHistory(tr)
          return true
        }).setMeta('addToHistory', false)
      }
      chain
        .setContent(editorContent, {
          contentType: typeof editorContent === 'string' ? 'markdown' : 'json',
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
      && isLargeMarkdownDocument(value)
    if (nextIsLargeDocument === isLargeDocumentRef.current) {
      return nextIsLargeDocument
    }

    isLargeDocumentRef.current = nextIsLargeDocument
    setIsLargeDocument(nextIsLargeDocument)
    if (!ENABLE_LARGE_DOCUMENT_SOURCE_FALLBACK) return nextIsLargeDocument

    // Classification can run from an external update before React commits the
    // new mode. Keep the synchronous guards aligned with that transition.
    shouldDeferVisualParsingRef.current = nextIsLargeDocument
    isSourceViewRef.current = true
    setLargeDocumentVisualOverride(false)
    setHasUnparsedSourceChanges(true)
    if (activeFilePath) {
      setEditorViewState(activeFilePath, { largeDocumentVisualOverride: false })
    }
    return nextIsLargeDocument
  }, [activeFilePath, enableLargeDocumentMode, setEditorViewState])
  classifyCanonicalMarkdownRef.current = classifyCanonicalMarkdown

  const handleSourceMarkdownChange = useCallback((value: string) => {
    if (readOnlyRef.current || agentReviewActiveRef.current) return
    const normalizedValue = stripUnsupportedMarkdownControlCharacters(value)
    markEditorPathMutation(activeFilePathRef.current)
    selfHostedCollaborationRef.current?.markLocalActivity()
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
                : normalizeMarkdownPlaceholders(editor.getMarkdown())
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
              const label = typeof message.label === 'string' ? message.label : 'Almanac Notes'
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

  useLayoutEffect(() => {
    if (!markdownFlushRef) return
    const flush = () => {
      if (sourceEditorControllerRef.current?.isComposing() || (editor && !editor.isDestroyed && editor.view.composing)) return false
      try {
        getCurrentMarkdownSnapshot()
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
        setMathDialogOpen(false)
      }
    }
    emitter.on('editor-reading-mode', handleReadingMode)
    return () => emitter.off('editor-reading-mode', handleReadingMode)
  }, [activeFilePath, editingAllowed, editor, getCurrentMarkdownSnapshot,
    hasPendingSuggestion, readingWorkspacePath, inheritedReadOnly, agentFileMutationActive])

  const handleSourceSelectionChange = useCallback((selection: { from: number; to: number }) => {
    sourceSelectionRef.current = selection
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

    const pendingKeyword = hasMobileRecordFormat ? '' : useArticleStore.getState().pendingSearchKeyword.trim()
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
  }, [editingAllowed, hasMobileRecordFormat, setPendingSearchKeyword])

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
    if (!editor || !isActive || isPreparingLargeDocumentVisual) return

    setIsPreparingLargeDocumentVisual(true)
  }, [editor, isActive, isPreparingLargeDocumentVisual])

  useEffect(() => {
    if (!editor || !isPreparingLargeDocumentVisual) return
    if (!isActive) {
      setIsPreparingLargeDocumentVisual(false)
      return
    }

    const currentPath = activeFilePath
    const parseTimer = window.setTimeout(() => {
      if (
        activeFilePathRef.current !== currentPath
        || editor.isDestroyed
        || !isActiveRef.current
      ) {
        setIsPreparingLargeDocumentVisual(false)
        return
      }

      classifyCanonicalMarkdown(sourceMarkdownRef.current)
      isReadyRef.current = false
      const didLoadVisualContent = trySetMarkdownContent(
        editor,
        sourceMarkdownRef.current,
        { resetHistory: true }
      )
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
      restoreEditorViewStateRef.current(currentPath)
      setLargeDocumentVisualOverride(true)
      setEditorViewState(currentPath, { largeDocumentVisualOverride: true })
      previousViewModeRef.current = 'visual'
      const pendingPresentation = pendingVisualPresentationRef.current
      pendingVisualPresentationRef.current = null
      if (applyLayoutPreferences && pendingPresentation && engineOfPresentation(pendingPresentation) === 'visual') {
        void setEditorViewPresentation(pendingPresentation)
      } else {
        changeViewMode('visual')
      }
    }, 0)

    return () => window.clearTimeout(parseTimer)
  }, [
    activeFilePath,
    changeViewMode,
    classifyCanonicalMarkdown,
    editor,
    isActive,
    isLargeDocument,
    isPreparingLargeDocumentVisual,
    onEditorReady,
    onReady,
    setEditorViewPresentation,
    setEditorViewState,
    trySetMarkdownContent,
  ])

  useEffect(() => {
    if (!editor || previousViewModeRef.current === documentViewMode) return

    if (documentViewMode === 'source' && !markdownParseError
      && !hasUnparsedSourceChanges && isInitializedRef.current) {
      flushMarkdownChange(editor)
      const nextSourceMarkdown = getVisualMarkdownSnapshot(editor)
      sourceMarkdownRef.current = nextSourceMarkdown
      setSourceMarkdown(nextSourceMarkdown)
      setHasUnparsedSourceChanges(false)
      if (useLargeDocumentSourceFallback) {
        setLargeDocumentVisualOverride(false)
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

    if (!editor) return
    const nextSourceMarkdown = getCurrentMarkdownSnapshot()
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
  ])

  // Fork（almanac ALMNC-63）：選檢視。引擎不變就只換檢視；要換引擎時沿用原本的切換流程
  //（進 Tiptap 要先解析 Markdown，成功後才套用 pendingVisualPresentationRef）
  const handleSelectViewPresentation = useCallback((next: EditorViewPresentation) => {
    if (next === viewPresentation) return
    const nextEngine = engineOfPresentation(next)
    if (nextEngine === effectiveViewMode) {
      pendingVisualPresentationRef.current = null
      void setEditorViewPresentation(next)
      return
    }
    if (nextEngine === 'visual') {
      pendingVisualPresentationRef.current = next
      handleToggleViewMode()
      return
    }
    pendingVisualPresentationRef.current = null
    handleToggleViewMode()
    void setEditorViewPresentation(next)
  }, [effectiveViewMode, handleToggleViewMode, setEditorViewPresentation, viewPresentation])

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
    if (!editor || editor.isDestroyed || isSourceView || isMobile || readOnly) return
    const element = createDragHandleElement()
    Object.assign(element.style, { position: 'fixed', visibility: 'hidden' })
    // The ProseMirror DOM can be detached while switching source/visual views.
    // Mount controls on the React-owned container, not its temporary parent.
    const root = editorContainerRef.current
    root?.appendChild(element)
    editorDragHandleElementRef.current = element
    setEditorDragHandleElement(element)
    return () => {
      element.remove()
      if (editorDragHandleElementRef.current === element) {
        editorDragHandleElementRef.current = null
        editorDragHandleTargetRef.current = null
      }
    }
  }, [editor, isSourceView, isMobile, readOnly])

  useEffect(() => {
    if (!editor || editor.isDestroyed || isSourceView || isMobile || readOnly) {
      return
    }

    let dragFrame: number | null = null
    let gutterFrame: number | null = null
    let pendingGutterEvent: MouseEvent | null = null
    const cancelGutterUpdate = () => {
      if (gutterFrame !== null) cancelAnimationFrame(gutterFrame)
      gutterFrame = null
      pendingGutterEvent = null
    }
    const hideControls = () => {
      const controls = editorDragHandleElementRef.current
      if (controls) {
        controls.style.visibility = 'hidden'
        controls.dataset.gutterHover = 'false'
      }
    }

    const updateGutterPosition = (event: MouseEvent) => {
      if (editor.isDestroyed) return
      if (!editor.isEditable) {
        hideControls()
        return
      }
      const controls = editorDragHandleElementRef.current
      if (!controls || editorBlockMenuOpenRef.current || editorBlockPointerDragStateRef.current) return

      const viewport = scrollContainerRef.current
      const viewportBounds = viewport?.getBoundingClientRect()
      const editorBounds = editor.view.dom.getBoundingClientRect()
      // The document can extend behind the footer; only its visible viewport
      // may activate the fixed-position block controls.
      if (!viewport || !viewportBounds || viewportBounds.width <= 0 || viewportBounds.height <= 0
        || editorBounds.width <= 0 || editorBounds.height <= 0
        || event.clientX < Math.max(editorBounds.left - 64, viewportBounds.left)
        || event.clientX >= Math.min(editorBounds.right, viewportBounds.right)
        || event.clientY < Math.max(editorBounds.top, viewportBounds.top)
        || event.clientY >= Math.min(editorBounds.bottom, viewportBounds.bottom)) {
        hideControls()
        return
      }
      if (event.target instanceof Node && controls.contains(event.target)) return
      if (!(event.target instanceof Node) || !viewport.contains(event.target)) {
        hideControls()
        return
      }

      const current = resolveEditorBlockTarget(editorDragHandleTargetRef.current)
      const currentDom = current ? editor.view.nodeDOM(current.from) : null
      if (current && currentDom instanceof HTMLElement) {
        const bounds = getEditorBlockHandleGeometry(editor, current.from, currentDom)
        // Keep the target only inside its own row while crossing to its handle.
        if (controls.style.visibility !== 'hidden'
          && event.clientY >= bounds.top && event.clientY < bounds.bottom
          && event.clientX >= bounds.left - 57 && event.clientX < bounds.left) return
      }

      const target = getEditorBlockTargetAtPoint(editor, event.clientX, event.clientY)
      const dom = target ? editor.view.nodeDOM(target.from) : null
      if (!target || !(dom instanceof HTMLElement)) {
        hideControls()
        return
      }
      const bounds = getEditorBlockHandleGeometry(editor, target.from, dom)
      if (bounds.handleTop < viewportBounds.top
        || bounds.handleTop + controls.offsetHeight > viewportBounds.bottom) {
        hideControls()
        return
      }
      editorDragHandleTargetRef.current = target
      controls.dataset.gutterHover = 'true'
      Object.assign(controls.style, {
        position: 'fixed', left: `${bounds.left - 53}px`, top: `${bounds.handleTop}px`, visibility: 'visible',
      })
    }

    const handleGutterMouseMove = (event: MouseEvent) => {
      if (editor.isDestroyed || !event.isTrusted) return
      pendingGutterEvent = event
      if (gutterFrame !== null) return
      gutterFrame = requestAnimationFrame(() => {
        gutterFrame = null
        const latestEvent = pendingGutterEvent
        pendingGutterEvent = null
        if (latestEvent) updateGutterPosition(latestEvent)
      })
    }

    const finishPointerDrag = (event: PointerEvent, shouldMove: boolean) => {
      const dragState = editorBlockPointerDragStateRef.current
      if (!dragState || dragState.pointerId !== event.pointerId) {
        return
      }
      // WebKit can coalesce pointer moves during a busy frame. A displaced
      // release is still a drag even when no intermediate move was delivered.
      if (shouldMove && Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY) >= 4) {
        dragState.moved = true
      }
      const hadPendingFrame = dragFrame !== null
      if (dragFrame !== null) {
        cancelAnimationFrame(dragFrame)
        dragFrame = null
      }
      // Flush only a pending frame. Otherwise commit the last visible preview;
      // a new hit test on release could select a different side of the boundary.
      if (shouldMove && dragState.moved && !editor.isDestroyed && editor.state.doc === dragState.startDoc
        && (hadPendingFrame || dragState.pointerX !== event.clientX || dragState.pointerY !== event.clientY || dragState.indicatorPos === null)) {
        updateEditorBlockDragPreview(dragState, event.clientX, event.clientY)
      }

      editorBlockPointerDragStateRef.current = null
      dragState.controls.dataset.dragging = 'false'
      Object.assign(dragState.controls.style, {
        position: dragState.controlsPosition,
        left: dragState.controlsLeft,
        top: dragState.controlsTop,
      })

      if (dragState.handle.hasPointerCapture(event.pointerId)) {
        dragState.handle.releasePointerCapture(event.pointerId)
      }
      editor.view.dom.style.opacity = dragState.originalOpacity
      dragState.preview.remove()
      dragState.indicator.remove()
      document.documentElement.classList.remove('editor-block-dragging')

      if (shouldMove && dragState.moved) {
        moveEditorBlock(dragState)
      }

      if (dragState.moved) {
        dragState.controls.dataset.gutterHover = 'false'
        hideControls()
        dragState.handle.dataset.editorBlockDragFinished = 'true'
        event.preventDefault()
        event.stopPropagation()
      }
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (editor.isDestroyed || !editor.isEditable) return
      if (event.button !== 0 || editorBlockMenuOpenRef.current) {
        return
      }

      const eventTarget = event.target
      const handle = eventTarget instanceof Element
        ? eventTarget.closest<HTMLElement>('[data-editor-block-drag-trigger]')
        : null
      const target = editorDragHandleTargetRef.current
      const controls = handle?.closest<HTMLElement>('.tiptap-drag-handle')

      if (
        !handle
        || !controls
        || controls !== editorDragHandleElementRef.current
        || !target
        || target.editor !== editor
      ) {
        return
      }

      delete handle.dataset.editorBlockDragFinished
      const dragTarget = getEditorBlockDragTarget(target)
      if (!dragTarget) {
        return
      }
      const resolvedDragTarget = resolveEditorBlockTarget(target)
      if (!resolvedDragTarget) {
        return
      }
      // Pointerdown is prevented to preserve the selection while dragging, so
      // explicitly focus the editor when starting from the gutter.
      editor.view.focus()
      const controlsRect = controls.getBoundingClientRect()
      const indicator = document.createElement('div')
      indicator.className = 'tiptap-block-drop-indicator'
      indicator.setAttribute('aria-hidden', 'true')
      const $dragFrom = editor.state.doc.resolve(dragTarget.from)
      const $dragTo = editor.state.doc.resolve(dragTarget.to)
      const tableFrom = $dragFrom.parent.type.name === 'table' && $dragFrom.parent === $dragTo.parent
        ? getEditorTablePositionForRow(editor, dragTarget.from)
        : null

      editorBlockPointerDragStateRef.current = {
        ...dragTarget,
        startDoc: editor.state.doc,
        targetPos: null,
        dropTransaction: null,
        originalOpacity: editor.view.dom.style.opacity,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        pointerX: event.clientX,
        pointerY: event.clientY,
        moved: false,
        indicatorPos: null,
        preview: createEditorBlockDragPreviewDom(),
        indicator,
        handle,
        controls,
        controlsOffsetY: event.clientY - controlsRect.top,
        controlsFixedLeft: controlsRect.left,
        controlsPosition: controls.style.position,
        controlsLeft: controls.style.left,
        controlsTop: controls.style.top,
        tableFrom,
      }

      controls.dataset.dragging = 'true'
      handle.setPointerCapture(event.pointerId)

      event.preventDefault()
      event.stopPropagation()
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (editor.isDestroyed) return
      const dragState = editorBlockPointerDragStateRef.current
      if (!dragState || dragState.pointerId !== event.pointerId) return
      if (editor.state.doc !== dragState.startDoc) {
        finishPointerDrag(event, false)
        return
      }
      dragState.pointerX = event.clientX
      dragState.pointerY = event.clientY
      if (!dragState.moved && Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY) >= 4) {
        dragState.moved = true
        document.documentElement.classList.add('editor-block-dragging')
      }
      if (dragState.moved) {
        if (dragFrame === null) {
          dragFrame = requestAnimationFrame(() => {
            dragFrame = null
            if (editor.isDestroyed || editorBlockPointerDragStateRef.current !== dragState || editor.state.doc !== dragState.startDoc) return
            Object.assign(dragState.controls.style, {
              position: 'fixed', left: `${dragState.controlsFixedLeft}px`,
              top: `${dragState.pointerY - dragState.controlsOffsetY}px`,
            })
            updateEditorBlockDragPreview(dragState, dragState.pointerX, dragState.pointerY)
          })
        }
        event.preventDefault()
        event.stopPropagation()
      }
    }

    const handlePointerUp = (event: PointerEvent) => finishPointerDrag(event, true)
    const handlePointerCancel = (event: PointerEvent) => finishPointerDrag(event, false)
    const cancelDrag = () => {
      const state = editorBlockPointerDragStateRef.current
      if (state?.editor === editor) finishPointerDrag(new PointerEvent('pointercancel', { pointerId: state.pointerId }), false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && editorBlockPointerDragStateRef.current?.editor === editor) {
        event.preventDefault()
        cancelDrag()
      }
    }
    const handleScroll = () => {
      cancelGutterUpdate()
      const state = editorBlockPointerDragStateRef.current
      if (state?.editor === editor && state.moved && !editor.isDestroyed && editor.state.doc === state.startDoc) {
        state.indicatorPos = null
        if (dragFrame === null) {
          dragFrame = requestAnimationFrame(() => {
            dragFrame = null
            if (editor.isDestroyed || editorBlockPointerDragStateRef.current !== state || editor.state.doc !== state.startDoc) return
            updateEditorBlockDragPreview(state, state.pointerX, state.pointerY)
          })
        }
      } else if (!editorBlockMenuOpenRef.current) {
        hideControls()
      }
    }
    const handleDocumentUpdate = () => {
      const state = editorBlockPointerDragStateRef.current
      if (state?.editor === editor && editor.state.doc !== state.startDoc) cancelDrag()
    }

    document.addEventListener('mousemove', handleGutterMouseMove, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('pointermove', handlePointerMove, true)
    document.addEventListener('pointerup', handlePointerUp, true)
    document.addEventListener('pointercancel', handlePointerCancel, true)
    document.addEventListener('lostpointercapture', handlePointerCancel, true)
    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('scroll', handleScroll, true)
    window.addEventListener('blur', cancelDrag)
    editor.on('update', handleDocumentUpdate)

    return () => {
      document.removeEventListener('mousemove', handleGutterMouseMove, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('pointermove', handlePointerMove, true)
      document.removeEventListener('pointerup', handlePointerUp, true)
      document.removeEventListener('pointercancel', handlePointerCancel, true)
      document.removeEventListener('lostpointercapture', handlePointerCancel, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('scroll', handleScroll, true)
      window.removeEventListener('blur', cancelDrag)
      editor.off('update', handleDocumentUpdate)
      cancelGutterUpdate()
      if (dragFrame !== null) cancelAnimationFrame(dragFrame)

      const dragState = editorBlockPointerDragStateRef.current
      if (dragState?.editor === editor) {
        editorBlockPointerDragStateRef.current = null
        dragState.controls.dataset.dragging = 'false'
        Object.assign(dragState.controls.style, {
          position: dragState.controlsPosition,
          left: dragState.controlsLeft,
          top: dragState.controlsTop,
        })
        editor.view.dom.style.opacity = dragState.originalOpacity
        dragState.preview.remove()
        dragState.indicator.remove()
        document.documentElement.classList.remove('editor-block-dragging')
        if (dragState.handle.hasPointerCapture(dragState.pointerId)) {
          dragState.handle.releasePointerCapture(dragState.pointerId)
        }
      }
      delete editorDragHandleElementRef.current?.dataset.gutterHover
    }
  }, [editor, isSourceView, isMobile, readOnly])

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

  useEffect(() => {
    if (!isMobile || !editor || editor.isDestroyed) {
      setShowMobileScrollTop(false)
      return
    }

    const scrollContainer = scrollContainerRef.current
    const proseMirror = editor.view.dom
    const scrollTargets = [scrollContainer, proseMirror].filter((target): target is HTMLElement => !!target)

    if (!scrollTargets.length) {
      setShowMobileScrollTop(false)
      return
    }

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

    updateScrollTopVisibility()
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
          if (!isCurrentOperation()) return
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

        scrollContainerRef.current.scrollTop = savedViewState.scrollTop
        setIsRestoringMobileView(false)
        if (isMobile) {
          window.setTimeout(() => {
            if (!isCurrentOperation()) return
            if (scrollContainerRef.current && restoredViewPathRef.current === path) {
              scrollContainerRef.current.scrollTop = savedViewState.scrollTop
            }
          }, 0)
          window.setTimeout(() => {
            if (!isCurrentOperation()) return
            if (scrollContainerRef.current && restoredViewPathRef.current === path) {
              scrollContainerRef.current.scrollTop = savedViewState.scrollTop
            }
          }, 50)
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
  restoreEditorViewStateRef.current = restoreEditorViewState

  useEffect(() => {
    if (!isActive || isSourceView || !isReadyRef.current || !activeFilePath) return
    restoreEditorViewState(activeFilePath)
  }, [activeFilePath, isActive, isSourceView, restoreEditorViewState])

  const scrollMobileSelectionIntoView = useCallback(() => {
    if (!isMobile || !editor || editor.isDestroyed || !editor.isFocused || !scrollContainerRef.current) {
      return
    }

    const scrollContainer = scrollContainerRef.current
    let selectionCoords: { top: number; bottom: number }

    try {
      selectionCoords = editor.view.coordsAtPos(editor.state.selection.from)
    } catch {
      return
    }

    const containerRect = scrollContainer.getBoundingClientRect()
    const visualViewport = window.visualViewport
    const viewportTop = visualViewport?.offsetTop ?? 0
    const viewportBottom = viewportTop + (visualViewport?.height ?? window.innerHeight)
    const visibleTop = Math.max(containerRect.top, viewportTop) + 16
    const visibleBottom = Math.min(containerRect.bottom, viewportBottom) - 24

    if (visibleBottom <= visibleTop) {
      return
    }

    let nextScrollTop = scrollContainer.scrollTop

    if (selectionCoords.bottom > visibleBottom) {
      nextScrollTop += selectionCoords.bottom - visibleBottom
    } else if (selectionCoords.top < visibleTop) {
      nextScrollTop -= visibleTop - selectionCoords.top
    } else {
      return
    }

    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight)
    const clampedScrollTop = Math.max(0, Math.min(maxScrollTop, nextScrollTop))

    if (Math.abs(clampedScrollTop - scrollContainer.scrollTop) < 1) {
      return
    }

    scrollContainer.scrollTo({
      top: clampedScrollTop,
      behavior: 'auto',
    })
  }, [editor, isMobile])

  useEffect(() => {
    if (!editor || !isMobile) {
      return
    }

    let scrollTimer: number | null = null
    let viewportSettleAt = 0
    let scrollFrame: number | null = null
    const isCurrentOperation = captureEditorOperation()

    const scheduleSelectionScroll = (minimumDelay = 0) => {
      if (!editor.isFocused || externalUpdateCounterRef.current > 0 || applyingReadOnlySnapshotRef.current) {
        return
      }
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer)
      }

      const delay = Math.max(minimumDelay, viewportSettleAt - Date.now())
      scrollTimer = window.setTimeout(() => {
        scrollTimer = null
        if (scrollFrame !== null) cancelAnimationFrame(scrollFrame)
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = null
          if (isCurrentOperation()) scrollMobileSelectionIntoView()
        })
      }, delay)
    }
    const handleEditorFocus = () => {
      viewportSettleAt = Date.now() + 320
      scheduleSelectionScroll()
    }
    const handleSelectionUpdate = () => scheduleSelectionScroll()
    const handleViewportChange = () => {
      viewportSettleAt = Date.now() + 120
      scheduleSelectionScroll()
    }

    editor.on('focus', handleEditorFocus)
    editor.on('selectionUpdate', handleSelectionUpdate)
    window.visualViewport?.addEventListener('resize', handleViewportChange)
    window.visualViewport?.addEventListener('scroll', handleViewportChange)

    return () => {
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame)
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer)
      }
      editor.off('focus', handleEditorFocus)
      editor.off('selectionUpdate', handleSelectionUpdate)
      window.visualViewport?.removeEventListener('resize', handleViewportChange)
      window.visualViewport?.removeEventListener('scroll', handleViewportChange)
    }
  }, [activeFilePath, captureEditorOperation, editor, isActive, isMobile, scrollMobileSelectionIntoView])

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

  const restoreMobileContextSelection = useCallback((context: MobileSelectionContext = mobileContext) => {
    if (!editor || !context) {
      return false
    }

    const docSize = editor.state.doc.content.size
    if (isMobileSelectionContextStale(context, docSize)) {
      setMobileContext(null)
      setMobileSheetMode(null)
      return false
    }

    if (context.mode === 'text') {
      editor.chain().focus().setTextSelection({ from: context.from, to: context.to }).run()
      return true
    }

    if (context.mode === 'image') {
      editor.chain().focus().setNodeSelection(context.pos).run()
      return true
    }

    editor.chain().focus().setTextSelection(context.from).run()
    return true
  }, [editor, mobileContext])

  const updateMobileContext = useCallback(() => {
    if (!editor || !isMobile) {
      setMobileContext(null)
      return
    }

    const { from, to } = editor.state.selection
    const selectedNode = editor.state.doc.nodeAt(from)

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

    const previewText = editor.state.doc.textBetween(from, to).trim()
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
    setMobileSheetMode(null)
  }, [editor, isMobile])

  const runMobileWritingAction = useCallback((action: string) => {
    if (!editor) return

    const closeSheet = () => setMobileSheetMode(null)
    const openSheet = (mode: Exclude<MobileSheetMode, null>) => {
      if (mode === 'format') {
        const { from, to } = editor.state.selection
        mobileColorSelectionRef.current = { from, to, doc: editor.state.doc }
      }
      window.setTimeout(() => {
        setMobileSheetMode(mode)
      }, 0)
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
      const saved = mobileColorSelectionRef.current
      if (!saved || saved.doc !== editor.state.doc) { closeSheet(); return }
      runCommand(() => {
        const chain = editor.chain().focus().setTextSelection({ from: saved.from, to: saved.to })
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
        runCommand(() => hasMobileRecordFormat ? editor.commands.undo() : editor.chain().focus().undo().run())
        return
      case 'redo':
        runCommand(() => hasMobileRecordFormat ? editor.commands.redo() : editor.chain().focus().redo().run())
        return
      case 'toggle-heading-2':
      case 'insert-heading-2':
      case 'format-heading-2':
        runCommand(() => editor.chain().focus().toggleHeading({ level: 2 }).run())
        return
      case 'format-heading-1':
        runCommand(() => editor.chain().focus().toggleHeading({ level: 1 }).run())
        return
      case 'format-heading-3':
        runCommand(() => editor.chain().focus().toggleHeading({ level: 3 }).run())
        return
      case 'format-paragraph':
        runCommand(() => editor.chain().focus().setParagraph().run())
        return
      case 'toggle-task-list':
      case 'insert-task-list':
        runCommand(() => editor.chain().focus().toggleTaskList().run())
        return
      case 'toggle-blockquote':
      case 'insert-blockquote':
        runCommand(() => editor.chain().focus().toggleBlockquote().run())
        return
      case 'insert-bullet-list':
        runCommand(() => editor.chain().focus().toggleBulletList().run())
        return
      case 'insert-ordered-list':
        runCommand(() => editor.chain().focus().toggleOrderedList().run())
        return
      case 'insert-code-block':
        runCommand(() => editor.chain().focus().toggleCodeBlock().run())
        return
      case 'insert-horizontal-rule':
        runCommand(() => editor.chain().focus().setHorizontalRule().run())
        return
      case 'insert-table':
        runCommand(() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())
        return
      case 'insert-image':
        closeSheet()
        document.dispatchEvent(new CustomEvent('tiptap-insert-image'))
        return
      case 'format-bold':
        runCommand(() => editor.chain().focus().toggleBold().run())
        return
      case 'format-italic':
        runCommand(() => editor.chain().focus().toggleItalic().run())
        return
      case 'format-highlight':
        runCommand(() => editor.chain().focus().toggleHighlight().run())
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
        closeSheet()
        setMathType('inline')
        setMathDialogOpen(true)
        return
      case 'insert-block-math':
        closeSheet()
        setMathType('block')
        setMathDialogOpen(true)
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

  const mobileWritingActiveActions = useMemo(() => {
    if (!editor) {
      return []
    }

    const actions: string[] = []
    if (editor.isActive('heading', { level: 2 })) actions.push('toggle-heading-2')
    if (editor.isActive('taskList')) actions.push('toggle-task-list')
    if (editor.isActive('blockquote')) actions.push('toggle-blockquote')
    if (editor.isActive('bulletList')) actions.push('insert-bullet-list')
    if (editor.isActive('orderedList')) actions.push('insert-ordered-list')
    if (editor.isActive('codeBlock')) actions.push('insert-code-block')
    return actions
  }, [editor, mobileContext, mobileSheetMode])

  const runMobileEditorAction = useCallback((action: string) => {
    if (!editor) return
    if (hasMobileRecordFormat && isSourceViewRef.current) return

    if (!mobileContext) {
      switch (action) {
        case 'ai':
          if (!hasMobileRecordFormat) setMobileSheetMode('ai-write')
          return
        case 'bold':
          runMobileWritingAction('format-bold')
          return
        case 'highlight':
          runMobileWritingAction('format-highlight')
          return
        case 'italic':
          runMobileWritingAction('format-italic')
          return
        case 'underline':
          editor.chain().focus().toggleUnderline().run()
          return
        case 'strike':
          editor.chain().focus().toggleStrike().run()
          return
        case 'code':
          editor.chain().focus().toggleCode().run()
          return
        case 'blockquote':
          editor.chain().focus().toggleBlockquote().run()
          return
        case 'bulletList':
          editor.chain().focus().toggleBulletList().run()
          return
        case 'orderedList':
          editor.chain().focus().toggleOrderedList().run()
          return
        case 'taskList':
          editor.chain().focus().toggleTaskList().run()
          return
        case 'codeBlock':
          editor.chain().focus().toggleCodeBlock().run()
          return
        default:
          runMobileWritingAction(action)
      }
      return
    }

    switch (action) {
      case 'bold':
        if (restoreMobileContextSelection()) {
          editor.chain().focus().toggleBold().run()
        }
        return
      case 'highlight':
        if (restoreMobileContextSelection()) {
          editor.chain().focus().toggleHighlight().run()
        }
        return
      case 'ai':
        setMobileSheetMode('ai')
        return
      case 'more':
        setMobileSheetMode('table-more')
        return
      case 'image-src':
        setMobileSheetMode('image-src')
        return
      case 'image-alt':
        setMobileSheetMode('image-alt')
        return
      case 'delete-image':
        if (restoreMobileContextSelection(mobileContext) && mobileContext.mode === 'image') {
          editor.chain().focus().deleteRange({ from: mobileContext.pos, to: mobileContext.pos + 1 }).run()
          updateMobileContext()
        }
        return
      case 'add-row':
        if (restoreMobileContextSelection()) {
          editor.chain().focus().addRowAfter().run()
          updateMobileContext()
        }
        return
      case 'add-column':
        if (restoreMobileContextSelection()) {
          editor.chain().focus().addColumnAfter().run()
          updateMobileContext()
        }
        return
      case 'align':
        setMobileSheetMode('table-align')
        return
      case 'ai-polish':
        if (restoreMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.polish()
        }
        return
      case 'ai-concise':
        if (restoreMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.concise()
        }
        return
      case 'ai-expand':
        if (restoreMobileContextSelection()) {
          setMobileSheetMode(null)
          void aiActionHandlersRef.current.expand()
        }
        return
      case 'italic':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleItalic().run()
        return
      case 'underline':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleUnderline().run()
        return
      case 'strike':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleStrike().run()
        return
      case 'code':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleCode().run()
        return
      case 'blockquote':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleBlockquote().run()
        return
      case 'bulletList':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleBulletList().run()
        return
      case 'orderedList':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleOrderedList().run()
        return
      case 'taskList':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleTaskList().run()
        return
      case 'codeBlock':
        if (restoreMobileContextSelection()) editor.chain().focus().toggleCodeBlock().run()
        return
      case 'align-left':
        if (restoreMobileContextSelection()) editor.chain().focus().setCellAttribute('align', 'left').run()
        return
      case 'align-center':
        if (restoreMobileContextSelection()) editor.chain().focus().setCellAttribute('align', 'center').run()
        return
      case 'align-right':
        if (restoreMobileContextSelection()) editor.chain().focus().setCellAttribute('align', 'right').run()
        return
      case 'add-row-before':
        if (restoreMobileContextSelection()) editor.chain().focus().addRowBefore().run()
        return
      case 'add-row-after':
        if (restoreMobileContextSelection()) editor.chain().focus().addRowAfter().run()
        return
      case 'add-column-before':
        if (restoreMobileContextSelection()) editor.chain().focus().addColumnBefore().run()
        return
      case 'add-column-after':
        if (restoreMobileContextSelection()) editor.chain().focus().addColumnAfter().run()
        return
      case 'delete-row':
        if (restoreMobileContextSelection()) editor.chain().focus().deleteRow().run()
        return
      case 'delete-column':
        if (restoreMobileContextSelection()) editor.chain().focus().deleteColumn().run()
        return
      case 'delete-table':
        if (restoreMobileContextSelection()) editor.chain().focus().deleteTable().run()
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
    restoreMobileContextSelection,
    updateMobileContext,
  ])

  const submitMobileImageSrc = useCallback(() => {
    if (!editor || !mobileContext || mobileContext.mode !== 'image') return
    if (!restoreMobileContextSelection(mobileContext)) return

    editor.chain().focus().updateAttributes('image', {
      src: imageSrcDraft.trim(),
      relativeSrc: imageSrcDraft.trim(),
    }).run()
    setMobileSheetMode(null)
    updateMobileContext()
  }, [editor, imageSrcDraft, mobileContext, restoreMobileContextSelection, updateMobileContext])

  const submitMobileImageAlt = useCallback(() => {
    if (!editor || !mobileContext || mobileContext.mode !== 'image') return
    if (!restoreMobileContextSelection(mobileContext)) return

    editor.chain().focus().updateAttributes('image', {
      alt: imageAltDraft.trim(),
    }).run()
    setMobileSheetMode(null)
    updateMobileContext()
  }, [editor, imageAltDraft, mobileContext, restoreMobileContextSelection, updateMobileContext])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !isMobile) return

    updateMobileContext()
    editor.on('selectionUpdate', updateMobileContext)
    editor.on('transaction', updateMobileContext)

    return () => {
      editor.off('selectionUpdate', updateMobileContext)
      editor.off('transaction', updateMobileContext)
    }
  }, [editor, isMobile, updateMobileContext])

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
      const target = event.target as HTMLElement | null
      if (!target || target.tagName !== 'IMG') return

      const pos = editor.view.posAtDOM(target, 0)
      editor.chain().focus().setNodeSelection(pos).run()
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

  // Handle image paste and file drop
  useEffect(() => {
    // Check if editor is fully initialized
    if (!editor || editor.isDestroyed) return

    const handlePaste = (event: ClipboardEvent) => {
      const isCurrentOperation = captureEditorOperation()
      if (!isCurrentOperation()) return
      const targetFilePath = activeFilePathRef.current
      const clipboardData = event.clipboardData
      if (!clipboardData) return

      // Spreadsheet apps commonly attach a bitmap preview alongside the HTML table.
      // Prefer the editable table instead of treating that preview as an image paste.
      if (/<table(?:\s|>)/i.test(clipboardData.getData('text/html'))) return

      const files = clipboardData.files
      if (files.length === 0) return

      const imageFiles = Array.from(files).filter(file => file.type.startsWith('image/'))
      if (imageFiles.length === 0) return

      const imageFile = imageFiles[0]

      // Prevent default to avoid base64 image being inserted
      event.preventDefault()

      const placeholder = createUploadPlaceholder(editor, editor.state.selection.from)
      editorOperationCleanupsRef.current.add(placeholder.remove)

      handleImageUpload(imageFile, targetFilePath)
        .then(result => {
          if (!isCurrentOperation()) return
          const position = placeholder.position()
          if (position === undefined) return
          placeholder.remove()
          // Insert the actual image
          editor.chain()
            .insertContentAt(position, {
              type: 'image',
              attrs: {
                src: result.src,
                alt: imageFile.name,
                relativeSrc: result.relativePath,
              },
            })
            .run()
        })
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
          const result = await saveImageToEditor(imageFile, activeFilePath)
          if (!isCurrentOperation()) return
          const position = placeholder.position()
          if (position === undefined) return
          placeholder.remove()
          editor.chain()
            .insertContentAt(position, {
              type: 'image',
              attrs: {
                src: result.src,
                alt: project.title,
                relativeSrc: result.relativePath,
              },
            })
            .run()
          toast({
            title: t('canvasDrop.success'),
            description: t('canvasDrop.successDescription', { path: result.relativePath }),
          })
          return
        }

        if (droppedImageFiles.length > 0 && droppedImageFiles.length === droppedFiles.length) {
          const uploadedImages = await Promise.all(
            droppedImageFiles.map(async file => ({
              file,
              result: await handleImageUpload(file, targetFilePath),
            }))
          )

          if (!isCurrentOperation()) return
          const position = placeholder.position()
          if (position === undefined) return
          placeholder.remove()
          editor.chain()
            .insertContentAt(
              position,
              uploadedImages.map(({ file, result }) => ({
                type: 'image',
                attrs: {
                  src: result.src,
                  alt: file.name,
                  relativeSrc: result.relativePath,
                },
              }))
            )
            .run()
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
    dom.addEventListener('paste', handlePaste as EventListener)
    dom.addEventListener('drop', handleDrop as EventListener, true)

    return () => {
      dom.removeEventListener('paste', handlePaste as EventListener)
      dom.removeEventListener('drop', handleDrop as EventListener, true)
    }
  }, [captureEditorOperation, editor, t, tImage])

  // Use the same Markdown clipboard content for copy and cut.
  useEffect(() => {
    // Check if editor is fully initialized
    if (!editor || editor.isDestroyed) return

    const handleCopyOrCut = (event: ClipboardEvent) => {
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

      // Preserve Markdown for mixed selections, but expose inline code itself when copied alone.
      const slice = editor.state.doc.slice(from, to)
      const selectionJson = slice.content.toJSON()
      const plainTextTable = getPlainTextTableClipboardContent(slice)
      const clipboardText = plainTextTable ?? (isInlineCodeOnlySelection(selection, slice)
        ? slice.content.textBetween(0, slice.content.size, '\n')
        // A same-block slice already contains inline nodes. Wrapping them in a doc
        // makes the Markdown renderer join every text node as a separate block.
        : selection.$from.sameParent(selection.$to)
          ? editor.markdown.renderNodes(selectionJson)
          : editor.markdown.serialize({
              type: 'doc',
              content: selectionJson,
            }))

      // Write Markdown to clipboard
      if (event.clipboardData) {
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
  const selectionAiRequestRef = useRef<AbortController | null>(null)
  const runSelectionAiAction = useCallback(async (
    type: 'polish' | 'concise' | 'expand' | 'translate',
    request: (text: string, onChunk: (chunk: string) => void, signal: AbortSignal, onThinking: (text: string) => void) => Promise<void>,
  ) => {
    if (!editor || editor.isDestroyed || !isActiveRef.current) return
    const { from, to } = editor.state.selection
    const selectedText = editor.state.doc.textBetween(from, to)
    if (!selectedText.trim()) return
    selectionAiRequestRef.current?.abort()
    const controller = new AbortController()
    selectionAiRequestRef.current = controller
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
      if (controller.signal.aborted || !isCurrentOperation()) return
      const range = target.range()
      if (!range || !accumulatedResult.trim()) return
      target.dispose()
      const sizeWithoutSelection = editor.state.doc.content.size - (range.to - range.from)
      const replaced = editor.chain()
        .command(({ tr }) => { closeHistory(tr); return true })
        .insertContentAt(range, accumulatedResult, { contentType: 'markdown' })
        .run()
      if (!replaced) return
      const generatedRange = getInsertedContentRange(editor, range.from, sizeWithoutSelection)
      completed = true
      emitter.emit('ai-streaming-complete', {
        originalText: selectedText, suggestedText: accumulatedResult, type,
        position: getEditorPositionRect(editor, generatedRange.to), generatedRange,
      })
    } catch (error) {
      if (isCurrentOperation() && !controller.signal.aborted) console.error('Selection AI request failed:', error)
    } finally {
      target.dispose()
      editorOperationCleanupsRef.current.delete(target.dispose)
      editorRequestsRef.current.delete(controller)
      // An empty/failed/cancelled response closes the streaming UI without
      // touching the preserved original. Successful suggestions keep their UI.
      if (selectionAiRequestRef.current === controller) {
        selectionAiRequestRef.current = null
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

  const insertImageAtSelection = useCallback(async () => {
    if (!editor || editor.isDestroyed) return
    const isCurrentOperation = captureEditorOperation()
    if (!isCurrentOperation()) return
    const targetFilePath = activeFilePathRef.current

    const placeholder = createUploadPlaceholder(editor, editor.state.selection.from)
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
          const fileName = file.split('/').pop() || `image.${ext}`
          const arrayBuffer = new Uint8Array(fileData).buffer
          fileObject = new File([arrayBuffer], fileName, { type: `image/${ext}` })
        }
      }

      if (!isCurrentOperation()) return
      if (!fileObject || placeholder.position() === undefined) return

      const result = await handleImageUpload(fileObject, targetFilePath)

      if (!isCurrentOperation()) return
      const position = placeholder.position()
      if (position === undefined) return
      placeholder.remove()
      editor.chain().insertContentAt(position, {
        type: 'image',
        attrs: {
          src: result.src,
          alt: fileObject.name,
          relativeSrc: result.relativePath,
        },
      }).run()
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
  }, [captureEditorOperation, editor, isMobile, tImage])

  useEffect(() => {
    if (!isActive) return

    const handleInsertImage = () => {
      void insertImageAtSelection()
    }

    document.addEventListener('tiptap-insert-image', handleInsertImage)
    return () => {
      document.removeEventListener('tiptap-insert-image', handleInsertImage)
    }
  }, [insertImageAtSelection, isActive])

  useEffect(() => {
    editorShortcutHandlersRef.current = {
      undo: (targetEditor) => targetEditor.chain().focus().undo().run(),
      redo: (targetEditor) => targetEditor.chain().focus().redo().run(),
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
      toggleHighlight: (targetEditor) => targetEditor.chain().focus().toggleHighlight().run(),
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
      insertInlineMath: () => {
        setMathType('inline')
        setMathDialogOpen(true)
        return true
      },
      insertBlockMath: () => {
        setMathType('block')
        setMathDialogOpen(true)
        return true
      },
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
      || hasMobileRecordFormat
      || !activeFilePath
      || !pendingSearchKeyword.trim()
    ) {
      return
    }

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
      if (cancelled || editor.isDestroyed) return

      if (!isInitializedRef.current || !isReadyRef.current) {
        if (readyAttempts >= maxReadyAttempts) {
          setPendingSearchKeyword('')
          return
        }
        readyAttempts += 1
        readyRetryTimer = setTimeout(applyPendingSearch, 50)
        return
      }

      const storage = (editor.storage as any).searchAndReplace
      if (!storage) {
        setPendingSearchKeyword('')
        return
      }

      storage.searchTerm = pendingSearchKeyword
      openSearchReplace()
      editor.view.dispatch(editor.state.tr)

      focusTimer = setTimeout(() => {
        if (cancelled || editor.isDestroyed) return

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
    setPendingSearchKeyword,
    initialContent,
    hasMobileRecordFormat,
    isActive,
    isSourceView,
    openSearchReplace,
  ])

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
          if (sourceChanged) setHasUnparsedSourceChanges(true)
          return
        }

        const currentContent = editor.getMarkdown()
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

  // NOTE: Removed initialContent useEffect that caused cursor jump during local edits.
  useEffect(() => {
    let disposed = false
    let syncEventSequence = 0
    const currentWorkspaceRootPromise = getCurrentEditorWorkspaceRoot()
      .catch(() => null)

    const handleSyncContentUpdated = async (event: Events['sync-content-updated']) => {
      if (!event) return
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
      if (
        !editor
        || !event
        || !editorPathsReferToSameFile(
          event.path,
          activeFilePath,
          event.workspaceRoot,
        )
      ) return
      if (sourceMarkdownRef.current !== event.content) {
        markEditorPathMutation(event.path, event.workspaceRoot)
      }
      const sequence = ++canonicalExternalUpdateSequenceRef.current
      const applyUpdate = () => {
        if (sequence !== canonicalExternalUpdateSequenceRef.current) return
        const sourceChanged = sourceMarkdownRef.current !== event.content
        sourceMarkdownRef.current = event.content
        setSourceMarkdown(event.content)
        if (sourceChanged) contentVersionRef.current++
        classifyCanonicalMarkdown(event.content)
        if (isInitializingVisualContentRef.current) return
        if (shouldDeferVisualParsingRef.current || isSourceViewRef.current) {
          if (sourceChanged) setHasUnparsedSourceChanges(true)
          return
        }

        const currentContent = editor.getMarkdown()
        if (currentContent === event.content) return
        pendingSyncUpdateRef.current = event
        isReadyRef.current = false
        externalUpdateCounterRef.current++
        try {
          if (sequence !== canonicalExternalUpdateSequenceRef.current) {
            return
          }
          trySetMarkdownContent(editor, event.content, { preserveViewState: true })
        } finally {
          isReadyRef.current = true
          if (pendingSyncUpdateRef.current === event) {
            pendingSyncUpdateRef.current = null
          }
          externalUpdateCounterRef.current = Math.max(0, externalUpdateCounterRef.current - 1)
        }
      }
      applyUpdate()
    }

    emitter.on('sync-content-updated', handleSyncContentUpdated as any)
    return () => {
      disposed = true
      emitter.off('sync-content-updated', handleSyncContentUpdated as any)
    }
  }, [
    editor,
    activeFilePath,
    classifyCanonicalMarkdown,
    trySetMarkdownContent,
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
          if (sourceChanged) setHasUnparsedSourceChanges(true)
          return
        }

        const currentContent = editor.getMarkdown()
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

  // Handle AI continue writing
  useEffect(() => {
    // These writing actions insert temporary text while streaming. Record
    // detail saves body transactions automatically, so only finished AI
    // changes from selection actions go there.
    if (!isActive || hasMobileRecordFormat) return

    let abortController: AbortController | null = null

    const handleAIContinue = async (event: Event) => {
      if (!editor || editor.isDestroyed || abortController) return

      const shouldSuppressKeyboard = isMobile && (event as CustomEvent<{ suppressKeyboard?: boolean }>).detail?.suppressKeyboard === true
      const editorChain = () => shouldSuppressKeyboard ? editor.chain() : editor.chain().focus()
      const blurEditor = () => {
        if (shouldSuppressKeyboard) {
          blurActiveEditableElement()
        }
      }

      // Get content before cursor as context
      const { from } = editor.state.selection
      const textBefore = editor.state.doc.textBetween(0, from, '\n')

      // Get last 500 characters as context
      const context = textBefore.slice(-500)

      if (!context.trim()) {
        toast({
          title: '续写失败',
          description: '请先输入一些内容',
          variant: 'destructive',
        })
        return
      }

      const currentController = new AbortController()
      const isCurrentOperation = captureEditorOperation(currentController)
      abortController = currentController

      const startPosition = from
      let accumulatedResult = ''
      let loadingVisible = true

      const removeLoadingIndicator = () => {
        if (!loadingVisible || !isCurrentOperation()) {
          return
        }
        editorChain()
          .deleteRange({
            from: startPosition,
            to: startPosition + AI_GENERATION_LOADING_TEXT.length,
          })
          .run()
        loadingVisible = false
      }

      editorChain()
        .insertContentAt(startPosition, { type: 'text', text: AI_GENERATION_LOADING_TEXT })
        .run()
      blurEditor()

      try {
        await fetchCompletionStream(
          context,
          (chunk, isFirst) => {
            if (currentController.signal.aborted || !isCurrentOperation()) return
            if (isFirst) {
              removeLoadingIndicator()
            }
            editorChain()
              .insertContentAt(startPosition + accumulatedResult.length, { type: 'text', text: chunk })
              .run()
            blurEditor()
            accumulatedResult += chunk
          },
          currentController.signal
        )

        if (currentController.signal.aborted || !isCurrentOperation()) return

        const sanitizedResult = sanitizeCompletionOutput(accumulatedResult)
        if (!sanitizedResult.trim()) {
          editorChain()
            .deleteRange({ from: startPosition, to: startPosition + accumulatedResult.length })
            .run()
          throw new Error('模型未返回续写内容，请检查模型配置后重试')
        }

        editorChain()
          .insertContentAt(
            { from: startPosition, to: startPosition + accumulatedResult.length },
            { type: 'text', text: sanitizedResult }
          )
          .run()
        blurEditor()

        const insertedSize = sanitizedResult.length
        const generatedRange = {
          from: startPosition,
          to: startPosition + insertedSize,
        }

        emitter.emit('show-ai-suggestion', {
          editor,
          originalText: '',
          suggestedText: sanitizedResult,
          type: 'continue',
          position: getEditorPositionRect(editor, generatedRange.to),
          generatedRange,
        })
      } catch (error) {
        if (!isCurrentOperation()) return
        removeLoadingIndicator()
        blurEditor()

        // Show error toast (but not for aborted requests)
        if (!currentController.signal.aborted) {
          toast({
            title: '续写失败',
            description: error instanceof Error ? error.message : String(error),
            variant: 'destructive',
          })
        }
      } finally {
        editorRequestsRef.current.delete(currentController)
        removeLoadingIndicator()
        if (abortController === currentController) abortController = null
      }
    }

    document.addEventListener('tiptap-ai-continue', handleAIContinue)
    return () => {
      document.removeEventListener('tiptap-ai-continue', handleAIContinue)
      abortController?.abort()
    }
  }, [captureEditorOperation, editor, hasMobileRecordFormat, isActive, isMobile])

  // Handle slash-command AI generation actions that operate without selected text.
  useEffect(() => {
    if (!isActive || hasMobileRecordFormat) return

    let abortController: AbortController | null = null

    const actionTitle: Record<EditorAiGenerationAction, string> = {
      section: '生成章节',
      summary: '总结',
      custom: '自定义指令',
    }

    const handleAIGenerate = async (event: Event) => {
      if (!editor || editor.isDestroyed) return

      const detail = (event as CustomEvent<{
        action?: unknown
        instruction?: string
        suppressKeyboard?: boolean
      }>).detail

      if (!isEditorAiGenerationAction(detail?.action)) {
        return
      }

      const action = detail.action
      const instruction = detail.instruction?.trim()
      const shouldSuppressKeyboard = isMobile && detail.suppressKeyboard === true
      const editorChain = () => shouldSuppressKeyboard ? editor.chain() : editor.chain().focus()
      const blurEditor = () => {
        if (shouldSuppressKeyboard) {
          blurActiveEditableElement()
        }
      }

      if (action === 'custom' && !instruction) {
        toast({
          title: '自定义指令失败',
          description: '请输入指令',
          variant: 'destructive',
        })
        return
      }

      const { from } = editor.state.selection
      const localMarkdown = normalizeMarkdownPlaceholders(editor.getMarkdown())
      const fullText = localMarkdown
      const plainText = editor.getText()
      const textBeforeCursor = editor.state.doc.textBetween(0, from, '\n')
      const textAfterCursor = editor.state.doc.textBetween(from, editor.state.doc.content.size, '\n')

      if (action !== 'custom' && !plainText.trim()) {
        toast({
          title: `${actionTitle[action]}失败`,
          description: '请先输入一些内容',
          variant: 'destructive',
        })
        return
      }

      abortController?.abort()
      const currentController = new AbortController()
      const isCurrentOperation = captureEditorOperation(currentController)
      abortController = currentController

      const startPosition = from
      let accumulatedResult = ''
      let loadingVisible = true

      const removeLoadingIndicator = () => {
        if (!loadingVisible || !isCurrentOperation()) {
          return
        }
        editorChain()
          .deleteRange({
            from: startPosition,
            to: startPosition + AI_GENERATION_LOADING_TEXT.length,
          })
          .run()
        loadingVisible = false
      }

      editorChain().insertContentAt(startPosition, { type: 'text', text: AI_GENERATION_LOADING_TEXT }).run()
      blurEditor()

      try {
        await fetchEditorAiGenerationStream(
          {
            action,
            fullText,
            textBeforeCursor,
            textAfterCursor,
            instruction,
          },
          (chunk, isFirst) => {
            if (currentController.signal.aborted || !isCurrentOperation()) return
            if (isFirst) {
              removeLoadingIndicator()
            }
            editorChain()
              .insertContentAt(startPosition + accumulatedResult.length, { type: 'text', text: chunk })
              .run()
            blurEditor()
            accumulatedResult += chunk
          },
          currentController.signal
        )

        if (currentController.signal.aborted || !isCurrentOperation()) return

        if (!accumulatedResult) {
          removeLoadingIndicator()
          return
        }

        const sanitizedResult = sanitizeEditorAiGenerationOutput(accumulatedResult)
        editorChain()
          .deleteRange({
            from: startPosition,
            to: startPosition + accumulatedResult.length,
          })
          .run()

        if (!sanitizedResult) {
          return
        }

        const docSizeBeforeInsert = editor.state.doc.content.size
        editorChain()
          .insertContentAt(startPosition, sanitizedResult, { contentType: 'markdown' })
          .run()
        blurEditor()

        const insertedSize = Math.max(0, editor.state.doc.content.size - docSizeBeforeInsert)
        const generatedRange = {
          from: startPosition,
          to: startPosition + insertedSize,
        }

        // insertContentAt uses Selection.near at the actual insertion end.
        // A document size delta can point between list nodes, where creating a
        // TextSelection breaks the list item's subsequent Enter command.

        emitter.emit('show-ai-suggestion', {
          editor,
          originalText: '',
          suggestedText: sanitizedResult,
          type: action,
          position: getEditorPositionRect(editor, generatedRange.to),
          generatedRange,
        })
      } catch (error) {
        if (!isCurrentOperation()) return
        removeLoadingIndicator()
        blurEditor()

        if (error instanceof Error && error.message !== 'Request was aborted.') {
          toast({
            title: `${actionTitle[action]}失败`,
            description: error.message || '网络错误',
            variant: 'destructive',
          })
        }
      } finally {
        editorRequestsRef.current.delete(currentController)
      }
    }

    document.addEventListener('tiptap-ai-generate', handleAIGenerate)
    return () => {
      document.removeEventListener('tiptap-ai-generate', handleAIGenerate)
      abortController?.abort()
    }
  }, [captureEditorOperation, editor, hasMobileRecordFormat, isActive, isMobile])

  // Handle drag and drop from marks
  const handleEditorDrop = useCallback((e: React.DragEvent) => {
    const isCurrentOperation = captureEditorOperation()
    if (!editor || !isCurrentOperation()) return
    const targetFilePath = activeFilePathRef.current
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
              let src = mark.url
              let relativeSrc = mark.url

              if (!/^https?:\/\//i.test(mark.url)) {
                const localAssetPath = getMarkLocalAssetPath(mark)
                if (!localAssetPath) {
                  throw new Error('无法获取图片记录的本地文件路径')
                }

                const bytes = await readFile(localAssetPath, { baseDir: BaseDirectory.AppData })
                if (!isCurrentOperation()) return
                const fileName = localAssetPath.split('/').pop() || mark.url
                const imageFile = new File([bytes], fileName, {
                  type: getDroppedMarkImageMimeType(fileName),
                })
                const result = await handleImageUpload(imageFile, targetFilePath)
                src = result.src
                relativeSrc = result.relativePath
              }

              const insertPos = dropPos ?? editor?.state.selection.from
              if (insertPos === undefined || !isCurrentOperation()) {
                return
              }

              editor?.chain()
                .focus()
                .insertContentAt(insertPos, {
                  type: 'image',
                  attrs: {
                    src,
                    alt: mark.desc || 'image',
                    relativeSrc,
                  },
                })
                .run()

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
              description: mark.desc || mark.content?.slice(0, 50) || '记录内容'
            })
          }).catch(error => {
            if (isCurrentOperation()) console.error('Failed to insert dropped mark:', error)
          })
        }
      } catch (error) {
        console.error('Failed to parse dropped mark:', error)
      }
    }
  }, [captureEditorOperation, editor, tImage])

  // Handle math formula insertion from slash menu
  useEffect(() => {
    if (!editor || !isActive) return

    const handleInsertInlineMath = () => {
      setMathType('inline')
      setMathDialogOpen(true)
    }

    const handleInsertBlockMath = () => {
      setMathType('block')
      setMathDialogOpen(true)
    }

    document.addEventListener('tiptap-insert-inline-math', handleInsertInlineMath)
    document.addEventListener('tiptap-insert-block-math', handleInsertBlockMath)

    return () => {
      document.removeEventListener('tiptap-insert-inline-math', handleInsertInlineMath)
      document.removeEventListener('tiptap-insert-block-math', handleInsertBlockMath)
    }
  }, [editor, isActive])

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

  // Handle math dialog insert
  const handleMathInsert = useCallback((latex: string, type: 'inline' | 'block') => {
    if (!editor) return

    if (type === 'inline') {
      editor.chain().focus().insertContent({
        type: 'inlineMath',
        attrs: { latex },
      }).run()
    } else {
      editor.chain().focus().insertContent({
        type: 'blockMath',
        attrs: { latex },
      }).run()
    }
  }, [editor])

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

    // Insert content at cursor
    const handleInsert = ({
      isCancelled,
      filePath,
      content,
      position,
      replaceSelection = false,
      expectedVersion,
      expectedSelection,
      resolve,
    }: {
      isCancelled?: () => boolean;
      filePath: string;
      content: string;
      position?: number;
      replaceSelection?: boolean;
      expectedVersion?: number;
      expectedSelection?: string;
      resolve: (result: { success: boolean; insertedLength: number; newCursorPosition?: number; versionMismatch?: boolean; error?: string }) => void;
    }) => {
      if (
        !editor
        || normalizePathForCompare(filePath) !== normalizePathForCompare(activeFilePath)
        || (expectedVersion !== undefined && expectedVersion !== contentVersionRef.current)
      ) {
        resolve({ success: false, insertedLength: 0 })
        return
      }
      if (readOnlyRef.current || (!isSourceView && isInitializingVisualContentRef.current)) {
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
          sourceController.applyEdits([{ from: insertFrom, to: insertTo, text: content }])
          sourceController.setSelection(nextSelection.from, nextSelection.to)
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
          if (readOnlyRef.current) throw new Error('Editor is read-only')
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
          visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: updatedMarkdown }
          if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
          flushMarkdownChange(editor)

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
          if (sourceEdits.length > 0) sourceController.applyEdits(sourceEdits)
          if (newCursorPosition !== undefined) {
            const nextSelection = {
              from: newCursorPosition,
              to: newCursorPosition,
            }
            sourceController.setSelection(nextSelection.from, nextSelection.to)
            sourceSelectionRef.current = nextSelection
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
            applyAgentDocumentEdit(editor, updatedDoc)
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
            visualMarkdownSnapshotRef.current = { doc: editor.state.doc, markdown: updatedMarkdown }
            if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
            flushMarkdownChange(editor)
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

      window.requestAnimationFrame(() => {
        if (editor.isDestroyed || !scrollContainerRef.current) return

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
    isMobile,
    v3: isV3,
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

  const showMobileFormat = editable && isMobile && !isSourceView
  const mobileContextActions = mobileContext?.actions
    ?? (hasMobileRecordFormat ? ['bold', 'italic', 'highlight'] : getMobileContextPrimaryActions('text'))
  const mobileContextToolbar = showMobileFormat ? (
    <MobileEditorContextBar
      mode={mobileContext?.mode ?? 'text'}
      previewText={mobileContext?.mode === 'text' ? mobileContext.previewText : undefined}
      activeActions={[...(showEditorUndoRedo && !hasMobileRecordFormat ? ['undo', 'redo'] : []), ...mobileContextActions]}
      onAction={runMobileEditorAction}
      recordHost={hasMobileRecordFormat}
    />
  ) : null
  const mobileWritingToolbar = showMobileFormat && showMobileEditorToolbar && !mobileContext ? (
    <MobileWritingToolbar
      activeActions={mobileWritingActiveActions}
      onAction={runMobileWritingAction}
      recordHost={hasMobileRecordFormat}
    />
  ) : null

  return (
    <PluginEditorContextMenu enabled={exposeToPluginHost} editor={effectiveViewMode === 'visual' ? editor : null}>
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
        data-editor-view={applyLayoutPreferences ? viewPresentation : undefined}
        data-focus-editor={focusModeActive ? 'true' : undefined}
        style={{
          '--editor-font-size': `${(16 * contentTextScale) / 100}px`,
          ...(applyLayoutPreferences ? {
            '--editor-line-height': EDITOR_LINE_HEIGHT_VALUES[editorLineHeight],
          } : {}),
        } as CSSProperties}
      >
      {isActive && wikiCitation && wikiCitation.filePath === activeFilePath && (
        <WikiCitationDialog
          citation={wikiCitation.citation}
          filePath={wikiCitation.filePath}
          trigger={wikiCitation.trigger}
          standalone={standalone}
          onClose={() => setWikiCitation(null)}
        />
      )}
      {!standalone && !isRecordDocument && primaryBackupMethod === 'selfHosted' && (
        <SelfHostedNoteConflicts
          activeFilePath={activeFilePath}
          isActive={isActive}
          getMarkdown={getCurrentMarkdownSnapshot}
          disabled={readOnly || !editable || isInitializingVisualContent}
        />
      )}
      {focusModeActive ? <FocusModeControls /> : null}
      {/* Fork（almanac ALMNC-56.2 V10）：編輯區的浮層在 V3 改用陰影 token（v3:shadow-*）；classic 維持 Tailwind 的 shadow-sm／md。 */}
      {developerMode && developerPerformanceInfo ? (
        <div className="pointer-events-none absolute left-3 top-3 z-40 rounded-md border bg-background/90 px-2.5 py-2 font-mono text-[11px] v3:text-xs leading-5 text-muted-foreground shadow-sm v3:shadow-float backdrop-blur">
          <div>{t('developerPerformance.documentSize')}: {formatDeveloperDocumentSize(sourceMarkdown)}</div>
          <div>{t('developerPerformance.mode')}: {isLargeDocument ? t('developerPerformance.largeDocument') : t('developerPerformance.standardDocument')}</div>
          <div>{t('developerPerformance.view')}: {effectiveViewMode}</div>
          <div>{t('developerPerformance.renderTime')}: {editorRenderDurationMs === null ? '—' : `${editorRenderDurationMs.toFixed(1)} ms`}</div>
        </div>
      ) : null}
      {selfHostedCollaborators.length > 0 ? (
        <div className="absolute right-3 top-3 z-40 flex items-center gap-1 rounded-full border bg-background/90 px-2 py-1 shadow-sm v3:shadow-float backdrop-blur">
          {selfHostedCollaborators.slice(0, 3).map(collaborator => (
            <span key={collaborator.deviceId} className="grid size-6 place-items-center rounded-full bg-invert text-[10px] v3:text-xs font-medium text-invert-ink" title={collaborator.label}>
              {collaborator.label.slice(0, 1).toUpperCase()}
            </span>
          ))}
          <span className="text-xs text-muted-foreground">{selfHostedCollaborators.length}</span>
        </div>
      ) : null}
      {hasMobileRecordFormat ? (
        recordMobileFormatTarget && isActive && showMobileFormat ? createPortal(
          <div
            data-swipe-back-ignore
            className="flex min-w-0 touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain border-t bg-background px-1 scrollbar-hide"
          >
            {mobileContextToolbar}
            {mobileWritingToolbar}
          </div>,
          recordMobileFormatTarget,
        ) : null
      ) : mobileContextToolbar}

      {!isMobile && isActive && editable && effectiveViewMode === 'visual' && (
        <TableContextToolbar editor={editor} pluginsEnabled={exposeToPluginHost} />
      )}

      {/* Editor content - scrollable area */}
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
            isMobile && (isRecordDocument ? 'mobile-record-editor-scroll' : 'mobile-under-dock-scroll mobile-writing-editor-scroll'),
            isMobile && activeFilePath && isRestoringMobileView && "opacity-0"
          )}
          // Fork（almanac ALMNC-54.17）：底部格式列開著時，style.css 給內文加底部留白，最後幾行能捲到列的上方。
          data-bottom-format-toolbar={showBottomFormatToolbar ? 'true' : undefined}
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
            'pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-ink/60 bg-hover transition-colors duration-150',
            isCanvasDropPending && 'border-transparent bg-transparent'
          )}>
            <div className="flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm text-foreground shadow-md v3:shadow-toast backdrop-blur">
              {isCanvasDropPending && <Loader2 className="size-4 animate-spin text-ink" aria-hidden="true" />}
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
              value={sourceMarkdown}
              editable={editable}
              showLineNumbers={showSourceLineNumbers}
              lineWrapping={editorSourceWrap || isLivePreview}
              fontSize={(14 * contentTextScale) / 100}
              lineHeight={EDITOR_LINE_HEIGHT_VALUES[editorLineHeight]}
              ariaLabel={tSourceMode('source')}
              className="min-w-0 flex-1 select-text"
              livePreview={isLivePreview}
              writerStyle={isV3 && applyLayoutPreferences}
              contentWidth={editorContentWidth}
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
                canMoveUp={() => canMoveEditorBlock(editorBlockMenuTargetRef.current, -1)}
                canMoveDown={() => canMoveEditorBlock(editorBlockMenuTargetRef.current, 1)}
                onAddBelow={(anchor) => openEditorBlockInsertMenu(
                  editorDragHandleTargetRef.current,
                  anchor,
                )}
                onCopyContent={() => copyEditorBlockContent(editorBlockMenuTargetRef.current)}
                onCopyMarkdown={() => copyEditorBlockMarkdown(editorBlockMenuTargetRef.current)}
                onDuplicate={() => duplicateEditorBlock(editorBlockMenuTargetRef.current)}
                onMoveUp={() => moveEditorBlockByOffset(editorBlockMenuTargetRef.current, -1)}
                onMoveDown={() => moveEditorBlockByOffset(editorBlockMenuTargetRef.current, 1)}
                onClearFormatting={() => clearEditorBlockFormatting(editorBlockMenuTargetRef.current)}
                onDelete={() => deleteEditorBlock(editorBlockMenuTargetRef.current)}
                onConvert={(type) => convertEditorBlock(editorBlockMenuTargetRef.current, type)}
                onMenuOpenChange={(open) => {
                  editorBlockMenuOpenRef.current = open
                  editorDragHandleElement.dataset.menuOpen = String(open)

                  if (open) {
                    const target = editorDragHandleTargetRef.current
                    editorBlockMenuTargetRef.current = target
                      ? { ...target, expectedDoc: target.editor.state.doc }
                      : null
                  }

                  if (!open) {
                    editorBlockMenuTargetRef.current = null
                  }
                }}
              />,
              editorDragHandleElement,
            ) : null}
            {header}
            {!readOnly && editor ? <FrontmatterCreateButton editor={editor} path={activeFilePath} /> : null}
            <EditorContent editor={editor} className={cn(
              "relative select-text",
              scrollable && (contentHeader ? "flex flex-1 flex-col [&>.tiptap]:flex-1" : "h-full"),
            )}>
              <SmartFileLink editor={editor} activeFilePath={activeFilePath} />
              <WikilinkSuggest editor={editor} activeFilePath={activeFilePath} />

              {editable && !isMobile && <ImageBubbleMenu editor={editor} pluginsEnabled={exposeToPluginHost} />}

              {editable && isActive && <AISuggestionFloating
                key={activeFilePath}
                editor={editor}
                onPendingChange={handleAiSuggestionPendingChange}
              />}

              {editable && !isMobile && exposeToPluginHost && <PluginEditorInlineViews editor={editor} />}

              {editable && !isMobile && (
                <BubbleMenuComponent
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
        {showBottomFormatToolbar && editor ? (
          <BottomFormatToolbar
            editor={editor}
            onInsertImage={() => void insertImageAtSelection()}
            onOpenLink={() => setOpenLinkInputSignal(value => value + 1)}
          />
        ) : null}
      </div>

      {isMobile && !hasMobileRecordFormat && showMobileScrollTop && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="返回顶部"
          className="mobile-scroll-top-button absolute right-4 size-11 rounded-full border-border/70 bg-background/90 text-foreground shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/75"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleMobileScrollTop}
        >
          <ArrowUp className="size-5" />
        </Button>
      )}

      {!hasMobileRecordFormat ? mobileWritingToolbar : null}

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
          <div className="flex items-center gap-2 bg-background/90 border rounded-md px-3 py-2 shadow-md v3:shadow-toast pointer-events-auto">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            <span className="text-xs text-muted-foreground">AI 整理中</span>
            {onTerminate && (
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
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
          {editable && showEditorUndoRedo ? (
            <RecordEditorHistory {...recordUndoRedo} onAction={runRecordHistoryAction} mobile={hasMobileRecordFormat} />
          ) : null}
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
            editor={editor}
            readOnly={!editable}
            outlineOpen={effectiveOutlineOpen}
            onToggleOutline={isRecordDocument && isSourceView ? undefined : handleOutlineToggle}
            viewMode={effectiveViewMode}
            onToggleViewMode={applyLayoutPreferences ? handleToggleViewMode : undefined}
            viewPresentation={viewPresentation}
            viewPresentations={viewPresentations}
            onSelectViewPresentation={extendedViewModes ? handleSelectViewPresentation : undefined}
            sourceMarkdown={isSourceView ? sourceMarkdown : undefined}
            getMarkdown={getCurrentMarkdownSnapshot}
            onMarkdownChange={isSourceView ? handleSourceMarkdownChange : undefined}
            embedded={!isMobile && !standalone}
            recordExportName={recordExportName}
          />
        </MainStatusBarPortal>
      ) : null}

      {editable && isActive ? <SlashCommandPortal editor={editor} /> : null}

      {mathDialogOpen ? (
        <MathEditorDialog
          open={mathDialogOpen}
          onOpenChange={setMathDialogOpen}
          onInsert={handleMathInsert}
          type={mathType}
          title={mathType === 'inline' ? '插入行内公式' : '插入块级公式'}
        />
      ) : null}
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
