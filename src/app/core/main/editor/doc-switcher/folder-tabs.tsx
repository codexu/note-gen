'use client'

// Fork（almanac ALMNC-97.2／97.9）：樣式 B「資料夾標籤」，傳統分頁作法。標題橫排一列，
// 順序是開啟順序（固定的在最左），切換時標籤不移動（decision-2）。
// 目前這張的資料夾底板和內容接在一起；切換時底板滑到新標籤，內容往同一個方向淡入。
// 放不下時標籤先縮窄，再改成橫向捲動，目前這張自動捲進可見範圍；「全部 N」選單可以直接跳到任一張。
// 系統開啟「減少動態效果」時不做動畫。
import { useLayoutEffect, useRef, useState, type WheelEvent } from 'react'
import { Check, ChevronDown, Pin, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { TabInfo } from '../tab-bar'
import type { DocSwitcherActions, DocSwitcherViewProps } from './doc-switcher'
import { folderTabsOverflow } from './recency'
import { tabIcon, tabTitle } from './tab-meta'
import { TabContextMenu } from './tab-context-menu'
import { prefersReducedMotion, TAB_SLIDE_MS } from './motion'

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

/** 把標籤捲進標籤列的可見範圍，左右各留一點空間。只動標籤列自己，不捲到外層。 */
function revealTab(list: HTMLElement, tab: HTMLElement, smooth: boolean) {
  const max = tab.offsetLeft - 12
  const min = tab.offsetLeft + tab.offsetWidth + 12 - list.clientWidth
  const left = Math.max(0, Math.min(max, Math.max(min, list.scrollLeft)))
  if (left === list.scrollLeft) return
  if (smooth && typeof list.scrollTo === 'function') list.scrollTo({ left, behavior: 'smooth' })
  else list.scrollLeft = left
}

export function FolderTabsSwitcher({ tabs, activeTabId, cycleTargetId, onWheel, children, hideRow = false, ...actions }: DocSwitcherViewProps & { hideRow?: boolean }) {
  const { onSwitch, onClose } = actions
  const t = useTranslations('editor.docSwitcher')
  const rowRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const indicatorRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const placed = useRef<{ left: number, width: number } | null>(null)
  const ids = tabs.map(tab => tab.id)
  const order = ids.join('\n')
  const previous = useRef({ activeTabId, ids })
  const [rowWidth, setRowWidth] = useState(0)
  const overflowing = folderTabsOverflow(rowWidth, tabs.length)

  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    setRowWidth(row.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setRowWidth(row.clientWidth))
    observer.observe(row)
    return () => observer.disconnect()
  }, [])

  // 把底板放到目前這張下面。只有換篇時滑過去；關閉分頁、視窗縮放造成的位移直接就位。
  useLayoutEffect(() => {
    const switched = previous.current.activeTabId !== activeTabId
    const before = previous.current
    previous.current = { activeTabId, ids: order.split('\n') }
    const animate = !prefersReducedMotion()

    const indicator = indicatorRef.current
    const el = tabRefs.current.get(activeTabId)
    if (indicator) {
      if (!el) {
        indicator.style.opacity = '0'
        placed.current = null
      } else {
        const next = { left: el.offsetLeft, width: el.offsetWidth }
        const last = placed.current
        // 位置沒變就不重寫，免得打斷正在進行的滑動
        if (!last || last.left !== next.left || last.width !== next.width) {
          indicator.style.transition = switched && animate && last
            ? `transform ${TAB_SLIDE_MS}ms ${EASE}, width ${TAB_SLIDE_MS}ms ${EASE}`
            : 'none'
          indicator.style.transform = `translateX(${next.left}px)`
          indicator.style.width = `${next.width}px`
          indicator.style.opacity = '1'
          placed.current = next
        }
      }
    }

    // 內容往切換方向淡入：往右邊的分頁切就從右邊進來（新開的分頁排在最右，也算往右）。
    // 用 Web Animations，結束後不會在容器上留下 transform（TipTap 浮動選單靠它定位）。
    if (switched && animate) {
      const from = before.ids.indexOf(before.activeTabId)
      const to = before.ids.indexOf(activeTabId)
      const offset = to < 0 || to > from ? 16 : -16
      contentRef.current?.animate?.(
        [{ opacity: 0.4, transform: `translateX(${offset}px)` }, { opacity: 1, transform: 'none' }],
        { duration: TAB_SLIDE_MS, easing: EASE },
      )
    }
  }, [activeTabId, order, rowWidth])

  // 目前這張（按住 ⌃ 選卡時是選到的那張）捲進可見範圍
  useLayoutEffect(() => {
    const list = listRef.current
    const el = tabRefs.current.get(cycleTargetId ?? activeTabId)
    if (list && el) revealTab(list, el, !prefersReducedMotion())
  }, [activeTabId, cycleTargetId, order, rowWidth])

  // 放得下時左右滑是切換分頁；放不下時左右滑交給瀏覽器捲標籤列，滑鼠的上下滾輪也換成左右捲。
  const handleWheel = (event: WheelEvent) => {
    if (!overflowing) {
      onWheel(event)
      return
    }
    if (listRef.current && Math.abs(event.deltaY) > Math.abs(event.deltaX)) listRef.current.scrollLeft += event.deltaY
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={rowRef} className="relative z-10 flex h-[34px] shrink-0 items-end pr-2" data-doc-switcher-row onWheel={handleWheel} hidden={hideRow}>
        <div
          ref={listRef}
          role="tablist"
          aria-label={t('label')}
          className="relative flex h-full min-w-0 flex-1 items-end gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain pl-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-doc-switcher="folder"
          onKeyDown={(event) => {
            // 標籤之間用方向鍵移動焦點（WAI-ARIA tabs），Enter／空白鍵切換
            const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 }
            const step = keys[event.key]
            const current = ids.findIndex(id => tabRefs.current.get(id) === document.activeElement)
            if (current < 0) return
            let target = -1
            if (step) target = (current + step + ids.length) % ids.length
            else if (event.key === 'Home') target = 0
            else if (event.key === 'End') target = ids.length - 1
            if (target < 0) return
            event.preventDefault()
            tabRefs.current.get(ids[target])?.focus()
          }}
        >
          <div
            ref={indicatorRef}
            aria-hidden
            data-doc-switcher-indicator
            className="pointer-events-none absolute bottom-0 left-0 z-[1] h-[31px] rounded-t-[9px] border border-b-0 border-border bg-card opacity-0"
          />
          {tabs.map((tab, index) => (
            <FolderTab
              key={tab.id}
              actions={actions}
              tab={tab}
              index={index}
              total={tabs.length}
              active={tab.id === activeTabId}
              targeted={tab.id === cycleTargetId}
              register={(el) => { if (el) tabRefs.current.set(tab.id, el); else tabRefs.current.delete(tab.id) }}
              onSwitch={onSwitch}
              onClose={onClose}
            />
          ))}
        </div>
        {overflowing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="mb-1 ml-1 flex shrink-0 items-center gap-0.5 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {t('allTabs', { count: tabs.length })}
                <ChevronDown className="size-3" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[60vh] w-64 overflow-y-auto">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t('allTabsHeading')}</DropdownMenuLabel>
              {tabs.map(tab => {
                const Icon = tabIcon(tab)
                const current = tab.id === activeTabId
                return (
                  <DropdownMenuItem key={tab.id} aria-current={current || undefined} onSelect={() => { if (!current) onSwitch(tab.id) }}>
                    <Icon className="size-3.5" aria-hidden />
                    <span className="truncate">{tabTitle(tab)}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      {tab.pinned && <Pin className="size-3 text-primary" aria-label={t('pinned')} />}
                      {current && <Check className="size-3.5" aria-hidden />}
                    </span>
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div ref={contentRef} className="relative -mt-px flex min-h-0 min-w-0 flex-1 flex-col border-t border-border bg-card">
        {children}
      </div>
    </div>
  )
}

function FolderTab({ tab, index, total, active, targeted, register, onSwitch, onClose, actions }: {
  tab: TabInfo
  actions: DocSwitcherActions
  index: number
  total: number
  active: boolean
  targeted: boolean
  register: (el: HTMLDivElement | null) => void
  onSwitch: (tabId: string) => void
  onClose: (tabId: string) => void
}) {
  const t = useTranslations('editor.docSwitcher')
  const Icon = tabIcon(tab)
  const title = tabTitle(tab)
  return (
    <TabContextMenu tab={tab} actions={actions}>
    <div
      ref={register}
      role="tab"
      aria-selected={active}
      aria-label={`${title}，${t('position', { index: index + 1, total })}`}
      tabIndex={active ? 0 : -1}
      title={tab.path || title}
      data-cycle-target={targeted || undefined}
      onClick={() => { if (!active) onSwitch(tab.id) }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSwitch(tab.id)
        }
      }}
      className={cn(
        // 標籤本身不能有 z-index 或 transform：灰底、滑動底板、文字要分三層疊（0／1／2）
        'group relative flex h-[30px] min-w-[110px] shrink grow-0 basis-[150px] cursor-pointer select-none items-center px-3 text-xs outline-none',
        'transition-colors duration-200 motion-reduce:transition-none',
        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <span
        aria-hidden
        className="absolute inset-x-0 bottom-px top-[3px] z-0 rounded-t-[9px] border border-b-0 border-border bg-muted transition-colors group-hover:bg-accent motion-reduce:transition-none"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-px top-0 z-[3] rounded-t-[9px] group-focus-visible:ring-1 group-focus-visible:ring-inset group-focus-visible:ring-ring group-data-[cycle-target=true]:ring-2 group-data-[cycle-target=true]:ring-inset group-data-[cycle-target=true]:ring-primary"
      />
      <span className="relative z-[2] flex min-w-0 flex-1 items-center gap-1.5">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className={cn('min-w-0 flex-1 truncate', tab.preview && 'italic')}>{title}</span>
        {tab.pinned
          ? <Pin className="size-3 shrink-0 text-primary" aria-label={t('pinned')} />
          : active && (
            <button
              type="button"
              className="-mr-1 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={t('close', { name: title })}
              onClick={(event) => { event.stopPropagation(); onClose(tab.id) }}
            >
              <X className="size-3" />
            </button>
          )}
      </span>
    </div>
    </TabContextMenu>
  )
}
