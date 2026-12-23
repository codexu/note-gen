'use client'

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isInvalidFolderMoveTarget } from '@/app/core/main/file/file-dnd'
import { moveEntries } from '@/app/core/main/file/file-moves'
import { useFileDialogs } from '@/app/core/main/file/file-targets'
import { reservedTouch } from '../components/mobile-list-gestures'
import { hasMobileOverlay, useMobileBack } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { parentPath } from './browser-utils'

// A stationary hold opens the same actions as More. Only a subsequent
// deliberate movement picks up the item. Ordinary scrolling stays native.
export function useFileDrag(list: RefObject<HTMLDivElement | null>, enabled: boolean, directory: string) {
  const [source, setSource] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  const cancel = useRef<() => void>(() => {})
  useMobileBack(!!source, () => cancel.current())

  useLayoutEffect(() => {
    const root = list.current
    if (!root || !enabled) return
    let timer = 0
    let frame = 0
    let row: HTMLElement | null = null
    let held = false
    let dragging = false
    let destination: string | null = null
    let id = -1
    let originX = 0
    let originY = 0
    let x = 0
    let y = 0
    let lastFrame = 0
    let suppressUntil = 0

    function reset() {
      if (!row) return
      window.clearTimeout(timer)
      if (held) {
        delete row.dataset.held
        suppressUntil = performance.now() + 450
        held = false
      }
      row = null
      if (!dragging) return
      cancelAnimationFrame(frame)
      dragging = false
      destination = null
      setSource(null)
      setTarget(null)
    }
    cancel.current = reset

    function hitTest() {
      const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-file-drop]')
      const path = element?.dataset.fileDrop
      const from = row?.dataset.filePath
      return element && element.closest('[data-file-browser]') === root?.closest('[data-file-browser]')
        && path !== undefined && from && parentPath(from) !== path && !isInvalidFolderMoveTarget(from, path)
        ? path : null
    }

    function tick(now: number) {
      if (!root || !row?.isConnected || !dragging) return reset()
      const bounds = root.getBoundingClientRect()
      const dt = Math.min(32, now - lastFrame)
      lastFrame = now
      const edge = Math.min(56, bounds.height / 4)
      if (edge && y >= bounds.top && y <= bounds.bottom && x >= bounds.left && x <= bounds.right) {
        const speed = Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y)
        if (speed) root.scrollTop += speed / edge * dt * 0.65
      }
      const next = hitTest()
      if (destination !== next) {
        destination = next
        setTarget(next)
        if (next !== null) mobileHaptic('selection')
      }
      const badge = preview.current
      if (badge) {
        const left = Math.max(8, Math.min(x - 40, window.innerWidth - badge.offsetWidth - 8))
        badge.style.transform = 'translate3d(' + left + 'px,' + Math.max(4, y - 68) + 'px,0)'
      }
      frame = requestAnimationFrame(tick)
    }

    function start(event: TouchEvent) {
      if (row) reset()
      suppressUntil = 0
      if (event.touches.length !== 1 || !(event.target instanceof Element) || useFileDialogs.getState().busy) return
      if (event.defaultPrevented || reservedTouch(event.touches[0])) return
      row = event.target.closest<HTMLElement>('[data-file-path]')
      if (!row || !root?.contains(row)) return reset()
      const touch = event.touches[0]
      id = touch.identifier
      originX = x = touch.clientX
      originY = y = touch.clientY
      timer = window.setTimeout(() => {
        if (!row?.isConnected || useFileDialogs.getState().busy || hasMobileOverlay()) return reset()
        held = true
        row.dataset.held = ''
        mobileHaptic('pickup')
      }, 420)
    }

    function move(event: TouchEvent) {
      if (!row) return
      const touch = event.touches[0]
      if (event.touches.length !== 1 || touch.identifier !== id) return reset()
      x = touch.clientX
      y = touch.clientY
      const distance = Math.hypot(x - originX, y - originY)
      if (!held) {
        if (distance >= 8) reset()
        return
      }
      if (!event.cancelable) return reset()
      event.preventDefault()
      event.stopPropagation()
      if (!dragging && distance > 10) {
        if (!row.dataset.filePath || !row.hasAttribute('data-movable')) return reset()
        dragging = true
        setSource(row.dataset.filePath)
        lastFrame = performance.now()
        frame = requestAnimationFrame(tick)
      }
    }

    function end(event: TouchEvent) {
      if (!row || !held || !row.isConnected || event.touches.length || hasMobileOverlay()
        || event.changedTouches[0]?.identifier !== id || useFileDialogs.getState().busy) return reset()
      if (event.cancelable) event.preventDefault()
      const trigger = row.parentElement?.querySelector<HTMLButtonElement>('[data-file-actions]')
      const from = row.dataset.filePath
      const moved = dragging
      x = event.changedTouches[0].clientX
      y = event.changedTouches[0].clientY
      const to = moved ? hitTest() : null
      reset()
      if (!moved && Math.hypot(x - originX, y - originY) <= 10) trigger?.click()
      else if (from && to !== null) void moveEntries([from], to).then(ok => { if (ok) mobileHaptic('success') })
    }

    function suppress(event: MouseEvent) {
      if (event.detail && performance.now() < suppressUntil) {
        event.stopPropagation()
        event.preventDefault()
      }
    }
    function context(event: MouseEvent) {
      if (row || performance.now() < suppressUntil) event.preventDefault()
    }
    function multiTouch(event: TouchEvent) { if (row && event.touches.length > 1) reset() }
    function scroll() { if (row && !dragging) reset() }

    root.addEventListener('touchstart', start, { passive: true })
    root.addEventListener('touchmove', move, { passive: false })
    root.addEventListener('touchend', end, { passive: false })
    root.addEventListener('touchcancel', reset)
    root.addEventListener('scroll', scroll)
    root.addEventListener('click', suppress, true)
    root.addEventListener('contextmenu', context)
    document.addEventListener('touchstart', multiTouch, { passive: true, capture: true })
    window.addEventListener('orientationchange', reset)
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      reset()
      root.removeEventListener('touchstart', start)
      root.removeEventListener('touchmove', move)
      root.removeEventListener('touchend', end)
      root.removeEventListener('touchcancel', reset)
      root.removeEventListener('scroll', scroll)
      root.removeEventListener('click', suppress, true)
      root.removeEventListener('contextmenu', context)
      document.removeEventListener('touchstart', multiTouch, true)
      window.removeEventListener('orientationchange', reset)
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [directory, enabled, list])

  return { source, target, preview }
}
