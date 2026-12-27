import mitt from 'mitt'
import type { SavedCanvasImage } from '@/lib/canvas/image'
import type { Editor } from '@tiptap/core'
import type { MarkdownFile } from '@/lib/files'
import type { Mark } from '@/db/marks'
import type { CanvasProject, CanvasDocument } from '@/types/canvas'
import type { WikiRelatedFilesRequest } from '@/components/wiki/wiki-related-files'
import type { MarkdownExportFormat } from '@/app/core/main/editor/markdown/markdown-export'

export interface CanvasImageInsertion {
  canvasId: string
  images: SavedCanvasImage[]
  nodeIds?: string[]
}

// 定义事件类型
export interface OrganizeAnchor {
  path: string
  version: number
  position: number
  markdown: string
  source: boolean
  instance: object
}

interface Events {
  'editor-insert-generated-images': {
    path: string
    images: { src: string; relativeSrc: string; alt: string }[]
    position: 'start' | 'cursor' | 'end'
    inserted: boolean
  };
  'editor-organize-anchor': (anchor: OrganizeAnchor) => void;
  'wiki-show-related-files': WikiRelatedFilesRequest;
  'workspace-file-changed': {
    kind: 'created' | 'changed' | 'deleted' | 'moved' | 'rescan'
    path: string
    workspaceRoot: string
    previousPath?: string
  };
  'self-hosted-workspaces-discovered': { profileId: string };
  'self-hosted-conflicts-changed': undefined;
  'self-hosted-conflict-resolved': { workspaceRoot: string; path: string };
  'self-hosted-note-collaboration-reset': { workspaceRoot: string; path: string };
  'editor-reading-mode': {
    workspacePath: string
    path: string
    readOnly: boolean
    phase: 'prepare' | 'apply'
    resolve: (ready: boolean) => void
  };
  'plugin-records-changed': undefined;
  'searchAndScroll': string;
  'ai-completion-loading': boolean;
  'auto-completion-enabled-changed': boolean;
  'editor-input': unknown;
  'editor:ready': unknown;
  'editor-mode-changed': string;
  'external-content-update': string;
  'editor-content-from-remote': { content: string };
  'editor-reload-from-disk': { path: string };
  'editor-disk-change': { path: string; workspaceRoot: string; movedTo?: string };
  'editor-close-missing-file': { path: string };
  'editor-external-change-preserved': { path: string; fileName: string };
  'editor-save-progress': { path: string; status: 'saving' | 'saved' | 'idle' };
  'editor-save-failed': { path: string };
  'editor-file-content-updated': { path: string; content: string };
  'editor-file-path-changed': { oldPath: string; newPath: string; content?: string };
  'editor-file-close': { path: string };
  'editor-navigation-path-moved': {
    oldPath: string
    newPath: string
    markHandled?: () => void
  };
  'editor-navigation-path-deleted': {
    path: string
    isFolder: boolean
    workspaceRoot?: string
    deletedTabIds?: string[]
    resolveFallbackTabId?: (tabId: string) => void
    markHandled?: () => void
  };
  'article-opened': { path: string };
  'article-saved': {
    path: string
    content: string
    wikiUploadTracked?: boolean
    pluginChangeType?: 'created' | 'changed'
    pluginNoteChangeAlreadyEmitted?: boolean
  };
  'toolbar-text-number': number;
  'toolbar-reset-selected-text': unknown;
  'quickRecordText': unknown;
  'quickRecordTextHandler': { prefillText?: string } | undefined;
  'openWindow': unknown;
  'immediate-pull-needed': { type: string; path: string; hash: string; filePath: string } | { type: string; filePath: string } | { filePath: string; isRemoteFile: boolean };
  'getSettingModelList': unknown;
  'insert-quote': {
    quote: string;
    fullContent: string;
    fileName: string;
    startLine: number;
    endLine: number;
    from: number;
    to: number;
    articlePath: string;
  };
  'toolbar-shortcut-image': unknown;
  'toolbar-shortcut-file': unknown;
  'toolbar-shortcut-todo': unknown;
  'toolbar-shortcut-recording': unknown;
  'toolbar-stop-recording': void;
  'toolbar-shortcut-audio': void;
  'toolbar-shortcut-camera': void;
  'record-transcribed': number;
  'mobile-tab-reselect': import('./mobile-routes').MobileTab;
  'toolbar-shortcut-scan': unknown;
  'desktop-screenshot-trigger': unknown;
  'toolbar-shortcut-text': unknown;
  'toolbar-shortcut-link': unknown;
  'latest-commit-info': {
    sha: string;
    message: string;
    author: string;
    date: Date;
    additions?: number;
    deletions?: number;
  };
  'sync-success': unknown;
  'sync-content-updated': { path: string; content: string; workspaceRoot?: string };
  'sync-push-started': { path: string };
  'sync-push-completed': { path: string; success: boolean; sha?: string; superseded?: boolean; error?: string; conflict?: boolean };
  'sync-pulled': { path: string };
  'sync-remote-data-changed': void;
  'sync-directory-completed': { path: string; workspacePath: string; provider: string; success: boolean; error?: string };
  'sync-engine-completed': { provider: 'selfHosted'; errors: string[] };
  'self-hosted-library-activity': { localRoot: string };
  'revertChat': unknown;
  'fileSelected': {
    name: string;
    path: string;
    relativePath: string;
  };
  'folderSelected': {
    name: string;
    path: string;
    relativePath: string;
    fileCount: number;
    indexedCount: number;
  };
  'toolbar-mark': unknown;
  'toolbar-continue': unknown;
  'toolbar-question': unknown;
  'toolbar-translation': unknown;
  'toolbar-organize': unknown;
  'screenshot-shortcut-register': unknown;
  'text-shortcut-register': unknown;
  'window-pin-register': unknown;
  'window-pin-changed': boolean;
  'link-shortcut-register': unknown;
  'refresh-marks': unknown;
  'open-new-record-tag': void;
  'record-assets-downloaded': { paths: string[] };
  'quick-prompt-insert': string;
  'quick-prompt-send': string;
  'reveal-chat-panel': undefined;
  'organize-editor-visible': boolean;
  'reveal-editor-panel': undefined;
  'search-add-context': {
    source: { kind: 'file'; file: MarkdownFile } | { kind: 'record'; mark: Mark }
      | { kind: 'canvas'; project: CanvasProject } | { kind: 'conversation'; key: string; title: string; excerpt: string }
    accept: () => void
  };
  'mobile-chat-follow': void;
  'chat-history-focus': { conversationId: number; chatId: number };
  'conversation-compaction-status': {
    conversationId: number;
    status: 'running' | 'completed' | 'failed';
    messageCount: number;
    revision?: number;
    coveredThroughChatId?: number;
    sourceTokenCount?: number;
    summaryTokenCount?: number;
    summary?: string;
  };
  'memory-auto-created': {
    conversationId: number;
    created: Array<{
      id: string;
      content: string;
      status: 'active' | 'pending';
    }>;
  };
  'start-ai-streaming': {
    originalText: string;
    originalPreserved?: boolean;
    type: string;
    position: { top: number; left: number; right: number; bottom: number };
    controller?: AbortController;
  };
  'update-ai-streaming-content': {
    suggestedText: string;
    position: { top: number; left: number; right: number; bottom: number };
  };
  'update-ai-thinking-content': {
    thinkingText: string;
    position: { top: number; left: number; right: number; bottom: number };
  };
  'ai-streaming-complete': {
    before?: Editor['state']['doc'];
    originalText: string;
    suggestedText: string;
    type: string;
    position: { top: number; left: number; right: number; bottom: number };
    generatedRange?: { from: number; to: number };
  } | undefined;
  'show-ai-suggestion': {
    editor: Editor;
    originalText: string;
    suggestedText: string;
    type: string;
    position: { top: number; left: number; right: number; bottom: number };
    generatedRange?: { from: number; to: number };
  };
  'abort-ai-streaming': void;
  'accept-ai-suggestion': void;
  'reject-ai-suggestion': void;
  // Agent 编辑器工具事件 - 内联定义避免重复
  'editor-get-selection': { resolve: (data: { text: string; from: number; to: number; html?: string; startLine?: number; endLine?: number }) => void };
  'editor-get-content': { resolve: (data: { markdown: string; text: string; wordCount: number; charCount: number; totalLines?: number; numberedLines?: string; version: number; selection?: { text: string; from: number; to: number; startLine: number; endLine: number } }) => void };
  'editor-insert': {
    revealChange?: boolean
    requireEditable?: boolean
    isCancelled?: () => boolean
    filePath: string
    content: string
    position?: number
    replaceSelection?: boolean
    expectedVersion?: number
    expectedSelection?: string
    expectedSelectionToken?: string
    // Keep the undo snapshot local. Generic insert results also go to Agent tools.
    onApplied?: (markdown: string) => void
    resolve: (result: { success: boolean; insertedLength: number; newCursorPosition?: number; versionMismatch?: boolean; error?: string }) => void
  };
  'editor-undo': void;
  'editor-redo': void;
  'editor-agent-restore': {
    filePath: string
    expectedContent: string
    content: string
    resolve: (result: { ok: boolean; reason?: 'changed' | 'unavailable' | 'failed' | 'busy' }) => void
  };
  'editor-agent-file-lock': { filePath: string; locked: boolean };
  'editor-agent-diff-stale': { filePath: string; version?: number };
  'editor-agent-diff-preview': {
    parseInlineMarkdown?: boolean
    onSkipped?: () => void
    version?: number
    baseContent?: string
    originalContent: string;
    modifiedContent: string;
    filePath?: string;
    from?: number;
    to?: number;
  };
  'editor-agent-diff-clear': void;
  'mobile-editor-toggle-outline': void;
  'editor-search-trigger': void | { filePath: string };
  'editor-export-requested': MarkdownExportFormat;
  'record-editor-save-requested': { markId: number };
  'record-prepare-organize': { ids: ReadonlySet<number>; saves: Promise<boolean>[] };
  'editor-can-undo-redo': { resolve: (can: { undo: boolean; redo: boolean }) => void };
  'editor-prepare-deactivate': { resolve: (canDeactivate: boolean) => void };
  'editor-undo-redo-changed': { undo: boolean; redo: boolean };
  'canvas-insert-image': CanvasImageInsertion;
  'canvas-document-replace': { canvasId: string; document: CanvasDocument };
  'canvas-history-checkpoint': void;
  'canvas-undo': { canvasId: string };
  'canvas-redo': { canvasId: string };
  'canvas-can-undo-redo': { canvasId: string; resolve: (can: { undo: boolean; redo: boolean }) => void };
  'canvas-undo-redo-changed': { canvasId: string; undo: boolean; redo: boolean };
  'canvas-agent-preview': { operations: unknown[] };
  'canvas-agent-preview-clear': void;
  'canvas-auto-layout': { recordHistory?: boolean };
  'editor-replace': {
    isCancelled?: () => boolean
    filePath: string;
    content?: string;
    range?: { from: number; to: number };
    searchContent?: string;
    occurrence?: number;
    startLine?: number;
    endLine?: number;
    expectedVersion?: number;
    resolve: (result: { success: boolean; insertedLength: number; message?: string; error?: string; newCursorPosition?: number; versionMismatch?: boolean }) => void;
  };
  [key: string]: unknown;
  [key: symbol]: unknown;
}

const emitter = mitt<Events>()

export type { Events }
export default emitter;
