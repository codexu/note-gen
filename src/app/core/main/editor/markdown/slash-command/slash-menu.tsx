'use client'

import { useCallback, useEffect, useId, useMemo, useState, forwardRef, useImperativeHandle, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { type Range } from '@tiptap/core'
import { type Editor } from '@tiptap/react'
import { useTranslations } from 'next-intl'
import { ArrowUp, ArrowDown, ArrowLeft, Pin, PinOff, ChevronRight, CornerDownLeft, Search } from 'lucide-react'
import { SlashCommandItem, suggestionItems, filterItems, commandKey, commandSyntax } from './suggestion'
import { cn } from '@/lib/utils'
import {
  executePluginUserCommand,
} from '@/lib/plugins/command-registry'
import { PluginIcon } from '@/components/plugins/plugin-icon'
import { usePluginEditorCommands } from '@/components/plugins/use-plugin-editor-commands'
import { toast } from '@/hooks/use-toast'

// Older versions only wrote this list after a manual edit.
const pinnedKey = 'notegen.editor.commonCommands'
const usageKey = 'notegen.editor.commandUsage'
const defaultCommands = ['h1', 'h2', 'bullet', 'task', 'table', 'code', 'inline-math', 'image']

type CommandUsage = { key: string; count: number }

function readPinnedCommands(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(pinnedKey) ?? 'null')
    if (Array.isArray(saved)) return [...new Set(saved.filter((key): key is string => typeof key === 'string'))]
  } catch { /* Storage can be unavailable in a private webview. */ }
  return []
}

function readUsage(): CommandUsage[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(usageKey) ?? 'null')
    if (Array.isArray(saved)) {
      return saved.filter((entry): entry is CommandUsage =>
        typeof entry?.key === 'string' && Number.isSafeInteger(entry.count) && entry.count > 0)
    }
  } catch { /* Ranking is optional. */ }
  return []
}

function recordUsage(key: string) {
  if (!key) return
  const usage = readUsage()
  const count = (usage.find(entry => entry.key === key)?.count ?? 0) + 1
  // A stable sort keeps the most recent command first when counts tie.
  const next = [{ key, count }, ...usage.filter(entry => entry.key !== key)]
  next.sort((a, b) => b.count - a.count)
  try { localStorage.setItem(usageKey, JSON.stringify(next)) } catch { /* Storage unavailable. */ }
}

function commonItems(items: SlashCommandItem[], pinned: string[], usage: CommandUsage[]) {
  const available = new Map(items.map(item => [commandKey(item), item]))
  const result = new Map<string, SlashCommandItem>()
  const add = (key: string) => {
    if (result.has(key)) return
    // Language-specific code blocks only exist as search results.
    const item = key.startsWith('code:')
      ? filterItems(items, key.slice(5)).find(candidate => commandKey(candidate) === key)
      : available.get(key)
    if (item) result.set(key, item)
  }
  pinned.forEach(add)
  const limit = result.size + defaultCommands.length
  for (const { key } of usage) {
    if (result.size >= limit) break
    add(key)
  }
  for (const key of defaultCommands) {
    if (result.size >= defaultCommands.length) break
    add(key)
  }
  return [...result.values()]
}

interface SlashMenuProps {
  editor: Editor
  range: Range
  clientRect?: DOMRect | null
  query: string
  onSelectItem?: (item: SlashCommandItem) => void
}

export interface SlashMenuRef {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

export const SlashMenu = forwardRef<SlashMenuRef, SlashMenuProps>(({ editor, range, query, onSelectItem }, ref) => {
  const t = useTranslations('editor.slashCommand')
  const labels = useTranslations('editor.controls')
  const listId = useId()
  const [pinnedKeys, setPinnedKeys] = useState(readPinnedCommands)
  // Each menu session gets a snapshot so navigation never reorders the open menu.
  const [usage] = useState(readUsage)
  const [grid, setGrid] = useState<{ rows: number; cols: number } | null>(null)
  const savePinned = (keys: string[]) => {
    setPinnedKeys(keys)
    try { localStorage.setItem(pinnedKey, JSON.stringify(keys)) } catch { /* Session only. */ }
  }
  const [filter, setFilter] = useState('')
  const search = onSelectItem ? filter : query
  const hasQuery = search.trim().length > 0
  const [column, setColumn] = useState<'groups' | 'commands'>('commands')
  const inGroups = !hasQuery && column === 'groups'
  const [selectedGroupIndex, setSelectedGroupIndex] = useState(0)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const groupRefs = useRef<(HTMLButtonElement | null)[]>([])
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null)
  const selectWithPointer = useCallback((event: ReactPointerEvent<HTMLButtonElement>, select: () => void) => {
    if (event.pointerType === 'touch') return
    const previous = pointerPositionRef.current
    const next = { x: event.clientX, y: event.clientY }
    pointerPositionRef.current = next
    if (previous?.x === next.x && previous.y === next.y) return
    select()
  }, [])
  const pluginCommands = usePluginEditorCommands('editor/slash', editor)

  // 构建翻译对象
  const translations = useMemo(() => ({
    groups: {
      ai: t('groups.ai'),
      heading: t('groups.heading'),
      list: t('groups.list'),
      block: t('groups.block'),
      align: t('groups.align'),
      embed: t('groups.embed'),
      math: t('groups.math'),
      chart: t('groups.chart'),
    },
    items: {
      continue: t('items.continue'),
      continueDesc: t('items.continueDesc'),
      generateSection: t('items.generateSection'),
      generateSectionDesc: t('items.generateSectionDesc'),
      summarize: t('items.summarize'),
      summarizeDesc: t('items.summarizeDesc'),
      customInstruction: t('items.customInstruction'),
      customInstructionDesc: t('items.customInstructionDesc'),
      heading1: t('items.heading1'),
      heading1Desc: t('items.heading1Desc'),
      heading2: t('items.heading2'),
      heading2Desc: t('items.heading2Desc'),
      heading3: t('items.heading3'),
      heading3Desc: t('items.heading3Desc'),
      heading4: t('items.heading4'),
      heading4Desc: t('items.heading4Desc'),
      heading5: t('items.heading5'),
      heading5Desc: t('items.heading5Desc'),
      heading6: t('items.heading6'),
      heading6Desc: t('items.heading6Desc'),
      bulletList: t('items.bulletList'),
      bulletListDesc: t('items.bulletListDesc'),
      orderedList: t('items.orderedList'),
      orderedListDesc: t('items.orderedListDesc'),
      taskList: t('items.taskList'),
      taskListDesc: t('items.taskListDesc'),
      image: t('items.image'),
      generateImage: t('items.generateImage'),
      imageDesc: t('items.imageDesc'),
      file: t('items.file'),
      fileDesc: t('items.fileDesc'),
      table: t('items.table'),
      tableDesc: t('items.tableDesc'),
      blockquote: t('items.blockquote'),
      blockquoteDesc: t('items.blockquoteDesc'),
      codeBlock: t('items.codeBlock'),
      codeBlockDesc: t('items.codeBlockDesc'),
      divider: t('items.divider'),
      dividerDesc: t('items.dividerDesc'),
      inlineMath: t('items.inlineMath'),
      inlineMathDesc: t('items.inlineMathDesc'),
      blockMath: t('items.blockMath'),
      blockMathDesc: t('items.blockMathDesc'),
      flowchart: t('items.flowchart'),
      flowchartDesc: t('items.flowchartDesc'),
      sequence: t('items.sequence'),
      sequenceDesc: t('items.sequenceDesc'),
      gantt: t('items.gantt'),
      ganttDesc: t('items.ganttDesc'),
      classDiagram: t('items.classDiagram'),
      classDiagramDesc: t('items.classDiagramDesc'),
      stateDiagram: t('items.stateDiagram'),
      stateDiagramDesc: t('items.stateDiagramDesc'),
      pie: t('items.pie'),
      pieDesc: t('items.pieDesc'),
      erDiagram: t('items.erDiagram'),
      erDiagramDesc: t('items.erDiagramDesc'),
      journey: t('items.journey'),
      journeyDesc: t('items.journeyDesc'),
    },
    fileInsert: {
      failed: t('fileInsert.failed'),
    },
  }), [t])

  // 分组顺序
  const groupOrder = useMemo(() => [
    translations.groups.heading,
    translations.groups.list,
    translations.groups.block,
    translations.groups.align,
    translations.groups.embed,
    translations.groups.math,
    translations.groups.chart,
    translations.groups.ai,
  ], [translations.groups])

  const items = useMemo(() => {
    const pluginItems: SlashCommandItem[] = pluginCommands.filter(command => !command.disabled).map((command) => ({
      id: command.id,
      title: command.title,
      description: command.description,
      icon: <PluginIcon name={command.icon} className="size-4" />,
      group: command.group ?? command.pluginName,
      searchTerms: [command.id, command.pluginName, ...(command.keywords ?? [])],
      command: ({ editor: targetEditor, range: targetRange }) => {
        targetEditor.chain().focus().deleteRange(targetRange).run()
        document.dispatchEvent(new CustomEvent('slash-command-hide'))
        void executePluginUserCommand(command.id).catch((error) => {
          toast({
            title: command.title,
            description: error instanceof Error ? error.message : String(error),
            variant: 'destructive',
          })
        })
      },
    }))
    return filterItems([...suggestionItems(translations, editor), ...pluginItems], search)
  }, [editor, pluginCommands, search, translations])

  const groupedItems = useMemo(() => {
    const groups: Record<string, SlashCommandItem[]> = Object.create(null)
    items.forEach((item) => {
      if (!groups[item.group]) {
        groups[item.group] = []
      }
      groups[item.group].push(item)
    })
    const ordered = Object.entries(groups).sort((a, b) => {
      const orderA = groupOrder.indexOf(a[0])
      const orderB = groupOrder.indexOf(b[0])
      if (orderA === -1 && orderB === -1) return 0
      if (orderA === -1) return 1
      if (orderB === -1) return -1
      return orderA - orderB
    })
    if (hasQuery) return ordered
    const quick = commonItems(items, pinnedKeys, usage)
    if (quick.length) ordered.unshift([labels('common'), quick])
    return ordered
  }, [items, groupOrder, hasQuery, labels, pinnedKeys, usage])

  const activeGroupIndex = Math.min(selectedGroupIndex, Math.max(groupedItems.length - 1, 0))
  const activeGroup = groupedItems[activeGroupIndex]
  const visibleItems = hasQuery ? items : activeGroup?.[1] ?? []

  useEffect(() => {
    setGrid(null)
    setColumn('commands')
    setSelectedGroupIndex(0)
    setSelectedIndex(0)
  }, [search])

  useEffect(() => {
    setSelectedGroupIndex((prev) => Math.min(prev, Math.max(groupedItems.length - 1, 0)))
  }, [groupedItems.length])

  useEffect(() => {
    setSelectedIndex((prev) => Math.min(prev, Math.max(visibleItems.length - 1, 0)))
  }, [visibleItems.length])

  // Scroll selected item into view when index changes
  useEffect(() => {
    const selectedRef = itemRefs.current[selectedIndex]
    if (selectedRef) {
      selectedRef.scrollIntoView({
        behavior: 'auto',
        block: 'nearest',
      })
    }
  }, [activeGroupIndex, search, selectedIndex, inGroups])

  useEffect(() => {
    groupRefs.current[activeGroupIndex]?.scrollIntoView({ behavior: 'auto', block: 'nearest' })
  }, [activeGroupIndex, inGroups])

  const selectGroup = useCallback((index: number) => {
    setColumn('groups')
    if (index === activeGroupIndex) return
    setSelectedGroupIndex(index)
    setSelectedIndex(0)
  }, [activeGroupIndex])

  const selectItem = useCallback(
    (item: SlashCommandItem | undefined) => {
      if (item && !editor.isDestroyed) {
        if (onSelectItem) {
          onSelectItem(item)
        } else {
          item.command({ editor, range })
        }
        recordUsage(commandKey(item))
      }
    },
    [editor, onSelectItem, range]
  )

  const current = visibleItems[selectedIndex]
  const currentKey = current && commandKey(current)
  const inCommon = !hasQuery && activeGroup?.[0] === labels('common')
  const pinned = currentKey ? pinnedKeys.indexOf(currentKey) : -1
  const togglePinned = () => {
    if (!currentKey) return
    const next = pinned < 0 ? [...pinnedKeys, currentKey] : pinnedKeys.filter(key => key !== currentKey)
    savePinned(next)
    if (inCommon) {
      const index = commonItems(items, next, usage).findIndex(item => commandKey(item) === currentKey)
      if (index >= 0) setSelectedIndex(index)
    }
  }
  const pinnedNeighbor = (step: number) => {
    const adjacent = visibleItems[selectedIndex + step]
    return adjacent ? pinnedKeys.indexOf(commandKey(adjacent)) : -1
  }
  const movePinned = (step: number) => {
    const other = pinnedNeighbor(step)
    if (pinned < 0 || other < 0) return
    const next = [...pinnedKeys]
    next[pinned] = pinnedKeys[other]
    next[other] = pinnedKeys[pinned]
    savePinned(next)
    setSelectedIndex(selectedIndex + step)
  }
  const insertTable = useCallback((rows: number, cols: number) => {
    if (!current) return
    selectItem({ ...current, command: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).insertTable({ rows, cols, withHeaderRow: true }).run()
    } })
    setGrid(null)
  }, [current, selectItem])

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      if (event.isComposing || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false
      const { key } = event
      if (grid) {
        if (key === 'Escape') setGrid(null)
        else if (key === 'Enter') insertTable(grid.rows, grid.cols)
        else if (key.startsWith('Arrow')) {
          const rows = grid.rows + Number(key === 'ArrowDown') - Number(key === 'ArrowUp')
          const cols = grid.cols + Number(key === 'ArrowRight') - Number(key === 'ArrowLeft')
          setGrid({ rows: Math.max(1, Math.min(6, rows)), cols: Math.max(1, Math.min(8, cols)) })
        } else return false
        return true
      }
      if (key === 'Enter') {
        if (event.shiftKey && !inGroups && currentKey === 'table') {
          setGrid({ rows: 3, cols: 3 })
          return true
        }
        if (inGroups) {
          setColumn('commands')
          return true
        }
        if (!visibleItems.length) return false
        if (!event.repeat) selectItem(visibleItems[selectedIndex])
        return true
      }
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        // Search has one column. Only the insert menu has its own editable input.
        if (hasQuery) return !(onSelectItem && event.target instanceof HTMLInputElement)
        setColumn(key === 'ArrowLeft' ? 'groups' : 'commands')
        return true
      }
      if (key !== 'ArrowUp' && key !== 'ArrowDown') return false
      const step = key === 'ArrowUp' ? -1 : 1
      if (inGroups && groupedItems.length) {
        selectGroup((activeGroupIndex + step + groupedItems.length) % groupedItems.length)
      } else if (visibleItems.length) {
        setSelectedIndex(index => (index + step + visibleItems.length) % visibleItems.length)
      }
      return true
    },
  }), [grid, insertTable, currentKey, activeGroupIndex, groupedItems.length, hasQuery, inGroups, onSelectItem, selectGroup, selectItem, selectedIndex, visibleItems])

  if (grid) return (
    <div className="editor-panel max-h-[inherit] w-[min(18rem,calc(100vw-1rem))] overflow-auto p-2"
      onMouseDown={event => event.preventDefault()}>
      <div className="mb-2 flex items-center gap-2 text-sm">
        <button type="button" autoFocus={!!onSelectItem} className="rounded-md p-1.5 hover:bg-accent" aria-label={labels('backToList')} onClick={() => setGrid(null)}><ArrowLeft className="size-4" /></button>
        {t('items.table')}<span className="ml-auto pr-1 tabular-nums" aria-live="polite">{labels('tableSize', grid)}</span>
      </div>
      <div className="grid grid-cols-8 gap-1">
        {Array.from({ length: 48 }, (_, i) => {
          const rows = Math.floor(i / 8) + 1
          const cols = i % 8 + 1
          return <button key={i} type="button" aria-label={labels('tableSize', { rows, cols })}
            className={cn('aspect-square rounded-sm border', rows <= grid.rows && cols <= grid.cols && 'border-primary/60 bg-primary/15')}
            onPointerEnter={() => setGrid({ rows, cols })} onClick={() => insertTable(rows, cols)} />
        })}
      </div>
    </div>
  )
  return (
    <div className="editor-panel flex max-h-[inherit] w-[min(26rem,calc(100vw-1rem))] flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm text-muted-foreground">
        <Search className="size-4 shrink-0" />
        {onSelectItem ? (
          <input
            autoFocus
            role="combobox"
            aria-controls={inGroups ? `${listId}-groups` : listId}
            aria-expanded="true"
            aria-activedescendant={inGroups && activeGroup ? `${listId}-group-${activeGroupIndex}` : current ? `${listId}-${selectedIndex}` : undefined}
            value={filter}
            onChange={event => setFilter(event.target.value)}
            placeholder={labels('filter')}
            aria-label={labels('filter')}
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none"
          />
        ) : (
          <span className={cn('min-w-0 flex-1 truncate', hasQuery && 'text-foreground')}>
            {hasQuery ? search : labels('filter')}
          </span>
        )}
        <kbd className="hidden text-xs sm:inline">Esc</kbd>
      </div>
      <div className="flex min-h-0 flex-1">
        {!hasQuery && (
          <div role="listbox" id={`${listId}-groups`} aria-label={t('categories')}
            className="w-[28%] shrink-0 space-y-0.5 overflow-auto overscroll-contain border-r bg-muted/30 p-1">
            {groupedItems.map(([group], index) => (
              <button
                key={group}
                type="button"
                ref={el => { groupRefs.current[index] = el }}
                id={`${listId}-group-${index}`}
                role="option"
                aria-selected={activeGroupIndex === index}
                className={cn(
                  'flex min-h-9 w-full items-center rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted aria-selected:font-medium aria-selected:text-foreground pointer-coarse:min-h-11',
                  inGroups && 'aria-selected:bg-accent aria-selected:text-accent-foreground',
                )}
                onMouseDown={event => event.preventDefault()}
                onClick={() => selectGroup(index)}
              >
                <span className="min-w-0 flex-1 truncate text-left">{group}</span>
                {activeGroupIndex === index && <ChevronRight className="size-3.5" />}
              </button>
            ))}
          </div>
        )}
        <div className="min-w-0 flex-1 overflow-auto overscroll-contain p-1" role="listbox" id={listId} aria-label={labels('insert')}>
          {!items.length && <p role="status" className="p-4 text-center text-sm text-muted-foreground">{labels('none')}</p>}
          {visibleItems.map((item, index) => (
            <button
              type="button"
              role="option"
              id={`${listId}-${index}`}
              aria-selected={!inGroups && index === selectedIndex}
              key={item.id ?? item.group + item.title}
              ref={el => { itemRefs.current[index] = el }}
              onMouseDown={event => event.preventDefault()}
              onPointerMove={event => selectWithPointer(event, () => {
                setColumn('commands')
                setSelectedIndex(index)
              })}
              onClick={() => {
                if (commandKey(item) === 'table') { setSelectedIndex(index); setGrid({ rows: 3, cols: 3 }) }
                else selectItem(item)
              }}
              className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] aria-selected:bg-accent aria-selected:text-accent-foreground pointer-coarse:min-h-11"
            >
              <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">{item.icon}</span>
              <span className="min-w-0 flex-1 truncate" style={/^h[1-6]$/.test(commandKey(item))
                ? { fontSize: 18 - Number(commandKey(item)[1]), fontWeight: Number(commandKey(item)[1]) < 4 ? 600 : 500 } : undefined}>{item.title}</span>
              {inCommon && pinnedKeys.includes(commandKey(item)) && <Pin className="size-3 text-muted-foreground" />}
              {!hasQuery && <kbd className="text-xs text-muted-foreground">{commandSyntax(item)}</kbd>}
              {hasQuery && <span className="max-w-[30%] truncate text-xs text-muted-foreground">{item.group}</span>}
              {!inGroups && index === selectedIndex && <CornerDownLeft className="size-3.5 text-muted-foreground" />}
            </button>
          ))}
        </div>
      </div>
      {current && (
        <div className="flex min-h-9 shrink-0 items-center gap-2 border-t px-2 text-xs text-muted-foreground"
          onMouseDown={event => event.preventDefault()}>
          <span className="min-w-0 flex-1 truncate">{inGroups ? activeGroup?.[0] : current.description || current.title}</span>
          {!inGroups && currentKey && <>
            {pinned >= 0 && inCommon && <>
              <button type="button" title={labels('moveEarlier')} aria-label={labels('moveEarlier')} className="rounded p-1.5 hover:bg-accent disabled:opacity-30"
                disabled={pinnedNeighbor(-1) < 0} onClick={() => movePinned(-1)}><ArrowUp className="size-3.5" /></button>
              <button type="button" title={labels('moveLater')} aria-label={labels('moveLater')} className="rounded p-1.5 hover:bg-accent disabled:opacity-30"
                disabled={pinnedNeighbor(1) < 0} onClick={() => movePinned(1)}><ArrowDown className="size-3.5" /></button>
            </>}
            <button type="button" className="rounded p-1.5 hover:bg-accent" title={labels(pinned < 0 ? 'pinItem' : 'unpinItem')}
              aria-label={labels(pinned < 0 ? 'pinItem' : 'unpinItem')}
              onClick={togglePinned}>
              {pinned < 0 ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
            </button>
          </>}
          <kbd aria-hidden="true" className="shrink-0">{currentKey === 'table' ? '⇧↵' : '↑ ↓'}</kbd>
          {!hasQuery && <span className="shrink-0">{inGroups ? '→ ' + t('commands') : '← ' + t('categories')}</span>}
        </div>
      )}
    </div>
  )
})

SlashMenu.displayName = 'SlashMenu'

export default SlashMenu
