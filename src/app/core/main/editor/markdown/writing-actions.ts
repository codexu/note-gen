import type { Editor } from '@tiptap/core'
import { Fragment } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { WIKI_METADATA_NODE_NAME } from './wiki-metadata-tokenizer'

export function moveBlock(editor: Editor, direction: -1 | 1) {
  if (!editor.isEditable || editor.view.composing) return false
  const { doc, selection, tr } = editor.state
  if (!(selection instanceof TextSelection)) return false
  const { $from, $to } = selection
  const range = $from.blockRange($to, parent => ['doc', 'bulletList', 'orderedList', 'taskList', 'blockquote'].includes(parent.type.name))
  if (!range) return false
  const { start, end, parent, startIndex, endIndex } = range
  const neighbor = parent.maybeChild(direction === -1 ? startIndex - 1 : endIndex)
  if (!neighbor || neighbor.type.name === WIKI_METADATA_NODE_NAME) return false
  const selected = doc.slice(start, end).content
  let protectedBlock = false
  selected.forEach(node => { if (node.type.name === WIKI_METADATA_NODE_NAME) protectedBlock = true })
  if (protectedBlock) return false

  const adjacent = Fragment.from(neighbor)
  const delta = direction * neighbor.nodeSize
  closeHistory(tr).replaceWith(start + Math.min(delta, 0), end + Math.max(delta, 0),
    direction === -1 ? selected.append(adjacent) : adjacent.append(selected))
  tr.setSelection(TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

const punctuation: Record<string, string> = { ',': '，', '.': '。', ':': '：', ';': '；', '?': '？', '!': '！' }

function formatText(value: string) {
  return value.replace(/(?:https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+|[^\s]+/gu, word => {
    if (word.includes('://') || word.startsWith('www.') || word.includes('@')) return word
    return word
      .replace(/(\p{Script=Han})([a-zA-Z0-9])/gu, '$1 $2')
      .replace(/([a-zA-Z0-9])(\p{Script=Han})/gu, '$1 $2')
      .replace(/(\p{Script=Han})([,.!?;:])(?=\p{Script=Han}|$)/gu,
        (_, han: string, mark: string) => han + punctuation[mark])
  })
}

// An explicit, undoable operation. Never format source, links, formulas or code.
export function formatCjk(editor: Editor) {
  if (!editor.isEditable || editor.view.composing) return false
  const { doc, selection, tr, schema } = editor.state
  const { $from, empty } = selection
  if (empty && !$from.parent.isTextblock) return false
  const from = empty ? $from.start() : selection.from
  const to = empty ? $from.end() : selection.to
  let mappedCursor: number | undefined
  closeHistory(tr)
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.spec.code || node.marks.some(mark => mark.type.spec.code || mark.type.name === 'link')) return false
    if (!node.isText || !node.text) return
    const start = Math.max(pos, from)
    const end = Math.min(pos + node.nodeSize, to)
    const before = node.text.slice(start - pos, end - pos)
    const after = formatText(before)
    if (before === after) return
    const mappedFrom = tr.mapping.map(start)
    if (empty && selection.from >= start && selection.from <= end) {
      mappedCursor = mappedFrom + formatText(before.slice(0, selection.from - start)).length
    }
    tr.replaceWith(mappedFrom, tr.mapping.map(end), schema.text(after, node.marks))
  })
  if (tr.docChanged) {
    if (empty) {
      const cursor = mappedCursor ?? tr.mapping.map(selection.from)
      tr.setSelection(TextSelection.create(tr.doc, cursor))
    } else {
      tr.setSelection(TextSelection.between(tr.doc.resolve(tr.mapping.map(from, -1)), tr.doc.resolve(tr.mapping.map(to))))
    }
    editor.view.dispatch(tr)
  }
  return true
}
