import { Extension, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface UploadPreview {
  frame: HTMLSpanElement
  release: () => void
}

type UploadAction = { add: { id: string; pos: number; host: HTMLSpanElement } } | { remove: string }
const uploadsKey = new PluginKey<DecorationSet>('pendingEditorUploads')

// Widgets are view state, never document text, so saving, copying and undo cannot
// persist an upload placeholder. ProseMirror maps each anchor as the user edits.
export const PendingEditorUploads = Extension.create({
  name: 'pendingEditorUploads',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: uploadsKey,
      state: {
        init: () => DecorationSet.empty,
        apply(transaction, previous) {
          let decorations = previous.map(transaction.mapping, transaction.doc)
          const action = transaction.getMeta(uploadsKey) as UploadAction | undefined
          if (action && 'remove' in action) {
            decorations = decorations.remove(decorations.find(undefined, undefined, spec => spec.id === action.remove))
          }
          if (action && 'add' in action) {
            const { id, pos, host } = action.add
            decorations = decorations.add(transaction.doc, [Decoration.widget(pos, host, {
              // Keep the preview before text typed at the insertion point.
              id, key: id, side: -1, marks: [], ignoreSelection: true,
              stopEvent: event => event.target instanceof Element && !!event.target.closest('button'),
            })])
          }
          return decorations
        },
      },
      props: { decorations: state => uploadsKey.getState(state) ?? DecorationSet.empty },
    })]
  },
})

export function hasPendingEditorUploads(editor: Editor) {
  return !editor.isDestroyed && !!uploadsKey.getState(editor.state)?.find().length
}

export function createUploadPlaceholder(editor: Editor, pos: number, replaceTo = pos) {
  const id = crypto.randomUUID()
  const owner = editor.view.dom.ownerDocument
  const host = owner.createElement('span')
  host.className = 'editor-upload'
  host.contentEditable = 'false'
  const urls = new Set<string>()
  // Replace only the original, still intact text selection. A later selection
  // elsewhere in the document belongs to the user, not to this paste.
  const target = replaceTo > pos ? trackEditorRange(editor, pos, replaceTo, () => {}) : null
  let cancelRetry: (() => void) | undefined
  let finished = false
  editor.view.dispatch(editor.state.tr.setMeta(uploadsKey, { add: { id, pos, host } } satisfies UploadAction).setMeta('addToHistory', false))
  return {
    position: () => finished || editor.isDestroyed ? undefined
      : uploadsKey.getState(editor.state)?.find(undefined, undefined, spec => spec.id === id)[0]?.from,
    replacement: () => target?.range(),
    preview(file: File, label: string) {
      const frame = owner.createElement('span')
      frame.className = 'editor-upload-preview'
      const image = owner.createElement('img')
      image.alt = ''
      image.draggable = false
      image.decoding = 'async'
      const url = URL.createObjectURL(file)
      urls.add(url)
      image.addEventListener('load', () => {
        frame.dataset.ready = ''
        if (image.naturalWidth < 144 || image.naturalHeight < 56) frame.dataset.compact = ''
      }, { once: true })
      image.src = url

      const status = owner.createElement('span')
      status.className = 'editor-upload-status'
      status.setAttribute('role', 'status')
      const update = (message: string, state: 'pending' | 'done' | 'failed' = 'pending') => {
        if (finished) return
        frame.dataset.state = state
        status.dataset.label = message
        status.setAttribute('aria-label', message + ' ' + file.name)
      }
      update(label)
      frame.append(image, status)
      host.append(frame)
      // A mounted image node takes ownership of its preview until decode.
      // If the insert is rejected or cancelled, remove() still owns the URL.
      const take = (): UploadPreview => {
        urls.delete(url)
        return { frame, release: () => URL.revokeObjectURL(url) }
      }
      // Single-file uploads can retry in place without blocking other files.
      const offerRetry = (retry: string, cancel: string) => new Promise<boolean>(resolve => {
        if (finished || !frame.isConnected) return resolve(false)
        const finish = (again: boolean) => {
          window.clearTimeout(timer)
          cancelRetry = undefined
          status.replaceChildren()
          resolve(again)
        }
        cancelRetry = () => finish(false)
        const timer = window.setTimeout(cancelRetry, 15000)
        for (const [label, again] of [[retry, true], [cancel, false]] as const) {
          const button = owner.createElement('button')
          button.type = 'button'
          button.textContent = label
          button.onmousedown = event => event.preventDefault()
          button.onclick = event => {
            event.stopPropagation()
            finish(again)
          }
          status.append(button)
        }
      })
      return { take, update, offerRetry }
    },
    // Remove the widget in the same transaction that inserts the image.
    // This keeps scroll measurements from including both at once.
    removeOnInsert({ tr }: { tr: Transaction }) {
      closeHistory(tr).setMeta(uploadsKey, { remove: id } satisfies UploadAction)
      return true
    },
    remove: () => {
      if (finished) return
      finished = true
      cancelRetry?.()
      target?.dispose()
      for (const url of urls) URL.revokeObjectURL(url)
      if (editor.isDestroyed) return
      if (!uploadsKey.getState(editor.state)?.find(undefined, undefined, spec => spec.id === id).length) return
      editor.view.dispatch(editor.state.tr.setMeta(uploadsKey, { remove: id } satisfies UploadAction).setMeta('addToHistory', false))
    },
  }
}

// Keep a selection's position across unrelated edits, but never replace text
// that the user edited or deleted while a request was in flight.
export function trackEditorRange(editor: Editor, from: number, to: number, onInvalid: () => void) {
  let document = editor.state.doc
  const original = document.slice(from, to)
  let valid = true
  const update = ({ transaction }: { transaction: Transaction }) => {
    if (!valid || !transaction.docChanged) return
    if (transaction.before !== document) valid = false
    for (const map of transaction.mapping.maps) {
      map.forEach((start, end) => {
        if (start === end ? start > from && start < to : start < to && end > from) valid = false
      })
      from = map.map(from, 1)
      to = map.map(to, -1)
    }
    document = transaction.doc
    if (valid && !document.slice(from, to).eq(original)) valid = false
    if (!valid || from >= to) { valid = false; onInvalid() }
  }
  editor.on('transaction', update)
  return {
    range: () => valid && !editor.isDestroyed && editor.state.doc === document ? { from, to } : null,
    dispose: () => { valid = false; editor.off('transaction', update) },
  }
}
