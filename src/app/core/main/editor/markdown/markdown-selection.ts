import { getMarkRange, type JSONContent } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Slice } from '@tiptap/pm/model'
import type { Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

function isInlineCodeOnlySelection(slice: Slice): boolean {
  let hasText = false
  let containsOnlyInlineCode = true

  slice.content.descendants(node => {
    if (node.isText) {
      hasText = true
      if (!node.marks.some(mark => mark.type.name === 'code')) {
        containsOnlyInlineCode = false
      }
    } else if (node.isInline) {
      containsOnlyInlineCode = false
    }

    return containsOnlyInlineCode
  })

  return hasText && containsOnlyInlineCode
}

function isEmailAddressSelection({ $from, to }: Selection): boolean {
  const link = $from.nodeAfter?.marks.find(mark => mark.type.name === 'link')
  if (!link || typeof link.attrs.href !== 'string') return false

  // Cut shares this serializer, so retain links with extra recipients or headers.
  const address = /^mailto:([^\s@,;?]+@[^\s@,;?]+)$/i.exec(link.attrs.href)?.[1]
  if (!address) return false

  // Check the full label even when only part of the address is selected.
  const range = getMarkRange($from, link.type)
  if (!range || to > range.to) return false
  return $from.doc.textBetween(range.from, range.to, '', ' ') === address
}

function isEmptyParagraph(node: JSONContent) {
  return node.type === 'paragraph' && !node.content?.length
}

// Only annotate the temporary JSON snapshot, never the editor document.
// Nested paragraphs still need their list or quote renderer's indentation.
function markNestedEmptyParagraphs(node: JSONContent) {
  if (isEmptyParagraph(node)) {
    node.attrs = { ...node.attrs, clipboardEmpty: true }
  } else {
    node.content?.forEach(markNestedEmptyParagraphs)
  }
}

function serializeClipboardBlocks(markdown: MarkdownManager, blocks: JSONContent[]): string {
  const parts: string[] = []
  let emptyCount = 0
  for (const block of blocks) {
    if (isEmptyParagraph(block)) {
      emptyCount++
      continue
    }

    // Markdown already requires one blank line between independent blocks.
    const breaks = parts.length ? Math.max(2, emptyCount + 1) : emptyCount
    markNestedEmptyParagraphs(block)
    parts.push('\n'.repeat(breaks), markdown.serialize({ type: 'doc', content: [block] }))
    emptyCount = 0
  }
  return parts.join('') + '\n'.repeat(emptyCount)
}

// Keep literal text for plain-text clipboard targets. Formatted selections
// still need the Markdown serializer to retain their marks and structure.
export function getPlainSelectionText(slice: Slice): string | undefined {
  const node = slice.content.firstChild
  if (!node || slice.content.childCount !== 1) return

  // Select-all wraps even a single line in its paragraph.
  const text = node.type.name === 'paragraph' && node.childCount === 1 ? node.firstChild : node
  return text?.isText && !text.marks.length ? text.text : undefined
}

export function serializeMarkdownSelection(markdown: MarkdownManager, selection: Selection, slice: Slice): string {
  const plainText = getPlainSelectionText(slice)
  if (plainText !== undefined) return plainText

  const selectionJson = slice.content.toJSON()
  if (selection.$from.parent.inlineContent && selection.$from.sameParent(selection.$to)) {
    return selection.$from.parent.type.name === 'codeBlock' || isInlineCodeOnlySelection(slice) || isEmailAddressSelection(selection)
      ? slice.content.textBetween(0, slice.content.size, '\n')
      : markdown.renderNodes(selectionJson)
  }

  return serializeClipboardBlocks(markdown, selectionJson ?? [])
}

export function hasEmptyParagraph(slice: Slice): boolean {
  let found = false
  slice.content.descendants(node => {
    if (node.type.name === 'paragraph' && !node.content.size) found = true
    return !found
  })
  return found
}

// Menu actions don't go through ProseMirror's native copy event. Include its
// structured slice only when Markdown alone would lose empty paragraphs.
export async function writeClipboardBlocks(view: EditorView, markdown: MarkdownManager, slice: Slice) {
  const text = serializeClipboardBlocks(markdown, slice.content.toJSON() ?? [])
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function' && hasEmptyParagraph(slice)) {
    try {
      const { dom } = view.serializeForClipboard(slice)
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([dom.innerHTML], { type: 'text/html' }),
      })])
      return
    } catch {
      // Some webviews only support plain text writes.
    }
  }
  await navigator.clipboard.writeText(text)
}
