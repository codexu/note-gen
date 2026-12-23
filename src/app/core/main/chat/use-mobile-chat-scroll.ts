'use client'

import { useCallback, useEffectEvent, useLayoutEffect, useRef } from 'react'

export type ReadingPositions = Map<string, { id: string; offset: number }>

function findMessage(view: HTMLElement, id: string) {
  return view.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
}

// Save a message and the offset within it. A pixel distance from the bottom
// changes while a background conversation is still generating a reply.
function rememberPosition(view: HTMLElement, positions: ReadingPositions, key: string) {
  const top = view.getBoundingClientRect().top
  const items = view.querySelectorAll<HTMLElement>('[data-message-id]')
  let low = 0
  let high = items.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (items[mid].getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const item = items[low]
  if (!item?.dataset.messageId) return
  if (positions.size >= 64) {
    const oldest = positions.keys().next().value
    if (oldest !== undefined) positions.delete(oldest)
  }
  positions.set(key, { id: item.dataset.messageId, offset: item.getBoundingClientRect().top - top })
}

export function useMobileChatScroll(
  enabled: boolean, positions: ReadingPositions, key: string | null, loadEarlier?: () => void,
) {
  const requestEarlier = useEffectEvent(() => loadEarlier?.())
  const viewport = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const touching = useRef(false)
  const selecting = useRef(false)
  const lastTop = useRef(0)
  const restoring = useRef(false)

  const pin = useCallback(() => {
    const view = viewport.current
    if (!view || !following.current || touching.current || selecting.current || !view.clientHeight) return
    const end = Math.max(0, view.scrollHeight - view.clientHeight)
    if (Math.abs(view.scrollTop - end) > 1) view.scrollTop = end
    lastTop.current = view.scrollTop
  }, [])

  const resume = useCallback(() => {
    restoring.current = false
    following.current = true
    pin()
  }, [pin])

  const align = useCallback((id: string, offset = 16) => {
    const view = viewport.current
    const item = view && findMessage(view, id)
    if (!view || !item) return false
    following.current = false
    view.scrollTop += item.getBoundingClientRect().top - view.getBoundingClientRect().top - offset
    lastTop.current = view.scrollTop
    return true
  }, [])

  const jump = useCallback((id: string) => {
    restoring.current = false
    return align(id)
  }, [align])

  useLayoutEffect(() => {
    const view = viewport.current
    if (!enabled || !view) return
    const saved = key ? positions.get(key) : undefined
    if (key) positions.delete(key)
    touching.current = false
    selecting.current = false
    lastTop.current = view.scrollTop
    restoring.current = !!saved
    following.current = !saved
    // The provider applies its initial scroll in a parent layout effect.
    // Align again once content-visibility has measured the destination.
    let frame = requestAnimationFrame(() => {
      if (!saved || !restoring.current) return
      if (!align(saved.id, saved.offset)) return resume()
      frame = requestAnimationFrame(() => {
        if (restoring.current) align(saved.id, saved.offset)
        restoring.current = false
      })
    })

    const selectionChanged = () => {
      const selection = window.getSelection()
      const active = !!selection && !selection.isCollapsed && view.contains(selection.anchorNode)
      if (selecting.current === active) return
      selecting.current = active
      if (!active) pin()
    }
    const start = () => {
      if (restoring.current) following.current = view.scrollHeight - view.clientHeight - view.scrollTop <= 8
      restoring.current = false
      touching.current = true
      lastTop.current = view.scrollTop
    }
    // Reuse the same geometry for history pagination and following. Changing
    // the page cursor must not tear down the reader's position or observers.
    const scroll = (event?: Event) => {
      const limit = Math.max(0, view.scrollHeight - view.clientHeight)
      const top = Math.max(0, Math.min(view.scrollTop, limit))
      const delta = top - lastTop.current
      lastTop.current = top
      if (restoring.current) return
      const remaining = limit - top
      if (event && top <= 320 && remaining > 8) requestEarlier()
      if (delta < 0 && remaining > 8) following.current = false
      if (delta > 0 && remaining <= 8) following.current = true
    }
    const end = (event: TouchEvent) => {
      if (event.touches.length) return
      scroll()
      touching.current = false
      pin()
    }
    // Observe layout, not tokens. This also covers keyboard frames, growing
    // drafts, expanding tool results and late-loading Markdown images.
    const observer = new ResizeObserver(pin)
    observer.observe(view)
    if (view.firstElementChild) observer.observe(view.firstElementChild)
    view.addEventListener('scroll', scroll, { passive: true })
    view.addEventListener('touchstart', start, { passive: true })
    view.addEventListener('touchend', end, { passive: true })
    view.addEventListener('touchcancel', end, { passive: true })
    document.addEventListener('selectionchange', selectionChanged)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      view.removeEventListener('scroll', scroll)
      view.removeEventListener('touchstart', start)
      view.removeEventListener('touchend', end)
      view.removeEventListener('touchcancel', end)
      document.removeEventListener('selectionchange', selectionChanged)
      if (key && !following.current && view.clientHeight) rememberPosition(view, positions, key)
    }
  }, [enabled, key, positions, align, pin, resume])

  return { viewport, resume, jump }
}
