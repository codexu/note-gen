import CodeBlock from '@tiptap/extension-code-block'
import { TextSelection } from '@tiptap/pm/state'

export const SelectionCodeBlock = CodeBlock.extend({
  addCommands() {
    return {
      ...this.parent?.(),
      toggleCodeBlock: attributes => ({ tr, dispatch, commands }) => {
        const fallback = () => commands.toggleNode(this.name, 'paragraph', attributes)
        const { selection } = tr
        const { $from, $to } = selection
        const range = $from.blockRange($to)
        if (!range || range.endIndex - range.startIndex < 2) return fallback()

        // Only combine sibling paragraphs. Keep Tiptap's behavior for mixed
        // selections, existing code blocks and embedded content.
        const { parent, startIndex, endIndex } = range
        if (!parent.canReplaceWith(startIndex, endIndex, this.type)) return fallback()
        const lines: string[] = []
        for (let i = startIndex; i < endIndex; i++) {
          const node = parent.child(i)
          if (node.type.name !== 'paragraph'
            || node.children.some(child => !child.isText && child.type.name !== 'hardBreak')) {
            return fallback()
          }
          lines.push(node.textBetween(0, node.content.size, '', '\n'))
        }

        if (!dispatch) return true
        const content = this.type.schema.text(lines.join('\n'))
        tr.replaceWith(range.start, range.end, this.type.create(attributes, content))
        if (selection instanceof TextSelection) {
          // Each paragraph boundary (two positions) becomes one newline.
          const from = selection.from
          const to = selection.to - (lines.length - 1)
          const backwards = selection.anchor > selection.head
          tr.setSelection(TextSelection.create(tr.doc, backwards ? to : from, backwards ? from : to))
        }
        return true
      },
    }
  },
})
