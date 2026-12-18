import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

interface SearchStorage {
  searchTerm: string
  caseSensitive: boolean
  results: { from: number; to: number }[]
  resultIndex: number
}

declare module '@tiptap/core' {
  interface Storage {
    searchAndReplace: SearchStorage
  }
}

const key = new PluginKey<DecorationSet>('noteSearch')

export const SearchAndReplace = Extension.create<Record<string, never>, SearchStorage>({
  name: 'searchAndReplace',
  addStorage: () => ({ searchTerm: '', caseSensitive: false, results: [], resultIndex: 0 }),
  addProseMirrorPlugins() {
    const search = this.storage
    let term = ''
    let sensitive = false
    let index = -1
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: () => {
          term = ''
          sensitive = false
          index = -1
          search.results = []
          search.resultIndex = 0
          return DecorationSet.empty
        },
        apply(tr, previous) {
          const changed = term !== search.searchTerm || sensitive !== search.caseSensitive
          if (!changed && (!term || (!tr.docChanged && index === search.resultIndex))) return previous
          if (changed || tr.docChanged) {
            term = search.searchTerm
            sensitive = search.caseSensitive
            search.results = []
            if (!term) return DecorationSet.empty
            const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), sensitive ? 'gu' : 'giu')
            tr.doc.descendants((node, pos) => {
              if (!node.isTextblock) return
              // Search across mark boundaries without matching through an atom.
              let text = ''
              let start = pos + 1
              const flush = () => {
                for (const match of text.matchAll(pattern)) {
                  const from = start + match.index
                  search.results.push({ from, to: from + match[0].length })
                }
                text = ''
              }
              node.forEach((child, offset) => {
                if (child.isText) text += child.text
                else {
                  flush()
                  start = pos + 1 + offset + child.nodeSize
                }
              })
              flush()
              return false
            })
            search.resultIndex = changed ? 0 : Math.max(0, Math.min(search.resultIndex, search.results.length - 1))
          }
          index = search.resultIndex
          return DecorationSet.create(tr.doc, search.results.map(({ from, to }, i) =>
            Decoration.inline(from, to, { class: i === index ? 'tiptap-search-highlight-current' : 'tiptap-search-highlight' })))
        },
      },
      props: { decorations: state => key.getState(state) },
    })]
  },
})
