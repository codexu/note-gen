import { EditorEditSkipped } from '@/lib/agent/editor-adapter'
import { buildTextEdits } from '@/lib/agent/text-diff'
import { normalizeMarkdownPlaceholders } from './markdown-paragraph'
import type { Editor } from '@tiptap/core'
import { ChangeSet, type TokenEncoder } from '@tiptap/pm/changeset'
import { closeHistory } from '@tiptap/pm/history'
import { Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { StepMap, Transform } from '@tiptap/pm/transform'
import { agentDebugLog } from '@/lib/agent/debug-log'
import { WIKI_METADATA_NODE_NAME, WIKI_METADATA_REPLACE_DOCUMENT } from './wiki-metadata-tokenizer'

// Include marks and attributes so formula-only and formatting-only edits count.
const agentDiffTokenEncoder: TokenEncoder<string> = {
  encodeCharacter: (character, marks) => marks.length > 0
    ? JSON.stringify([character, marks.map(mark => mark.toJSON())])
    : String(character),
  encodeNodeStart: node => JSON.stringify([node.type.name, node.attrs, node.marks.map(mark => mark.toJSON())]),
  encodeNodeEnd: node => `end:${node.type.name}`,
  compareTokens: (left, right) => left === right,
}

export interface DocumentChange {
  fromA: number
  toA: number
  fromB: number
  toB: number
}

interface ChildEntry {
  node: ProseMirrorNode
  pos: number
  key: string
}

function collectChildren(node: ProseMirrorNode, parentPos: number): ChildEntry[] {
  const entries: ChildEntry[] = []
  let pos = parentPos + 1
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index)
    entries.push({ node: child, pos, key: JSON.stringify(child.toJSON()) })
    pos += child.nodeSize
  }
  return entries
}

function alignEqualChildren(
  oldChildren: ChildEntry[],
  newChildren: ChildEntry[],
): Array<{ oldIndex: number; newIndex: number }> {
  const matches: Array<{ oldIndex: number; newIndex: number }> = []

  const align = (a: number, endA: number, b: number, endB: number, depth = 0) => {
    while (a < endA && b < endB && oldChildren[a].node.eq(newChildren[b].node)) {
      matches.push({ oldIndex: a, newIndex: b })
      a += 1
      b += 1
    }
    let suffix = 0
    while (
      a < endA - suffix
      && b < endB - suffix
      && oldChildren[endA - suffix - 1].node.eq(newChildren[endB - suffix - 1].node)
    ) {
      suffix += 1
    }
    const tailA = endA - suffix
    const tailB = endB - suffix

    if (a < tailA && b < tailB) {
      const oldPositions = new Map<string, number>()
      const newPositions = new Map<string, number>()
      for (let i = a; i < tailA; i += 1) {
        const key = oldChildren[i].key
        oldPositions.set(key, oldPositions.has(key) ? -1 : i)
      }
      for (let j = b; j < tailB; j += 1) {
        const key = newChildren[j].key
        newPositions.set(key, newPositions.has(key) ? -1 : j)
      }

      const pairs: Array<{ oldIndex: number; newIndex: number }> = []
      for (let i = a; i < tailA; i += 1) {
        const key = oldChildren[i].key
        const next = newPositions.get(key)
        if (
          oldPositions.get(key) === i
          && next !== undefined
          && next >= 0
          && oldChildren[i].node.eq(newChildren[next].node)
        ) {
          pairs.push({ oldIndex: i, newIndex: next })
        }
      }

      const tails: number[] = []
      const previous = new Int32Array(pairs.length).fill(-1)
      pairs.forEach((pair, index) => {
        let low = 0
        let high = tails.length
        while (low < high) {
          const middle = (low + high) >>> 1
          if (pairs[tails[middle]].newIndex < pair.newIndex) low = middle + 1
          else high = middle
        }
        if (low > 0) previous[index] = tails[low - 1]
        tails[low] = index
      })

      const anchors: Array<{ oldIndex: number; newIndex: number }> = []
      for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]) {
        anchors.push(pairs[index])
      }
      anchors.reverse()

      if (anchors.length > 0 && depth < 64) {
        let curA = a
        let curB = b
        for (const anchor of anchors) {
          align(curA, anchor.oldIndex, curB, anchor.newIndex, depth + 1)
          matches.push(anchor)
          curA = anchor.oldIndex + 1
          curB = anchor.newIndex + 1
        }
        align(curA, tailA, curB, tailB, depth + 1)
      } else if ((tailA - a + 1) * (tailB - b + 1) <= 10_000) {
        const width = tailB - b + 1
        const matrix = new Uint32Array((tailA - a + 1) * width)
        for (let i = tailA - 1; i >= a; i -= 1) {
          for (let j = tailB - 1; j >= b; j -= 1) {
            const offset = (i - a) * width + j - b
            matrix[offset] = oldChildren[i].node.eq(newChildren[j].node)
              ? matrix[offset + width + 1] + 1
              : Math.max(matrix[offset + width], matrix[offset + 1])
          }
        }
        let curA = a
        let curB = b
        while (curA < tailA && curB < tailB) {
          if (oldChildren[curA].node.eq(newChildren[curB].node)) {
            matches.push({ oldIndex: curA, newIndex: curB })
            curA += 1
            curB += 1
          } else {
            const offset = (curA - a) * width + curB - b
            if (matrix[offset + width] >= matrix[offset + 1]) curA += 1
            else curB += 1
          }
        }
      } else {
        const positions = new Map<string, number[]>()
        for (let j = b; j < tailB; j += 1) {
          const list = positions.get(newChildren[j].key) ?? []
          list.push(j)
          positions.set(newChildren[j].key, list)
        }
        let curB = b
        for (let i = a; i < tailA; i += 1) {
          const list = positions.get(oldChildren[i].key)
          if (!list) continue
          let low = 0
          let high = list.length
          while (low < high) {
            const middle = (low + high) >>> 1
            if (list[middle] < curB) low = middle + 1
            else high = middle
          }
          const match = list[low]
          if (match !== undefined && oldChildren[i].node.eq(newChildren[match].node)) {
            matches.push({ oldIndex: i, newIndex: match })
            curB = match + 1
          }
        }
      }
    }

    for (let index = 0; index < suffix; index += 1) {
      matches.push({ oldIndex: tailA + index, newIndex: tailB + index })
    }
  }

  align(0, oldChildren.length, 0, newChildren.length)
  return matches
}

function nodeTextSimilarity(left: ProseMirrorNode, right: ProseMirrorNode): number {
  const a = left.textContent.trim()
  const b = right.textContent.trim()
  if (!a || !b) return !a && !b && left.sameMarkup(right) ? 1 : 0
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0
  const bigrams = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i += 1) {
    const gram = a.slice(i, i + 2)
    bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1)
  }
  let shared = 0
  for (let i = 0; i < b.length - 1; i += 1) {
    const gram = b.slice(i, i + 2)
    const count = bigrams.get(gram) ?? 0
    if (count > 0) {
      shared += 1
      bigrams.set(gram, count - 1)
    }
  }
  return (2 * shared) / ((a.length - 1) + (b.length - 1))
}

const SIMILAR_NODE_THRESHOLD = 0.4

function pairSimilarChildren(
  oldSlice: ChildEntry[],
  newSlice: ChildEntry[],
): Array<{ oldIndex: number; newIndex: number }> {
  const rows = oldSlice.length
  const cols = newSlice.length
  if (rows === 0 || cols === 0 || rows * cols > 2_500) return []

  const width = cols + 1
  const dp = new Float64Array((rows + 1) * width)
  const choice = new Uint8Array((rows + 1) * width) // 1 = match, 2 = skip old, 3 = skip new

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      const offset = i * width + j
      let best = dp[(i + 1) * width + j]
      let action = 2
      const skipNew = dp[i * width + (j + 1)]
      if (skipNew > best) {
        best = skipNew
        action = 3
      }
      if (oldSlice[i].node.sameMarkup(newSlice[j].node)) {
        const similarity = nodeTextSimilarity(oldSlice[i].node, newSlice[j].node)
        if (similarity >= SIMILAR_NODE_THRESHOLD) {
          const matched = similarity + dp[(i + 1) * width + (j + 1)]
          if (matched > best) {
            best = matched
            action = 1
          }
        }
      }
      dp[offset] = best
      choice[offset] = action
    }
  }

  const pairs: Array<{ oldIndex: number; newIndex: number }> = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    const action = choice[i * width + j]
    if (action === 1) {
      pairs.push({ oldIndex: i, newIndex: j })
      i += 1
      j += 1
    } else if (action === 2) {
      i += 1
    } else {
      j += 1
    }
  }
  return pairs
}

function diffTextblock(
  oldNode: ProseMirrorNode,
  newNode: ProseMirrorNode,
  posA: number,
  posB: number,
  out: DocumentChange[],
) {
  const changes = ChangeSet.create(oldNode, undefined, agentDiffTokenEncoder).addSteps(
    newNode,
    [new StepMap([0, oldNode.content.size, newNode.content.size])],
    'agent'
  ).changes
  for (const change of changes) {
    out.push({
      fromA: posA + 1 + change.fromA,
      toA: posA + 1 + change.toA,
      fromB: posB + 1 + change.fromB,
      toB: posB + 1 + change.toB,
    })
  }
}

export function documentChanges(before: ProseMirrorNode, after: ProseMirrorNode): DocumentChange[] {
  const changes: DocumentChange[] = []

  const emitGap = (
    oldChildren: ChildEntry[],
    oldStart: number,
    oldEnd: number,
    oldFallbackPos: number,
    newChildren: ChildEntry[],
    newStart: number,
    newEnd: number,
    newFallbackPos: number,
    allowPairing: boolean,
  ) => {
    const oldCount = oldEnd - oldStart
    const newCount = newEnd - newStart
    if (oldCount === 0 && newCount === 0) return

    const fromA = oldCount > 0 ? oldChildren[oldStart].pos : oldFallbackPos
    const toA = oldCount > 0
      ? oldChildren[oldEnd - 1].pos + oldChildren[oldEnd - 1].node.nodeSize
      : oldFallbackPos
    const fromB = newCount > 0 ? newChildren[newStart].pos : newFallbackPos
    const toB = newCount > 0
      ? newChildren[newEnd - 1].pos + newChildren[newEnd - 1].node.nodeSize
      : newFallbackPos

    if (oldCount === 0 || newCount === 0) {
      changes.push({ fromA, toA, fromB, toB })
      return
    }
    if (oldCount === 1 && newCount === 1) {
      collect(oldChildren[oldStart].node, newChildren[newStart].node, oldChildren[oldStart].pos, newChildren[newStart].pos)
      return
    }
    if (allowPairing) {
      const oldSlice = oldChildren.slice(oldStart, oldEnd)
      const newSlice = newChildren.slice(newStart, newEnd)
      const pairs = pairSimilarChildren(oldSlice, newSlice)
      if (pairs.length > 0) {
        let curOld = oldStart
        let curNew = newStart
        let curOldPos = fromA
        let curNewPos = fromB
        for (const pair of pairs) {
          const matchOld = oldStart + pair.oldIndex
          const matchNew = newStart + pair.newIndex
          emitGap(oldChildren, curOld, matchOld, curOldPos, newChildren, curNew, matchNew, curNewPos, false)
          const oldEntry = oldChildren[matchOld]
          const newEntry = newChildren[matchNew]
          collect(oldEntry.node, newEntry.node, oldEntry.pos, newEntry.pos)
          curOld = matchOld + 1
          curNew = matchNew + 1
          curOldPos = oldEntry.pos + oldEntry.node.nodeSize
          curNewPos = newEntry.pos + newEntry.node.nodeSize
        }
        emitGap(oldChildren, curOld, oldEnd, curOldPos, newChildren, curNew, newEnd, curNewPos, false)
        return
      }
    }
    changes.push({ fromA, toA, fromB, toB })
  }

  const collect = (oldNode: ProseMirrorNode, newNode: ProseMirrorNode, posA: number, posB: number) => {
    if (oldNode.eq(newNode)) return
    if (oldNode.isAtom || !oldNode.sameMarkup(newNode)) {
      changes.push({
        fromA: posA,
        toA: posA + oldNode.nodeSize,
        fromB: posB,
        toB: posB + newNode.nodeSize,
      })
      return
    }
    if (oldNode.isTextblock) {
      diffTextblock(oldNode, newNode, posA, posB, changes)
      return
    }

    const oldChildren = collectChildren(oldNode, posA)
    const newChildren = collectChildren(newNode, posB)
    const matches = alignEqualChildren(oldChildren, newChildren)
    let curOld = 0
    let curNew = 0
    let curOldPos = posA + 1
    let curNewPos = posB + 1
    for (const match of matches) {
      emitGap(oldChildren, curOld, match.oldIndex, curOldPos, newChildren, curNew, match.newIndex, curNewPos, true)
      const oldEntry = oldChildren[match.oldIndex]
      const newEntry = newChildren[match.newIndex]
      curOld = match.oldIndex + 1
      curNew = match.newIndex + 1
      curOldPos = oldEntry.pos + oldEntry.node.nodeSize
      curNewPos = newEntry.pos + newEntry.node.nodeSize
    }
    emitGap(oldChildren, curOld, oldChildren.length, curOldPos, newChildren, curNew, newChildren.length, curNewPos, true)
  }

  collect(before, after, -1, -1)
  return changes
}

export interface DiffPreviewRange {
  fromA: number
  toA: number
  fromB: number
  toB: number
  inline: boolean
  depth: number
}

function expandToChildren(doc: ProseMirrorNode, from: number, to: number, depth: number) {
  const $from = doc.resolve(from)
  const $to = doc.resolve(to)
  return {
    from: $from.depth > depth ? $from.before(depth + 1) : from,
    to: $to.depth > depth ? $to.after(depth + 1) : to,
  }
}

function hasMergedTableRows(node: ProseMirrorNode) {
  let merged = false
  node.descendants(child => {
    if (Number(child.attrs.rowspan ?? 1) > 1) merged = true
    return !merged
  })
  return merged
}

export function buildPreviewRange(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  change: Pick<DiffPreviewRange, 'fromA' | 'toA' | 'fromB' | 'toB'>
): DiffPreviewRange {
  const $fromA = before.resolve(change.fromA)
  const $toA = before.resolve(change.toA)
  const $fromB = after.resolve(change.fromB)
  const $toB = after.resolve(change.toB)
  const sharedDepth = Math.min($fromA.sharedDepth(change.toA), $fromB.sharedDepth(change.toB))
  let depth = 0

  // Only descend through matching containers. A change to a container's own
  // attributes or structure is reviewed at its parent, while a text change in
  // a deeply nested list item or table cell stays in that item or cell.
  for (let candidate = 1; candidate <= sharedDepth; candidate += 1) {
    const oldParent = $fromA.node(candidate)
    const newParent = $fromB.node(candidate)
    if (!oldParent.sameMarkup(newParent)) break
    // Structural table changes are reviewed one row at a time. Keeping rows as
    // the smallest structural unit preserves valid columns while row widgets
    // stay inside the table's tbody. Text edits still descend into a cell.
    // Repeating a row that spans another row would alter the untouched cells'
    // geometry. Such structural edits retain a separate full-table preview.
    const spansRows = oldParent.type.spec.tableRole === 'table'
      && (hasMergedTableRows(oldParent) || hasMergedTableRows(newParent))
    if (!oldParent.isTextblock && oldParent.type.spec.tableRole !== 'row' && !spansRows) {
      depth = candidate
    }
  }

  const inline = $fromA.sameParent($toA)
    && $fromB.sameParent($toB)
    && $fromA.parent.isTextblock
    && $fromB.parent.isTextblock
    && $fromA.depth === $fromB.depth
    && sharedDepth === $fromA.depth
    && $fromA.parent.sameMarkup($fromB.parent)
    && depth === $fromA.depth - 1

  if (inline) return { ...change, inline: true, depth: $fromA.depth }

  const oldRange = expandToChildren(before, change.fromA, change.toA, depth)
  const newRange = expandToChildren(after, change.fromB, change.toB, depth)
  return {
    fromA: oldRange.from,
    toA: oldRange.to,
    fromB: newRange.from,
    toB: newRange.to,
    inline: false,
    depth,
  }
}

interface ChangedRange {
  fromA: number
  toA: number
}

function assertAgentMetadataPreserved(before: ProseMirrorNode, after: ProseMirrorNode) {
  if (before.firstChild?.type.name !== WIKI_METADATA_NODE_NAME) return
  const retained = new Set<string>()
  after.forEach(node => {
    if (node.type.name === WIKI_METADATA_NODE_NAME && typeof node.attrs.raw === 'string') retained.add(node.attrs.raw)
  })
  before.forEach(node => {
    if (node.type.name === WIKI_METADATA_NODE_NAME && typeof node.attrs.raw === 'string' && !retained.has(node.attrs.raw)) {
      throw new EditorEditSkipped('该改动涉及受保护的 Wiki 元数据，未应用。请保留元数据后重新生成局部差异。')
    }
  })
}

function collectDirectChildren(doc: ProseMirrorNode, from: number, to: number, depth: number): ProseMirrorNode[] {
  const $from = doc.resolve(from)
  const safeDepth = Math.min(depth, $from.depth)
  const container = $from.node(safeDepth)
  const containerStart = safeDepth === 0 ? 0 : $from.start(safeDepth)
  const children: ProseMirrorNode[] = []
  let offset = containerStart
  for (let index = 0; index < container.childCount; index += 1) {
    const child = container.child(index)
    const end = offset + child.nodeSize
    if (offset >= from && end <= to) {
      children.push(child)
    }
    offset = end
  }
  return children
}

function isWholeDocumentStructuralReformat(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  const retained = new Set<string>()
  after.nodesBetween(0, after.content.size, node => {
    if ((node.isTextblock && node.content.size > 0) || (node.isAtom && !node.isText)) {
      retained.add(JSON.stringify(node.toJSON()))
      return false
    }
  })
  if (retained.size === 0) return false
  let preserved = false
  before.nodesBetween(0, before.content.size, node => {
    if (preserved) return false
    if (((node.isTextblock && node.content.size > 0) || (node.isAtom && !node.isText))
      && retained.has(JSON.stringify(node.toJSON()))) {
      preserved = true
      return false
    }
  })
  return preserved
}

/** Structural parsing must not pull unchanged blocks into a local replacement. */
export function assertAgentChangeLocal(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  range: DiffPreviewRange
) {
  if (before.childCount > 1 && range.fromA === 0 && range.toA === before.content.size
    && !isWholeDocumentStructuralReformat(before, after)) {
    throw new EditorEditSkipped('本次修改会替换整个文档，已拒绝执行；请拆分为局部修改。')
  }
  if (range.inline || range.fromA === range.toA || range.fromB === range.toB) return
  const oldNode = before.nodeAt(range.fromA)
  const newNode = after.nodeAt(range.fromB)
  // Attribute edits and structural edits within one existing block (including
  // table rows, list items and extension nodes) are legitimate local updates.
  if (oldNode && newNode && oldNode.type === newNode.type
    && range.toA === range.fromA + oldNode.nodeSize
    && range.toB === range.fromB + newNode.nodeSize) return
  const oldChildren = collectDirectChildren(before, range.fromA, range.toA, range.depth)
  // Converting or replacing a single block/container (for example a paragraph
  // to a heading/quote/list, or a bullet list to an ordered list) is local.
  if (oldChildren.length <= 1) return
  const newChildren = collectDirectChildren(after, range.fromB, range.toB, range.depth)
  const retained = new Set<string>()
  for (const child of newChildren) {
    if (!child.isTextblock || child.content.size > 0) {
      retained.add(JSON.stringify(child.toJSON()))
    }
  }
  for (const child of oldChildren) {
    if ((!child.isTextblock || child.content.size > 0) && retained.has(JSON.stringify(child.toJSON()))) {
      throw new EditorEditSkipped('局部修改扩大到了未修改的内容，已拒绝整段替换，未写入笔记。请使用更小的行范围或精确选区重试，并保留原有缩进和结构。')
    }
  }
}

export function assertAgentDocumentChangeLocal(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  scope?: { from: number; to: number }
) {
  assertAgentMetadataPreserved(before, after)
  const structuralReformat = before.childCount > 1 && isWholeDocumentStructuralReformat(before, after)
  for (const change of documentChanges(before, after)) {
    if (change.fromA <= 1 && change.toA >= before.content.size - 1 && before.childCount > 1 && !structuralReformat) {
      throw new EditorEditSkipped('本次修改会替换整个文档，已拒绝执行；请拆分为局部修改。')
    }
    const expanded = buildPreviewRange(before, after, change)
    if (expanded.fromA === 0 && expanded.toA === before.content.size && before.childCount > 1 && !structuralReformat) {
      throw new EditorEditSkipped('本次修改会替换整个文档，已拒绝执行；请拆分为局部修改。')
    }
    if (scope) {
      const $from = before.resolve(scope.from)
      const $to = before.resolve(scope.to)
      // Node markup lives just outside its text selection. Permit those
      // boundary tokens for headings, marks, quotes and other local conversions.
      const from = $from.depth > 0 ? $from.before($from.depth) : scope.from
      const to = $to.depth > 0 ? $to.after($to.depth) : scope.to
      if (change.fromA < from || change.toA > to) {
        throw new EditorEditSkipped('编辑超出指定选区，已拒绝写入。')
      }
      // Exact selections already define the permitted structural change. Do
      // not reject a valid wrap/unwrap merely because its text stays unchanged.
      continue
    }
    assertAgentChangeLocal(before, after, expanded)
  }
}

export function assertAgentMarkdownChangeLocal(editor: Editor, before: string, after: string) {
  const original = editor.markdown?.parse(before)
  const modified = editor.markdown?.parse(after)
  if (!original || !modified) throw new Error('Markdown parser is unavailable')
  const originalDoc = editor.schema.nodeFromJSON(original)
  const modifiedDoc = editor.schema.nodeFromJSON(modified)
  assertAgentDocumentChangeLocal(originalDoc, modifiedDoc)
}

/** Build the exact range edit used by both review and confirmed writes. */
export function buildAgentRangeEdit(
  editor: Editor,
  content: string,
  range: { from: number; to: number },
  parseInlineMarkdown = false
): Transaction {
  const before = editor.state.doc
  const from = Math.min(Math.max(0, range.from), before.content.size)
  const to = Math.min(Math.max(from, range.to), before.content.size)
  const $from = before.resolve(from)
  const $to = before.resolve(to)
  const inlineRange = $from.sameParent($to) && $from.parent.isTextblock
  const transaction = closeHistory(editor.state.tr)

  if (!content) {
    transaction.deleteRange(from, to)
  } else if (!parseInlineMarkdown && !content.includes('\n') && inlineRange) {
    transaction.insertText(content, from, to)
  } else {
    const parsed = editor.markdown?.parse(content)
    if (!parsed) throw new Error('Markdown parser is unavailable')
    const modifiedDoc = editor.schema.nodeFromJSON(parsed)
    const paragraph = modifiedDoc.firstChild
    if (parseInlineMarkdown && inlineRange && modifiedDoc.childCount === 1
      && paragraph?.type.name === 'paragraph') {
      transaction.replaceWith(from, to, paragraph.content)
    } else {
      transaction.replaceRange(from, to, new Slice(modifiedDoc.content, 0, 0))
    }
  }

  assertAgentDocumentChangeLocal(before, transaction.doc, { from, to })
  return transaction
}

/** Transfer only the range edit from serialized Markdown back onto its raw source. */
export function mapAgentSerializedMarkdownChanges(
  originalMarkdown: string,
  serializedBefore: string,
  serializedAfter: string,
): string {
  const edits = buildTextEdits(serializedBefore, serializedAfter)
  const normalization = buildTextEdits(serializedBefore, originalMarkdown)
  const sourceMap = new StepMap(normalization.flatMap(edit => [edit.from, edit.to - edit.from, edit.text.length]))
  let candidate = originalMarkdown
  for (const edit of [...edits].reverse()) {
    const overlapsNormalization = normalization.some(normalized => {
      if (edit.from === edit.to) return normalized.from < edit.from && edit.from < normalized.to
      if (normalized.from === normalized.to) return edit.from < normalized.from && normalized.from < edit.to
      return edit.from < normalized.to && normalized.from < edit.to
    })
    if (overlapsNormalization) {
      throw new EditorEditSkipped('该选区与 Markdown 格式转换范围重叠，本次改动未应用。')
    }
    // At a zero-width insertion, stay before untouched raw whitespace such as
    // the final newline. Replacements exclude normalization at both boundaries.
    const from = sourceMap.map(edit.from, edit.from === edit.to ? -1 : 1)
    const to = edit.from === edit.to ? from : sourceMap.map(edit.to, -1)
    if (to < from || originalMarkdown.slice(from, to) !== serializedBefore.slice(edit.from, edit.to)) {
      throw new EditorEditSkipped('无法准确定位原文中的选区，本次改动未应用。')
    }
    candidate = candidate.slice(0, from) + edit.text + candidate.slice(to)
  }
  return candidate
}

/** Verify the preserved raw source produces the exact proposed live document. */
export function buildAgentRangeMarkdown(
  editor: Editor,
  originalMarkdown: string,
  modifiedDoc: ProseMirrorNode,
  currentDoc: ProseMirrorNode = editor.state.doc,
): string {
  if (currentDoc.eq(modifiedDoc)) return originalMarkdown
  const markdown = editor.markdown
  if (!markdown) throw new Error('Markdown parser is unavailable')
  const serializedBefore = normalizeMarkdownPlaceholders(markdown.serialize(currentDoc.toJSON()))
  const serializedAfter = normalizeMarkdownPlaceholders(markdown.serialize(modifiedDoc.toJSON()))
  const candidate = mapAgentSerializedMarkdownChanges(originalMarkdown, serializedBefore, serializedAfter)
  const verifiedDoc = buildAgentMarkdownEdit(editor, originalMarkdown, candidate, currentDoc)
  if (!verifiedDoc.eq(modifiedDoc)) {
    throw new EditorEditSkipped('原文映射与选区修改结果不一致，本次改动未应用。')
  }
  return candidate
}

/** Dispatch only local steps; never use setContent for an Agent edit. */
export function applyAgentDocumentEdit(editor: Editor, modifiedDoc: ProseMirrorNode) {
  const before = editor.state.doc
  assertAgentDocumentChangeLocal(before, modifiedDoc)
  const changes = documentChanges(before, modifiedDoc)
  const transaction = closeHistory(editor.state.tr)
  for (const change of [...changes].reverse()) {
    assertAgentChangeLocal(before, modifiedDoc, buildPreviewRange(before, modifiedDoc, change))
    transaction.replace(change.fromA, change.toA, modifiedDoc.slice(change.fromB, change.toB))
  }
  if (!transaction.doc.eq(modifiedDoc)) throw new EditorEditSkipped('局部编辑结果与预期不一致，未写入笔记。')
  if (transaction.docChanged) editor.view.dispatch(transaction)
  if (!editor.state.doc.eq(modifiedDoc)) throw new Error('编辑器未接受局部编辑，未完成写入。请等待当前预览结束后重试。')
  if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
}

/** Trusted history restoration only; callers must verify the recorded result first. */
export function applyAgentSnapshotRestore(editor: Editor, content: string): void {
  const parsed = editor.markdown?.parse(content)
  if (!parsed) throw new Error('Markdown parser is unavailable')
  const target = editor.schema.nodeFromJSON(parsed)
  const before = editor.state.doc
  const transaction = closeHistory(editor.state.tr).setMeta(WIKI_METADATA_REPLACE_DOCUMENT, true)
  for (const change of [...documentChanges(before, target)].reverse()) {
    transaction.replace(change.fromA, change.toA, target.slice(change.fromB, change.toB))
  }
  if (!transaction.doc.eq(target)) throw new Error('撤销结果与记录不一致，未写入笔记。')
  if (transaction.docChanged) editor.view.dispatch(transaction)
  if (!editor.state.doc.eq(target)) throw new Error('编辑器未接受撤销，未写入笔记。')
  if (transaction.docChanged) editor.view.dispatch(closeHistory(editor.state.tr))
}

function collectAtomicNodes(doc: ProseMirrorNode) {
  const nodes: { node: ProseMirrorNode; position: number }[] = []
  doc.descendants((node, position) => {
    if (node.isAtom && !node.isText) {
      nodes.push({ node, position })
    }
  })
  return nodes
}

function mapAtomicAttributeChange(
  originalDoc: ProseMirrorNode,
  modifiedDoc: ProseMirrorNode,
  currentDoc: ProseMirrorNode,
  change: ChangedRange & { fromB: number; toB: number }
) {
  const original = originalDoc.nodeAt(change.fromA)
  const modified = modifiedDoc.nodeAt(change.fromB)
  agentDebugLog('editor_atom_mapping_candidate', {
    original: original?.toJSON(),
    modified: modified?.toJSON(),
    originalSize: original?.nodeSize,
    modifiedSize: modified?.nodeSize,
    change,
  })
  if (!original || !modified
    || (!original.isAtom || original.isText)
    || original.type !== modified.type
    || change.toA !== change.fromA + original.nodeSize
    || change.toB !== change.fromB + modified.nodeSize) return undefined

  const sourceAtoms = collectAtomicNodes(originalDoc)
  const currentAtoms = collectAtomicNodes(currentDoc)
  agentDebugLog('editor_atom_mapping_sequence', {
    original: sourceAtoms.map(entry => ({ position: entry.position, type: entry.node.type.name, attrs: entry.node.attrs })),
    current: currentAtoms.map(entry => ({ position: entry.position, type: entry.node.type.name, attrs: entry.node.attrs })),
  })
  const sourceMatches = sourceAtoms.filter(entry => entry.node.eq(original))
  const currentMatches = currentAtoms.filter(entry => entry.node.eq(original))
  if (sourceMatches.length === 1 && currentMatches.length === 1) {
    return { position: currentMatches[0].position, node: modified }
  }
  // Extension nodes are atomic. Locate them by their unchanged ordered sequence
  // instead of mapping through a surrounding range of empty paragraph changes.
  if (sourceAtoms.length !== currentAtoms.length
    || sourceAtoms.some((entry, index) => !entry.node.eq(currentAtoms[index].node))) return undefined

  const index = sourceAtoms.findIndex(entry => entry.position === change.fromA)
  return index < 0 ? undefined : { position: currentAtoms[index].position, node: modified }
}

function rangesOverlap(left: ChangedRange, right: ChangedRange) {
  if (left.fromA === left.toA) {
    return right.fromA < left.fromA && left.fromA < right.toA
  }
  if (right.fromA === right.toA) {
    return left.fromA < right.fromA && right.fromA < left.toA
  }
  return left.fromA < right.toA && right.fromA < left.toA
}

function insertOrderedListSibling(
  editor: Editor,
  originalMarkdown: string,
  modifiedMarkdown: string,
  currentDoc: ProseMirrorNode
): ProseMirrorNode | undefined {
  const before = originalMarkdown.split('\n')
  const after = modifiedMarkdown.split('\n')
  if (after.length !== before.length + 1) return undefined

  let index = 0
  while (index < before.length && before[index] === after[index]) index += 1
  if (index === 0 || before.slice(index).some((line, offset) => line !== after[index + 1 + offset])) return undefined

  const previous = /^(\s*)(\d+)\.\s+(.+)$/.exec(before[index - 1])
  const inserted = /^(\s*)(\d+)\.\s+(.+)$/.exec(after[index])
  if (!previous || !inserted || Number(inserted[2]) !== Number(previous[2]) + 1) return undefined

  const anchors: number[] = []
  currentDoc.descendants((node, position) => {
    if (node.type.name !== 'paragraph' || !node.isTextblock) return
    const markdown = editor.markdown?.serialize({ type: 'doc', content: [node.toJSON()] }).trim()
    if (markdown === previous[3].trim()) anchors.push(position)
  })
  if (anchors.length !== 1) return undefined

  const $anchor = currentDoc.resolve(anchors[0] + 1)
  for (let depth = $anchor.depth - 1; depth > 0; depth -= 1) {
    const item = $anchor.node(depth)
    const list = $anchor.node(depth - 1)
    if (item.type.name !== 'listItem' || list.type.name !== 'orderedList') continue
    if ($anchor.index(depth) !== 0) return undefined
    const number = Number(list.attrs.start ?? 1) + $anchor.index(depth - 1)
    if (number !== Number(previous[2])) return undefined

    const parsed = editor.markdown?.parse(`1. ${inserted[3]}`)
    const parsedList = parsed?.content?.[0]
    const parsedItem = parsedList?.type === 'orderedList' ? parsedList.content?.[0] : undefined
    if (!parsedItem || parsedItem.type !== 'listItem' || parsedList?.content?.length !== 1) return undefined
    const itemNode = editor.schema.nodeFromJSON(parsedItem)
    const nextItem = list.maybeChild($anchor.index(depth - 1) + 1)
    if (nextItem?.eq(itemNode)) {
      throw new Error('相同的列表项已存在，未重复插入。')
    }
    const transaction = new Transform(currentDoc)
    transaction.insert($anchor.after(depth), itemNode)
    transaction.doc.check()
    agentDebugLog('editor_list_sibling_inserted', { anchor: previous[3], position: $anchor.after(depth) })
    return transaction.doc
  }
  return undefined
}

/** Apply only the requested Markdown changes to the live document. Parsing the
 * original snapshot provides a baseline: serialization differences between that
 * baseline and the live document must not become part of the Agent's edit.
 * Both approval previews and confirmed writes use this same path.
 */
export function buildAgentMarkdownEdit(
  editor: Editor,
  originalMarkdown: string,
  modifiedMarkdown: string,
  currentDoc: ProseMirrorNode = editor.state.doc
) {
  const listInsertion = insertOrderedListSibling(editor, originalMarkdown, modifiedMarkdown, currentDoc)
  if (listInsertion) return listInsertion
  const originalJson = editor.markdown?.parse(originalMarkdown)
  const modifiedJson = editor.markdown?.parse(modifiedMarkdown)
  if (!originalJson || !modifiedJson) throw new Error('Markdown parser is unavailable')

  const originalDoc = editor.schema.nodeFromJSON(originalJson)
  const modifiedDoc = editor.schema.nodeFromJSON(modifiedJson)
  assertAgentMetadataPreserved(currentDoc, modifiedDoc)
  const requestedChanges = documentChanges(originalDoc, modifiedDoc)
  for (const change of requestedChanges) {
    assertAgentChangeLocal(originalDoc, modifiedDoc, buildPreviewRange(originalDoc, modifiedDoc, change))
  }
  if (originalDoc.eq(currentDoc)) return modifiedDoc
  if (requestedChanges.length === 0) return currentDoc

  const serializationChanges = documentChanges(originalDoc, currentDoc)
  agentDebugLog('editor_markdown_edit_rebased', {
    requestedChangeCount: requestedChanges.length,
    serializationChangeCount: serializationChanges.length,
    originalDocSize: originalDoc.content.size,
    currentDocSize: currentDoc.content.size,
  })
  const sourceToCurrent = new StepMap(serializationChanges.flatMap(change => [
    change.fromA,
    change.toA - change.fromA,
    change.toB - change.fromB,
  ]))
  const transaction = new Transform(currentDoc)

  // Work from the end so each mapped position still refers to the live snapshot.
  for (const change of [...requestedChanges].reverse()) {
    if (serializationChanges.some(serialization => rangesOverlap(change, serialization))) {
      const atomicEdit = mapAtomicAttributeChange(originalDoc, modifiedDoc, currentDoc, change)
      if (atomicEdit) {
        transaction.setNodeMarkup(atomicEdit.position, undefined, atomicEdit.node.attrs, atomicEdit.node.marks)
        agentDebugLog('editor_markdown_atom_rebased', { position: atomicEdit.position, type: atomicEdit.node.type.name })
        continue
      }
      agentDebugLog('editor_markdown_edit_overlap', {
        change,
        serializationChanges: serializationChanges.filter(serialization => rangesOverlap(change, serialization)),
      })
      // A local edit must never silently accept unrelated parse changes. The
      // user can use an exact selection when the source range is ambiguous.
      throw new EditorEditSkipped('该修改范围与 Markdown 转换差异重叠，请选中目标内容后重试；未修改笔记。')
    }
    const from = sourceToCurrent.map(change.fromA, 1)
    const to = change.fromA === change.toA ? from : sourceToCurrent.map(change.toA, -1)
    transaction.replace(from, to, modifiedDoc.slice(change.fromB, change.toB))
  }

  transaction.doc.check()
  return transaction.doc
}
