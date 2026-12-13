'use client'

import { useCallback, useEffect, useRef } from 'react'
import { getFloatingKeyboardRect, MOBILE_VIEWPORT_CHANGE } from '@/components/mobile-viewport'

type CaretRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>

interface MobileCaretTarget {
  content: HTMLElement
  scroller: HTMLElement
  canFollow: () => boolean
  isComposing: () => boolean
  readCaret: () => CaretRect | null
}

// An IME can be editing the DOM before the editor has committed a transaction.
// Measure a separate range without changing the user's composition or selection.
function readCompositionCaret(content: HTMLElement) {
  const selection = content.ownerDocument.getSelection()
  if (!selection?.focusNode || !content.contains(selection.focusNode)) return null
  const range = content.ownerDocument.createRange()
  range.setStart(selection.focusNode, selection.focusOffset)
  range.collapse(true)
  const rect = range.getBoundingClientRect()
  return rect.height > 0 ? rect : null
}

function revealCaret({ content, scroller }: MobileCaretTarget, caret: CaretRect) {
  const container = scroller.getBoundingClientRect()
  const viewport = window.visualViewport
  const offset = viewport?.offsetTop ?? 0
  const top = Math.max(container.top, offset)
  const bottom = Math.min(container.bottom, offset + (viewport?.height ?? window.innerHeight))
  const height = caret.bottom - caret.top
  if (bottom <= top || height <= 0) return

  const style = getComputedStyle(content)
  const line = Number.parseFloat(style.lineHeight) || height
  const spare = Math.max(0, bottom - top - height)
  const before = Math.min(line / 2, spare / 3)
  const after = Math.min(line * 2, spare - before)
  let target = Math.max(top + before, Math.min(caret.top, bottom - after - height))

  // UIKit reports the floating keyboard in WebView points. With the app's
  // fixed scale, only the visual viewport offset separates the two origins.
  const keyboard = getFloatingKeyboardRect()
  const x = viewport?.offsetLeft ?? 0
  if (keyboard && caret.right >= keyboard.left + x && caret.left <= keyboard.right + x
    && target + height > keyboard.top + offset && target < keyboard.bottom + offset) {
    const above = keyboard.top + offset - height
    const below = keyboard.bottom + offset
    const fitsBelow = below + height <= bottom
    target = fitsBelow && (above < top || below - target < target - above)
      ? Math.min(bottom - height, below + before)
      : Math.max(top, above - before)

    // At the very first or last line there may be no scroll range left.
    // Add only the missing space, and only while this keyboard overlaps.
    const wanted = scroller.scrollTop + caret.top - target
    const max = scroller.scrollHeight - scroller.clientHeight
    if (wanted < -1) {
      scroller.style.setProperty('--caret-padding-top', `${Math.ceil(parseFloat(style.paddingTop) - wanted)}px`)
      scroller.scrollTop = 0
      return
    }
    if (wanted > max + 1) {
      // The editor can be shorter than its viewport, leaving unused space
      // that must also be filled before scrollTop can increase.
      scroller.style.setProperty('--caret-padding-bottom', `${Math.ceil(container.bottom - target)}px`)
    }
  }

  const delta = caret.top - target
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta
}

// Both editors own their scroll element. Never scroll the document, focus an
// editor, or move a selection in response to keyboard geometry.
export function useMobileCaret(resolve: () => MobileCaretTarget | null) {
  const onEdit = useRef<(() => void) | null>(null)

  useEffect(() => {
    const target = resolve()
    if (!target) return
    const { scroller, content, canFollow, isComposing, readCaret } = target
    let frame = 0
    let reading = false
    let keyboard = getFloatingKeyboardRect()

    const clearPadding = () => {
      scroller.style.removeProperty('--caret-padding-top')
      scroller.style.removeProperty('--caret-padding-bottom')
    }
    const focused = () => content.ownerDocument.activeElement === content && canFollow()
    const schedule = () => {
      if (reading || frame || !focused()) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (reading || !focused() || !scroller.clientHeight) return
        let rect: CaretRect | null
        try {
          rect = (isComposing() ? readCompositionCaret(content) : null) ?? readCaret()
        } catch {
          // IME replacement can briefly invalidate a DOM offset before the
          // editor observes the change. The next input/update will remeasure.
          return
        }
        if (rect) revealCaret(target, rect)
      })
    }
    const onViewportChange = () => {
      if (keyboard !== getFloatingKeyboardRect()) {
        keyboard = getFloatingKeyboardRect()
        clearPadding()
      }
      schedule()
    }
    const resume = () => {
      if (!focused()) return
      reading = false
      schedule()
    }
    const pause = () => { reading = true }
    onEdit.current = resume

    const observer = new ResizeObserver(schedule)
    observer.observe(scroller)
    window.addEventListener(MOBILE_VIEWPORT_CHANGE, onViewportChange)
    scroller.addEventListener('touchmove', pause, { passive: true })
    scroller.addEventListener('wheel', pause, { passive: true })
    content.addEventListener('focus', resume)
    content.addEventListener('click', resume)
    content.addEventListener('blur', clearPadding)
    content.addEventListener('input', resume)
    content.addEventListener('compositionupdate', resume)
    content.addEventListener('compositionend', resume)

    return () => {
      onEdit.current = null
      cancelAnimationFrame(frame)
      observer.disconnect()
      clearPadding()
      window.removeEventListener(MOBILE_VIEWPORT_CHANGE, onViewportChange)
      scroller.removeEventListener('touchmove', pause)
      scroller.removeEventListener('wheel', pause)
      content.removeEventListener('focus', resume)
      content.removeEventListener('click', resume)
      content.removeEventListener('blur', clearPadding)
      content.removeEventListener('input', resume)
      content.removeEventListener('compositionupdate', resume)
      content.removeEventListener('compositionend', resume)
    }
  }, [resolve])

  return useCallback(() => onEdit.current?.(), [])
}
