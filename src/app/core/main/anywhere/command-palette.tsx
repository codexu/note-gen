'use client'

// Fork（almanac ALMNC-9）：⌘K 命令面板。同一個輸入框搜尋筆記與指令（含外掛命令）。
// 外觀沿用 ui/command.tsx 在 v3 下的 Dialog 樣式（560px、距頂 16vh、輸入列 48px、清單 320px）；
// 搜尋合併與排序在 src/lib/anywhere/palette-search.ts（純函式、有單元測試），這裡只負責取資料與執行。
// Fork（almanac ALMNC-93）：加「新增畫布」指令與「開啟畫布：<名稱>」（空查詢列最近 3 張），不經過整理頁就能開畫布。
import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import {
  FileText, FolderInput, Inbox, House, MessageSquarePlus, MessageCircleQuestion, Moon, PanelLeft, PanelRight, Search, Settings, Shapes, TabletSmartphone, BookmarkPlus, Focus,
  ArrowLeftToLine, ArrowRightToLine, Columns2, SquareX, BookOpen, FlaskConical,
} from 'lucide-react'
import {
  Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut,
} from '@/components/ui/command'
import { ShortcutKbd } from '@/components/fork/shortcut-kbd'
import { getPluginIcon } from '@/components/plugins/plugin-icon'
import {
  executePluginUserCommand, getPluginCommands, subscribePluginCommands, type RegisteredPluginCommand,
} from '@/lib/plugins/command-registry'
import { buildPaletteSections, noteTitleParts, type PaletteItem, type PaletteKind } from '@/lib/anywhere/palette-search'
import { useAnywhereStore } from '@/lib/anywhere/store'
import useVaultIndexStore from '@/stores/vault-index'
import useArticleStore from '@/stores/article'
import useCanvasStore from '@/stores/canvas'
import useChatStore from '@/stores/chat'
import useCollectStore from '@/stores/collect'
import useHomeStore from '@/stores/home'
import useInboxStore from '@/stores/inbox'
import { useSidebarStore } from '@/stores/sidebar'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { useUiV3 } from '@/lib/fork-ui'
import { isPinned } from '@/lib/eink/pins'
import useEinkStore from '@/stores/eink'
import { useEditorFocusStore } from '@/stores/editor-focus'
import { toggleEinkPin } from '@/components/fork/eink-pin'
import { isRecordTabPath } from '../mark/mark-record-tab'
import { isCanvasTabPath } from '../canvas/canvas-tab'
import { createAndOpenCanvas, openCanvas } from '../canvas/open-canvas'
import useEditorShortcutStore from '@/stores/editor-shortcut'
import { BOOK_SPINE_COMMANDS, runBookSpineCommand, type BookSpineCommand } from '@/stores/book-spine'
import { formatShortcutForDisplay } from '@/lib/editor-shortcut-utils'

import useSettingStore from '@/stores/setting'
import { useLivePagesSupported } from '@/lib/live-pages/availability'

const LivePagesDialog = dynamic(async () => {
  // OpenUI 1.2.0 auto-loads a CDN widget in development. Set its guard before its only app import.
  Reflect.set(globalThis, Symbol.for('openui.devtools.autoMount'), true)
  return import('../live-pages/live-pages-dialog')
}, { ssr: false })

type CoreCommandId = 'ask' | 'newChat' | 'home' | 'collect' | 'inbox' | 'searchSidebar' | 'leftSidebar' | 'rightSidebar' | 'theme' | 'settings'
  | 'einkPin' | 'einkUnpin' | 'readLater' | 'focusMode' | 'newCanvas' | 'livePages' | BookSpineCommand

const CORE_COMMAND_ICONS: Record<CoreCommandId, typeof Search> = {
  ask: MessageCircleQuestion,
  newChat: MessageSquarePlus,
  home: House,
  collect: FolderInput,
  inbox: Inbox,
  searchSidebar: Search,
  leftSidebar: PanelLeft,
  rightSidebar: PanelRight,
  theme: Moon,
  settings: Settings,
  einkPin: TabletSmartphone,
  einkUnpin: TabletSmartphone,
  readLater: BookmarkPlus,
  focusMode: Focus,
  newCanvas: Shapes,
  livePages: FlaskConical,
  // Fork（almanac ALMNC-101）：V3 滑動書背窗格
  pullNextPane: ArrowLeftToLine,
  pushActivePane: ArrowRightToLine,
  newBookSpinePane: Columns2,
  closeBookSpinePane: SquareX,
  toggleBookSpinePanes: BookOpen,
}
const CORE_COMMAND_SHORTCUT: Partial<Record<CoreCommandId, string>> = { ask: '⌘⇧A', home: '⌘⇧H', focusMode: '⌘⇧D' }
const CORE_COMMAND_ORDER: CoreCommandId[] = ['ask', 'newChat', 'home', 'collect', 'inbox', 'searchSidebar', 'leftSidebar', 'rightSidebar', 'theme', 'settings', 'newCanvas']
const SHORTCUT_SYMBOLS: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Meta: '⌘' }
/** 快捷鍵設定的值（Mod+Alt+[）換成面板顯示的符號（⌘⌥[）。 */
function shortcutSymbols(value: string) {
  return formatShortcutForDisplay(value).map(part => SHORTCUT_SYMBOLS[part] ?? part).join('')
}
const isBookSpineCommand = (id: string): id is BookSpineCommand => (BOOK_SPINE_COMMANDS as readonly string[]).includes(id)
const CORE_PREFIX = 'core:'
const PLUGIN_PREFIX = 'plugin:'
const NOTE_PREFIX = 'note:'
const CANVAS_PREFIX = 'canvas:'

export function AnywhereCommandPalette() {
  const t = useTranslations('anywhere')
  const router = useRouter()
  const { resolvedTheme, setTheme } = useTheme()
  const open = useAnywhereStore(state => state.paletteOpen)
  const setOpen = useAnywhereStore(state => state.setPaletteOpen)
  const notes = useVaultIndexStore(state => state.notes)
  const canvases = useCanvasStore(state => state.projects)
  const tCanvas = useTranslations('canvas')
  const [query, setQuery] = useState('')
  const editorShortcuts = useEditorShortcutStore(state => state.shortcuts)
  const [pluginCommands, setPluginCommands] = useState<RegisteredPluginCommand[]>(() => getPluginCommands())
  // Fork（almanac ALMNC-45）：V3 才有的電子紙指令；目前開著的是檔案才能釘選
  const v3 = useUiV3()
  const livePagesSupported = useLivePagesSupported()
  const livePagesFlag = useSettingStore(state => state.almanacLivePagesV1)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const livePagesEnabled = livePagesSupported && livePagesFlag === true
  const [livePagesOpen, setLivePagesOpen] = useState(false)
  useEffect(() => { setLivePagesOpen(false) }, [livePagesEnabled, workspacePath])
  const tEink = useTranslations('eink')
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const einkPinTarget = v3 && activeFilePath && !isRecordTabPath(activeFilePath) && !isCanvasTabPath(activeFilePath) ? activeFilePath : null
  const einkPinned = useEinkStore(state => Boolean(einkPinTarget) && isPinned(state.pins, einkPinTarget!))
  useEffect(() => { if (v3 && open) void useEinkStore.getState().init() }, [v3, open])

  useEffect(() => subscribePluginCommands(() => setPluginCommands(getPluginCommands())), [])
  useEffect(() => { if (open) setQuery('') }, [open])
  // 畫布清單平常由整理頁的畫布分頁載入；沒進過整理頁時，打開面板再讀一次（讀不到就維持空清單）。
  useEffect(() => {
    if (!open || useCanvasStore.getState().projects.length > 0) return
    void useCanvasStore.getState().loadProjects().catch(() => undefined)
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const coreIds: CoreCommandId[] = [...CORE_COMMAND_ORDER]
    if (einkPinTarget) coreIds.push(einkPinned ? 'einkUnpin' : 'einkPin')
    // Fork（almanac ALMNC-46）：開啟稍後讀清單（設定 > 電子紙）
    if (v3) coreIds.push('readLater')
    // Fork（almanac ALMNC-63）：開著 Markdown 筆記時才有專注模式（同 ⌘⇧D）
    if (v3 && activeFilePath?.toLowerCase().endsWith('.md')) coreIds.push('focusMode')
    // Fork（almanac ALMNC-101）：V3 滑動書背窗格的五個快捷動作
    if (v3) coreIds.push(...BOOK_SPINE_COMMANDS)
    if (livePagesEnabled) coreIds.push('livePages')
    const core: PaletteItem[] = coreIds.map(id => ({
      id: `${CORE_PREFIX}${id}`,
      kind: 'command',
      title: t(`commands.${id}.title`),
      keywords: t(`commands.${id}.keywords`).split(/[,，]/).map(word => word.trim()).filter(Boolean),
    }))
    const plugins: PaletteItem[] = pluginCommands.filter(command => !command.disabled).map(command => ({
      id: `${PLUGIN_PREFIX}${command.id}`,
      kind: 'plugin',
      title: command.title,
      subtitle: command.pluginName,
      keywords: [command.description ?? '', ...(command.keywords ?? [])].filter(Boolean),
    }))
    const noteItems: PaletteItem[] = []
    for (const note of notes.values()) {
      if (!note.path.toLowerCase().endsWith('.md')) continue
      const { title, folder } = noteTitleParts(note.path)
      noteItems.push({
        id: `${NOTE_PREFIX}${note.path}`,
        kind: 'note',
        title,
        subtitle: folder,
        keywords: [...note.aliases, ...note.tags],
        mtime: note.mtime,
      })
    }
    const canvasKeywords = t('palette.canvasKeywords').split(/[,，]/).map(word => word.trim()).filter(Boolean)
    const canvasItems: PaletteItem[] = canvases.filter(project => !project.deletedAt).map(project => ({
      id: `${CANVAS_PREFIX}${project.id}`,
      kind: 'canvas',
      title: t('palette.openCanvas', { title: project.title }),
      keywords: canvasKeywords,
      mtime: project.updatedAt,
    }))
    return [...core, ...plugins, ...canvasItems, ...noteItems]
  }, [notes, pluginCommands, canvases, t, einkPinTarget, einkPinned, v3, activeFilePath, livePagesEnabled])

  const sections = useMemo(() => buildPaletteSections(items, query), [items, query])
  const byId = useMemo(() => new Map(pluginCommands.map(command => [`${PLUGIN_PREFIX}${command.id}`, command])), [pluginCommands])

  const runCore = useCallback(async (id: CoreCommandId) => {
    const sidebar = useSidebarStore.getState()
    switch (id) {
      case 'ask': useAnywhereStore.getState().setChatOpen(true); break
      case 'newChat':
        await useChatStore.getState().startNewConversation()
        useAnywhereStore.getState().setChatOpen(true)
        break
      case 'home': useHomeStore.getState().show(); break
      case 'collect': useCollectStore.getState().show(); break
      case 'inbox': useInboxStore.getState().show(); break
      case 'searchSidebar': await sidebar.requestSidebarSearchFocus(); break
      case 'leftSidebar': await sidebar.toggleLeftSidebar(); break
      case 'rightSidebar': await sidebar.toggleRightSidebar(); break
      case 'theme': setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'); break
      case 'settings': useSettingsDialogStore.getState().openSettings(); break
      case 'einkPin':
      case 'einkUnpin':
        if (einkPinTarget) await toggleEinkPin(einkPinTarget, { pinned: tEink('pinned'), unpinned: tEink('unpinned') })
        break
      case 'readLater': useSettingsDialogStore.getState().openSettings('eink'); break
      case 'focusMode': useEditorFocusStore.getState().toggleFocusMode(); break
      case 'newCanvas': await createAndOpenCanvas(tCanvas('templates.blank')); break
      case 'livePages': if (livePagesEnabled) setLivePagesOpen(true); break
      default:
        if (isBookSpineCommand(id)) {
          await sidebar.showCenterPanel()
          router.push('/core/main')
          runBookSpineCommand(id)
        }
    }
  }, [resolvedTheme, setTheme, einkPinTarget, tEink, tCanvas, router, livePagesEnabled])

  const openNote = useCallback(async (path: string) => {
    const sidebar = useSidebarStore.getState()
    await sidebar.showCenterPanel()
    router.push('/core/main')
    const article = useArticleStore.getState()
    await article.setActiveFilePath(path, true, { tabOpenMode: 'preview' })
    if (useArticleStore.getState().activeFilePath === path) article.setPendingFileRevealPath(path)
  }, [router])

  const run = useCallback(async (item: PaletteItem) => {
    setOpen(false)
    try {
      if (item.id.startsWith(CORE_PREFIX)) await runCore(item.id.slice(CORE_PREFIX.length) as CoreCommandId)
      else if (item.id.startsWith(PLUGIN_PREFIX)) await executePluginUserCommand(item.id.slice(PLUGIN_PREFIX.length))
      else if (item.id.startsWith(CANVAS_PREFIX)) await openCanvas(item.id.slice(CANVAS_PREFIX.length))
      else if (item.id.startsWith(NOTE_PREFIX)) await openNote(item.id.slice(NOTE_PREFIX.length))
    } catch (error) {
      toast.error(item.title, { description: error instanceof Error ? error.message : String(error) })
    }
  }, [openNote, runCore, setOpen])

  const heading = (kind: PaletteKind) => t(`palette.group.${kind}`)

  return (
    <>
      <CommandDialog open={open} onOpenChange={setOpen} title={t('palette.title')} description={t('palette.description')}>
        <Command shouldFilter={false} loop>
          <CommandInput aria-label={t('palette.placeholder')} value={query} onValueChange={setQuery} placeholder={t('palette.placeholder')} />
          <CommandList>
            {sections.length === 0 ? <CommandEmpty>{t('palette.empty')}</CommandEmpty> : null}
            {sections.map(section => (
              <CommandGroup key={section.kind} heading={heading(section.kind)}>
                {section.items.map(item => {
                  const coreId = item.id.startsWith(CORE_PREFIX) ? item.id.slice(CORE_PREFIX.length) as CoreCommandId : null
                  const pluginCommand = byId.get(item.id)
                  const Icon = coreId ? CORE_COMMAND_ICONS[coreId] : pluginCommand ? getPluginIcon(pluginCommand.icon) : item.kind === 'canvas' ? Shapes : FileText
                  const bookSpineShortcut = coreId && isBookSpineCommand(coreId)
                    ? editorShortcuts.find(item => item.id === coreId)?.value
                    : undefined
                  const shortcut = bookSpineShortcut ? shortcutSymbols(bookSpineShortcut) : coreId ? CORE_COMMAND_SHORTCUT[coreId] : undefined
                  return (
                    <CommandItem key={item.id} value={item.id} onSelect={() => void run(item)}>
                      <Icon aria-hidden className="text-muted-ink" />
                      <span className="min-w-0 truncate">{item.title}</span>
                      {item.subtitle ? <span className="min-w-0 truncate text-xs v3:text-ui-compact text-faint v3:text-muted-ink">{item.subtitle}</span> : null}
                      {shortcut ? <CommandShortcut><ShortcutKbd shortcut={shortcut} /></CommandShortcut> : null}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
      {livePagesEnabled && livePagesOpen ? (
        <LivePagesDialog key={workspacePath} onClose={() => setLivePagesOpen(false)} />
      ) : null}
    </>
  )
}
