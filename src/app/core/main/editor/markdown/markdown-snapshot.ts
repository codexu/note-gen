import type { Editor } from '@tiptap/core'
import type { Fragment, Node } from '@tiptap/pm/model'
import { normalizeMarkdownPlaceholders, stripUnsupportedMarkdownControlCharacters } from './markdown-paragraph'
import type { SourceBlock } from './schema-markdown'

interface Block {
  node: Node
  start: number
  end: number
}

interface Snapshot {
  doc: Node
  source: string
  blocks: Block[]
  newline: string
  rendered: WeakMap<Node, string>
  originalNodes?: Set<Node>
}

const snapshots = new WeakMap<Editor, Snapshot>()
// ReplaceStep keeps the replaced fragment in the history branch. Keying
// snapshots by that fragment preserves spelling even when the two source
// versions parse to equal nodes. Discarded history can be garbage collected.
const historySnapshots = new WeakMap<Fragment, Snapshot>()

export function restoreMarkdownSnapshot(editor: Editor) {
  const { doc } = editor.state
  const snapshot = historySnapshots.get(doc.content)
  if (!snapshot) return false
  snapshots.set(editor, snapshot)
  if (snapshot.blocks.length) sourcePositions.set(doc, snapshot)
  return true
}

const sourcePositions = new WeakMap<Node, { source: string; blocks: Block[] }>()

export function getSourceBlocks(doc: Node, source: string) {
  const mapped = sourcePositions.get(doc)
  return mapped?.source === source ? mapped.blocks : undefined
}

function matches(type: string, node: Node) {
  const name = node.type.name
  if (type === name) return true
  switch (type) {
    case 'code': return name === 'codeBlock'
    case 'list': return name === 'orderedList' || name === 'bulletList'
    case 'block_math': return name === 'blockMath'
    case 'mermaid': return name === 'mermaidDiagram'
    case 'paragraph': return name === 'image'
    case 'hr': return name === 'horizontalRule'
    case 'html': return name === 'paragraph' || name === 'image' || name === 'table'
    default: return false
  }
}

// Only associate original syntax with immutable nodes if every token aligns.
// A mixed list can expand into multiple blocks. Never guess its boundaries.
export function rememberMarkdown(editor: Editor, source: string, tokens?: SourceBlock[]) {
  const { doc } = editor.state
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const rendered = new WeakMap<Node, string>()
  const blocks: Block[] = []
  const snapshot: Snapshot = { doc, source, blocks: [], newline, rendered }
  snapshots.set(editor, snapshot)
  historySnapshots.set(doc.content, snapshot)
  // Agent range edits already contain the final document and its exact
  // Markdown. Refresh the source map without reparsing or replacing its nodes.
  if (!tokens) {
    const lexer = editor.markdown?.instance
    if (!lexer) return
    try {
      tokens = new lexer.Lexer(lexer.defaults).lex(source)
    } catch {
      return
    }
  }
  let offset = 0
  let i = 0
  for (const token of tokens) {
    const raw = newline === '\n' ? token.raw : token.raw.replace(/\n/g, newline)
    if (!source.startsWith(raw, offset)) return
    const start = offset
    offset += raw.length
    if (token.type === 'space' || token.type === 'def') continue
    let node = doc.maybeChild(i)
    while (node?.type.name === 'paragraph' && !node.content.size && !/^(?:&nbsp;|&#x20;|&#32;|\u00a0)\s*$/.test(raw)) {
      blocks.push({ node, start, end: start })
      node = doc.maybeChild(++i)
    }
    if (!node || !matches(token.type, node)) return
    const end = start + raw.replace(/(?:\r?\n)+$/, '').length
    blocks.push({ node, start, end })
    i++
  }
  if (offset !== source.length) return
  while (i < doc.childCount) {
    const node = doc.child(i++)
    if (node.type.name !== 'paragraph' || node.content.size) return
    blocks.push({ node, start: offset, end: offset })
  }
  snapshot.blocks = blocks
  sourcePositions.set(doc, snapshot)
}

function renderBlock(editor: Editor, node: Node, snapshot: Snapshot) {
  const cached = snapshot.rendered.get(node)
  if (cached !== undefined) return cached
  const value = editor.markdown!.renderNodeToMarkdown(node.toJSON(), { type: 'doc' })
  const clean = node.type.name === 'table'
    ? normalizeMarkdownPlaceholders(value).replace(/^\n|\n$/g, '')
    : stripUnsupportedMarkdownControlCharacters(value)
  const markdown = clean.replace(/\r?\n/g, snapshot.newline)
  snapshot.rendered.set(node, markdown)
  return markdown
}

// Reuse unchanged blocks, including their original indentation, entities,
// reference syntax and separators. Rebuild separators after structural edits.
export function serializeEditorMarkdown(editor: Editor) {
  const snapshot = snapshots.get(editor)
  const { doc } = editor.state
  if (!snapshot || !editor.markdown) return normalizeMarkdownPlaceholders(editor.getMarkdown())
  const { source, blocks, newline } = snapshot
  if (snapshot.doc === doc || (!blocks.length && snapshot.doc.eq(doc))) return source
  const parts: string[] = []
  // Reordering equal-type siblings also changes their syntax boundaries.
  // Keep the original spelling with the moved node, not its previous slot.
  const aligned = blocks.length === doc.childCount && blocks.every(({ node, start, end }, i) => {
    const next = doc.child(i)
    if (next.eq(node)) return true
    if (start === end || node.type !== next.type || node.isAtom || (node.type.name === 'paragraph' && !next.content.size)) return false
    snapshot.originalNodes ??= new Set(blocks.map(block => block.node))
    return !snapshot.originalNodes.has(next)
  })
  if (aligned) {
    let offset = 0
    let delta = 0
    const updated: Block[] = []
    blocks.forEach(({ node, start, end }, i) => {
      const current = doc.child(i)
      const nextStart = start + delta
      if (!current.eq(node)) {
        const replacement = renderBlock(editor, current, snapshot)
        parts.push(source.slice(offset, start), replacement)
        offset = end
        delta += replacement.length - (end - start)
      }
      updated.push({ node: current, start: nextStart, end: end + delta })
    })
    parts.push(source.slice(offset))
    const result = parts.join('')
    sourcePositions.set(doc, { source: result, blocks: updated })
    return result
  }

  // Reference definitions live outside the visible node tree. If the
  // structure changed, render resolved links rather than orphaning references.
  const originals = new Map<Node, Block>()
  if (!/^ {0,3}\[[^\]\n]+\]:/m.test(source)) {
    for (const block of blocks) originals.set(block.node, block)
  }
  doc.forEach(node => {
    const original = originals.get(node)
    // An open code fence or raw HTML block could absorb a new sibling.
    const raw = original && source.slice(original.start, original.end)
    const fence = raw && /^ {0,3}(`{3,}|~{3,})/.exec(raw)
    const open = raw && fence && !new RegExp('\\n {0,3}' + fence[1][0] + '{' + fence[1].length + ',}[ \\t]*$').test(raw)
    if (raw && !open && !raw.trimStart().startsWith('<')) {
      parts.push(raw)
    } else {
      parts.push(renderBlock(editor, node, snapshot))
    }
  })
  return normalizeMarkdownPlaceholders(parts.join('\n\n').replace(/\r\n/g, '\n')).replace(/\n/g, newline)
}
