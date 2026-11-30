'use client'

// Fork（almanac）：V3 編輯區的筆記工具列。筆記工具列獨立成一列，內文和大綱從下一列開始。
// 由左到右四組：[返回 前進] | [尋找 標籤 置頂 收藏] | [編輯區寬度 專注模式 大綱 版本歷史 筆記資訊 命令面板] | [復原 重做]。
// - 返回／前進：editor-layout 既有的瀏覽歷史（⌘[／⌘]、Alt+←／→ 同一套），由 props 傳入。
// - 尋找：送 editor-search-trigger（同 ⌘F 與狀態列）。大綱：使用中編輯器登記的 toggleOutline（同狀態列「大綱」）。
// - 版本歷史：送 editor-open-version-history，打開狀態列上同一個版本歷史面板。命令面板：同側欄「搜尋或下指令」。
// - 標籤：讀寫 frontmatter 的 tags（寫法同屬性卡片，只改 tags 那一行）。置頂／收藏：stores/note-marks（每個工作區一份）。
// 筆記專屬的按鈕只給 .md 筆記；編輯區窄於 720px 時第三、四組收進「⋯」。圖示刻意不用參考稿那套（箭頭、放大鏡、標籤、圖釘、星號⋯⋯）。
// ALMNC-56.2：按鈕與分隔線改用 components/v3/toolbar（和底部格式列同一套，A11 roving tabindex、V07 外觀）；列本身不帶底色。
// 命令面板：⌘K 在編輯器裡是「插入連結」，所以提示只寫編輯器內外都能用的 ⌘⇧P（ALMNC-54.18，取代 A09 的「⌘K，編輯器外」）。
// ALMNC-54.20：第二組最後加「送給指揮官」——先存檔再把畫面上這篇筆記送成自己寫的資料源（id 由路徑決定，重送不重複建立，內容改了接新版）。
// 第二組不會收進「⋯」，所以窄版也一直看得到。
// ALMNC-89：專案筆記（type: project）在第二組多一顆「結束專案…／取消封存」（project-archive-button.tsx）。
// ALMNC-90：紀錄筆記（type: log／record）在第二組多一顆「送給指揮官萃取」（record-extract-button.tsx）。
// ALMNC-69.3（Q9）：從新增資料源對話框「新增文件」打開的那篇，這顆換成「完成」——存檔不送，按「完成」才交給指揮官（勾了日誌就帶日誌標籤），
// 之後這篇回到一般筆記的「送給指揮官」。
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUpToLine, Check, Ellipsis, FileText, Focus, Hash, Heart, History, ListTree, MoveHorizontal, Redo2, Send, SquareSlash,
  TextSearch, Undo2, X,
} from 'lucide-react'
import { platform } from '@tauri-apps/plugin-os'
import { useEditorState, type Editor } from '@tiptap/react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ToolbarDivider, ToolbarIconButton, useRovingToolbar } from '@/components/v3/toolbar'
import { useAnywhereStore } from '@/lib/anywhere/store'
import { getEditorStatistics } from '@/lib/editor-statistics'
import { normalizeEditorContentWidth, V3_EDITOR_CONTENT_WIDTHS, type EditorContentWidth } from '@/lib/editor-layout-styles'
import emitter from '@/lib/emitter'
import type { PropertyType } from '@/lib/markdown/frontmatter-edit'
import { noteFolder } from '@/lib/note-list/note-list'
import { hasMarkedPath, noteMarksWorkspaceKey } from '@/lib/note-toolbar/note-marks'
import { usePendingDoneStore } from '@/lib/new-doc/pending-done'
import { addTag, planTagsWrite, readFrontmatterTags, removeTagAt } from '@/lib/note-toolbar/note-tags'
import { isCompactToolbar, noteToolbarScope } from '@/lib/note-toolbar/toolbar-layout'
import { loadObsidianPropertyTypes } from '@/lib/obsidian-types'
import { cn } from '@/lib/utils'
import { getFilePathOptions } from '@/lib/workspace'
import { useActiveNoteEditorStore } from '@/stores/active-note-editor'
import useEditorShortcutStore from '@/stores/editor-shortcut'
import useNoteMarksStore, { selectWorkspaceMarks, type NoteMarkKind } from '@/stores/note-marks'
import useSettingStore from '@/stores/setting'
import { useEditorFocusStore } from '@/stores/editor-focus'
import { focusModeShortcutLabel } from './markdown/editor-focus-mode'
import { formatShortcutLabel } from './markdown/bottom-format-toolbar-items'
import { WIKI_METADATA_NODE_NAME } from './markdown/wiki-metadata-tokenizer'
import { useEditorUndoRedo } from './editor-undo-redo'
import { ProjectArchiveButton } from './project-archive-button'
import { RecordExtractButton } from './record-extract-button'
import type { TabInfo } from './tab-bar'
import { useVaultName } from '../sidebar-v3/use-vault-name'

function useIsMac() {
  const [mac, setMac] = useState(false)
  useEffect(() => {
    try { setMac(platform() === 'macos') } catch { setMac(false) }
  }, [])
  return mac
}

/** 量工具列所在編輯區（父元素）的寬度，決定要不要收成「⋯」。 */
function useContainerWidth(ref: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const container = ref.current?.parentElement
    if (!enabled || !container) return
    setWidth(container.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? container.clientWidth))
    observer.observe(container)
    return () => observer.disconnect()
  }, [enabled, ref])
  return width
}

function withShortcut(label: string, shortcut: string) {
  return shortcut ? `${label} (${shortcut})` : label
}

function ToolbarButton({ label, icon, onClick, disabled, pressed, buttonRef, wrap }: {
  label: string
  icon: ReactNode
  onClick?: () => void
  disabled?: boolean
  pressed?: boolean
  buttonRef?: Ref<HTMLButtonElement>
  /** 把按鈕包進 PopoverTrigger／DropdownMenuTrigger 等 asChild 元件 */
  wrap?: (button: ReactNode) => ReactNode
}) {
  const button = (
    <ToolbarIconButton ref={buttonRef} aria-label={label} pressed={pressed} disabled={disabled} onClick={onClick}>
      {icon}
    </ToolbarIconButton>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>{wrap ? wrap(button) : button}</TooltipTrigger>
      <TooltipContent side="bottom"><p>{label}</p></TooltipContent>
    </Tooltip>
  )
}

const WIDTH_LABEL_KEYS: Record<EditorContentWidth, 'widthNarrow' | 'widthWide' | 'widthFull' | null> = {
  narrow: 'widthNarrow',
  standard: null,
  wide: 'widthWide',
  full: 'widthFull',
}

/** 編輯區寬度三選一（窄／較寬／最寬）；寫回設定裡的 editorContentWidth，視覺編輯器與原始碼模式都跟著變。 */
function WidthRadioItems() {
  const t = useTranslations('editor.noteToolbar')
  const width = useSettingStore(state => state.editorContentWidth)
  return (
    <DropdownMenuRadioGroup
      value={width}
      onValueChange={(next) => {
        const value = normalizeEditorContentWidth(next)
        if (value !== width) void useSettingStore.getState().setEditorContentWidth(value)
      }}
    >
      {V3_EDITOR_CONTENT_WIDTHS.map(option => (
        <DropdownMenuRadioItem key={option} value={option}>{t(WIDTH_LABEL_KEYS[option] ?? 'widthNarrow')}</DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

function WidthButton({ label }: { label: string }) {
  return (
    <DropdownMenu>
      <ToolbarButton
        label={label}
        icon={<MoveHorizontal />}
        wrap={button => <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>}
      />
      <DropdownMenuContent align="end" collisionPadding={8} className="min-w-36">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <WidthRadioItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 「完成」：帶字的按鈕（比圖示鈕顯眼，這篇寫完就按它）；仍是工具列的一員（roving tabindex）。 */
function DoneButton({ label, hint, disabled, onClick }: { label: string, hint: string, disabled?: boolean, onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <ToolbarIconButton aria-label={label} disabled={disabled} onClick={onClick} data-testid="editor-done" className="flex w-auto items-center gap-1 px-2 text-ink">
          <Check />
          <span className="text-ui-compact font-medium">{label}</span>
        </ToolbarIconButton>
      </TooltipTrigger>
      <TooltipContent side="bottom"><p>{hint}</p></TooltipContent>
    </Tooltip>
  )
}

interface EditorNoteToolbarProps {
  activeTab?: TabInfo
  isActiveGroup: boolean
  canGoBack: boolean
  canGoForward: boolean
  onNavigate: (direction: 'back' | 'forward') => void
}

export function EditorNoteToolbar({ activeTab, isActiveGroup, canGoBack, canGoForward, onNavigate }: EditorNoteToolbarProps) {
  const t = useTranslations('editor.noteToolbar')
  const tTab = useTranslations('tabContext')
  const tOutline = useTranslations('editor.outline')
  const tHistory = useTranslations('versionHistory')
  const tViewModes = useTranslations('editor.viewModes')
  const focusMode = useEditorFocusStore(state => state.focusMode)
  const showEditorUndoRedo = useSettingStore(state => state.showEditorUndoRedo)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const outlineShortcut = useEditorShortcutStore(state => state.shortcuts.find(item => item.id === 'toggleOutline')?.value ?? '')
  const mac = useIsMac()
  const rootRef = useRef<HTMLDivElement>(null)
  const openInfoAfterMenuRef = useRef(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const roving = useRovingToolbar(rootRef)

  const scope = noteToolbarScope(activeTab, isActiveGroup)
  const isNote = scope === 'note'
  const notePath = isNote && activeTab ? activeTab.path : ''
  const compact = isCompactToolbar(useContainerWidth(rootRef, scope !== 'hidden'))
  const { canUndo, canRedo, run: runUndoRedo } = useEditorUndoRedo(activeTab, isActiveGroup)

  // 使用中編輯器登記的實例；換篇時路徑對不上就先當作還沒準備好。
  const activeEditor = useActiveNoteEditorStore(state => state.active)
  const noteEditor = activeEditor && notePath && activeEditor.path === notePath ? activeEditor : null

  const workspaceKey = noteMarksWorkspaceKey(workspacePath)
  const pinnedList = useNoteMarksStore(state => selectWorkspaceMarks(state, 'pinned', workspaceKey))
  const favoriteList = useNoteMarksStore(state => selectWorkspaceMarks(state, 'favorites', workspaceKey))
  useEffect(() => { void useNoteMarksStore.getState().load() }, [])
  const pinned = Boolean(notePath) && hasMarkedPath(pinnedList, notePath)
  const favorite = Boolean(notePath) && hasMarkedPath(favoriteList, notePath)

  useEffect(() => { setInfoOpen(false) }, [notePath])
  const [sending, setSending] = useState(false)
  const pendingDone = usePendingDoneStore(state => (notePath ? state.pending[notePath] : undefined))

  if (scope === 'hidden') return null

  const mod = mac ? '⌘' : 'Ctrl+'
  const paletteShortcut = mac ? '⌘⇧P' : 'Ctrl+Shift+P'
  const labels = {
    back: withShortcut(t('back'), mac ? '⌘[' : 'Alt+←'),
    forward: withShortcut(t('forward'), mac ? '⌘]' : 'Alt+→'),
    find: withShortcut(t('find'), `${mod}F`),
    pin: pinned ? t('unpin') : t('pin'),
    favorite: favorite ? t('unfavorite') : t('favorite'),
    outline: withShortcut(noteEditor?.outlineOpen ? tOutline('close') : tOutline('open'), formatShortcutLabel(outlineShortcut, mac)),
    history: tHistory('title'),
    focus: withShortcut(tViewModes('focus'), focusModeShortcutLabel(mac)),
    info: t('info'),
    command: withShortcut(t('command'), paletteShortcut),
    undo: `${tTab('undo')} (${mod}Z)`,
    redo: `${tTab('redo')} (${mod}Shift+Z)`,
  }

  const toggleMark = (kind: NoteMarkKind) => {
    if (!notePath) return
    void useNoteMarksStore.getState().toggle(kind, workspaceKey, notePath).catch(error => {
      console.error('Failed to save note marks:', error)
    })
  }
  const openPalette = () => useAnywhereStore.getState().setPaletteOpen(true)
  const openHistory = () => emitter.emit('editor-open-version-history')
  const toggleOutline = () => noteEditor?.toggleOutline()
  const sendToCommander = async () => {
    if (!notePath || sending) return
    setSending(true)
    const done = pendingDone
    try {
      const outcome = await sendNoteToCommander(notePath, t('saveBeforeSendFailed'), done?.journal === true)
      if (done && outcome !== 'empty') {
        // 「完成」：交出去之後這篇就是一般筆記。
        usePendingDoneStore.getState().clear(notePath)
        toast.success(done.journal ? t('doneJournalSent') : t('doneSent'))
      } else if (outcome === 'added') toast.success(t('sentToCommander'))
      else if (outcome === 'versioned') toast.success(t('sentNewVersion'))
      else if (outcome === 'unchanged') toast(t('alreadySent'))
      else toast(t('emptyNote'))
    } catch (error) {
      console.error('Failed to send note to commander:', error)
      toast.error(t('sendFailed'), { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSending(false)
    }
  }

  return (
    <TooltipProvider>
      <Popover open={infoOpen} onOpenChange={setInfoOpen}>
        <div
          data-focus-hide
          ref={rootRef}
          role="toolbar"
          aria-label={t('label')}
          aria-orientation="horizontal"
          className={cn(
            'z-20 flex items-center gap-0.5 text-muted-ink',
            isNote ? 'shrink-0 flex-wrap justify-end px-3 pt-2 pb-1' : 'absolute top-2 right-3',
          )}
          data-testid="editor-note-toolbar"
          {...roving}
        >
          <ToolbarButton label={labels.back} icon={<ArrowLeft />} disabled={!canGoBack} onClick={() => onNavigate('back')} />
          <ToolbarButton label={labels.forward} icon={<ArrowRight />} disabled={!canGoForward} onClick={() => onNavigate('forward')} />

          {isNote ? (
            <>
              <ToolbarDivider />
              <ToolbarButton label={labels.find} icon={<TextSearch />} onClick={() => emitter.emit('editor-search-trigger')} />
              <TagsButton editor={noteEditor?.editor ?? null} label={t('tags')} />
              <ToolbarButton label={labels.pin} icon={<ArrowUpToLine />} pressed={pinned} onClick={() => toggleMark('pinned')} />
              <ToolbarButton label={labels.favorite} icon={<Heart />} pressed={favorite} onClick={() => toggleMark('favorites')} />
              <ProjectArchiveItem key={editorKey(noteEditor?.editor ?? null)} editor={noteEditor?.editor ?? null} notePath={notePath} />
              <RecordExtractItem key={`extract-${editorKey(noteEditor?.editor ?? null)}`} editor={noteEditor?.editor ?? null} notePath={notePath} />
              {pendingDone ? (
                <DoneButton label={t('done')} hint={t('doneHint')} disabled={sending} onClick={() => void sendToCommander()} />
              ) : (
                <ToolbarButton label={t('sendToCommander')} icon={<Send />} disabled={sending} onClick={() => void sendToCommander()} />
              )}
            </>
          ) : null}

          <ToolbarDivider />
          {compact ? (
            <DropdownMenu>
              <ToolbarButton
                label={t('more')}
                icon={<Ellipsis />}
                wrap={button => <PopoverAnchor asChild><DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger></PopoverAnchor>}
              />
              <DropdownMenuContent
                align="end"
                collisionPadding={8}
                onCloseAutoFocus={event => {
                  // 從選單開「筆記資訊」：等選單收完、焦點歸位後再開，否則焦點回到「⋯」會把剛開的資訊框關掉。
                  if (!openInfoAfterMenuRef.current) return
                  openInfoAfterMenuRef.current = false
                  event.preventDefault()
                  setInfoOpen(true)
                }}
              >
                {isNote ? (
                  <>
                    <DropdownMenuLabel>{t('width')}</DropdownMenuLabel>
                    <WidthRadioItems />
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem checked={focusMode} onSelect={() => useEditorFocusStore.getState().toggleFocusMode()}>
                      <Focus />{tViewModes('focus')}<DropdownMenuShortcut>{focusModeShortcutLabel(mac)}</DropdownMenuShortcut>
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuCheckboxItem checked={Boolean(noteEditor?.outlineOpen)} disabled={!noteEditor} onSelect={toggleOutline}>
                      <ListTree />{tOutline('title')}
                      {formatShortcutLabel(outlineShortcut, mac) ? <DropdownMenuShortcut>{formatShortcutLabel(outlineShortcut, mac)}</DropdownMenuShortcut> : null}
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuItem onSelect={openHistory}><History />{labels.history}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => { openInfoAfterMenuRef.current = true }}><FileText />{labels.info}</DropdownMenuItem>
                  </>
                ) : null}
                <DropdownMenuItem onSelect={openPalette}><SquareSlash />{t('command')}<DropdownMenuShortcut>{paletteShortcut}</DropdownMenuShortcut></DropdownMenuItem>
                {showEditorUndoRedo ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={!canUndo} onSelect={() => runUndoRedo(false)}><Undo2 />{tTab('undo')}<DropdownMenuShortcut>{`${mod}Z`}</DropdownMenuShortcut></DropdownMenuItem>
                    <DropdownMenuItem disabled={!canRedo} onSelect={() => runUndoRedo(true)}><Redo2 />{tTab('redo')}<DropdownMenuShortcut>{`${mod}Shift+Z`}</DropdownMenuShortcut></DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <>
              {isNote ? (
                <>
                  <WidthButton label={t('width')} />
                  <ToolbarButton label={labels.focus} icon={<Focus />} pressed={focusMode} onClick={() => useEditorFocusStore.getState().toggleFocusMode()} />
                  <ToolbarButton label={labels.outline} icon={<ListTree />} pressed={Boolean(noteEditor?.outlineOpen)} disabled={!noteEditor} onClick={toggleOutline} />
                  <ToolbarButton label={labels.history} icon={<History />} onClick={openHistory} />
                  <ToolbarButton label={labels.info} icon={<FileText />} wrap={button => <PopoverTrigger asChild>{button}</PopoverTrigger>} />
                </>
              ) : null}
              <ToolbarButton label={labels.command} icon={<SquareSlash />} onClick={openPalette} />
              {showEditorUndoRedo ? (
                <>
                  <ToolbarDivider />
                  <ToolbarButton label={labels.undo} icon={<Undo2 />} disabled={!canUndo} onClick={() => runUndoRedo(false)} />
                  <ToolbarButton label={labels.redo} icon={<Redo2 />} disabled={!canRedo} onClick={() => runUndoRedo(true)} />
                </>
              ) : null}
            </>
          )}
        </div>
        {isNote && infoOpen ? <NoteInfoContent path={notePath} editor={noteEditor?.editor ?? null} /> : null}
      </Popover>
    </TooltipProvider>
  )
}

/**
 * 「送給指揮官」送出的內容：畫面上的這篇筆記。先把編輯器還在等的修改存進檔案（視覺編輯器有 500 ms 的序列化計時，
 * 加上文章存檔佇列；和切換檔案、移到新視窗前同一套），再讀筆記庫裡的檔案送出。存不進去就不送，讓按鈕顯示失敗。
 */
async function sendNoteToCommander(path: string, saveFailed: string, journal = false) {
  const [{ default: useArticleStore }, { prepareActiveEditorDeactivationDurably }, { readNote }, { sendNoteToCommander: send }] = await Promise.all([
    import('@/stores/article'),
    import('@/lib/editor-deactivation'),
    import('@/lib/daily/note-io'),
    import('@/lib/workbench/actions'),
  ])
  if (useArticleStore.getState().activeFilePath === path && !await prepareActiveEditorDeactivationDurably(path)) throw new Error(saveFailed)
  await useArticleStore.getState().flushPendingArticleSavesForPaths([path])
  return send({ path, content: (await readNote(path)) ?? '', ...(journal ? { journal: true } : {}) })
}

/** frontmatter 節點的原文；沒有 frontmatter 時回傳 null。 */
const editorKeys = new WeakMap<Editor, number>()
let nextEditorKey = 1
/** 每個編輯器實例一個固定 key：換了編輯器（換篇）時重新掛載，不沿用上一篇讀到的 frontmatter。 */
function editorKey(editor: Editor | null): string {
  if (!editor) return 'none'
  if (!editorKeys.has(editor)) editorKeys.set(editor, nextEditorKey++)
  return `editor-${editorKeys.get(editor)}`
}

/** Fork（almanac ALMNC-89）：專案筆記才出現的「結束專案…／取消封存」；從編輯器讀 frontmatter 與第一個 H1。 */
function ProjectArchiveItem({ editor, notePath }: { editor: Editor | null, notePath: string }) {
  const state = useEditorState({
    editor,
    selector: ctx => {
      let heading = ''
      ctx.editor?.state.doc.forEach(node => {
        if (!heading && node.type.name === 'heading' && node.attrs.level === 1) heading = node.textContent
      })
      return { raw: frontmatterRawOf(ctx.editor), heading }
    },
  })
  if (!notePath || !state?.raw) return null
  return <ProjectArchiveButton notePath={notePath} raw={state.raw} heading={state.heading} />
}

/** Fork（almanac ALMNC-90）：紀錄筆記（type: log／record）才出現的「送給指揮官萃取」；從編輯器讀 frontmatter。 */
function RecordExtractItem({ editor, notePath }: { editor: Editor | null, notePath: string }) {
  const raw = useEditorState({ editor, selector: ctx => frontmatterRawOf(ctx.editor) })
  if (!notePath || !raw) return null
  return <RecordExtractButton notePath={notePath} raw={raw} />
}

function frontmatterRawOf(editor: Editor | null): string | null {
  const first = editor?.state.doc.firstChild
  return first?.type.name === 'frontmatter' ? String(first.attrs.raw ?? '') : null
}

function TagsButton({ editor, label }: { editor: Editor | null, label: string }) {
  const t = useTranslations('editor.noteToolbar')
  const tProperties = useTranslations('properties')
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [types, setTypes] = useState<Record<string, PropertyType>>({})
  const inputRef = useRef<HTMLInputElement>(null)
  const state = useEditorState({
    editor,
    selector: ctx => ({
      raw: frontmatterRawOf(ctx.editor),
      editable: Boolean(ctx.editor?.isEditable),
      // LLM Wiki 筆記開頭是唯讀的 wiki metadata，不另外插一段 frontmatter。
      wiki: ctx.editor?.state.doc.firstChild?.type.name === WIKI_METADATA_NODE_NAME,
    }),
  })
  const raw = state?.raw ?? null
  const { tags, editable: tagsEditable } = useMemo(() => readFrontmatterTags(raw, types), [raw, types])
  const canEdit = Boolean(editor) && Boolean(state?.editable) && tagsEditable && !state?.wiki

  useEffect(() => {
    if (!open) return
    let current = true
    void loadObsidianPropertyTypes().then(value => { if (current) setTypes(value) }).catch(() => undefined)
    return () => { current = false }
  }, [open])
  useEffect(() => { if (!open) setDraft('') }, [open])

  const write = (next: string[]) => {
    if (!editor || editor.isDestroyed) return false
    try {
      const currentRaw = frontmatterRawOf(editor)
      const plan = planTagsWrite(currentRaw, next, types)
      if (plan.kind === 'update') {
        const first = editor.state.doc.firstChild
        if (!first) return false
        editor.chain().command(({ tr }) => {
          tr.setNodeMarkup(0, undefined, { ...first.attrs, raw: plan.raw })
          return true
        }).run()
      } else if (plan.kind === 'insert') {
        editor.chain().insertContentAt(0, { type: 'frontmatter', attrs: { raw: plan.raw } }).run()
      }
      return true
    } catch (error) {
      toast.error(tProperties('saveFailed'), { description: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  const commitDraft = () => {
    const next = addTag(tags, draft)
    if (next.length === tags.length) { setDraft(''); return }
    if (write(next)) setDraft('')
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ToolbarButton
        label={label}
        icon={<Hash />}
        disabled={!editor}
        wrap={button => <PopoverTrigger asChild>{button}</PopoverTrigger>}
      />
      <PopoverContent
        align="end"
        className="w-64 gap-2"
        onOpenAutoFocus={event => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <p className="text-xs font-medium text-muted-ink">{label}</p>
        {tags.length ? (
          <ul className="flex flex-wrap gap-1" aria-label={label}>
            {tags.map((tag, index) => (
              <li key={`${index}:${tag}`} className="inline-flex max-w-full items-center gap-1 rounded-(--r) bg-hover px-2 py-0.5 text-xs font-medium text-ink">
                <span className="break-all">#{tag}</span>
                {canEdit ? (
                  <button
                    type="button"
                    aria-label={t('removeTag', { tag })}
                    className="-my-0.5 -mr-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded-(--r) text-muted-ink outline-none hover:text-ink focus-visible:ring-1 focus-visible:ring-ink/60"
                    onClick={() => { write(removeTagAt(tags, index)) }}
                  ><X className="size-3" aria-hidden /></button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-faint">{t('noTags')}</p>
        )}
        {canEdit ? (
          <Input
            ref={inputRef}
            value={draft}
            placeholder={t('addTag')}
            aria-label={t('addTag')}
            className="h-7 text-sm"
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              commitDraft()
            }}
          />
        ) : editor && !tagsEditable ? (
          <p className="text-xs text-muted-ink">{t('tagsReadOnly')}</p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

interface FileTimes { created: number | null, modified: number | null }

function NoteInfoContent({ path, editor }: { path: string, editor: Editor | null }) {
  const t = useTranslations('editor.noteToolbar')
  // ALMNC-43.12：根目錄的筆記，資料夾欄顯示筆記庫名稱（和側欄檔案樹標題同一個）。
  const vaultName = useVaultName()
  const tStats = useTranslations('settings.editor.stats')
  const locale = useLocale()
  const [times, setTimes] = useState<FileTimes | null>(null)

  useEffect(() => {
    let current = true
    setTimes(null)
    void (async () => {
      try {
        const [{ stat }, options] = await Promise.all([import('@tauri-apps/plugin-fs'), getFilePathOptions(path)])
        const info = options.baseDir ? await stat(options.path, { baseDir: options.baseDir }) : await stat(options.path)
        if (current) setTimes({ created: info.birthtime?.getTime() ?? null, modified: info.mtime?.getTime() ?? null })
      } catch {
        if (current) setTimes({ created: null, modified: null })
      }
    })()
    return () => { current = false }
  }, [path])

  const statistics = getEditorStatistics(editor && !editor.isDestroyed ? editor.state.doc.textContent : '')
  const formatTime = (value: number | null | undefined) => (
    value ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value) : '—'
  )
  const fileName = path.replace(/\\/g, '/').split('/').pop() ?? path
  const folder = noteFolder(path)
  const rows: Array<[string, string]> = [
    [t('infoFileName'), fileName],
    [t('infoFolder'), folder || vaultName],
    [t('infoCreated'), times ? formatTime(times.created) : '…'],
    [t('infoModified'), times ? formatTime(times.modified) : '…'],
    [t('infoLength'), `${tStats('characters', { count: statistics.characters })} · ${tStats('readingTime', { count: statistics.readingMinutes })}`],
  ]

  return (
    <PopoverContent align="end" className="w-72 gap-2">
      <p className="text-xs font-medium text-muted-ink">{t('info')}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-ink">{label}</dt>
            <dd className="min-w-0 break-all text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </PopoverContent>
  )
}
