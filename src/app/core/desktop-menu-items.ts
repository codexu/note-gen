import { canTogglePanel, useSidebarStore } from '@/stores/sidebar'
import { useMemo } from 'react'
import { useTranslations } from 'next-intl'
import type { MenuOptions, PredefinedMenuItemOptions } from '@tauri-apps/api/menu'
import {
  AppWindow, ArchiveRestore, BookOpen, CircleHelp, Clipboard, Copy, File, FileArchive,
  FileCode, FileDown, FileInput, FileJson, FileOutput, FilePlus, FileText, FileType, Files,
  FolderInput, FolderOpen, FolderPlus, Keyboard, LogOut, Maximize, MessageCircleMore, Minus,
  PanelLeft, PanelRight, PanelsTopLeft, PencilLine, Pin, Redo2, Scissors, Search, Settings,
  Square, SquarePen, TextSelect, Undo2, X, type LucideIcon,
} from 'lucide-react'

type MenuLabel = { text: string; icon: LucideIcon }
export type DesktopMenuEntry = null | (MenuLabel & (
  | { items: DesktopMenuEntry[]; id?: string }
  | { id: string; disabled?: boolean; shortcut?: string; native?: PredefinedMenuItemOptions['item'] }
))

export function useDesktopMenuItems(mac: boolean, importing: boolean) {
  const canToggleLeft = useSidebarStore(state => canTogglePanel(state, 'left'))
  const canToggleCenter = useSidebarStore(state => canTogglePanel(state, 'center'))
  const canToggleRight = useSidebarStore(state => canTogglePanel(state, 'right'))
  const t = useTranslations('desktopMenu')
  const tray = useTranslations('tray')
  return useMemo<DesktopMenuEntry[]>(() => {
    const items: DesktopMenuEntry[] = [
      { text: t('file'), icon: File, items: [
        { id: 'new-note', text: tray('newNote'), icon: FilePlus, shortcut: 'N' },
        { id: 'new-folder', text: tray('newFolder'), icon: FolderPlus, shortcut: 'Shift+N' },
        { id: 'workspace-menu-open', text: t('open'), icon: FolderOpen, shortcut: 'O' },
        null,
        { text: t('import'), icon: FileInput, items: [
          { id: 'workspace-menu-import-files', disabled: importing, text: t('markdownFiles'), icon: FileText },
          { id: 'workspace-menu-import-folder', disabled: importing, text: t('markdownFolder'), icon: FolderInput },
          { id: 'workspace-menu-import-notion', disabled: importing, text: 'Notion (.zip)…', icon: FileArchive },
          { id: 'workspace-menu-convert', disabled: importing, text: t('convert'), icon: FileType },
        ] },
        { text: t('export'), icon: FileOutput, items: [
          { id: 'document-menu-markdown', text: 'Markdown (.md)…', icon: FileText },
          { id: 'document-menu-html', text: 'HTML…', icon: FileCode },
          { id: 'document-menu-json', text: 'JSON…', icon: FileJson },
          { id: 'document-menu-pdf', text: 'PDF…', icon: FileDown },
        ] },
        { id: 'workspace-menu-backup', text: t('backup'), icon: ArchiveRestore },
        null,
        { id: 'close-editor-tab', text: t(mac ? 'close' : 'closeTab'), icon: X, shortcut: 'W' },
      ] },
      { text: t('edit'), icon: PencilLine, items: [
        { id: 'editor-undo', text: t('undo'), icon: Undo2, shortcut: 'Z' },
        { id: 'editor-redo', text: t('redo'), icon: Redo2, shortcut: mac ? 'Shift+Z' : 'Y' },
        null,
        { id: 'cut', text: t('cut'), icon: Scissors, shortcut: 'X', native: 'Cut' },
        { id: 'copy', text: t('copy'), icon: Copy, shortcut: 'C', native: 'Copy' },
        { id: 'paste', text: t('paste'), icon: Clipboard, shortcut: 'V', native: 'Paste' },
        { id: 'selectAll', text: t('selectAll'), icon: TextSelect, shortcut: 'A', native: 'SelectAll' },
        null,
        { id: 'document-menu-find', text: t('find'), icon: Search },
        { id: 'workspace-menu-search', text: t('search'), icon: Files },
      ] },
      { text: t('view'), icon: PanelsTopLeft, items: [
        { id: 'workspace-menu-left', disabled: !canToggleLeft, text: t('left'), icon: PanelLeft },
        { id: 'workspace-menu-center', disabled: !canToggleCenter, text: t('center'), icon: SquarePen },
        { id: 'workspace-menu-right', disabled: !canToggleRight, text: t('right'), icon: PanelRight },
        null,
        { id: 'fullscreen', text: t('fullscreen'), icon: Maximize, native: 'Fullscreen' },
      ] },
      { id: '__tauri_window_menu__', text: tray('window'), icon: AppWindow, items: [
        { id: 'minimize', text: t('minimize'), icon: Minus, native: 'Minimize' },
        { id: 'maximize', text: t(mac ? 'zoom' : 'maximize'), icon: Square, native: 'Maximize' },
        null,
        ...(mac ? [{ id: 'show-main', text: tray('showMain'), icon: AppWindow }] : []),
        { id: 'pin-window', text: t('pin'), icon: Pin },
        ...(mac ? [{ id: 'bring-all', text: t('bringAll'), icon: AppWindow, native: 'BringAllToFront' as const }] : []),
      ] },
      { id: '__tauri_help_menu__', text: t('help'), icon: CircleHelp, items: [
        { id: 'workspace-menu-docs', text: t('docs'), icon: BookOpen },
        { id: 'workspace-menu-shortcuts', text: t('shortcuts'), icon: Keyboard },
        { id: 'workspace-menu-feedback', text: t('feedback'), icon: MessageCircleMore },
      ] },
    ]
    if (!mac) items.push(null,
      { id: 'settings', text: tray('settings') + '…', icon: Settings, shortcut: ',' },
      { id: 'quit', text: tray('quit'), icon: LogOut },
    )
    return items
  }, [mac, t, tray, importing, canToggleLeft, canToggleCenter, canToggleRight])
}

// Tauri handles the predefined items natively. Other IDs are routed to the
// focused document or to the main window by the Rust menu listeners.
export function nativeMenuItems(entries: DesktopMenuEntry[]): NonNullable<MenuOptions['items']> {
  return entries.map(entry => {
    if (!entry) return { item: 'Separator' as const }
    if ('items' in entry) return { id: entry.id, text: entry.text, items: nativeMenuItems(entry.items) }
    if (entry.native) return { item: entry.native, text: entry.text }
    return { id: entry.id, text: entry.text, enabled: !entry.disabled, accelerator: entry.shortcut && `Cmd+${entry.shortcut}` }
  })
}
