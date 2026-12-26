'use client'

import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { useSidebarStore } from '@/stores/sidebar'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import useArticleStore from '@/stores/article'

import { PluginFileIcon } from '@/components/plugins/plugin-file-icon'
import { WikiFolderIcon } from '@/components/wiki/wiki-folder-icon'
import { isWikiFolderPath } from '@/lib/wiki/path'
import { isWritingAssetsFolder } from '@/lib/writing-assets-path'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, FileLock, FilePlus2, FileText, Folder, Globe2, LockKeyholeOpen, Maximize2, MessageSquareText, MoreHorizontal, PackageOpen, Palette, PanelBottom, PanelLeft, PanelRight, PanelTop, Pin, PinOff, Plus, Redo2, RotateCw, Undo2, X } from 'lucide-react'
import { useDesktopPlatform } from '@/hooks/use-desktop-platform'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { checkIsTauri } from '@/lib/check'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { useDroppable } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { useLocale, useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import emitter from '@/lib/emitter'
import { TooltipButton } from '@/components/tooltip-button'
import { Button } from '@/components/ui/button'
import {
  ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem,
  ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger,
} from '@/components/ui/enhanced-context-menu'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import useSettingStore from '@/stores/setting'
import { useInitialSetupStore } from '@/stores/initial-setup'
import type { Mark } from '@/db/marks'
import { isRecordTabPath } from '../mark/mark-record-tab'
import { getMarkTypeListBadgeClasses } from '../mark/mark-type-meta'
import { getCanvasIdFromTabPath, isCanvasTabPath } from '../canvas/canvas-tab'
import type { EditorSplitDirection } from './editor-group-layout'
import { canOpenInEditorWindow } from '@/lib/editor-windows'
import { PluginFileMenuItems } from '@/components/plugins/plugin-file-menu-items'
import { PluginIcon } from '@/components/plugins/plugin-icon'
import { usePluginStore } from '@/stores/plugins'
import { isPluginEnabledInWorkspace } from '@/lib/plugins/internal-types'
import { isPluginDisplayVisible } from '@/lib/plugins/display-preferences'
import { usePluginLocalization } from '@/lib/plugins/localization'
import { resolvePluginTabLabels } from '@/app/core/setting/plugins/plugin-display'
import { openPluginView } from '@/lib/plugins/ui-registry'
import { parsePluginEditorTabPath } from '@/lib/plugins/editor-tab'
import { toast } from 'sonner'

export interface TabInfo {
  id: string
  path: string
  name: string
  isFolder: boolean
  kind?: 'file' | 'record' | 'canvas' | 'blank' | 'plugin' | 'browser'
  autoCreated?: boolean
  preview?: boolean
  pinned?: boolean
  markId?: number
  markType?: Mark['type']
  canvasId?: string
  url?: string
}

interface TabBarProps {
  groupId: string
  tabs: TabInfo[]
  activeTabId: string
  isActiveGroup: boolean
  isMaximized: boolean
  onTabSwitch: (tabId: string) => void
  onNewTab: () => void
  onNewNote: () => void
  onNewRecord: () => void
  onNewCanvas: () => void
  onNewBrowser: () => void
  onCloseTab: (tabId: string) => void
  onCloseOtherTabs: (tabId: string) => void
  onCloseAllTabs: () => void
  onCloseLeftTabs: (tabId: string) => void
  onCloseRightTabs: (tabId: string) => void
  onSplitTab: (tabId: string, direction: EditorSplitDirection) => void
  onMoveToNewWindow: (tabId: string) => void
  onPinTab: (tabId: string) => void
  onUnpinTab: (tabId: string) => void
  onRestartPluginTab: (tabId: string) => void
  onToggleMaximize: () => void
  canCloseGroup: boolean
  onCloseGroup: () => void
}

function SortableTabWithMenu({
  tab, groupId, isActive, isActiveGroup, tabs, modKey, onTabSwitch, onCloseTab,
  onCloseOtherTabs, onCloseAllTabs, onCloseLeftTabs, onCloseRightTabs,
  onSplitTab, onMoveToNewWindow, onPinTab, onUnpinTab, onRestartPluginTab,
}: {
  tab: TabInfo
  groupId: string
  isActive: boolean
  isActiveGroup: boolean
  tabs: TabInfo[]
  modKey: string
  onTabSwitch: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onCloseOtherTabs: (tabId: string) => void
  onCloseAllTabs: () => void
  onCloseLeftTabs: (tabId: string) => void
  onCloseRightTabs: (tabId: string) => void
  onSplitTab: (tabId: string, direction: EditorSplitDirection) => void
  onMoveToNewWindow: (tabId: string) => void
  onPinTab: (tabId: string) => void
  onUnpinTab: (tabId: string) => void
  onRestartPluginTab: (tabId: string) => void
  localizationRevision: number
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `editor-tab:${groupId}:${tab.id}`,
    data: { type: 'editor-tab', groupId, tabId: tab.id },
  })
  const t = useTranslations('tabContext')
  const readingWorkspacePath = useSettingStore(state => state.workspacePath)
  const assetsPath = useSettingStore(state => state.assetsPath)
  const generating = useArticleStore(state => state.aiGeneratingFilePath === tab.path)
  const reading = useEditorReadingStore(state => Boolean(state.readOnlyFiles[readingKey(readingWorkspacePath, tab.path)]))
  const readOnly = generating || reading
  const tReading = useTranslations('editor.readingMode')
  const tDiskReload = useTranslations('editor.diskReload')
  const recordTypeT = useTranslations('record.mark.type')
  const locale = useLocale()
  const currentIndex = tabs.findIndex(item => item.id === tab.id)
  const isRecordTab = tab.kind === 'record' || isRecordTabPath(tab.path)
  const isCanvasTab = tab.kind === 'canvas' || isCanvasTabPath(tab.path)
  const pluginTab = parsePluginEditorTabPath(tab.path)
  const plugin = usePluginStore(state => pluginTab ? state.installed.find(item => item.manifest.id === pluginTab.pluginId) : undefined)
  const workspaceId = usePluginStore(state => state.currentWorkspaceId)
  const workspaceStates = usePluginStore(state => state.workspaceStates)
  const pluginView = pluginTab && plugin?.manifest.contributes.views?.find(view => view.id === pluginTab.viewId)
  const pluginState = pluginTab && workspaceId ? workspaceStates[workspaceId]?.[pluginTab.pluginId] : undefined
  const pluginIcon = pluginView?.icon
  const pluginLabels = plugin && pluginView ? resolvePluginTabLabels(plugin, pluginView, locale, pluginState?.settings) : undefined
  const displayName = pluginLabels?.title ?? tab.name
  const canDetach = !generating && canOpenInEditorWindow(tab)
  const canClose = tabs.length > 1 || tab.kind !== 'blank' || !tab.autoCreated
  const recordTypeLabel = isRecordTab ? recordTypeT(tab.markType || 'text') : ''
  const tabTooltip = pluginLabels?.tooltip ?? displayName
  const baseTitle = isRecordTab ? `${recordTypeLabel}: ${tab.name}` : tab.kind === 'blank' || tab.kind === 'browser' || pluginTab ? tabTooltip : tab.path
  const hasClosableOtherTabs = tabs.some(item => item.id !== tab.id && !item.pinned)
  const hasClosableLeftTabs = tabs.slice(0, currentIndex).some(item => !item.pinned)
  const hasClosableRightTabs = tabs.slice(currentIndex + 1).some(item => !item.pinned)
  const hasClosableUnpinnedTabs = tabs.some(item => !item.pinned && (tabs.length > 1 || item.kind !== 'blank'))

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={setNodeRef}
          style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.45 : 1 }}
          data-tab-id={tab.id}
          className={cn(
            'group relative flex h-12 max-w-56 shrink-0 cursor-pointer items-center gap-1.5 px-3 text-sm transition-colors',
            isActive ? 'bg-muted/40 font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
          title={`${tab.preview ? `${t('previewTab')}: ` : ''}${baseTitle}${readOnly ? ` (${tReading('readOnly')})` : ''}`}
          onClick={() => onTabSwitch(tab.id)}
          onAuxClick={event => {
            if (event.button !== 1 || !canClose) return
            event.preventDefault()
            onCloseTab(tab.id)
          }}
          onDoubleClick={event => {
            if ((event.target as HTMLElement).closest('button,[role="menuitem"]')) return
            if (tab.kind !== 'blank' && !tab.pinned) onPinTab(tab.id)
          }}
          {...attributes}
          {...listeners}
        >
          {currentIndex > 0 && <span aria-hidden="true" className="pointer-events-none absolute inset-y-3 start-0 w-px bg-border" />}
          {tab.kind === 'blank' ? (
            <FilePlus2 className={cn('size-4 shrink-0', isActive && 'text-primary')} />
          ) : tab.kind === 'browser' ? (
            <Globe2 className={cn('size-4 shrink-0', isActive && 'text-primary')} />
          ) : pluginTab ? (
            <PluginIcon name={pluginIcon} className="size-4 shrink-0" />
          ) : isRecordTab ? (
            <span className={cn(getMarkTypeListBadgeClasses(tab.markType || 'text'), 'shrink-0 text-[10px]')}>{recordTypeLabel}</span>
          ) : isCanvasTab ? (
            <Palette className={cn('size-4 shrink-0', isActive && 'text-primary')} />
          ) : tab.isFolder ? (
            isWikiFolderPath(tab.path)
              ? <WikiFolderIcon className="size-4 shrink-0 text-primary" />
              : isWritingAssetsFolder(tab.path, assetsPath)
                ? <PackageOpen className="size-4 shrink-0 text-primary" />
                : <PluginFileIcon path={tab.path} kind="folder" fallback={<Folder className="size-4 shrink-0 text-amber-500" />} />
          ) : readOnly ? (
            <FileLock className={cn('size-4 shrink-0', isActive && 'text-primary')} aria-label={tReading('readOnly')} />
          ) : (
            <PluginFileIcon path={tab.path} fallback={<FileText className={cn('size-4 shrink-0', isActive && 'text-primary')} />} />
          )}
          {tab.pinned && <Pin className="size-3.5 shrink-0 text-primary" />}
          <span className={cn('truncate', tab.preview && 'italic')}>{displayName}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="ml-1 size-5 opacity-0 transition-opacity group-hover:opacity-100"
            aria-label={t('close')}
            disabled={!canClose}
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              onCloseTab(tab.id)
            }}
          >
            <X />
          </Button>
          {isActive && <div className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {pluginTab && <><ContextMenuGroup>
          <ContextMenuItem onClick={() => onRestartPluginTab(tab.id)}><RotateCw />{t('restartPluginTab', { name: displayName })}</ContextMenuItem>
        </ContextMenuGroup><ContextMenuSeparator /></>}
        <ContextMenuGroup>
          {isActiveGroup && isActive && canDetach && (
            <ContextMenuItem onClick={() => emitter.emit('editor-reload-from-disk', { path: tab.path })}>
              <RotateCw />{tDiskReload('action')}
            </ContextMenuItem>
          )}
          {reading && !generating && (
            <ContextMenuItem onClick={() => {
              if (!useEditorReadingStore.getState().setReadOnly(readingWorkspacePath, tab.path, false)) {
                toast.error(tReading('busy'))
              }
            }}>
              <LockKeyholeOpen />{tReading('disable')}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            disabled={tab.kind === 'blank'}
            onClick={() => tab.pinned ? onUnpinTab(tab.id) : onPinTab(tab.id)}
          >
            {tab.pinned ? <PinOff /> : <Pin />}
            {t(tab.pinned ? 'unpinTab' : 'pinTab')}
          </ContextMenuItem>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuGroup>
          <ContextMenuItem disabled={!canClose} onClick={() => onCloseTab(tab.id)}>{t('close')}<ContextMenuShortcut>{modKey}W</ContextMenuShortcut></ContextMenuItem>
          <ContextMenuItem disabled={!hasClosableOtherTabs} onClick={() => onCloseOtherTabs(tab.id)}>{t('closeOthers')}</ContextMenuItem>
          <ContextMenuItem disabled={!hasClosableLeftTabs} onClick={() => onCloseLeftTabs(tab.id)}>{t('closeLeft')}</ContextMenuItem>
          <ContextMenuItem disabled={!hasClosableRightTabs} onClick={() => onCloseRightTabs(tab.id)}>{t('closeRight')}</ContextMenuItem>
          <ContextMenuItem disabled={!hasClosableUnpinnedTabs} onClick={onCloseAllTabs}>{t('closeAll')}</ContextMenuItem>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuGroup>
          <ContextMenuItem disabled={tabs.length < 2} onClick={() => onSplitTab(tab.id, 'left')}><PanelLeft />{t('splitLeft')}</ContextMenuItem>
          <ContextMenuItem disabled={tabs.length < 2} onClick={() => onSplitTab(tab.id, 'right')}><PanelRight />{t('splitRight')}</ContextMenuItem>
          <ContextMenuItem disabled={tabs.length < 2} onClick={() => onSplitTab(tab.id, 'up')}><PanelTop />{t('splitUp')}</ContextMenuItem>
          <ContextMenuItem disabled={tabs.length < 2} onClick={() => onSplitTab(tab.id, 'down')}><PanelBottom />{t('splitDown')}</ContextMenuItem>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuGroup>
          <ContextMenuItem disabled={!canDetach} onClick={() => onMoveToNewWindow(tab.id)}><ExternalLink />{t('moveToNewWindow')}</ContextMenuItem>
        </ContextMenuGroup>
        {!isRecordTab && !isCanvasTab && tab.kind !== 'blank' && !tab.isFolder && /\.md$/i.test(tab.path) ? (
          <PluginFileMenuItems location="tab/context" context={{ kind: 'file', relativePath: tab.path, selectedPaths: [tab.path] }} />
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}

const MemoizedSortableTabWithMenu = memo(SortableTabWithMenu)

export function TabBar({
  groupId, tabs, activeTabId, isActiveGroup, isMaximized,
  onTabSwitch, onNewTab, onNewNote, onNewRecord, onNewCanvas, onNewBrowser, onCloseTab, onCloseOtherTabs, onCloseAllTabs,
  onCloseLeftTabs, onCloseRightTabs, onSplitTab, onMoveToNewWindow,
  onPinTab, onUnpinTab, onRestartPluginTab, onToggleMaximize, canCloseGroup, onCloseGroup,
}: TabBarProps) {
  const { showEditorUndoRedo } = useSettingStore()
  const t = useTranslations('tabContext')
  const locale = useLocale()
  const installedPlugins = usePluginStore(state => state.installed)
  const workspaceId = usePluginStore(state => state.currentWorkspaceId)
  const workspaceStates = usePluginStore(state => state.workspaceStates)
  const pluginSettings = usePluginStore(state => state.deviceSettings)
  const localizationRevision = usePluginLocalization(installedPlugins, locale)
  const pluginTabViews = installedPlugins.flatMap(plugin => {
    const state = workspaceId ? workspaceStates[workspaceId]?.[plugin.manifest.id] : undefined
    if (!isPluginEnabledInWorkspace(plugin, state) || !isPluginDisplayVisible(pluginSettings, plugin.manifest.id, 'editor-tab')) return []
    return (plugin.manifest.contributes.views ?? [])
      .filter(view => (view.location as string) === 'editor-tab')
      .map(view => ({ plugin, view, title: resolvePluginTabLabels(plugin, view, locale, state?.settings).tooltip }))
  }).sort((a, b) => ((a.view as { order?: number }).order ?? 0) - ((b.view as { order?: number }).order ?? 0)
    || a.plugin.manifest.id.localeCompare(b.plugin.manifest.id)
    || a.view.id.localeCompare(b.view.id))
  const currentPlatform = useDesktopPlatform()
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [scrollIndicator, setScrollIndicator] = useState({ left: 0, width: 0, visible: false })
  const scrollIndicatorTimerRef = useRef<number | null>(null)
  const { setNodeRef: setTabListDropRef } = useDroppable({
    id: `editor-tab-list:${groupId}`,
    data: { type: 'editor-tab-list', groupId },
  })
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const setTabListRef = useCallback((node: HTMLDivElement | null) => {
    tabListRef.current = node
    setTabListDropRef(node)
  }, [setTabListDropRef])
  const activeTab = tabs.find(tab => tab.id === activeTabId)
  const showTabHistory = isActiveGroup && showEditorUndoRedo && !!activeTab
    && activeTab.kind !== 'blank' && activeTab.kind !== 'plugin' && activeTab.kind !== 'browser'
    && activeTab.kind !== 'record' && !isRecordTabPath(activeTab.path)
  const canSplit = tabs.length > 1 && Boolean(activeTab)
  const canCloseActiveTab = Boolean(activeTab && (
    tabs.length > 1 || activeTab.kind !== 'blank' || !activeTab.autoCreated || canCloseGroup
  ))
  const activeCanvasId = activeTab && (activeTab.kind === 'canvas' || isCanvasTabPath(activeTab.path))
    ? activeTab.canvasId || getCanvasIdFromTabPath(activeTab.path)
    : null
  const modKey = currentPlatform === 'macos' ? '⌘' : 'Ctrl+'

  const queryCanUndoRedo = useCallback(() => {
    if (!showTabHistory) return
    let answered = false
    const resolve = (value: { undo: boolean; redo: boolean }) => {
      answered = true
      setCanUndo(value.undo)
      setCanRedo(value.redo)
    }
    if (activeCanvasId) emitter.emit('canvas-can-undo-redo', { canvasId: activeCanvasId, resolve })
    else emitter.emit('editor-can-undo-redo', { resolve })
    if (!answered) resolve({ undo: false, redo: false })
  }, [activeCanvasId, showTabHistory])

  useEffect(() => {
    if (!showTabHistory) return
    queryCanUndoRedo()
    const handleChange = (value: { undo: boolean; redo: boolean }) => {
      setCanUndo(value.undo)
      setCanRedo(value.redo)
    }
    if (activeCanvasId) {
      emitter.on('canvas-undo-redo-changed', handleChange)
      return () => emitter.off('canvas-undo-redo-changed', handleChange)
    }
    emitter.on('editor-undo-redo-changed', handleChange)
    return () => emitter.off('editor-undo-redo-changed', handleChange)
  }, [activeCanvasId, activeTabId, showTabHistory, queryCanUndoRedo])

  useEffect(() => {
    if (!activeTabId) return
    const activeTabElement = Array.from(tabListRef.current?.children ?? [])
      .find(element => element instanceof HTMLElement && element.dataset.tabId === activeTabId)
    if (activeTabElement instanceof HTMLElement) {
      activeTabElement.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [activeTabId])

  const updateScrollIndicator = useCallback((show: boolean) => {
    const target = tabListRef.current
    if (!target) return
    const { clientWidth, scrollLeft, scrollWidth } = target
    const scrollRange = scrollWidth - clientWidth
    if (scrollRange <= 0 || clientWidth === 0) {
      setScrollIndicator({ left: 0, width: 0, visible: false })
      return
    }
    const width = Math.min(clientWidth, Math.max(24, clientWidth * (clientWidth / scrollWidth)))
    const progress = Math.max(0, Math.min(1, scrollLeft / scrollRange))
    const left = progress * (clientWidth - width)
    setScrollIndicator(current => ({ left, width, visible: show || current.visible }))
    if (!show) return
    if (scrollIndicatorTimerRef.current !== null) window.clearTimeout(scrollIndicatorTimerRef.current)
    scrollIndicatorTimerRef.current = window.setTimeout(() => {
      setScrollIndicator(current => ({ ...current, visible: false }))
      scrollIndicatorTimerRef.current = null
    }, 700)
  }, [])

  useEffect(() => {
    const target = tabListRef.current
    if (!target) return
    const observer = new ResizeObserver(() => updateScrollIndicator(false))
    observer.observe(target)
    Array.from(target.children).forEach(child => observer.observe(child))
    updateScrollIndicator(false)
    return () => observer.disconnect()
  }, [isActiveGroup, tabs, updateScrollIndicator])

  useEffect(() => () => {
    if (scrollIndicatorTimerRef.current !== null) window.clearTimeout(scrollIndicatorTimerRef.current)
  }, [])

  useEffect(() => {
    const target = tabListRef.current
    if (!target) return
    const handleWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      event.preventDefault()
      if (target.scrollWidth > target.clientWidth) target.scrollLeft += event.deltaY
    }
    target.addEventListener('wheel', handleWheel, { passive: false })
    return () => target.removeEventListener('wheel', handleWheel)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (useInitialSetupStore.getState().visible) return
      if (
        !isActiveGroup
        || event.defaultPrevented
        || event.isComposing
        || event.altKey
        || event.shiftKey
        || !(event.metaKey || event.ctrlKey)
        || event.key.toLowerCase() !== 'w'
        || desktopShortcutBlocked(event)
      ) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat || !useSidebarStore.getState().centerPanelVisible) return
      if (!canCloseActiveTab) {
        if (checkIsTauri()) void getCurrentWindow().hide()
        return
      }
      onCloseTab(activeTabId)
    }
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [activeTabId, canCloseActiveTab, isActiveGroup, onCloseTab])

  const sortableIds = useMemo(() => tabs.map(tab => `editor-tab:${groupId}:${tab.id}`), [groupId, tabs])
  const runUndoRedo = (redo: boolean) => {
    if (activeCanvasId) emitter.emit(redo ? 'canvas-redo' : 'canvas-undo', { canvasId: activeCanvasId })
    else emitter.emit(redo ? 'editor-redo' : 'editor-undo')
    window.setTimeout(queryCanUndoRedo, 0)
  }

  return (
    <div className="flex h-12 shrink-0 items-center border-b bg-background">
      {showTabHistory && (
        <div className="flex shrink-0 items-center gap-0.5 border-r px-1">
          <TooltipButton icon={<Undo2 />} tooltipText={t('undo')} shortcut={`${modKey}Z`} side="bottom" buttonClassName="size-7" disabled={!canUndo} onClick={() => runUndoRedo(false)} />
          <TooltipButton icon={<Redo2 />} tooltipText={t('redo')} shortcut={currentPlatform === 'macos' ? '⇧⌘Z' : 'Ctrl+Shift+Z'} side="bottom" buttonClassName="size-7" disabled={!canRedo} onClick={() => runUndoRedo(true)} />
        </div>
      )}
      <div className="tab-scrollbar-wrapper min-w-0 flex-1 self-stretch">
        <div
          ref={setTabListRef}
          className="tab-scrollbar flex h-full min-w-0 items-center overflow-x-auto"
          onScroll={() => updateScrollIndicator(true)}
        >
          <SortableContext items={sortableIds} strategy={horizontalListSortingStrategy}>
            {tabs.map(tab => (
              <MemoizedSortableTabWithMenu
                key={tab.id} tab={tab} groupId={groupId} isActive={activeTabId === tab.id} isActiveGroup={isActiveGroup} localizationRevision={localizationRevision}
                tabs={tabs} modKey={modKey} onTabSwitch={onTabSwitch} onCloseTab={onCloseTab}
                onCloseOtherTabs={onCloseOtherTabs} onCloseAllTabs={onCloseAllTabs}
                onCloseLeftTabs={onCloseLeftTabs} onCloseRightTabs={onCloseRightTabs}
                onSplitTab={onSplitTab} onMoveToNewWindow={onMoveToNewWindow}
                onPinTab={onPinTab} onUnpinTab={onUnpinTab} onRestartPluginTab={onRestartPluginTab}
              />
            ))}
          </SortableContext>
          {isActiveGroup && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="mx-1" aria-label={t('newTab')}><Plus /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onClick={onNewTab}><Plus />{t('newTab')}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onNewNote}><FileText />{t('newNote')}</DropdownMenuItem>
                <DropdownMenuItem onClick={onNewRecord}><MessageSquareText />{t('newRecord')}</DropdownMenuItem>
                <DropdownMenuItem onClick={onNewCanvas}><Palette />{t('newCanvas')}</DropdownMenuItem>
                <DropdownMenuItem onClick={onNewBrowser}><Globe2 />{t('newBrowser')}</DropdownMenuItem>
                {pluginTabViews.length > 0 && <DropdownMenuSeparator />}
                {pluginTabViews.map(({ plugin, view, title }) => <DropdownMenuItem key={`${plugin.manifest.id}:${view.id}`} onClick={() => {
                  void openPluginView(plugin.manifest.id, view.id, undefined, true).catch(error => toast.error(error instanceof Error ? error.message : String(error)))
                }}><PluginIcon name={view.icon ?? 'plus'} />{title}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {scrollIndicator.width > 0 && (
          <div aria-hidden="true" className={cn('tab-scrollbar-track', scrollIndicator.visible && 'is-scrolling')}>
            <div
              className="tab-scrollbar-thumb"
              style={{ width: scrollIndicator.width, transform: `translateX(${scrollIndicator.left}px)` }}
            />
          </div>
        )}
      </div>
      {isActiveGroup && (
        <div className="flex shrink-0 items-center gap-0.5 px-1">
          <TooltipButton icon={<PanelRight />} tooltipText={t('splitRight')} side="bottom" buttonClassName="size-7" disabled={!canSplit} onClick={() => activeTabId && onSplitTab(activeTabId, 'right')} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={t('groupActions')}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="!w-max min-w-40 whitespace-nowrap">
              <DropdownMenuGroup>
                <DropdownMenuItem disabled={!canSplit} onClick={() => activeTabId && onSplitTab(activeTabId, 'left')}><PanelLeft />{t('splitLeft')}</DropdownMenuItem>
                <DropdownMenuItem disabled={!canSplit} onClick={() => activeTabId && onSplitTab(activeTabId, 'right')}><PanelRight />{t('splitRight')}</DropdownMenuItem>
                <DropdownMenuItem disabled={!canSplit} onClick={() => activeTabId && onSplitTab(activeTabId, 'up')}><PanelTop />{t('splitUp')}</DropdownMenuItem>
                <DropdownMenuItem disabled={!canSplit} onClick={() => activeTabId && onSplitTab(activeTabId, 'down')}><PanelBottom />{t('splitDown')}</DropdownMenuItem>
                <DropdownMenuItem onClick={onToggleMaximize}><Maximize2 />{isMaximized ? t('restoreGroup') : t('maximizeGroup')}</DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup><DropdownMenuItem disabled={!canCloseGroup} onClick={onCloseGroup}><X />{t('closeGroup')}</DropdownMenuItem></DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  )
}

export default TabBar
