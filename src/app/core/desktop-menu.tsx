'use client'

import { useCallback, useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { getVersion } from '@tauri-apps/api/app'
import { emit, emitTo } from '@tauri-apps/api/event'
import { Menu } from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { exit } from '@tauri-apps/plugin-process'
import { readText } from 'tauri-plugin-clipboard-api'
import { toast } from '@/hooks/use-toast'
import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { useDocumentMenu } from '@/hooks/use-document-menu'
import { prepareActiveEditorDeactivationDurably } from '@/lib/editor-deactivation'
import emitter from '@/lib/emitter'
import useArticleStore from '@/stores/article'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { useSidebarStore } from '@/stores/sidebar'
import { getCanvasIdFromTabPath } from './main/canvas/canvas-tab'
import { DocumentToMarkdownDialog } from './main/file/document-to-markdown-dialog'
import { undoLastMove } from './main/file/file-moves'
import { useMarkdownImport } from './main/file/use-markdown-import'
import { DesktopMenuDropdown } from './desktop-menu-dropdown'
import { nativeMenuItems, useDesktopMenuItems } from './desktop-menu-items'

const separator = { item: 'Separator' } as const

function historyAction(redo: boolean) {
  const target = document.activeElement
  if (target?.matches('input,textarea') || (target?.matches('[contenteditable=true]') && !target.closest('.ProseMirror, .cm-content'))) {
    document.execCommand(redo ? 'redo' : 'undo')
    return
  }
  if (target?.closest('#article-sidebar')) {
    if (!redo) void undoLastMove()
    return
  }
  if (target?.closest('#left, #right')) return
  const { activeTabId, openTabs } = useArticleStore.getState()
  const active = openTabs.find(tab => tab.id === activeTabId)
  const canvasId = active && (active.canvasId || getCanvasIdFromTabPath(active.path))
  if (canvasId) emitter.emit(redo ? 'canvas-redo' : 'canvas-undo', { canvasId })
  else emitter.emit(redo ? 'editor-redo' : 'editor-undo')
}

export default function DesktopMenu({ mac }: { mac: boolean }) {
  const t = useTranslations('desktopMenu')
  const tray = useTranslations('tray')
  const locale = useLocale()
  const documentAction = useDocumentMenu()
  const [converting, setConverting] = useState(false)
  const { isImporting, importMarkdown, importNotionZip, convertDocumentsToMarkdown } = useMarkdownImport({ separateFolders: true })
  const items = useDesktopMenuItems(mac, isImporting)

  useEffect(() => {
    if (!mac) return
    let cancelled = false
    async function install() {
      const version = await getVersion()
      if (cancelled) return
      const menu = await Menu.new({ items: [
        { text: 'NoteGen', items: [
          { item: { About: { name: 'NoteGen', version } }, text: t('about') },
          { id: 'settings', text: tray('settings') + '…', accelerator: 'Cmd+Comma' },
          separator,
          { item: 'Services', text: t('services') },
          separator,
          { item: 'Hide', text: t('hide') },
          { item: 'HideOthers', text: t('hideOthers') },
          { item: 'ShowAll', text: t('showAll') },
          separator,
          { item: 'Quit', text: tray('quit') },
        ] },
        ...nativeMenuItems(items),
      ] })
      try {
        if (!cancelled) {
          const previous = await menu.setAsAppMenu()
          await previous?.close()
        }
      } finally {
        await menu.close()
      }
    }
    void install().catch(error => console.error('Failed to install macOS menu', error))
    return () => { cancelled = true }
  }, [items, mac, t, tray])

  const run = useCallback(async (id: string) => {
    try {
      if (id.startsWith('document-menu-')) return documentAction(id.slice('document-menu-'.length))
      const sidebar = useSidebarStore.getState()
      const { openSettings } = useSettingsDialogStore.getState()
      const appWindow = getCurrentWindow()
      switch (id) {
        case 'new-note':
        case 'new-folder':
        case 'pin-window': await emitTo('main', 'tray-action', id); break
        case 'workspace-menu-open': {
          const files = await open({
            multiple: true,
            filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
          })
          if (files?.length) {
            await sidebar.showCenterPanel()
            await emitTo('main', 'open-files', files)
          }
          break
        }
        case 'workspace-menu-import-files': await importMarkdown('files'); break
        case 'workspace-menu-import-folder': await importMarkdown(); break
        case 'workspace-menu-import-notion': await importNotionZip(); break
        case 'workspace-menu-convert': setConverting(true); break
        case 'workspace-menu-backup': openSettings('backup'); break
        case 'close-editor-tab': await emit('editor-close-tab-requested'); break
        case 'editor-undo':
        case 'editor-redo': historyAction(id === 'editor-redo'); break
        case 'cut':
        case 'copy':
        case 'selectAll': document.execCommand(id); break
        case 'paste': {
          if (document.execCommand('paste')) break
          const target = document.activeElement
          const text = await readText()
          if (target === document.activeElement && (!text || !document.execCommand('insertText', false, text))) {
            toast({ title: t('pasteHint') })
          }
          break
        }
        case 'workspace-menu-search': await sidebar.requestSidebarSearchFocus(); break
        case 'workspace-menu-left': await sidebar.toggleLeftSidebar(); break
        case 'workspace-menu-center': await sidebar.toggleCenterPanel(); break
        case 'workspace-menu-right': await sidebar.toggleRightSidebar(); break
        case 'fullscreen': await appWindow.setFullscreen(!await appWindow.isFullscreen()); break
        case 'minimize': await appWindow.minimize(); break
        case 'maximize': await appWindow.toggleMaximize(); break
        case 'workspace-menu-shortcuts': openSettings('shortcuts'); break
        case 'workspace-menu-docs': await openUrl(`https://notegen.top/${locale.startsWith('zh') ? 'cn' : 'en'}/docs`); break
        case 'workspace-menu-feedback': await openUrl('https://github.com/codexu/note-gen/issues'); break
        case 'settings': openSettings(); break
        case 'quit': {
          const article = useArticleStore.getState()
          if (!await prepareActiveEditorDeactivationDurably(article.activeFilePath)) {
            toast({ title: t('saveBeforeQuit'), variant: 'destructive' })
            return
          }
          await article.flushAllPendingArticleSaves()
          await exit(0)
          break
        }
      }
    } catch (error) {
      toast({ title: t('error'), description: String(error), variant: 'destructive' })
    }
  }, [documentAction, importMarkdown, importNotionZip, locale, t])

  useEffect(() => {
    if (!mac) return
    const unlisten = getCurrentWindow().listen<string>('workspace-menu-action', ({ payload }) => {
      if (!desktopShortcutBlocked()) void run('workspace-menu-' + payload)
    })
    return () => { void unlisten.then(dispose => dispose()) }
  }, [mac, run])

  return (
    <>
      {!mac && <DesktopMenuDropdown items={items} run={run} />}
      <DocumentToMarkdownDialog
        open={converting}
        importing={isImporting}
        onOpenChange={setConverting}
        onSelect={() => void convertDocumentsToMarkdown()}
      />
    </>
  )
}
