import { headingSectionEnd, previousSectionStart, retainMovedFolds } from './heading-folding'
import { writeClipboardBlocks } from './markdown-selection'
import { DragHandle, DragHandlePlugin, defaultRules, dragHandlePluginDefaultKey, normalizeNestedOptions } from '@tiptap/extension-drag-handle'
import { getSelectionRanges, NodeRangeSelection } from '@tiptap/extension-node-range'
import { type Editor as CoreEditor } from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { closeHistory } from '@tiptap/pm/history'
import type { SlashCommandItem } from './slash-command/suggestion'
import { type EditorBlockConversionType } from './block-handle-controls'

export type EditorBlockTarget = {
  editor: CoreEditor
  from: number
  to: number
  blockCount?: number
  expectedDoc?: CoreEditor['state']['doc']
}

type EditorBlockDragState = EditorBlockTarget & {
  startDoc: CoreEditor['state']['doc']
  targetPos: number
}

type ResolvedEditorBlockTarget = EditorBlockTarget & {
  node: ProseMirrorNode
}

export function resolveEditorBlockTarget(target: EditorBlockTarget | null, allowMultiple = false): ResolvedEditorBlockTarget | null {
  if (
    !target
    || target.editor.isDestroyed
    || (target.expectedDoc && target.editor.state.doc !== target.expectedDoc)
  ) {
    return null
  }

  const { doc } = target.editor.state
  if (
    !Number.isInteger(target.from)
    || !Number.isInteger(target.to)
    || target.from < 0
    || target.to <= target.from
    || target.to > doc.content.size
  ) {
    return null
  }

  const node = doc.nodeAt(target.from)
  if (!node) return null
  if (target.to !== target.from + node.nodeSize) {
    if (!allowMultiple || !target.blockCount || !target.expectedDoc) return null
    const start = doc.resolve(target.from)
    const end = doc.resolve(target.to)
    if (start.depth || end.depth || end.index() - start.index() !== target.blockCount) return null
  }

  return { ...target, node }
}

function getEditorBlockDragTarget(target: EditorBlockTarget): EditorBlockTarget | null {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return null
  }

  const { editor, from: targetFrom, to: targetTo } = resolvedTarget
  const { selection } = editor.state
  // A blurred editor can retain an old multi-block selection. The hovered
  // handle must still drag its own block instead of that stale selection.
  if (!editor.view.hasFocus() || selection.empty) {
    return target
  }

  // A selection ending at column zero does not include the following paragraph.
  const selectionRanges = getSelectionRanges(selection.$from, selection.$to, 0, {
    extendOnBoundaryOverlap: false,
  })
  if (selectionRanges.length < 2) {
    return target
  }

  const targetIsSelected = selectionRanges.some(({ $from, $to }) => (
    targetFrom === $from.pos && targetTo === $to.pos
  ))
  if (!targetIsSelected) {
    return target
  }

  return {
    editor,
    blockCount: selectionRanges.length,
    from: selectionRanges[0].$from.pos,
    to: selectionRanges[selectionRanges.length - 1].$to.pos,
  }
}

export function getEditorBlockTextSelection(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  if (!resolvedTarget) {
    return null
  }

  const { from, node } = resolvedTarget
  if ((node.type.name === 'paragraph' || node.type.name === 'heading') && node.isTextblock) {
    return {
      from: from + 1,
      to: from + node.nodeSize - 1,
    }
  }

  if (node.type.name !== 'listItem' && node.type.name !== 'taskItem') {
    return null
  }

  const firstChild = node.firstChild
  if (!firstChild?.isTextblock) {
    return null
  }

  const childFrom = from + 1
  return {
    from: childFrom + 1,
    to: childFrom + firstChild.nodeSize - 1,
  }
}

export function getEditorBlockActiveType(target: EditorBlockTarget | null): EditorBlockConversionType | null {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return null
  }

  const $from = resolvedTarget.editor.state.doc.resolve(selection.from)
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const nodeName = $from.node(depth).type.name
    if (nodeName === 'bulletList' || nodeName === 'orderedList' || nodeName === 'taskList') {
      return nodeName
    }
  }

  const textBlock = $from.parent
  if (textBlock.type.name === 'heading') {
    const level = Number(textBlock.attrs.level)
    if (level >= 1 && level <= 6) {
      return `heading${level}` as EditorBlockConversionType
    }
  }

  return textBlock.type.name === 'paragraph' ? 'paragraph' : null
}

function dispatchIsolatedEditorBlockTransaction(editor: CoreEditor, tr: Transaction) {
  editor.view.dispatch(closeHistory(tr))
  if (!editor.isDestroyed) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

function focusInsertedBlock(editor: CoreEditor) {
  // WebKit can reveal the previous caret on focus, even when the new block
  // was inserted in the visible part of a long document.
  const viewport = editor.view.dom.closest<HTMLElement>('[data-editor-viewport-root="true"]')
  const top = viewport?.scrollTop
  editor.view.focus()
  if (viewport && top !== undefined) viewport.scrollTop = top
  editor.commands.scrollIntoView()
}

function insertEditorBlockBelow(target: EditorBlockTarget | null, command?: SlashCommandItem['command']) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) {
    return
  }

  const { editor, to, node } = resolvedTarget
  const { doc, schema } = editor.state
  const $to = doc.resolve(to)
  const parent = $to.parent
  const insertIndex = $to.index()
  let insertedNode: ProseMirrorNode | null = null

  if (node.type.name === 'listItem' || node.type.name === 'taskItem') {
    const attrs = node.type.name === 'taskItem' ? { checked: false } : undefined
    const listItem = node.type.createAndFill(attrs)
    if (listItem && parent.canReplace(insertIndex, insertIndex, Fragment.from(listItem))) {
      insertedNode = listItem
    }
  } else {
    const paragraph = schema.nodes.paragraph?.createAndFill()
    if (paragraph && parent.canReplace(insertIndex, insertIndex, Fragment.from(paragraph))) {
      insertedNode = paragraph
    }
  }

  if (!insertedNode) {
    return
  }

  const tr = editor.state.tr.insert(to, insertedNode)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(to + 1, tr.doc.content.size))))
  // Keep creation and the chosen block type in the same undo step.
  editor.view.dispatch(closeHistory(tr))
  focusInsertedBlock(editor)
  command?.({
    editor,
    range: {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    },
  })
  if (!editor.isDestroyed) editor.view.dispatch(closeHistory(editor.state.tr))
}

export function openEditorBlockInsertMenu(target: EditorBlockTarget | null, clientRect: DOMRect) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to, blockCount, node } = resolvedTarget
  if (node.type.name === 'tableRow') {
    if (!node.firstChild) return
    // Target the row under the handle even if the caret is outside the table.
    const inserted = editor.chain().command(({ tr }) => {
      closeHistory(tr)
      tr.setSelection(CellSelection.create(tr.doc, from + 1))
      return true
    }).addRowAfter().command(({ tr }) => {
      if (!tr.docChanged) return false
      tr.setSelection(TextSelection.near(tr.doc.resolve(to + 1)))
      return true
    }).run()
    if (inserted) {
      focusInsertedBlock(editor)
      editor.view.dispatch(closeHistory(editor.state.tr))
    }
    return
  }

  const frozenTarget = { editor, from, to, blockCount, expectedDoc: editor.state.doc }
  if (node.type.name === 'listItem' || node.type.name === 'taskItem') {
    insertEditorBlockBelow(frozenTarget)
    return
  }

  document.dispatchEvent(new CustomEvent('slash-command-show', {
    detail: {
      editor,
      range: { from: editor.state.selection.from, to: editor.state.selection.to },
      clientRect,
      query: '',
      onSelectItem: (item: SlashCommandItem) => {
        insertEditorBlockBelow(frozenTarget, item.command)
      },
    },
  }))
}

export function duplicateEditorBlock(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to } = resolvedTarget
  const slice = editor.state.doc.slice(from, to)
  const tr = editor.state.tr.replaceRange(to, to, slice)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(to + 1, tr.doc.content.size))))
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, tr.scrollIntoView())
}

function planBlockMove(target: EditorBlockTarget | null, direction: -1 | 1) {
  const resolved = resolveEditorBlockTarget(target, true)
  if (!resolved) return null

  const { editor, from, node } = resolved
  const startDoc = editor.state.doc
  const sectionEnd = !resolved.blockCount && node.type.name === 'heading'
    ? headingSectionEnd(editor, from, false) : undefined
  const to = sectionEnd ?? resolved.to
  const boundary = startDoc.resolve(direction < 0 ? from : to)
  const sibling = direction < 0 ? boundary.nodeBefore : boundary.nodeAfter
  if (!sibling) return null

  if (node.type.name === 'tableRow' && (isHeaderRow(node) || isHeaderRow(sibling))) return null

  // A folded section looks like one block. Never insert into its hidden body,
  // or swap a heading with its own first paragraph.
  let targetPos = direction < 0 ? from - sibling.nodeSize : to + sibling.nodeSize
  if (boundary.depth === 0) {
    if (direction < 0) {
      targetPos = previousSectionStart(editor, from, sectionEnd !== undefined) ?? targetPos
    } else if (sibling.type.name === 'heading') {
      targetPos = headingSectionEnd(editor, to, sectionEnd !== undefined) ?? targetPos
    }
  }
  return { editor, from, to, startDoc, targetPos }
}

export function canMoveEditorBlock(target: EditorBlockTarget | null, direction: -1 | 1) {
  return !!planBlockMove(target, direction)
}

export function moveEditorBlockByOffset(target: EditorBlockTarget | null, direction: -1 | 1) {
  const move = planBlockMove(target, direction)
  if (move) moveEditorBlock(move)
}

export function copyEditorBlockContent(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) {
    return
  }

  const text = resolvedTarget.editor.state.doc.textBetween(
    resolvedTarget.from,
    resolvedTarget.to,
    '\n',
    '\n',
  )
  void navigator.clipboard.writeText(text)
}

export function copyEditorBlockMarkdown(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) return

  const { editor, from, to } = resolvedTarget
  if (!editor.markdown) return
  void writeClipboardBlocks(editor.view, editor.markdown, editor.state.doc.slice(from, to))
}

export function clearEditorBlockFormatting(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return
  }

  const { editor } = resolvedTarget
  const startDoc = editor.state.doc
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr)
      return true
    })
    .setTextSelection(selection)
    .unsetAllMarks()
    .clearNodes()
    .scrollIntoView()
    .run()

  if (!editor.isDestroyed && editor.state.doc !== startDoc) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

export function deleteEditorBlock(target: EditorBlockTarget | null) {
  const resolvedTarget = resolveEditorBlockTarget(target, true)
  if (!resolvedTarget) {
    return
  }

  const { editor, from, to } = resolvedTarget
  const tr = editor.state.tr.deleteRange(from, to)
  if (!tr.docChanged) {
    return
  }

  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))))
  editor.view.focus()
  dispatchIsolatedEditorBlockTransaction(editor, tr.scrollIntoView())
}

export function convertEditorBlock(target: EditorBlockTarget | null, type: EditorBlockConversionType) {
  const resolvedTarget = resolveEditorBlockTarget(target)
  const selection = getEditorBlockTextSelection(target)
  if (!resolvedTarget || !selection) {
    return
  }

  const { editor } = resolvedTarget
  const startDoc = editor.state.doc
  const chain = editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr)
      return true
    })
    .setTextSelection(selection)
    .clearNodes()

  if (type === 'paragraph') {
    chain.setParagraph().run()
  } else if (type.startsWith('heading')) {
    const level = Number(type.slice('heading'.length)) as 1 | 2 | 3 | 4 | 5 | 6
    chain.setHeading({ level }).run()
  } else if (type === 'bulletList') {
    chain.toggleBulletList().run()
  } else if (type === 'orderedList') {
    chain.toggleOrderedList().run()
  } else {
    chain.toggleTaskList().run()
  }

  if (!editor.isDestroyed && editor.state.doc !== startDoc) {
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
}

function isHeaderRow(node: ProseMirrorNode) {
  return node.firstChild?.type.name === 'tableHeader'
}

function moveEditorBlock({ editor, from, to, startDoc, targetPos }: EditorBlockDragState) {
  if (editor.isDestroyed || editor.state.doc !== startDoc || (targetPos >= from && targetPos <= to)) return
  const slice = startDoc.slice(from, to)
  const tr = editor.state.tr.deleteRange(from, to)
  const insertPos = tr.mapping.map(targetPos)
  const $insert = tr.doc.resolve(insertPos)
  if (!$insert.parent.canReplace($insert.index(), $insert.index(), slice.content)) return
  tr.insert(insertPos, slice.content)
  retainMovedFolds(editor, tr, from, to, insertPos)
  tr.setSelection(Selection.near(tr.doc.resolve(insertPos)))
  dispatchIsolatedEditorBlockTransaction(editor, tr.setMeta('uiEvent', 'drop'))
  editor.view.focus()
}

// Keep the handle on the text column even when Tiptap targets an indented
// list item, a quote paragraph or a horizontally scrolled table row.
function handleAnchor(editor: CoreEditor, target: EditorBlockTarget | null) {
  if (!target || editor.isDestroyed) return null
  const dom = editor.view.nodeDOM(target.from)
  if (!(dom instanceof HTMLElement)) return null
  const root = editor.view.dom
  return {
    contextElement: root,
    getBoundingClientRect: () => {
      const line = dom.matches('li') ? dom.querySelector('p') ?? dom : dom
      const bounds = line.getBoundingClientRect()
      const lineHeight = parseFloat(getComputedStyle(line).lineHeight) || 24
      const height = dom.matches('tr') ? bounds.height : Math.min(lineHeight, bounds.height)
      const left = root.getBoundingClientRect().left + parseFloat(getComputedStyle(root).paddingLeft)
      return new DOMRect(left - 4, bounds.top, 0, height)
    },
  }
}

export function registerBlockHandle(editor: CoreEditor, onTarget: (target: EditorBlockTarget | null) => void) {
  const element = DragHandle.options.render()
  element.style.visibility = 'hidden'
  const root = editor.view.dom
  let current: EditorBlockTarget | null = null
  let pressed: EditorBlockTarget | null = null
  let dragging: EditorBlockTarget | null = null
  let moveSection = false
  let beforeDrag: Selection | null = null
  let menuOpen = false
  const hide = () => {
    if (!editor.isDestroyed && current && !dragging && !menuOpen) editor.commands.setMeta('hideDragHandle', true)
  }
  const prepare = (event: MouseEvent) => {
    // WebKit can skip pointerdown immediately after a native drop. Capture
    // mousedown instead, before the browser transfers focus to the grip.
    const grip = event.target instanceof Element && event.target.closest('[data-editor-block-drag-trigger]')
    pressed = grip && current ? getEditorBlockDragTarget(current) : null
    moveSection = !!pressed && event.shiftKey
  }
  const guardDrag = (event: DragEvent) => {
    if (!pressed || !current || !editor.isEditable || editor.view.composing || menuOpen) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }
  element.addEventListener('mousedown', prepare, true)
  element.addEventListener('dragstart', guardDrag, true)

  const { plugin, unbind } = DragHandlePlugin({
    editor,
    element,
    computePositionConfig: { placement: 'left', strategy: 'absolute' },
    getReferencedVirtualElement: () => handleAnchor(editor, current),
    nestedOptions: normalizeNestedOptions({
      edgeDetection: 'none',
      defaultRules: false,
      rules: [
        ...defaultRules.filter(rule => rule.id !== 'tableStructure'),
        {
          id: 'noteGenBlockBoundaries',
          evaluate: ({ $pos, depth }) => {
            // Drag the quote with its marker, and the row with all its cells.
            for (let level = 1; level < depth; level++) {
              const parent = $pos.node(level).type.name
              if (parent === 'tableRow' || parent === 'blockquote') return 1000
            }
            return 0
          },
        },
      ],
    }),
    onNodeChange: ({ node, pos }) => {
      current = node && pos >= 0 ? { editor, from: pos, to: pos + node.nodeSize } : null
      onTarget(current)
    },
    onElementDragStart: event => {
      if (!current || !pressed) return
      const { doc, tr, selection } = editor.state
      beforeDrag = selection
      const end = !pressed.blockCount && doc.nodeAt(current.from)?.type.name === 'heading'
        ? headingSectionEnd(editor, current.from, moveSection || event.shiftKey) : undefined
      dragging = { ...pressed, to: end ?? pressed.to, expectedDoc: doc }
      // Tiptap reads the selection immediately after this hook. Restore the
      // pressed range, or discard a stale selection left by a blurred tab.
      if (pressed.blockCount) {
        tr.setSelection(NodeRangeSelection.create(doc, pressed.from, pressed.to))
      } else if (!selection.empty) {
        tr.setSelection(Selection.near(doc.resolve(current.from + 1)))
      }
      if (tr.selectionSet) editor.view.dispatch(tr.setMeta('addToHistory', false))
    },
    onElementDragEnd: () => {
      if (!editor.isDestroyed) {
        editor.view.dragging = null
        if (beforeDrag && dragging?.expectedDoc === editor.state.doc) {
          editor.view.dispatch(editor.state.tr.setSelection(beforeDrag).setMeta('addToHistory', false))
        }
      }
      dragging = null
      pressed = null
      beforeDrag = null
      hide()
    },
  })
  // The official handler hides the grip on every keydown, including the
  // modifier the user presses to move a whole section.
  const handlers = plugin.props.handleDOMEvents
  const keydown = handlers?.keydown
  if (handlers && keydown) {
    handlers.keydown = function (view, event) {
      return event.key === 'Shift' ? false : keydown.call(this, view, event)
    }
  }
  editor.registerPlugin(plugin)
  // Leave ordinary drops to Tiptap. Rows must stay inside their source
  // table, and folded sections and quotes are single targets in the gutter.
  const drop = (event: DragEvent) => {
    if (!dragging || editor.isDestroyed) return
    // WebKit may scroll to the pre-drag caret when ProseMirror refocuses
    // the editor. Preserve the drop viewport, including any edge scrolling.
    const viewport = root.closest<HTMLElement>('[data-editor-viewport-root="true"]')
    if (viewport) {
      const top = viewport.scrollTop
      requestAnimationFrame(() => {
        if (viewport.isConnected && viewport.scrollTop !== top) viewport.scrollTop = top
      })
    }
    const { from, to, expectedDoc } = dragging
    const { doc } = editor.state
    const node = expectedDoc === doc && editor.isEditable ? doc.nodeAt(from) : null
    const hit = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
    const $hit = hit && doc.resolve(hit.pos)
    const row = node?.type.name === 'tableRow'
    const section = node && !dragging.blockCount && to > from + node.nodeSize
    const topLevel = node && !doc.resolve(from).depth
    const destination = $hit?.depth ? $hit.node(1).type.name : null
    const foldedEnd = destination === 'heading' && $hit
      ? headingSectionEnd(editor, $hit.before(1), false) : undefined
    if (node && !row && !section && !(topLevel && (destination === 'blockquote' || foldedEnd))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    clearEditorNativeDropCursor(editor)
    if (!node || !$hit) return
    let depth = 1
    if (row) {
      while (depth <= $hit.depth && $hit.node(depth).type.name !== 'tableRow') depth++
      if (depth > $hit.depth || $hit.before(depth - 1) !== doc.resolve(from).before() || isHeaderRow(node)) return
    }
    let targetPos = $hit.pos
    if ($hit.depth) {
      const anchor = editor.view.nodeDOM($hit.before(depth))
      if (!(anchor instanceof HTMLElement)) return
      const bounds = anchor.getBoundingClientRect()
      const after = event.clientY >= bounds.top + bounds.height / 2 || (row && isHeaderRow($hit.node(depth)))
      targetPos = after ? foldedEnd ?? $hit.after(depth) : $hit.before(depth)
    }
    moveEditorBlock({ editor, from, to, startDoc: doc, targetPos })
  }
  root.addEventListener('drop', drop, true)
  const resize = new ResizeObserver(hide)
  resize.observe(root)
  return {
    element,
    get active() { return !!dragging || menuOpen },
    lock(open: boolean) {
      menuOpen = open
      if (!editor.isDestroyed) editor.commands.setMeta('lockDragHandle', open)
      const target = pressed ?? current
      pressed = null
      if (!open) hide()
      return target
    },
    destroy() {
      resize.disconnect()
      root.removeEventListener('drop', drop, true)
      element.removeEventListener('mousedown', prepare, true)
      element.removeEventListener('dragstart', guardDrag, true)
      unbind()
      if (!editor.isDestroyed) editor.unregisterPlugin(dragHandlePluginDefaultKey)
    },
  }
}

export function clearEditorNativeDropCursor(editor: CoreEditor) {
  if (!editor.isDestroyed) {
    editor.view.dom.dispatchEvent(new Event('dragend'))
  }
}
