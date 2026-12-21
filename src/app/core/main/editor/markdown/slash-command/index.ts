import { Extension, type Editor, type Range, type RawCommands } from '@tiptap/core'
import { Suggestion, SuggestionPluginKey } from '@tiptap/suggestion'
import useSettingStore from '@/stores/setting'
import { suggestionOptions, findSlashMatch, type SlashCommandItem } from './suggestion'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    slashCommand: {
      triggerSlashCommand: () => ReturnType
    }
  }
}

export const SlashCommand = Extension.create({
  name: 'slashCommand',

  addOptions() {
    return {
      suggestion: {
        char: '/',
        pluginKey: SuggestionPluginKey,
        command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashCommandItem }) => {
          props.command({ editor, range })
        },
      },
    }
  },

  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        char: '/',
        findSuggestionMatch: trigger => useSettingStore.getState().enableSlashCommand ? findSlashMatch(trigger) : null,
        ...suggestionOptions,
        pluginKey: SuggestionPluginKey,
      }),
    ]
  },

  addCommands() {
    return {
      triggerSlashCommand:
        () =>
        ({ editor }) => {
          if (!useSettingStore.getState().enableSlashCommand) return false
          const tr = editor.state.tr
          tr.insertText('/')
          editor.view.dispatch(tr)
          editor.view.focus()
          return true
        },
    } as RawCommands
  },
})

export { suggestionOptions }
