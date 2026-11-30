import mitt from 'mitt'
import type { Editor } from '@tiptap/core'
import type { CanvasDocument } from '@/types/canvas'
import type { WikiRelatedFilesRequest } from '@/components/wiki/wiki-related-files'

// 定义事件类型
interface Events {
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
  /** Fork（almanac ALMNC-84.4）：最近刪除項目變動（移入、還原、永久刪除、過期清理）。 */
  'trash-changed': undefined;
  /** Fork（almanac ALMNC-85.2）：V3 同步把遠端資料寫進本機（畫面上的 store 要重新載入，設計 6 風險 6）。 */
  'almanac-sync-applied': { tables: string[] };
  /** Fork（almanac ALMNC-85.2）：V3 同步狀態（開關、主力裝置、首次同步）變動。 */
  'almanac-sync-state-changed': undefined;
  /** Fork（almanac ALMNC-84.8）：待 Scott 確認的遠端同步刪除項目變動。 */
  'pending-sync-deletions-changed': undefined;
  // Fork（almanac ALMNC-85.3）：V3 同步的確認卡（Scott 的偏好、soul、rules 同段衝突）有變動。
  'almanac-sync-conflicts-changed': undefined;
  /** Fork（almanac ALMNC-69.3）：收起所有蓋在編輯器上的全頁畫面（從新增資料源對話框開新文件時）。 */
  'show-editor': undefined;
  /** Fork（almanac ALMNC-101）：V3 書背窗格的快捷動作（指令面板、快捷鍵）。 */
  'book-spine-command': import('@/stores/book-spine').BookSpineCommand;
  /** Fork（almanac ALMNC-101）：在新書背窗格開啟筆記。 */
  'book-spine-open-path': { path: string };
  'searchAndScroll': string;
  'ai-completion-loading': boolean;
  'auto-completion-enabled-changed': boolean;
  'editor-input': unknown;
  'editor:ready': unknown;
  'editor-mode-changed': string;
  'external-content-update': string;
  'editor-content-from-remote': { content: string };
  'editor-external-change-preserved': { path: string; fileName: string };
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
  'article-saved': {
    path: string
    content: string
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
  'editor-ai-streaming': { isStreaming: boolean; targetFilePath?: string; terminate?: () => void };
  'toolbar-shortcut-recording': unknown;
  'toolbar-shortcut-recording-file': unknown;
  'mobile-dock-swipe': 'previous' | 'next';
  'toolbar-shortcut-scan': unknown;
  'desktop-screenshot-trigger': unknown;
  'toolbar-shortcut-text': unknown;
  /** Fork（#46）：快速記錄存好了；Inbox 頁跳出「已存進 Inbox · 查看」。 */
  'inbox-record-saved': unknown;
  'toolbar-shortcut-link': unknown;
  'unified-record-open': {
    type?: 'auto' | 'text' | 'recording' | 'scan' | 'image' | 'link' | 'file' | 'todo' | 'prompt-draft'
    prefillText?: string
    /** Fork（almanac ALMNC-54.8）：source＝從側欄「新增資料源」打開，存進 V3 資料源表。 */
    target?: 'source'
  } | undefined;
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
  'sync-push-completed': { path: string; success: boolean; sha?: string };
  'sync-pulled': { path: string };
  'sync-directory-completed': { path: string; workspacePath: string; provider: string; success: boolean; error?: string };
  'sync-engine-completed': { provider: 'selfHosted'; errors: string[] };
  'sync-sha-mismatch': {
    path: string
    workspacePath: string
    localSha?: string
    remoteSha?: string
    remoteSnapshot?: { version: string | null; metadataKey: string }
    force?: boolean
  };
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
  'editor-insert': { isCancelled?: () => boolean; filePath: string; content: string; position?: number; replaceSelection?: boolean; expectedVersion?: number; expectedSelection?: string; expectedSelectionToken?: string; resolve: (result: { success: boolean; insertedLength: number; newCursorPosition?: number; versionMismatch?: boolean; error?: string }) => void };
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
  'record-editor-save-requested': { markId: number };
  // Fork（almanac）：V3 筆記工具列的「版本歷史」按鈕，打開使用中編輯器狀態列上同一個版本歷史面板。
  'editor-open-version-history': void;
  'editor-can-undo-redo': { resolve: (can: { undo: boolean; redo: boolean }) => void };
  'editor-prepare-deactivate': { resolve: (canDeactivate: boolean) => void };
  'editor-undo-redo-changed': { undo: boolean; redo: boolean };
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
