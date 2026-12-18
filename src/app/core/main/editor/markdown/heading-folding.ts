import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

interface HeadingRange {
  pos: number
  from: number
  to: number
  count: number
  level: number
}

interface FoldingState {
  collapsed: Set<number>
  ranges: HeadingRange[]
  decorations: DecorationSet
}

interface FoldingOptions {
  label: (collapsed: boolean) => string
}

const foldingKey = new PluginKey<FoldingState>('headingFolding')

// Only document-level headings define document sections. Headings inside a
// quote, list or table must not hide unrelated siblings outside that container.
function getRanges(doc: ProseMirrorNode): HeadingRange[] {
  const ranges: HeadingRange[] = []
  const stack: HeadingRange[] = []
  doc.forEach((node, pos, index) => {
    if (node.type.name !== 'heading') return
    const level = Number(node.attrs.level)
    while (stack.length && stack[stack.length - 1].level >= level) {
      const previous = stack.pop()!
      previous.to = pos
      previous.count -= doc.childCount - index
    }
    const range = { pos, from: pos + node.nodeSize, to: doc.content.size, level, count: doc.childCount - index - 1 }
    ranges.push(range)
    stack.push(range)
  })
  return ranges.filter(range => range.from < range.to)
}

export function currentSection(editor: Editor) {
  const { selection: { $head }, doc } = editor.state
  if ($head.depth && $head.node(1).type.name === 'heading') return $head.node(1).textContent
  const ranges = foldingKey.getState(editor.state)?.ranges
  if (!ranges) return ''
  let start = 0
  let end = ranges.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (ranges[mid].pos <= $head.pos) start = mid + 1
    else end = mid
  }
  const section = ranges[start - 1]
  return section && $head.pos < section.to ? doc.nodeAt(section.pos)?.textContent ?? '' : ''
}

export function headingSectionEnd(editor: Editor, pos: number, includeExpanded: boolean) {
  const state = foldingKey.getState(editor.state)
  if (!state || (!includeExpanded && !state.collapsed.has(pos))) return
  return state.ranges.find(range => range.pos === pos)?.to
}

export function previousSectionStart(editor: Editor, pos: number, includeExpanded: boolean) {
  const state = foldingKey.getState(editor.state)
  if (!state || (!includeExpanded && !state.collapsed.size)) return
  const level = includeExpanded ? Number(editor.state.doc.nodeAt(pos)?.attrs.level) : undefined
  return state.ranges.find(range => range.to === pos
    && (state.collapsed.has(range.pos) || range.level === level))?.pos
}

// A drag is a delete followed by an insert. Map the moved headings explicitly
// because ProseMirror's standard mapping only sees the deletion.
export function retainMovedFolds(editor: Editor, tr: Transaction, from: number, to: number, dest: number) {
  const folded = foldingKey.getState(editor.state)?.collapsed
  if (!folded?.size) return
  const mapped = new Set<number>()
  for (const pos of folded) {
    if (pos >= from && pos < to) {
      if (tr.doc.resolve(dest).depth === 0) mapped.add(dest + pos - from)
    } else {
      const result = tr.mapping.mapResult(pos, 1)
      if (!result.deleted) mapped.add(result.pos)
    }
  }
  tr.setMeta(foldingKey, mapped)
}

function intersectsSelection(state: EditorState, range: HeadingRange): boolean {
  return state.selection.from < range.to && state.selection.to > range.from
}

function dispatchFold(view: EditorView, collapsed: Set<number>) {
  const state = foldingKey.getState(view.state)
  if (!state) return false
  const tr = view.state.tr
  const containing = state.ranges.find(range => collapsed.has(range.pos) && intersectsSelection(view.state, range))
  if (containing) tr.setSelection(TextSelection.create(tr.doc, containing.pos + 1))
  view.dispatch(tr.setMeta(foldingKey, collapsed).setMeta('addToHistory', false))
  return true
}

export function setHeadingsFolded(editor: Editor, folded: boolean): boolean {
  const state = foldingKey.getState(editor.state)
  if (!state) return false
  return dispatchFold(editor.view, new Set(folded ? state.ranges.map(range => range.pos) : []))
}

function decorate(doc: ProseMirrorNode, ranges: HeadingRange[], collapsed: Set<number>, options: FoldingOptions) {
  const decorations: Decoration[] = []
  // Nested folds keep their state, but only outermost hidden ranges need DOM decorations.
  const hidden: HeadingRange[] = []
  for (const range of ranges) {
    if (hidden.length && range.pos < hidden[hidden.length - 1].to) continue
    const folded = collapsed.has(range.pos)
    if (folded) hidden.push(range)
    // Recreate the inline positioning anchor when its heading changes. Reusing
    // the same widget DOM can leave an absolutely positioned child at the old
    // inline fragment in WebKit while typing, especially across a line wrap.
    const headingContent = JSON.stringify(doc.nodeAt(range.pos)?.toJSON())
    decorations.push(Decoration.node(range.pos, range.from, { class: 'heading-foldable' }))
    decorations.push(Decoration.widget(range.from - 1, (view, getPos) => {
      const wrapper = document.createElement('span')
      wrapper.className = 'heading-fold-control'
      wrapper.contentEditable = 'false'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'heading-fold-toggle'
      button.contentEditable = 'false'
      button.setAttribute('aria-expanded', String(!folded))
      button.setAttribute('aria-label', options.label(folded))
      if (folded) button.dataset.hiddenBlocks = String(range.count)
      button.title = options.label(folded)
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      icon.setAttribute('viewBox', '0 0 24 24')
      icon.setAttribute('fill', 'none')
      icon.setAttribute('stroke', 'currentColor')
      icon.setAttribute('stroke-width', '2.5')
      icon.setAttribute('stroke-linecap', 'round')
      icon.setAttribute('stroke-linejoin', 'round')
      icon.setAttribute('aria-hidden', 'true')
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', folded ? 'm9 6 6 6-6 6' : 'm6 9 6 6 6-6')
      icon.appendChild(path)
      button.appendChild(icon)
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        const pos = getPos()
        const current = foldingKey.getState(view.state)
        if (pos === undefined || !current) return
        const heading = current.ranges.find(candidate => candidate.from - 1 === pos)
        if (!heading) return
        const next = new Set(current.collapsed)
        if (next.has(heading.pos)) next.delete(heading.pos)
        else next.add(heading.pos)
        dispatchFold(view, next)
        view.focus()
      })
      wrapper.appendChild(button)
      return wrapper
    }, {
      side: 1,
      key: `heading-fold-${range.pos}-${range.from}-${folded}-${folded ? range.count : 0}-${headingContent}`,
      stopEvent: () => true,
    }))
  }
  let hiddenIndex = 0
  doc.forEach((node, pos) => {
    while (hiddenIndex < hidden.length && pos >= hidden[hiddenIndex].to) hiddenIndex++
    const range = hidden[hiddenIndex]
    if (range && pos >= range.from && pos < range.to) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'heading-fold-hidden' }))
    }
  })
  return DecorationSet.create(doc, decorations)
}

export const HeadingFolding = Extension.create<FoldingOptions>({
  name: 'headingFolding',
  addOptions() {
    return { label: collapsed => collapsed ? 'Expand section' : 'Collapse section' }
  },
  addProseMirrorPlugins() {
    const options = this.options
    return [new Plugin<FoldingState>({
      key: foldingKey,
      state: {
        init: (_, state) => {
          const ranges = getRanges(state.doc)
          const collapsed = new Set<number>()
          return { ranges, collapsed, decorations: decorate(state.doc, ranges, collapsed, options) }
        },
        apply: (tr, previous, _oldState, state) => {
          const action = tr.getMeta(foldingKey) as Set<number> | undefined
          if (!tr.docChanged && !tr.selectionSet && !action) return previous
          // Ordinary typing changes neither the heading hierarchy nor fold
          // controls. Map existing positions through the edit instead of
          // rebuilding decorations and serializing every heading on each key.
          if (tr.docChanged && !action && !previous.collapsed.size
            && tr.before.childCount === tr.doc.childCount && tr.steps.length === 1) {
            let inline = false
            tr.mapping.maps[0].forEach((from, to, nextFrom, nextTo) => {
              const a = tr.before.resolve(from)
              const b = tr.doc.resolve(nextFrom)
              inline = a.depth === 1 && b.depth === 1 && a.parent.isTextblock
                && a.parent.type.name !== 'heading' && a.parent.sameMarkup(b.parent)
                && a.sameParent(tr.before.resolve(to)) && b.sameParent(tr.doc.resolve(nextTo))
            })
            if (inline) {
              if (tr.before.content.size === tr.doc.content.size) return previous
              return {
                collapsed: previous.collapsed,
                ranges: previous.ranges.map(range => ({
                  ...range, pos: tr.mapping.map(range.pos), from: tr.mapping.map(range.from),
                  to: tr.mapping.map(range.to),
                })),
                decorations: previous.decorations.map(tr.mapping, tr.doc),
              }
            }
          }
          if (!tr.docChanged && !action && !previous.collapsed.size) return previous
          const ranges = tr.docChanged ? getRanges(tr.doc) : previous.ranges
          let collapsed = new Set(previous.collapsed)
          if (tr.docChanged) {
            collapsed = new Set<number>()
            const positions = new Set(ranges.map(range => range.pos))
            for (const pos of previous.collapsed) {
              const mapped = tr.mapping.mapResult(pos, 1)
              if (!mapped.deleted && positions.has(mapped.pos)) collapsed.add(mapped.pos)
            }
          }
          if (action) collapsed = action
          // Search, outline navigation and cursor movement reveal their target.
          // No transaction is appended: folding remains local presentation state.
          for (const range of ranges) {
            if (collapsed.has(range.pos) && intersectsSelection(state, range)) collapsed.delete(range.pos)
          }
          if (!tr.docChanged && !action && collapsed.size === previous.collapsed.size) return previous
          return { ranges, collapsed, decorations: decorate(tr.doc, ranges, collapsed, options) }
        },
      },
      props: { decorations: state => foldingKey.getState(state)?.decorations },
    })]
  },
})
