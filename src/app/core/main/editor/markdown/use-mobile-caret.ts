'use client'

import { useCallback, useEffect, useRef } from 'react'
import { getFloatingKeyboardRect, getMobileViewportBottom, MOBILE_VIEWPORT_CHANGE } from '@/components/mobile-viewport'

type CaretRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>

interface MobileCaretTarget {
  content: HTMLElement
  scroller: HTMLElement
  horizontal?: boolean
  canFollow: () => boolean
  isComposing: () => boolean
  readCaret: () => CaretRect | null
}

// An IME can be editing the DOM before the editor has committed a transaction.
// Measure a separate range without changing the user's composition or selection.
function readNativeCaret(content: HTMLElement) {
  const selection = content.ownerDocument.getSelection()
  if (!selection?.focusNode || !content.contains(selection.focusNode)) return null
  const range = content.ownerDocument.createRange()
  range.setStart(selection.focusNode, selection.focusOffset)
  range.collapse(true)
  const rect = range.getBoundingClientRect()
  return rect.height > 0 ? rect : null
}

function revealCaret({ content, scroller, horizontal }: MobileCaretTarget, caret: CaretRect) {
  const container = scroller.getBoundingClientRect()
  const viewport = window.visualViewport
  const offset = viewport?.offsetTop ?? 0
  const top = Math.max(container.top, offset)
  // WebKit can expose the final keyboard height before the toolbar arrives.
  // Use the same frame as the editor shell when keeping the caret in view.
  const bottom = Math.min(container.bottom, getMobileViewportBottom() || offset + (viewport?.height ?? window.innerHeight))
  const height = caret.bottom - caret.top
  if (bottom <= top || height <= 0) return

  // Unwrapped Markdown may extend beyond the viewport. Move only CodeMirror's
  // own scroller, leaving code blocks and nested table scrollers alone.
  let caretLeft = caret.left
  let caretRight = caret.right
  if (horizontal && scroller.scrollWidth > scroller.clientWidth) {
    const gutter = scroller.querySelector('.cm-gutters')?.getBoundingClientRect()
    const left = Math.max(container.left, gutter?.right ?? container.left) + 12
    const right = container.right - 12
    const dx = caret.left < left ? caret.left - left : Math.max(0, caret.right - right)
    if (left < right && Math.abs(dx) >= 1) {
      const previous = scroller.scrollLeft
      scroller.scrollLeft += dx
      caretLeft -= scroller.scrollLeft - previous
      caretRight -= scroller.scrollLeft - previous
    }
  }

  const style = getComputedStyle(content)
  const line = Math.max(height, Number.parseFloat(style.lineHeight) || height)
  const spare = Math.max(0, bottom - top - height)
  const before = Math.min(line / 2, spare / 3)
  const after = Math.min(line * 2, spare - before)
  const typewriter = scroller.style.getPropertyValue('--writing-inset') !== ''
    && content.ownerDocument.getSelection()?.isCollapsed
  let target = typewriter
    ? top + spare / 2
    : Math.max(top + before, Math.min(caret.top, bottom - after - height))

  // UIKit reports the floating keyboard in WebView points. With the app's
  // fixed scale, only the visual viewport offset separates the two origins.
  const keyboard = getFloatingKeyboardRect()
  const x = viewport?.offsetLeft ?? 0
  if (keyboard && caretRight >= keyboard.left + x - 8 && caretLeft <= keyboard.right + x + 8
    && target + height > keyboard.top + offset - 8 && target < keyboard.bottom + offset + 8) {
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
    let touching = false
    let moved = false
    let pendingEdit = false
    let visibleHeight = scroller.clientHeight
    let revealSelectionEnd = false
    let keyboard = getFloatingKeyboardRect()

    const clearPadding = () => {
      scroller.style.removeProperty('--caret-padding-top')
      scroller.style.removeProperty('--caret-padding-bottom')
    }
    const focused = () => content.ownerDocument.activeElement === content && canFollow()
    const schedule = () => {
      if (touching || reading || frame || !focused()) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (touching || reading || !focused() || !scroller.clientHeight) return
        const composing = isComposing()
        const selection = content.ownerDocument.getSelection()
        const range = selection && !selection.isCollapsed
        const revealRange = revealSelectionEnd
        revealSelectionEnd = false
        if (!composing && range && !revealRange) return
        let rect: CaretRect | null
        try {
          // During composition the editor model can still point to the old line.
          rect = composing || range ? readNativeCaret(content) : readCaret()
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
        revealSelectionEnd = !!keyboard && !touching && !reading
        clearPadding()
      }
      schedule()
    }
    const resume = () => {
      if (!focused()) return
      reading = false
      schedule()
    }
    const onTouchStart = () => {
      touching = true
      moved = false
      pendingEdit = false
      revealSelectionEnd = false
    }
    const pause = () => {
      moved = true
      reading = true
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length) return
      touching = false
      if (pendingEdit || (!moved && event.type === 'touchend')) resume()
      pendingEdit = false
    }
    const onInput = () => {
      if (touching) pendingEdit = true
      else resume()
    }
    const onBlur = () => {
      cancelAnimationFrame(frame)
      frame = 0
      pendingEdit = false
      clearPadding()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') resume()
    }
    const onSelectionChange = () => {
      // Track the native caret (e.g. a keyboard trackpad) but never pull
      // a manually scrolled page back to a selection handle.
      if (!touching && !reading && focused()) schedule()
    }
    onEdit.current = () => {
      if (!touching && content.ownerDocument.getSelection()?.isCollapsed) resume()
    }

    if (focused()) schedule()
    const observer = new ResizeObserver(() => {
      // Reveal the moving endpoint once if the keyboard covers a selection.
      // Never steer an in-progress drag or scroll a range just because it changed.
      const height = scroller.clientHeight
      if (height < visibleHeight && !touching && !reading && focused()) revealSelectionEnd = true
      visibleHeight = height
      schedule()
    })
    observer.observe(scroller)
    window.addEventListener(MOBILE_VIEWPORT_CHANGE, onViewportChange)
    scroller.addEventListener('touchstart', onTouchStart, { passive: true })
    scroller.addEventListener('touchmove', pause, { passive: true })
    scroller.addEventListener('touchend', onTouchEnd)
    scroller.addEventListener('touchcancel', onTouchEnd)
    content.ownerDocument.addEventListener('selectionchange', onSelectionChange)
    scroller.addEventListener('wheel', pause, { passive: true })
    content.addEventListener('keydown', onKeyDown)
    content.addEventListener('focus', resume)
    content.addEventListener('click', resume)
    content.addEventListener('blur', onBlur)
    content.addEventListener('input', onInput)
    content.addEventListener('compositionupdate', onInput)
    content.addEventListener('compositionend', onInput)

    return () => {
      onEdit.current = null
      cancelAnimationFrame(frame)
      observer.disconnect()
      clearPadding()
      window.removeEventListener(MOBILE_VIEWPORT_CHANGE, onViewportChange)
      scroller.removeEventListener('touchstart', onTouchStart)
      scroller.removeEventListener('touchmove', pause)
      scroller.removeEventListener('touchend', onTouchEnd)
      scroller.removeEventListener('touchcancel', onTouchEnd)
      content.ownerDocument.removeEventListener('selectionchange', onSelectionChange)
      scroller.removeEventListener('wheel', pause)
      content.removeEventListener('keydown', onKeyDown)
      content.removeEventListener('focus', resume)
      content.removeEventListener('click', resume)
      content.removeEventListener('blur', onBlur)
      content.removeEventListener('input', onInput)
      content.removeEventListener('compositionupdate', onInput)
      content.removeEventListener('compositionend', onInput)
    }
  }, [resolve])

  return useCallback(() => onEdit.current?.(), [])
}
