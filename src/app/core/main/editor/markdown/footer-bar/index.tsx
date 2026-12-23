'use client'

import { PluginEditorToolbar } from '@/components/plugins/plugin-editor-toolbar'
import type { Editor } from '@tiptap/react'
import { EditorMenuSlot, EditorMenuContext } from '@/contexts/editor-menu'
import { useContext, useState } from 'react'
import { CircleAlert, Share, Code2, Copy, Eye, Loader2, RotateCw, Save, Search } from 'lucide-react'
import { CopyButton } from './copy-button'
import { ExportButton } from './export-button'
import { SyncTools } from '../sync/sync-tools'
import { OutlineToggle } from './outline-toggle'
import { SyncButton } from '../sync/sync-button'
import { PullButton } from '../sync/pull-button'
import { HistorySheet } from '../sync/history-sheet'
import { isMobileDevice } from '@/lib/check'
import { Button } from '@/components/ui/button'
import useSettingStore from '@/stores/setting'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { PluginStatusBarItems } from '@/components/plugins/plugin-status-bar-items'
import { usePluginStore } from '@/stores/plugins'
import { Backlinks } from './backlinks'
import { WordCount } from './word-count'
import { StatusBarItem } from '@/app/core/main/status-bar-order'
import emitter from '@/lib/emitter'
import { shareDocument } from '@/stores/mobile-transfer'
import { useSyncActivity } from '@/stores/sync-activity'
import useArticleStore from '@/stores/article'
import { toast } from '@/hooks/use-toast'

function SaveStatus({ path, editor, getMarkdown, mobile = false }: {
  path: string
  editor: Editor
  getMarkdown?: () => string
  mobile?: boolean
}) {
  const a = useTranslations('syncOverview.activity')
  const status = useSyncActivity(state => state.saves.get(path))
  const phase = useSyncActivity(state => mobile ? state.files.get(path)?.phase : undefined)
  const method = useSettingStore(state => state.primaryBackupMethod)
  const [retrying, setRetrying] = useState(false)
  async function retry() {
    setRetrying(true)
    try {
      await useArticleStore.getState().flushPendingArticleSave(path)
    } catch {
      toast({ title: a('saveFailed'), variant: 'destructive' })
    } finally {
      setRetrying(false)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(getMarkdown?.() ?? editor.getMarkdown())
      toast({ title: a('clipboardDone') })
    } catch {
      toast({ title: a('clipboardFailed'), variant: 'destructive' })
    }
  }
  if (status === 'failed') return <span role="alert" className={cn('flex items-center gap-2 whitespace-nowrap text-destructive', !mobile && 'px-1.5')}>
    <span className="flex items-center gap-1"><CircleAlert className="size-3" />{a('saveFailed')}</span>
    <Button size="xs" variant="outline" disabled={retrying} onClick={retry}><RotateCw />{a('retrySave')}</Button>
    <Button size="xs" variant="outline" onClick={copy}><Copy />{a('copyText')}</Button>
  </span>
  const local = status && status !== 'idle' ? a(status) : ''
  const transfer = phase && status !== 'saving' && method !== 'local' && method !== 'selfHosted'
    ? a(phase === 'synced' && method === 'cloudFolder' ? 'folderDone' : phase) : ''
  if (!local && !transfer) return null
  return <span role="status" className={cn('flex items-center gap-1 whitespace-nowrap', !mobile && 'px-1.5', phase === 'failed' && 'text-destructive')}>
    {!mobile && (status === 'saving' ? <Loader2 className="size-3 animate-spin" /> : <Save className="size-3" />)}
    {[local, transfer].filter(Boolean).join(' · ')}
  </span>
}

function DesktopSaveStatus(props: { editor: Editor; path: string; getMarkdown?: () => string }) {
  const hasSaveStatus = useSyncActivity(state => {
    const status = state.saves.get(props.path)
    return Boolean(status && status !== 'idle')
  })
  if (!hasSaveStatus) return null

  return (
    <StatusBarItem id="editor:writing" rank={59}>
      <SaveStatus {...props} />
    </StatusBarItem>
  )
}

interface FooterBarProps {
  editor: Editor
  readOnly?: boolean
  outlineOpen?: boolean
  onToggleOutline?: () => void
  viewMode?: 'visual' | 'source'
  onToggleViewMode?: () => void
  documentPath?: string
  sourceMarkdown?: string
  sourceRange?: { from: number; to: number } | null
  getMarkdown?: () => string
  prepareExternalAction?: () => boolean
  onMarkdownChange?: (markdown: string) => void
  applyDiskSnapshot: (content: string) => boolean
  embedded?: boolean
  recordExportName?: string
}

export function FooterBar({
  editor,
  readOnly = false,
  outlineOpen,
  onToggleOutline,
  viewMode = 'visual',
  onToggleViewMode,
  documentPath,
  sourceMarkdown,
  sourceRange,
  getMarkdown,
  prepareExternalAction,
  onMarkdownChange,
  applyDiskSnapshot,
  embedded = false,
  recordExportName,
}: FooterBarProps) {
  const menu = useContext(EditorMenuContext)
  const isMobile = isMobileDevice()
  const isRecord = recordExportName !== undefined
  const primaryBackupMethod = useSettingStore((state) => state.primaryBackupMethod)
  const showEditorStats = useSettingStore((state) => state.showEditorStats)
  const pluginStatisticsVisible = usePluginStore((state) => Object.entries(state.statusBar).some(
    ([key, item]) => key.startsWith('top.notegen.editor-statistics:') && item.visible && Boolean(item.text || item.compactText),
  ))
  const tSourceMode = useTranslations('settings.editor.sourceMode')
  const tTransfer = useTranslations('mobileTransfer')
  const tReading = useTranslations('editor.readingMode')
  const wordCount = showEditorStats
    ? <WordCount editor={editor} sourceMarkdown={sourceMarkdown} sourceRange={sourceRange} compact
        selectionOnly={!isRecord && pluginStatisticsVisible} />
    : null
  const statistics = wordCount && (embedded
    ? <StatusBarItem id="editor:word-count" rank={60} className="px-1.5 empty:px-0">{wordCount}</StatusBarItem>
    : wordCount)

  const buttonMode = !menu ? viewMode : viewMode === 'source' ? 'visual' : 'source'
  const viewLabel = tSourceMode(buttonMode)
  const viewModeButton = onToggleViewMode ? (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className={isMobile ? undefined : 'px-1.5'}
      title={viewLabel}
      aria-label={viewLabel}
      data-editor-switch-mode={menu ? '' : undefined}
      onClick={onToggleViewMode}
    >
      {buttonMode === 'source' ? <Code2 /> : <Eye />}
      <span>{viewLabel}</span>
    </Button>
  ) : null
  const outlineButton = onToggleOutline
    ? <OutlineToggle editor={editor} outlineOpen={outlineOpen} onToggleOutline={onToggleOutline} />
    : null
  const backlinks = !isRecord && documentPath ? <Backlinks path={documentPath} showLabel={!!menu} /> : null
  const prepareWriteAction = () => !readOnly && (prepareExternalAction?.() ?? true)
  const copyButton = <CopyButton editor={editor} markdown={sourceMarkdown} getMarkdown={getMarkdown} kind={isRecord ? 'record' : undefined} />
  const exportButton = <ExportButton editor={editor} markdown={sourceMarkdown} getMarkdown={getMarkdown} recordExportName={recordExportName} />
  if (menu) {
    return (
      <>
        <EditorMenuSlot name="document">
          <div className="mobile-document-stats">
            {showEditorStats && <WordCount editor={editor} sourceMarkdown={sourceMarkdown} sourceRange={sourceRange} />}
            {!readOnly && documentPath && <SaveStatus path={documentPath} editor={editor} getMarkdown={getMarkdown} mobile />}
          </div>
          {viewModeButton}
          {backlinks}
          {readOnly && copyButton}
        </EditorMenuSlot>
        {!readOnly && primaryBackupMethod !== 'selfHosted' && primaryBackupMethod !== 'local' && (
          <>
            <EditorMenuSlot name="history">
              <HistorySheet editor={editor} getMarkdown={getMarkdown} prepareExternalAction={prepareWriteAction} onMarkdownChange={onMarkdownChange} />
            </EditorMenuSlot>
            <SyncButton getMarkdown={getMarkdown} prepareExternalAction={prepareWriteAction} />
            <PullButton editor={editor} markdown={sourceMarkdown} getMarkdown={getMarkdown}
              prepareExternalAction={prepareWriteAction} applyDiskSnapshot={applyDiskSnapshot} />
          </>
        )}
      </>
    )
  }
  if (isMobile) {
    return (
      <div className="mobile-editor-footer flex h-7 select-none items-center justify-between gap-3 border-t border-border bg-background px-3 text-xs text-muted-foreground">
        {!readOnly || isRecord ? (
          <div className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {showEditorStats ? <WordCount editor={editor} sourceMarkdown={sourceMarkdown} sourceRange={sourceRange} compact /> : null}
          </div>
        ) : null}
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          {viewModeButton}
          {!isRecord && !readOnly && documentPath && <SaveStatus path={documentPath} editor={editor} getMarkdown={getMarkdown} mobile />}
          {backlinks}
          {readOnly || isRecord ? (
            <>
              {!isRecord ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={tReading('search')}
                  title={tReading('search')}
                  onClick={() => emitter.emit('editor-search-trigger')}
                >
                  <Search />
                </Button>
              ) : null}
              {copyButton}
              {isRecord && (
                <Button type="button" variant="ghost" size="icon-xs" aria-label={tTransfer('shareTitle')}
                  onClick={() => shareDocument({
                    kind: 'record', baseName: recordExportName ?? 'NoteGen',
                    markdown: getMarkdown?.() ?? sourceMarkdown ?? editor.getMarkdown(),
                  })}>
                  <Share />
                </Button>
              )}
              {outlineButton}
            </>
          ) : null}
          {!isRecord && !readOnly && primaryBackupMethod !== 'selfHosted' && primaryBackupMethod !== 'local' ? (
            <>
              <HistorySheet editor={editor} getMarkdown={getMarkdown} prepareExternalAction={prepareWriteAction} onMarkdownChange={onMarkdownChange} />
              <SyncButton getMarkdown={getMarkdown} prepareExternalAction={prepareWriteAction} />
              <PullButton
                editor={editor}
                markdown={sourceMarkdown}
                getMarkdown={getMarkdown}
                prepareExternalAction={prepareWriteAction}
                applyDiskSnapshot={applyDiskSnapshot}
              />
            </>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className={cn(
      'flex h-6 min-w-0 select-none items-center bg-background text-xs text-muted-foreground',
      embedded ? 'contents' : 'scrollbar-hide w-full justify-between gap-2 overflow-x-auto overflow-y-hidden whitespace-nowrap border-t border-border px-3',
    )}>
      <div className={embedded ? 'contents' : 'flex items-center gap-2'}>
        {!isRecord && !embedded ? <PluginStatusBarItems alignment="left" /> : null}
        {!isRecord && !readOnly && !embedded && viewMode === 'visual' ? <PluginEditorToolbar editor={editor} location="editor/toolbar" /> : null}
        {embedded && viewModeButton ? <StatusBarItem id="editor:view-mode" rank={20}>{viewModeButton}</StatusBarItem> : viewModeButton}
        {embedded && outlineButton ? <StatusBarItem id="editor:outline" rank={21}>{outlineButton}</StatusBarItem> : outlineButton}
        {embedded && backlinks ? <StatusBarItem id="editor:backlinks" rank={22}>{backlinks}</StatusBarItem> : backlinks}
        {embedded ? <StatusBarItem id="editor:copy" rank={23}>{copyButton}</StatusBarItem> : copyButton}
        {embedded ? <StatusBarItem id="editor:export" rank={24}>{exportButton}</StatusBarItem> : exportButton}
      </div>

      <div className={embedded ? 'contents' : 'flex shrink-0 items-center gap-2'}>
        {embedded && documentPath && !readOnly && !isRecord && (
          <DesktopSaveStatus key={documentPath} path={documentPath} editor={editor} getMarkdown={getMarkdown} />
        )}
        {statistics}
        {!isRecord && !embedded ? <PluginStatusBarItems alignment="right" /> : null}
        {!isRecord && !readOnly && <SyncTools
          embedded={embedded}
          editor={editor}
          markdown={sourceMarkdown}
          getMarkdown={getMarkdown}
          prepareExternalAction={prepareWriteAction}
          onMarkdownChange={onMarkdownChange}
          applyDiskSnapshot={applyDiskSnapshot}
        />}
      </div>
    </div>
  )
}

export default FooterBar
