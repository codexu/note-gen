import type { EditorState } from '@tiptap/pm/state'

const PRIMARY_ACTIONS = {
  text: ['ai', 'bold', 'highlight', 'italic', 'underline', 'strike', 'code', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'codeBlock'],
  image: ['image-preview', 'image-src', 'image-alt', 'delete-image', 'more'],
  table: ['add-row', 'add-column', 'align', 'more'],
} as const

type TextSelectionContextInput = {
  mode: 'text'
  from: number
  to: number
  previewText: string
}

type ImageSelectionContextInput = {
  mode: 'image'
  pos: number
  src?: string
  alt?: string
}

type TableSelectionContextInput = {
  mode: 'table'
  from?: number
}

type MobileSelectionContextInput =
  | TextSelectionContextInput
  | ImageSelectionContextInput
  | TableSelectionContextInput
  | null
  | undefined

export function getMobileContextPrimaryActions(mode: keyof typeof PRIMARY_ACTIONS) {
  return PRIMARY_ACTIONS[mode] ?? []
}

export function buildMobileSelectionContext(input: MobileSelectionContextInput) {
  if (!input?.mode) {
    return null
  }

  if (input.mode === 'text') {
    const previewText = input.previewText?.trim() ?? ''
    if (typeof input.from !== 'number' || typeof input.to !== 'number' || input.from >= input.to || !previewText) {
      return null
    }

    return {
      mode: 'text' as const,
      from: input.from,
      to: input.to,
      previewText,
      actions: getMobileContextPrimaryActions('text'),
    }
  }

  if (input.mode === 'image') {
    if (typeof input.pos !== 'number') {
      return null
    }

    return {
      mode: 'image' as const,
      pos: input.pos,
      src: input.src ?? '',
      alt: input.alt ?? '',
      actions: getMobileContextPrimaryActions('image'),
    }
  }

  if (input.mode === 'table') {
    return {
      mode: 'table' as const,
      from: input.from ?? 0,
      actions: getMobileContextPrimaryActions('table'),
    }
  }

  return null
}

export function isMobileSelectionContextStale(
  context:
    | { mode: 'text'; from: number; to: number }
    | { mode: 'image'; pos: number }
    | { mode: 'table'; from: number }
    | null,
  docSize: number,
) {
  if (!context) {
    return true
  }

  if (context.mode === 'text') {
    return context.from < 0 || context.to > docSize || context.from >= context.to
  }

  if (context.mode === 'image') {
    return context.pos < 0 || context.pos > docSize
  }

  if (context.mode === 'table') {
    return typeof context.from === 'number' && (context.from < 0 || context.from > docSize)
  }

  return false
}

const inlineFormats = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'highlight'])
const blockFormats = new Map([
  ['taskList', 'insert-task-list'],
  ['blockquote', 'insert-blockquote'],
  ['bulletList', 'insert-bullet-list'],
  ['orderedList', 'insert-ordered-list'],
  ['codeBlock', 'insert-code-block'],
])

// Walk a range once instead of asking the editor to scan it for each button.
// Keep only marks shared by the selected text, including reverse selections.
export function getMobileActiveFormats({ selection, doc, storedMarks }: EditorState) {
  const { $from, from, to, empty } = selection
  const shared = new Set(inlineFormats)
  if (empty) {
    const marks = storedMarks ?? $from.marks()
    for (const name of shared) {
      if (!marks.some(mark => mark.type.name === name)) shared.delete(name)
    }
  } else {
    let foundText = false
    doc.nodesBetween(from, to, node => {
      if (!shared.size) return false
      if (!node.isText) return true
      foundText = true
      for (const name of shared) {
        if (!node.marks.some(mark => mark.type.name === name)) shared.delete(name)
      }
      return false
    })
    if (!foundText) shared.clear()
  }
  const actions = [...shared]
  for (let depth = $from.sharedDepth(to); depth > 0; depth--) {
    const node = $from.node(depth)
    const name = node.type.name
    const insert = blockFormats.get(name)
    if (insert) actions.push(name, insert)
    if (name === 'heading') actions.push('format-heading-' + node.attrs.level)
    if (name === 'paragraph') actions.push('format-paragraph')
  }
  return actions
}
