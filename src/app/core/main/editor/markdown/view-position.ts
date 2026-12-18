import { getSourceBlocks } from './markdown-snapshot'
import type { Node } from '@tiptap/pm/model'

type Range = { from: number; to: number }

// Match in document order. Repeated phrases must resolve to the current
// occurrence. Formatting delimiters and atom gaps snap to nearby visible text.
export function mapViewSelection(doc: Node, source: string, range: Range, toSource: boolean): Range {
  const spans: { visual: number; raw: number; length: number }[] = []
  let cursor = 0
  const blocks = getSourceBlocks(doc, source)
  doc.forEach((block, start, index) => {
    const bounds = blocks?.[index]
    if (bounds) {
      cursor = bounds.start
      if (block.isAtom || !block.content.size) {
        spans.push({ visual: start + (block.isAtom ? 0 : 1), raw: cursor, length: 0 })
      }
    }
    const limit = bounds?.end ?? source.length
    block.descendants((node, relative) => {
      if (!node.isText || !node.text) return
      const pos = start + relative + 1
      const text = node.text
      const offset = source.slice(cursor, Math.min(limit, cursor + text.length + 2048)).indexOf(text)
      if (offset >= 0) {
        cursor += offset
        spans.push({ visual: pos, raw: cursor, length: text.length })
        cursor += text.length
        return
      }
      // Escapes and CRLF in code blocks separate contiguous text.
      let i = 0
      while (i < text.length && cursor < limit) {
        const skip = source.slice(cursor, Math.min(limit, cursor + 512)).indexOf(text[i])
        if (skip < 0) { i++; continue }
        cursor += skip
        let length = 1
        while (i + length < text.length && cursor + length < limit && text[i + length] === source[cursor + length]) length++
        spans.push({ visual: pos + i, raw: cursor, length })
        cursor += length
        i += length
      }
    })
  })
  const project = (value: number, end: boolean) => {
    let previous = 0
    let distance = Infinity
    for (const span of spans) {
      const a = toSource ? span.visual : span.raw
      const b = toSource ? span.raw : span.visual
      if (value < a) return distance < a - value ? previous : b
      const delta = value - a
      if (delta < span.length || (end && delta === span.length)) return b + delta
      previous = b + span.length
      distance = delta - span.length
    }
    return spans.length ? previous : Math.min(value, toSource ? source.length : doc.content.size)
  }
  const from = project(range.from, false)
  return { from, to: range.from === range.to ? from : Math.max(from, project(range.to, true)) }
}

export function scrollFraction(element: HTMLElement | null) {
  if (!element) return 0
  return Math.max(0, Math.min(1, element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight)))
}
