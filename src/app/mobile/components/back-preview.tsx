'use client'

// Search can have many pages of DOM rows. Keep the controls and just the
// visible results, reserving their original vertical space for scrollTop.
function copySearch(source: HTMLElement) {
  const view = source.querySelector<HTMLElement>('.mobile-search-list')
  const results = view?.querySelector<HTMLElement>('[role="listbox"]')
  if (!view || !results) return source.cloneNode(true) as HTMLElement
  const bounds = view.getBoundingClientRect()
  const rows = results.children
  let start = 0
  let end = rows.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (rows[mid].getBoundingClientRect().bottom < bounds.top) start = mid + 1
    else end = mid
  }
  const visible = results.cloneNode(false) as HTMLElement
  visible.style.minHeight = results.offsetHeight + 'px'
  if (start < rows.length) {
    visible.style.paddingTop = (rows[start].getBoundingClientRect().top - results.getBoundingClientRect().top) + 'px'
    for (let i = start; i < rows.length && rows[i].getBoundingClientRect().top <= bounds.bottom + 100; i++) {
      visible.append(rows[i].cloneNode(true))
    }
  }
  // Only shallow-copy ancestors of the list so offscreen rows are never cloned.
  const copy = (node: Node): Node => {
    if (node === results) return visible
    if (!node.contains(results)) return node.cloneNode(true)
    const parent = node.cloneNode(false)
    for (const child of node.childNodes) parent.appendChild(copy(child))
    return parent
  }
  return copy(source) as HTMLElement
}

// A folder or search replaces its list in place. Freeze just the rendered
// window before leaving it, without mounting another data source or gestures.
export function captureBackPreview(source: HTMLElement | null, clearSearch = false) {
  if (!source || !source.clientWidth) return null
  const search = source.hasAttribute('data-search-view')
  const copy = search ? copySearch(source) : source.cloneNode(true) as HTMLElement
  if (clearSearch) {
    const field = copy.querySelector<HTMLInputElement>('input[role="searchbox"]')
    if (field) field.value = ''
  }
  const scrollables = search ? '.mobile-search-list, .mobile-search-controls .overflow-x-auto'
    : '[data-mobile-scroll-root], nav, .overflow-x-auto, .overflow-y-auto'
  const originals = [source, ...source.querySelectorAll<HTMLElement>(scrollables)]
  const targets = [copy, ...copy.querySelectorAll<HTMLElement>(scrollables)]
  const positions = targets.map((target, index) => ({
    target, top: originals[index]?.scrollTop ?? 0, left: originals[index]?.scrollLeft ?? 0,
  }))

  // Don't let the preview compete with real navigation targets or form IDs.
  for (const node of [copy, ...copy.querySelectorAll('[id], [autofocus], [data-mobile-scroll-root], [data-mobile-dismiss]')]) {
    node.removeAttribute('id')
    node.removeAttribute('autofocus')
    node.removeAttribute('data-mobile-scroll-root')
    node.removeAttribute('data-mobile-dismiss')
  }
  if (source.classList.contains('mobile-me-sheet-surface')) {
    copy.style.transform = 'none'
    // Settings lives inside the safe area, unlike the original sheet portal.
    if (copy.querySelector('.mobile-setting-screen')) {
      const body = copy.querySelector<HTMLElement>(':scope > div.flex-1')
      if (body) body.style.paddingTop = '0'
    }
  }
  copy.removeAttribute('data-file-browser')
  copy.removeAttribute('data-search-view')
  copy.querySelectorAll('video, audio, iframe, script').forEach(node => node.remove())
  return (
    <div aria-hidden inert className="pointer-events-none flex size-full flex-col overflow-hidden bg-background [&_*]:!animate-none"
      ref={host => {
        if (!host) return
        host.replaceChildren(copy)
        for (const { target, top, left } of positions) {
          if (top) target.scrollTop = top
          if (left) target.scrollLeft = left
        }
      }} />
  )
}
