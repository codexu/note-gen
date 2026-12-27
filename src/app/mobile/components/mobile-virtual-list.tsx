'use client'

import { defaultRangeExtractor, measureElement, observeElementRect, useVirtualizer, type Range } from '@tanstack/react-virtual'
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

type RowKey = string | number
export type ListPosition = { top: number; anchor?: RowKey; offset?: number; cursor?: number }
export type MobileListHandle = {
  isScrolling: () => boolean
  capture: () => ListPosition
  restore: (position?: ListPosition) => void
  reveal: (index: number) => void
}

interface Props<T> {
  api?: RefObject<MobileListHandle | null>
  items: readonly T[]
  itemKey: (item: T) => RowKey
  estimate: (item: T) => number
  renderItem: (item: T) => ReactNode
  sectionStart?: (item: T) => number
  pinnedKey?: RowKey | null
  inactive?: boolean
  onNearStart?: () => void
  onNearEnd?: () => void
  onWindowChange?: (start: number, end: number) => void | (() => void)
}

const OVERSCAN = 8
const useRowVirtualizer = useVirtualizer<HTMLElement, HTMLDivElement, RowKey>

// The virtualizer mutates in place. Snapshot its display values on every render
// so the list can memoize rows without caching a stale range or height.
function useRowWindow(options: Parameters<typeof useRowVirtualizer>[0]) {
  'use no memo'
  const list = useRowVirtualizer(options)
  const rows = list.getVirtualItems()
  return {
    list,
    rows,
    height: list.getTotalSize(),
    scrolling: list.isScrolling,
    first: list.range?.startIndex,
    last: list.range?.endIndex,
  }
}

// Range changes usually add one row. Keep the unchanged rows, including
// their event handlers and expensive file/record renderers, out of that work.
function VirtualRow<T>({ rowKey, index, top, item, renderItem, measure, onActive }: {
  rowKey: RowKey
  index: number
  top: number
  item: T
  renderItem: Props<T>['renderItem']
  measure: (element: HTMLDivElement | null) => void
  onActive: (key: RowKey) => void
}) {
  return (
    <div ref={measure} data-index={index}
      className="absolute inset-x-0 top-0" style={{ transform: `translateY(${top}px)` }}
      onFocusCapture={() => onActive(rowKey)}
      onClickCapture={event => {
        if (event.target instanceof Element && event.target.closest('[data-row-actions]')) onActive(rowKey)
      }}>
      {renderItem(item)}
    </div>
  )
}

const MemoRow = memo(VirtualRow) as typeof VirtualRow

// Direct child of a positioned scrolling element. Its preceding sibling holds
// the non-virtual search field, notices and other variable-height content.
export function MobileVirtualList<T>({
  api, items, itemKey, estimate, renderItem, sectionStart, pinnedKey, inactive, onWindowChange, onNearStart, onNearEnd,
}: Props<T>) {
  const body = useRef<HTMLDivElement>(null)
  const [margin, setMargin] = useState(0)
  const [actionKey, setActionKey] = useState<RowKey>()
  const keyAt = useCallback((index: number) => itemKey(items[index]), [items, itemKey])
  const sizeAt = useCallback((index: number) => estimate(items[index]), [items, estimate])
  const pinned = useMemo(() => {
    const key = pinnedKey ?? actionKey
    return key == null ? -1 : items.findIndex(item => itemKey(item) === key)
  }, [items, itemKey, pinnedKey, actionKey])

  const rangeExtractor = useCallback((range: Range) => {
    const indexes = defaultRangeExtractor(range)
    // Include the date above the overscan window even in a very long day.
    if (sectionStart && indexes.length) {
      const first = sectionStart(items[indexes[0]])
      if (first < indexes[0]) indexes.unshift(first)
    }
    if (pinned >= 0 && !indexes.includes(pinned)) {
      if (pinned < indexes[0]) indexes.unshift(pinned)
      else if (pinned > indexes[indexes.length - 1]) indexes.push(pinned)
      else indexes.splice(1, 0, pinned)
    }
    return indexes
  }, [items, pinned, sectionStart])

  const { list, rows, height, scrolling, first, last } = useRowWindow({
    count: items.length,
    getScrollElement: () => body.current?.parentElement ?? null,
    getItemKey: keyAt,
    estimateSize: sizeAt,
    scrollMargin: margin,
    overscan: OVERSCAN,
    // The overscan buffer lets React batch range changes during a fling.
    useFlushSync: false,
    rangeExtractor,
    // The writing tab stays mounted under the editor and can become
    // display:none. Ignore hidden geometry, including zero-height rows.
    observeElementRect: (instance, notify) => observeElementRect(instance, rect => {
      if (rect.height && rect.width) notify(rect)
    }),
    measureElement: (element, entry, instance) => {
      const size = measureElement(element, entry, instance)
      if (size) return size
      const index = instance.indexFromElement(element)
      return instance.itemSizeCache.get(keyAt(index)) ?? sizeAt(index)
    },
  })

  useLayoutEffect(() => {
    const node = body.current
    const root = node?.parentElement
    if (!node || !root) return
    const update = () => {
      if (root.clientHeight) setMargin(node.offsetTop)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    if (node.previousElementSibling) observer.observe(node.previousElementSibling)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (inactive || scrolling || first == null || last == null || !onWindowChange) return
    return onWindowChange(Math.max(0, first - OVERSCAN), Math.min(items.length, last + OVERSCAN + 1))
  }, [first, last, items.length, inactive, scrolling, onWindowChange])

  // A fling can cross several rows per frame. Only leaving the preload
  // zone (or replacing its page) should cancel a scheduled read.
  const nearStart = first != null && first <= OVERSCAN * 2
  const nearEnd = last != null && last + 1 >= items.length - OVERSCAN * 2
  const preload = nearStart && onNearStart ? onNearStart : nearEnd ? onNearEnd : undefined
  useEffect(() => {
    if (inactive || !preload) return
    // Let a prepend restore its anchor before acting on the previous range.
    const timer = window.setTimeout(preload, 24)
    return () => window.clearTimeout(timer)
  }, [inactive, preload, items])

  // Restore by identity plus the distance into the row. Estimates above it
  // can differ after remounting, particularly for image and todo records.
  useImperativeHandle(api, () => ({
    isScrolling: () => list.isScrolling,
    capture() {
      const top = Math.max(0, list.scrollElement?.scrollTop ?? 0)
      const row = list.getVirtualItemForOffset(top)
      return row && top >= row.start
        ? { top, anchor: row.key, offset: top - row.start }
        : { top }
    },
    restore(position?: ListPosition) {
      const root = list.scrollElement
      if (!root) return
      const index = position?.anchor == null ? -1 : items.findIndex(item => itemKey(item) === position.anchor)
      const row = list.measurementsCache[index]
      const top = row && body.current
        ? row.start - margin + body.current.offsetTop + (position?.offset ?? 0)
        : position?.top ?? 0
      if (Math.abs(root.scrollTop - top) >= 1) root.scrollTop = top
    },
    reveal(index: number) {
      if (index >= 0 && index < items.length) list.scrollToIndex(index, { align: 'center' })
    },
  }), [items, itemKey, list, margin])

  return (
    <div ref={body} className="relative" style={{ height, overflowAnchor: 'none' }}>
      {rows.map((row, slot) => {
        const item = items[row.index]
        const top = row.start - margin
        if (sectionStart && sectionStart(item) === row.index) {
          // A native sticky header is constrained by the next rendered day.
          // Measure only the label, not its containing block.
          let end = height
          for (let i = slot + 1; i < rows.length; i++) {
            const next = rows[i]
            if (sectionStart(items[next.index]) === next.index) {
              end = next.start - margin
              break
            }
          }
          return (
            <div key={row.key} className="pointer-events-none absolute inset-x-0 z-20" style={{ top, height: end - top }}>
              <div ref={list.measureElement} data-index={row.index} className="pointer-events-auto sticky top-0">
                {renderItem(item)}
              </div>
            </div>
          )
        }
        return (
          <MemoRow key={row.key} rowKey={row.key} index={row.index} top={top}
            measure={list.measureElement} onActive={setActionKey} item={item} renderItem={renderItem} />
        )
      })}
    </div>
  )
}
