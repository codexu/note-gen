import type { CodeBlockOptions } from '@tiptap/extension-code-block'
import { SelectionCodeBlock } from './code-block-selection'
import { TextSelection } from '@tiptap/pm/state'
import { createCodeBlockNodeView } from './code-block-node-view'
import { createViewportLowlightPlugin } from './viewport-lowlight-plugin'
import { codeLineDecorationPlugin } from './code-line-decorations'
import { parseFencedCodeBlockToken, renderFencedCodeBlockNode } from './code-block-markdown'

interface ViewportCodeBlockOptions extends CodeBlockOptions {
  shouldHighlight?: () => boolean
  lineDecorations?: boolean
}

export const StableCodeBlockLowlight = SelectionCodeBlock.extend<ViewportCodeBlockOptions>({
  addOptions() {
    const parentOptions = this.parent?.()
    if (!parentOptions) {
      throw new Error('CodeBlock parent options are unavailable')
    }

    return {
      ...parentOptions,
      shouldHighlight: undefined,
    }
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      fenceMeta: { default: '', rendered: false, parseHTML: () => '' },
    }
  },

  // Overrides the upstream handlers that drop `~~~` fences on parse and emit a
  // fixed three-backtick fence on render (note-gen #1195).
  parseMarkdown: parseFencedCodeBlockToken,
  renderMarkdown: renderFencedCodeBlockNode,

  addNodeView() {
    return createCodeBlockNodeView(this.options.languageClassPrefix ?? null)
  },

  addProseMirrorPlugins() {
    const parentPlugins = this.parent?.() ?? []

    return [
      ...parentPlugins,
      ...(this.options.lineDecorations ? [codeLineDecorationPlugin()] : []),
      createViewportLowlightPlugin({
        name: this.name,
        defaultLanguage: this.options.defaultLanguage,
        shouldHighlight: this.options.shouldHighlight,
        lineDecorations: this.options.lineDecorations,
      }),
    ]
  },

  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {}

    return {
      ...parentShortcuts,
      'Mod-a': ({ editor }) => {
        const { selection, doc, tr } = editor.state
        const { $from, $to } = selection

        if (
          $from.parent.type !== this.type ||
          $to.parent.type !== this.type ||
          $from.start() !== $to.start()
        ) {
          return false
        }

        editor.view.dispatch(
          tr
            .setSelection(TextSelection.create(doc, $from.start(), $from.end()))
            .scrollIntoView()
        )
        return true
      },
      Enter: ({ editor }) => {
        const { selection } = editor.state
        const { $from, empty } = selection

        if (!empty || $from.parent.type !== this.type) {
          return false
        }

        const isAtEnd = $from.parentOffset === $from.parent.nodeSize - 2
        const endsWithDoubleNewline = $from.parent.textContent.endsWith('\n\n')
        const action = isAtEnd && endsWithDoubleNewline ? 'exit' : 'newline'

        if (action === 'exit') {
          return editor.chain()
            .command(({ tr }) => {
              tr.delete($from.pos - 2, $from.pos)
              return true
            })
            .exitCode()
            .run()
        }

        return editor.commands.insertContent('\n')
      },
    }
  },
})
