import type { MarkdownManager } from '@tiptap/markdown'
import type { Slice } from '@tiptap/pm/model'
import type { Selection } from '@tiptap/pm/state'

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

export function serializeMarkdownSelection(markdown: MarkdownManager, selection: Selection, slice: Slice): string {
  const selectionJson = slice.content.toJSON()
  if (selection.$from.parent.inlineContent && selection.$from.sameParent(selection.$to)) {
    return isInlineCodeOnlySelection(slice)
      ? slice.content.textBetween(0, slice.content.size, '\n')
      : markdown.renderNodes(selectionJson)
  }

  return markdown.serialize({ type: 'doc', content: selectionJson })
}
