// A textarea can wrap in the middle of a paragraph. Measure at the current
// selection without changing its value, IME session or selection direction.
function textareaCaret(field: HTMLTextAreaElement) {
  const style = getComputedStyle(field)
  const mirror = document.createElement('div')
  mirror.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;box-sizing:border-box;contain:layout style paint;'
  mirror.style.width = `${field.clientWidth}px`
  for (const key of [
    'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'padding', 'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'direction', 'text-transform',
  ]) {
    mirror.style.setProperty(key, style.getPropertyValue(key))
  }
  const text = document.createTextNode(field.value + '\u200b')
  mirror.append(text)
  document.body.append(mirror)
  try {
    const range = document.createRange()
    range.setStart(text, field.selectionStart)
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    if (!rect.height) return null
    const line = parseFloat(style.lineHeight) || rect.height
    const center = rect.top - mirror.getBoundingClientRect().top + rect.height / 2
    return { top: center - line / 2, bottom: center + line / 2 }
  } finally {
    mirror.remove()
  }
}

function scrollDelta(top: number, bottom: number, start: number, end: number) {
  if (end <= start) return 0
  const gap = Math.max(0, Math.min(8, (end - start - (bottom - top)) / 2))
  if (top < start + gap) return top - start - gap
  if (bottom > end - gap) return bottom - end + gap
  return 0
}

// Only scroll input containers. scrollIntoView can also pan the document,
// the cached route, or the transformed surface of a canvas.
export function revealMobileInput(field: HTMLElement, viewportTop: number, viewportBottom: number) {
  const layer = field.closest('[role="dialog"], [role="alertdialog"]')
  if (layer?.closest('[data-state="closed"], [aria-hidden="true"], [inert]')) return
  const rect = field.getBoundingClientRect()
  if (!rect.height || !field.clientWidth) return
  let { top, bottom } = rect
  const textarea = field instanceof HTMLTextAreaElement ? field : null
  if (textarea && textarea.selectionStart !== textarea.selectionEnd) return

  // Short fields can be revealed as a whole. Measure the line only when
  // the text or the field itself overflows its available space.
  let measured = false
  const measureCaret = () => {
    if (!textarea || measured) return
    measured = true
    const caret = textareaCaret(textarea)
    if (!caret) return
    textarea.scrollTop += scrollDelta(caret.top, caret.bottom, textarea.scrollTop, textarea.scrollTop + textarea.clientHeight)
    const origin = top + textarea.clientTop - textarea.scrollTop
    top = origin + caret.top
    bottom = origin + caret.bottom
  }
  if (textarea && textarea.scrollHeight > textarea.clientHeight) measureCaret()

  for (let parent = field.parentElement; parent && parent !== document.body && parent !== layer?.parentElement; parent = parent.parentElement) {
    if (parent.classList.contains('react-flow')) break
    if (parent.scrollHeight <= parent.clientHeight) continue
    const style = getComputedStyle(parent)
    if (!/^(auto|scroll)$/.test(style.overflowY)) continue
    const bounds = parent.getBoundingClientRect()
    let start = bounds.top + (parseFloat(style.scrollPaddingTop) || 0)
    let end = bounds.bottom - (parseFloat(style.scrollPaddingBottom) || 0)
    if (parent === layer || parent.dataset.slot === 'drawer-scroll-area') {
      const header = parent.querySelector<HTMLElement>('[data-slot="drawer-header"], [data-slot="dialog-header"], [data-slot="sheet-header"]')
      const footer = parent.querySelector<HTMLElement>('[data-slot="drawer-footer"], [data-slot="dialog-footer"], [data-slot="sheet-footer"], [data-slot="alert-dialog-footer"]')
      if (header && !header.contains(field) && getComputedStyle(header).position === 'sticky') {
        start = Math.max(start, header.getBoundingClientRect().bottom)
      }
      if (footer && !footer.contains(field) && getComputedStyle(footer).position === 'sticky') {
        end = Math.min(end, footer.getBoundingClientRect().top)
      }
    }
    start = Math.max(start, viewportTop)
    end = Math.min(end, viewportBottom)
    if (end > start && bottom - top > end - start) measureCaret()
    const delta = scrollDelta(top, bottom, start, end)
    if (Math.abs(delta) < 1) continue
    const previous = parent.scrollTop
    parent.scrollTop += delta
    top -= parent.scrollTop - previous
    bottom -= parent.scrollTop - previous
  }
}
