'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useEventCallback } from 'usehooks-ts'
import { onForegroundIdle } from '../foreground'
import { recordQuery, RECORD_PAGE_SIZE } from '@/db/mobile-records'
import type { Mark } from '@/db/marks'
import useMarkStore, { mergeMarkPreviews, registerMobileRecordReader, type RecordFilters } from '@/stores/mark'
import type { ListPosition, MobileListHandle } from '../components/mobile-virtual-list'

type RecordWindow = {
  key: string
  query: ReturnType<typeof recordQuery>
  rows: Mark[]
  exactCount?: number
  newer: boolean
  older: boolean
  failed?: boolean
  position?: ListPosition
  target?: number
}

const empty: Mark[] = []
const positions = new Map<string, ListPosition>()
const capacity = RECORD_PAGE_SIZE * 5
const scrollingCapacity = capacity + RECORD_PAGE_SIZE * 2

export function useRecordPages(filters: RecordFilters, trash: boolean, active: boolean, attempt: number,
  api: RefObject<MobileListHandle | null>, pending: number | null, preview: boolean) {
  const key = useMemo(() => JSON.stringify([trash, filters]), [trash, filters])
  const initialQuery = useMemo(() => recordQuery(filters, trash), [filters, trash])
  const [data, setData] = useState<RecordWindow>()
  const current = data?.key === key ? data : undefined
  const query = current?.query ?? initialQuery
  const sequence = useRef(0)
  const busy = useRef(false)
  const restored = useRef<RecordWindow | undefined>(undefined)

  const remember = useEventCallback((dayCursors: ReadonlyMap<string, number>) => {
    if (!active || !current?.rows.length || !api.current) return
    const position = api.current.capture()
    // A day label can be the top row. Save a record cursor for re-entry too.
    if (typeof position.anchor === 'string') position.cursor = dayCursors.get(position.anchor)
    if (!positions.has(key) && positions.size >= 16) {
      const oldest = positions.keys().next().value
      if (oldest !== undefined) positions.delete(oldest)
    }
    positions.set(key, position)
  })

  const reload = useEventCallback(async (top = false) => {
    if (!active && !preview) return
    const request = ++sequence.current
    busy.current = true
    if (top) positions.delete(key)
    const position = positions.get(key)
    // Pin the time range across pages, but refresh it after edits and on return.
    const refreshed = recordQuery(filters, trash)
    const target = preview ? undefined : pending ?? undefined
    const id = target ?? position?.cursor ?? (typeof position?.anchor === 'number' ? position.anchor : undefined)
    try {
      const cursor = id ? await refreshed.locate(id) : undefined
      if (request !== sequence.current) return
      const [before, after] = await Promise.all([
        cursor ? refreshed.page(cursor, 'newer') : { rows: empty, more: false },
        refreshed.page(cursor, 'from'),
      ])
      if (request !== sequence.current) return
      const rows = mergeMarkPreviews(current?.rows ?? empty, before.rows.concat(after.rows))
      setData({ key, query: refreshed, rows, newer: before.more, older: after.more, target,
        exactCount: !before.more && !after.more ? rows.length : undefined,
        position: cursor && position ? position : { top: 0 } })
    } catch (error) {
      if (request !== sequence.current) return
      setData({ ...(current ?? { key, query: refreshed, rows: empty, newer: false, older: false }), failed: true })
      throw error
    } finally {
      if (request === sequence.current) busy.current = false
    }
  })

  // A cold launch into a detail has no mounted list to reveal. Read only its
  // saved window, without registering a reader or changing the selection.
  useEffect(() => {
    if (!preview || current) return
    const cancel = onForegroundIdle(() => {
      void reload().catch(error => console.error('Record preview failed:', error))
    })
    return () => {
      cancel()
      sequence.current++
      busy.current = false
    }
  }, [preview, current, initialQuery, reload])

  useEffect(() => {
    if (!active) return
    const read = () => void reload().catch(error => console.error('Record page failed:', error))
    const timer = window.setTimeout(read, filters.search.trim() ? 140 : 0)
    const remove = registerMobileRecordReader(async () => {
      window.clearTimeout(timer)
      await reload()
    })
    return () => {
      remove()
      window.clearTimeout(timer)
      sequence.current++
      busy.current = false
    }
  }, [active, attempt, initialQuery, filters.search, reload])

  useEffect(() => {
    if (active && pending && current && !current.failed && current.target !== pending && !busy.current) {
      void reload().catch(error => console.error('Record jump failed:', error))
    }
  }, [active, current, pending, reload])

  useLayoutEffect(() => {
    if (!current || current === restored.current) return
    restored.current = current
    const jumping = current.target && current.rows.some(row => row.id === current.target)
    if (!current.failed && !jumping && current.position) api.current?.restore(current.position)
  }, [current, api])

  // Publish the page and its selection scope atomically. Clearing selection
  // scope between pages would notify every subscriber twice during a fling.
  const visibleRows = current?.rows ?? empty
  useLayoutEffect(() => {
    if (!active) return
    useMarkStore.setState({
      marks: visibleRows,
      visibleMarkIds: visibleRows.map(row => row.id),
      visibleFilters: filters,
    })
  }, [active, visibleRows, filters])
  useLayoutEffect(() => {
    if (!active) return
    return () => useMarkStore.getState().setVisibleMarkIds([])
  }, [active])

  // Dropping rows above the viewport requires writing scrollTop, which
  // interrupts iOS momentum. Keep a bounded buffer until the list settles.
  const compact = useCallback((start: number) => {
    if (!active || !current || current.failed || current.rows.length <= capacity
      || busy.current || !api.current || api.current.isScrolling()) return
    // A reversed fling may have returned to the top. Each record contributes
    // at most two virtual rows (its day label and the record itself).
    const keepStart = start < (current.rows.length - capacity) * 2
    setData({
      ...current,
      rows: keepStart ? current.rows.slice(0, capacity) : current.rows.slice(-capacity),
      newer: current.newer || !keepStart,
      older: current.older || keepStart,
      position: keepStart ? undefined : api.current.capture(),
    })
  }, [active, current, api])

  const extend = useCallback(async (newer: boolean) => {
    if (!active || !current || busy.current || current.failed || !(newer ? current.newer : current.older)) return
    const request = ++sequence.current
    busy.current = true
    try {
      const rows = current.rows
      const page = await query.page(newer ? rows[0] : rows[rows.length - 1], newer ? 'newer' : 'older')
      if (request !== sequence.current) return
      // A synchronized edit can move an existing ID across the cursor.
      const incoming = new Set(page.rows.map(row => row.id))
      const retained = rows.filter(row => !incoming.has(row.id))
      const next = newer ? page.rows.concat(retained) : retained.concat(page.rows)
      const limit = !newer && api.current?.isScrolling() ? scrollingCapacity : capacity
      const trimmed = next.length > limit
      setData({
        ...current, target: undefined,
        position: newer || trimmed ? api.current?.capture() : undefined,
        rows: newer ? next.slice(0, limit) : next.slice(-limit),
        newer: newer ? page.more : current.newer || trimmed,
        older: newer ? current.older || trimmed : page.more,
      })
    } catch (error) {
      if (request !== sequence.current) return
      console.error('Record pagination failed:', error)
      setData({ ...current, failed: true })
    } finally {
      if (request === sequence.current) busy.current = false
    }
  }, [active, current, api, query])

  return { rows: visibleRows, current, query, key, extend, compact, remember, reload }
}
