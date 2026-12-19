'use client'

import { PluginEditorToolbar } from '@/components/plugins/plugin-editor-toolbar'
import { Editor } from '@tiptap/react'
import { useEffect, useState } from 'react'
import { useSidebarStore } from '@/stores/sidebar'
import { currentSection } from '../heading-folding'
import { Code2, Eye, Maximize2, Minimize2, Search } from 'lucide-react'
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
import { useSyncActivity } from '@/stores/sync-activity'
import useArticleStore from '@/stores/article'
import { toast } from '@/hooks/use-toast'

function SaveStatus({ path, editor, getMarkdown }: { path: string; editor: Editor; getMarkdown?: () => string }) {
  const a = useTranslations('syncOverview.activity')
  const status = useSyncActivity(state => state.saves.get(path))
  const phase = useSyncActivity(state => state.files.get(path)?.phase)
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
  if (status === 'failed') return <span role="alert" className="flex items-center gap-1 whitespace-nowrap text-destructive">
    {a('saveFailed')}
    <Button size="xs" variant="outline" disabled={retrying} onClick={retry}>{a('retrySave')}</Button>
    <Button size="xs" variant="outline" onClick={copy}>{a('copyText')}</Button>
  </span>
  const local = status && status !== 'idle' ? a(status) : ''
  const transfer = phase && status !== 'saving' && method !== 'local' && method !== 'selfHosted'
    ? a(phase === 'synced' && method === 'cloudFolder' ? 'folderDone' : phase) : ''
  if (!local && !transfer) return null
  return <span role="status" className={cn('whitespace-nowrap', phase === 'failed' && 'text-destructive')}>
    {[local, transfer].filter(Boolean).join(' · ')}
  </span>
}

function WritingStatus({ editor, visual }: { editor: Editor; visual: boolean }) {
  const t = useTranslations('editor.controls')
  const [immersive, setImmersive] = useState(false)
  const [section, setSection] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  useEffect(() => {
    if (!visual || editor.isDestroyed) return
    const root = editor.view.dom.closest('.editor-scroll-container')
    if (!root) return
    let frame = 0
    const measure = () => {
      frame = 0
      const range = root.scrollHeight - root.clientHeight
      setProgress(range > 1 ? Math.min(100, Math.max(0, Math.round(root.scrollTop / range * 100))) : null)
      if (!editor.isDestroyed) setSection(currentSection(editor))
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    const observer = new ResizeObserver(schedule)
    observer.observe(root)
    observer.observe(editor.view.dom)
    root.addEventListener('scroll', schedule, { passive: true })
    editor.on('selectionUpdate', schedule)
    editor.on('update', schedule)
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      root.removeEventListener('scroll', schedule)
      editor.off('selectionUpdate', schedule)
      editor.off('update', schedule)
    }
  }, [editor, visual])

  useEffect(() => {
    if (!immersive || editor.isDestroyed) return
    const { leftSidebarVisible, rightSidebarVisible } = useSidebarStore.getState()
    // Keep the user's saved layout unchanged during an immersive session.
    useSidebarStore.setState({ leftSidebarVisible: false, rightSidebarVisible: false })
    const unsubscribe = useSidebarStore.subscribe(state => {
      if (state.leftSidebarVisible || state.rightSidebarVisible || !state.centerPanelVisible) setImmersive(false)
    })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || editor.isDestroyed
        || editor.view.composing || event.keyCode === 229) return
      if (document.querySelector('[role="dialog"], [role="menu"], .notegen-photo-preview')) return
      if (editor.view.dom.querySelector('[data-editing-math], .code-expanded')) return
      setImmersive(false)
    }
    window.addEventListener('keydown', escape)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', escape)
      const current = useSidebarStore.getState()
      if (current.centerPanelVisible && !current.leftSidebarVisible && !current.rightSidebarVisible) {
        useSidebarStore.setState({ leftSidebarVisible, rightSidebarVisible })
      }
    }
  }, [editor, immersive])

  const label = t(immersive ? 'leaveWriting' : 'enterWriting')
  return (
    <div className="flex items-center gap-1.5">
      <Button type="button" variant="ghost" size="icon-xs" title={label} aria-label={label}
        aria-pressed={immersive} onMouseDown={event => event.preventDefault()}
        onClick={() => setImmersive(value => !value)}>
        {immersive ? <Minimize2 /> : <Maximize2 />}
      </Button>
      {visual && section && <span className="hidden max-w-32 truncate xl:inline" title={section}>{section}</span>}
      {visual && progress !== null && <span className="tabular-nums" title={t('readingProgress')}>{progress}%</span>}
    </div>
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
  embedded = false,
  recordExportName,
}: FooterBarProps) {
  const isMobile = isMobileDevice()
  const isRecord = recordExportName !== undefined
  const primaryBackupMethod = useSettingStore((state) => state.primaryBackupMethod)
  const showEditorStats = useSettingStore((state) => state.showEditorStats)
  const pluginStatisticsVisible = usePluginStore((state) => Object.entries(state.statusBar).some(
    ([key, item]) => key.startsWith('top.notegen.editor-statistics:') && item.visible && Boolean(item.text || item.compactText),
  ))
  const tSourceMode = useTranslations('settings.editor.sourceMode')
  const tReading = useTranslations('editor.readingMode')
  const wordCount = showEditorStats
    ? <WordCount editor={editor} sourceMarkdown={sourceMarkdown} sourceRange={sourceRange} compact
        selectionOnly={!isRecord && pluginStatisticsVisible} />
    : null
  const statistics = wordCount && (embedded
    ? <StatusBarItem id="editor:word-count" rank={60}>{wordCount}</StatusBarItem>
    : wordCount)

  const backlinks = !isRecord && documentPath ? <Backlinks path={documentPath} /> : null
  const prepareWriteAction = () => !readOnly && (prepareExternalAction?.() ?? true)
  const copyButton = <CopyButton editor={editor} markdown={sourceMarkdown} getMarkdown={getMarkdown} kind={isRecord ? 'record' : undefined} />
  const exportButton = <ExportButton editor={editor} markdown={sourceMarkdown} getMarkdown={getMarkdown} recordExportName={recordExportName} />
  if (isMobile) {
    return (
      <div className="mobile-editor-footer flex h-7 select-none items-center justify-between gap-3 border-t border-border bg-background px-3 text-xs text-muted-foreground">
        {!readOnly || isRecord ? (
          <div className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {showEditorStats ? <WordCount editor={editor} sourceMarkdown={sourceMarkdown} sourceRange={sourceRange} compact /> : null}
          </div>
        ) : null}
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          {onToggleViewMode ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              title={tSourceMode(viewMode)}
              aria-label={tSourceMode(viewMode)}
              onClick={onToggleViewMode}
            >
              {viewMode === 'source' ? <Code2 /> : <Eye />}
              <span>{tSourceMode(viewMode)}</span>
            </Button>
          ) : null}
          {!isRecord && !readOnly && documentPath && <SaveStatus path={documentPath} editor={editor} getMarkdown={getMarkdown} />}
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
              {isRecord ? exportButton : null}
              {onToggleOutline ? (
                <OutlineToggle editor={editor} outlineOpen={outlineOpen} onToggleOutline={onToggleOutline} />
              ) : null}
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
                onMarkdownChange={onMarkdownChange}
              />
            </>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className={cn(
      'flex h-6 min-w-0 select-none items-center overflow-hidden bg-background text-xs text-muted-foreground',
      embedded ? 'contents' : 'w-full justify-between border-t border-border px-3',
    )}>
      {/* Left side: Plugin contributions, Copy, Export, Outline */}
      <div className={embedded ? 'contents' : 'flex items-center gap-1'}>
        {!isRecord && !embedded ? <PluginStatusBarItems alignment="left" /> : null}
        {!isRecord && !readOnly && !embedded && viewMode === 'visual' ? <PluginEditorToolbar editor={editor} location="editor/toolbar" /> : null}
        {onToggleViewMode ? (embedded ? <StatusBarItem id="editor:view-mode" rank={20}>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={tSourceMode(viewMode)}
            aria-label={tSourceMode(viewMode)}
            onClick={onToggleViewMode}
          >
            {viewMode === 'source' ? <Code2 /> : <Eye />}
            <span className="sr-only xl:not-sr-only">{tSourceMode(viewMode)}</span>
          </Button>
        </StatusBarItem> : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={tSourceMode(viewMode)}
            aria-label={tSourceMode(viewMode)}
            onClick={onToggleViewMode}
          >
            {viewMode === 'source' ? <Code2 /> : <Eye />}
            <span>{tSourceMode(viewMode)}</span>
          </Button>
        )) : null}
        {embedded && backlinks ? <StatusBarItem id="editor:backlinks" rank={24}>{backlinks}</StatusBarItem> : backlinks}
        {embedded ? <StatusBarItem id="editor:copy" rank={21}>{copyButton}</StatusBarItem> : copyButton}
        {embedded ? <StatusBarItem id="editor:export" rank={22}>{exportButton}</StatusBarItem> : exportButton}
        {onToggleOutline ? (
          embedded ? <StatusBarItem id="editor:outline" rank={23}><OutlineToggle
            editor={editor}
            outlineOpen={outlineOpen}
            onToggleOutline={onToggleOutline}
          /></StatusBarItem> : <OutlineToggle editor={editor} outlineOpen={outlineOpen} onToggleOutline={onToggleOutline} />
        ) : null}
      </div>

      {/* Right side: Sync tools */}
      <div className={embedded ? 'contents' : 'flex min-w-0 items-center gap-1'}>
        {embedded && documentPath && !readOnly && !isRecord && (
          <StatusBarItem id="editor:writing" rank={59}>
            <WritingStatus key={documentPath} editor={editor} visual={viewMode === 'visual'} />
            <SaveStatus path={documentPath} editor={editor} getMarkdown={getMarkdown} />
          </StatusBarItem>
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
        />}
      </div>
    </div>
  )
}

export default FooterBar
