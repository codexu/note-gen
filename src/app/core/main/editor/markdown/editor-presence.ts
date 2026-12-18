import { type Editor as TipTapReactEditor } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import { type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { AllSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

interface BlurSelectionState {
  focused: boolean
  from: number
  to: number
}

export interface SelfHostedRemoteCursor {
  deviceId: string
  label: string
  anchor: number
  head: number
  coordinateSpace: 'markdown' | 'prosemirror'
}

const selfHostedRemoteCursorPluginKey = new PluginKey<SelfHostedRemoteCursor[]>('selfHostedRemoteCursors')
const REMOTE_CURSOR_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2']

function remoteCursorColor(deviceId: string) {
  let hash = 0
  for (const character of deviceId) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0
  return REMOTE_CURSOR_COLORS[Math.abs(hash) % REMOTE_CURSOR_COLORS.length]!
}

function createRemoteCursorDecorations(
  doc: ProseMirrorNode,
  cursors: SelfHostedRemoteCursor[],
) {
  const decorations: Decoration[] = []
  const maxPosition = doc.content.size
  for (const cursor of cursors) {
    const anchor = Math.max(0, Math.min(cursor.anchor, maxPosition))
    const head = Math.max(0, Math.min(cursor.head, maxPosition))
    const color = remoteCursorColor(cursor.deviceId)
    if (anchor !== head) {
      decorations.push(Decoration.inline(Math.min(anchor, head), Math.max(anchor, head), {
        style: `background-color: color-mix(in srgb, ${color} 22%, transparent);`,
        class: 'self-hosted-remote-selection',
      }))
    }
    decorations.push(Decoration.widget(head, () => {
      const cursorElement = document.createElement('span')
      cursorElement.className = 'self-hosted-remote-cursor'
      cursorElement.style.borderColor = color
      cursorElement.setAttribute('aria-label', `${cursor.label} 的光标`)
      const label = document.createElement('span')
      label.className = 'self-hosted-remote-cursor-label'
      label.style.backgroundColor = color
      label.textContent = cursor.label
      cursorElement.append(label)
      return cursorElement
    }, { key: cursor.deviceId, side: 1 }))
  }
  return DecorationSet.create(doc, decorations)
}

export const SelfHostedRemoteCursors = Extension.create({
  name: 'selfHostedRemoteCursors',

  addProseMirrorPlugins() {
    return [new Plugin<SelfHostedRemoteCursor[]>({
      key: selfHostedRemoteCursorPluginKey,
      state: {
        init: () => [],
        apply(transaction, current) {
          const next = transaction.getMeta(selfHostedRemoteCursorPluginKey) as SelfHostedRemoteCursor[] | undefined
          if (next) return next
          return current.map(cursor => ({
            ...cursor,
            anchor: transaction.mapping.map(cursor.anchor),
            head: transaction.mapping.map(cursor.head),
          }))
        },
      },
      props: {
        decorations(state) {
          return createRemoteCursorDecorations(
            state.doc,
            selfHostedRemoteCursorPluginKey.getState(state) ?? [],
          )
        },
      },
    })]
  },
})

export function updateSelfHostedRemoteCursors(
  editor: TipTapReactEditor,
  cursors: SelfHostedRemoteCursor[],
) {
  editor.view.dispatch(editor.state.tr.setMeta(selfHostedRemoteCursorPluginKey, cursors))
}

function projectRemoteCursorPosition(position: number, fromLength: number, toLength: number) {
  const safePosition = Math.max(0, Math.min(position, fromLength))
  if (fromLength <= 0 || toLength <= 0) return 0
  return Math.round((safePosition / fromLength) * toLength)
}

export function projectRemoteCursor(
  cursor: SelfHostedRemoteCursor,
  coordinateSpace: SelfHostedRemoteCursor['coordinateSpace'],
  markdownLength: number,
  proseMirrorLength: number,
): SelfHostedRemoteCursor {
  if (cursor.coordinateSpace === coordinateSpace) return cursor
  const [fromLength, toLength] = coordinateSpace === 'markdown'
    ? [proseMirrorLength, markdownLength]
    : [markdownLength, proseMirrorLength]
  return {
    ...cursor,
    anchor: projectRemoteCursorPosition(cursor.anchor, fromLength, toLength),
    head: projectRemoteCursorPosition(cursor.head, fromLength, toLength),
    coordinateSpace,
  }
}

export function getEditorPresenceSelection(editor: TipTapReactEditor) {
  const selection = editor.state.selection
  if (isFullDocumentSelection(selection, editor.state.doc.content.size)) {
    return { anchor: selection.head, head: selection.head }
  }
  return { anchor: selection.anchor, head: selection.head }
}

interface TextReplacement {
  from: number
  to: number
  insert: string
}

function singleTextReplacement(base: string, next: string): TextReplacement {
  const prefixLimit = Math.min(base.length, next.length)
  let from = 0
  while (from < prefixLimit && base[from] === next[from]) from++

  const suffixLimit = Math.min(base.length, next.length) - from
  let suffix = 0
  while (suffix < suffixLimit
    && base[base.length - 1 - suffix] === next[next.length - 1 - suffix]) {
    suffix++
  }
  return {
    from,
    to: base.length - suffix,
    insert: next.slice(from, next.length - suffix),
  }
}

export function mergeCollaborationSetupMarkdown(base: string, local: string, remote: string) {
  if (local === base) return remote
  if (remote === base || local === remote) return local

  const localChange = singleTextReplacement(base, local)
  const remoteChange = singleTextReplacement(base, remote)
  if (localChange.from === remoteChange.from
    && localChange.to === remoteChange.to
    && localChange.insert === remoteChange.insert) {
    return remote
  }

  if (localChange.to <= remoteChange.from) {
    return remote.slice(0, localChange.from)
      + localChange.insert
      + remote.slice(localChange.to)
  }
  if (remoteChange.to <= localChange.from) {
    const remoteOffset = remoteChange.insert.length - (remoteChange.to - remoteChange.from)
    const from = localChange.from + remoteOffset
    const to = localChange.to + remoteOffset
    return remote.slice(0, from) + localChange.insert + remote.slice(to)
  }
  return null
}

const blurSelectionPluginKey = new PluginKey<BlurSelectionState>('blurSelectionHighlight')

export function isFullDocumentRange(from: number, to: number, docSize: number): boolean {
  const start = Math.min(from, to)
  const end = Math.max(from, to)

  if (start === end || docSize <= 0) {
    return false
  }

  if (start <= 0 && end >= docSize) {
    return true
  }

  return docSize > 2 && start <= 1 && end >= docSize - 1
}

export function isFullDocumentSelection(selection: Selection, docSize: number): boolean {
  if (selection.empty) {
    return false
  }

  return selection instanceof AllSelection || isFullDocumentRange(selection.from, selection.to, docSize)
}

export function isFocusWithinEditor(view: EditorView): boolean {
  const activeElement = view.dom.ownerDocument.activeElement

  return view.hasFocus() || Boolean(activeElement && view.dom.contains(activeElement))
}

export const BlurSelectionHighlight = Extension.create({
  name: 'blurSelectionHighlight',

  addProseMirrorPlugins() {
    const { editor } = this
    let pendingBlurFrame: number | null = null
    let pendingBlurWindow: Window | null = null
    let pendingFocusFrame: number | null = null
    let pendingFocusWindow: Window | null = null
    let pointerSelecting = false

    const cancelPendingBlur = () => {
      if (pendingBlurFrame === null) {
        return
      }

      pendingBlurWindow?.cancelAnimationFrame(pendingBlurFrame)
      pendingBlurFrame = null
      pendingBlurWindow = null
    }

    const cancelPendingFocus = () => {
      if (pendingFocusFrame === null) return
      pendingFocusWindow?.cancelAnimationFrame(pendingFocusFrame)
      pendingFocusFrame = null
      pendingFocusWindow = null
    }

    const scheduleFocusedSelection = (view: EditorView) => {
      if (view.isDestroyed || pointerSelecting || !isFocusWithinEditor(view)) return
      cancelPendingBlur()
      if (pendingFocusFrame !== null) return
      pendingFocusWindow = view.dom.ownerDocument.defaultView
      if (!pendingFocusWindow) return

      pendingFocusFrame = pendingFocusWindow.requestAnimationFrame(() => {
        pendingFocusFrame = null
        pendingFocusWindow = null
        if (view.isDestroyed || view.composing || pointerSelecting || !isFocusWithinEditor(view)) return
        const current = blurSelectionPluginKey.getState(view.state)
        if (!current || (current.focused && current.from === current.to)) return

        const tr = view.state.tr
        // Removing decoration spans can write the model selection back to the
        // DOM. Read the completed pointer selection first so an old range
        // cannot replace the caret or range the browser has just placed.
        if (view.hasFocus() && tr.selection instanceof TextSelection) {
          const nativeSelection = view.dom.ownerDocument.getSelection()
          const anchorNode = nativeSelection?.anchorNode
          const focusNode = nativeSelection?.focusNode
          if (!nativeSelection || !anchorNode || !focusNode
            || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return

          try {
            const anchor = view.posAtDOM(anchorNode, nativeSelection.anchorOffset)
            const head = view.posAtDOM(focusNode, nativeSelection.focusOffset)
            if (anchor !== tr.selection.anchor || head !== tr.selection.head) {
              tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)))
            }
          } catch {
            return
          }
        }

        view.dispatch(tr.setMeta(blurSelectionPluginKey, {
          focused: true,
          from: 0,
          to: 0,
        }).setMeta('addToHistory', false))
      })
    }

    const setBlurredIfFocusLeftEditor = (view: EditorView) => {
      if (view.isDestroyed) return
      if (isFocusWithinEditor(view)) {
        return
      }

      const { selection } = view.state
      const { from, to } = selection
      const shouldKeepSelection = from !== to && !isFullDocumentSelection(selection, view.state.doc.content.size)
      view.dispatch(view.state.tr.setMeta(blurSelectionPluginKey, {
        focused: false,
        from: shouldKeepSelection ? from : 0,
        to: shouldKeepSelection ? to : 0,
      }))
    }

    return [
      new Plugin<BlurSelectionState>({
        key: blurSelectionPluginKey,
        view: view => {
          const ownerDocument = view.dom.ownerDocument
          const ownerWindow = ownerDocument.defaultView
          const finishPointerSelection = () => {
            if (!pointerSelecting) return
            pointerSelecting = false
            scheduleFocusedSelection(view)
          }
          const cancelPointerSelection = () => {
            pointerSelecting = false
            cancelPendingFocus()
          }
          ownerDocument.addEventListener('pointerup', finishPointerSelection, true)
          ownerDocument.addEventListener('pointercancel', finishPointerSelection, true)
          ownerWindow?.addEventListener('blur', cancelPointerSelection)

          return {
            destroy() {
              ownerDocument.removeEventListener('pointerup', finishPointerSelection, true)
              ownerDocument.removeEventListener('pointercancel', finishPointerSelection, true)
              ownerWindow?.removeEventListener('blur', cancelPointerSelection)
              cancelPendingBlur()
              cancelPendingFocus()
            },
          }
        },
        state: {
          init: () => ({
            focused: false,
            from: 0,
            to: 0,
          }),
          apply(tr, value) {
            const meta = tr.getMeta(blurSelectionPluginKey) as BlurSelectionState | undefined
            if (meta) return meta

            const focused = tr.selectionSet && editor.isFocused ? true : value.focused
            const keepRange = !focused && !tr.selection.empty
              && !isFullDocumentSelection(tr.selection, tr.doc.content.size)
            return {
              focused,
              from: keepRange ? tr.selection.from : 0,
              to: keepRange ? tr.selection.to : 0,
            }
          },
        },
        props: {
          decorations(state) {
            const pluginState = blurSelectionPluginKey.getState(state)
            if (!pluginState || pluginState.focused || pluginState.from === pluginState.to) {
              return DecorationSet.empty
            }

            const from = Math.max(0, Math.min(pluginState.from, state.doc.content.size))
            const to = Math.max(0, Math.min(pluginState.to, state.doc.content.size))
            if (from === to || isFullDocumentRange(from, to, state.doc.content.size)) {
              return DecorationSet.empty
            }

            return DecorationSet.create(state.doc, [
              Decoration.inline(Math.min(from, to), Math.max(from, to), {
                class: 'tiptap-blur-selection',
              }),
            ])
          },
          handleDOMEvents: {
            focus(view) {
              cancelPendingBlur()
              scheduleFocusedSelection(view)
              return false
            },
            pointerdown(_view, event) {
              if (event.button !== 0 || !event.isPrimary) return false
              pointerSelecting = true
              cancelPendingBlur()
              cancelPendingFocus()
              return false
            },
            blur(view) {
              cancelPendingFocus()
              cancelPendingBlur()
              pendingBlurWindow = view.dom.ownerDocument.defaultView

              if (!pendingBlurWindow) {
                setBlurredIfFocusLeftEditor(view)
                return false
              }

              pendingBlurFrame = pendingBlurWindow.requestAnimationFrame(() => {
                pendingBlurFrame = null
                pendingBlurWindow = null
                setBlurredIfFocusLeftEditor(view)
              })

              return false
            },
          },
        },
      }),
    ]
  },
})
