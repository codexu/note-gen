'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { Extension, InputRule, Node, mergeAttributes, nodeInputRule, type Editor } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { normalizeLatexForKatex } from '@/lib/latex'
import MathEditor from './math-editor'
import { useTranslations } from 'next-intl'
import { useViewportActivation } from './viewport-activation'
import { createViewportWorkQueue } from './viewport-work-scheduler'
import { updateNodeViewOnMarkupChange } from './node-view-update'
import { blockMathTokenizer, inlineMathTokenizer, looksLikeCurrencySpan } from './markdown-tokenizers'

type KatexApi = (typeof import('katex'))['default']

const KATEX_CACHE_LIMIT = 200
const BLOCK_MATH_PLACEHOLDER_LIMIT = 240
const katexHtmlCache = new Map<string, string>()
let katexPromise: Promise<KatexApi> | null = null
const scheduleKatexWork = createViewportWorkQueue()

async function getKatex(): Promise<KatexApi> {
  katexPromise ??= import('katex').then(({ default: katex }) => katex)
  return await katexPromise
}

function cacheKatexHtml(key: string, html: string) {
  if (katexHtmlCache.has(key)) {
    katexHtmlCache.delete(key)
  }
  katexHtmlCache.set(key, html)

  const oldestKey = katexHtmlCache.keys().next().value
  if (katexHtmlCache.size > KATEX_CACHE_LIMIT && typeof oldestKey === 'string') {
    katexHtmlCache.delete(oldestKey)
  }
}

function useLazyKatex<ElementType extends HTMLElement>(
  latex: string,
  displayMode: boolean
) {
  const cacheKey = `${displayMode ? 'block' : 'inline'}:${latex}`
  const [error, setError] = useState<string | null>(null)
  const renderVersionRef = useRef(0)
  const { elementRef, isActive, activate } = useViewportActivation<ElementType>()

  const [renderedHtml, setRenderedHtml] = useState<string | null>(() => isActive ? katexHtmlCache.get(cacheKey) ?? null : null)
  if (useInputsChanged([displayMode, latex, isActive]) && isActive) {
    setRenderedHtml(katexHtmlCache.get(cacheKey) ?? null)
    setError(null)
  }

  useEffect(() => {
    if (!isActive || renderedHtml !== null) return

    const renderVersion = ++renderVersionRef.current
    const cancelWork = scheduleKatexWork(async () => {
      const cachedHtml = katexHtmlCache.get(cacheKey)
      if (renderVersionRef.current !== renderVersion) return
      if (cachedHtml) {
        setRenderedHtml(cachedHtml)
        return
      }
      try {
        const katex = await getKatex()
        if (renderVersionRef.current !== renderVersion) return

        const html = katex.renderToString(normalizeLatexForKatex(latex), {
          throwOnError: false,
          displayMode,
        })
        if (renderVersionRef.current !== renderVersion) return

        cacheKatexHtml(cacheKey, html)
        setRenderedHtml(html)
        setError(null)
      } catch (renderError: unknown) {
        if (renderVersionRef.current !== renderVersion) return

        setRenderedHtml(null)
        setError(renderError instanceof Error ? renderError.message : String(renderError))
      }
    })

    return () => {
      cancelWork()
      renderVersionRef.current++
    }
  }, [cacheKey, displayMode, isActive, latex, renderedHtml])

  return { activate, elementRef, error, renderedHtml }
}

type MathType = 'inline' | 'block'

interface MathDraft {
  host: HTMLSpanElement
  decorations: DecorationSet
  type: MathType
  initialLatex?: string
  from: number
  to: number
}

const draftKey = new PluginKey<MathDraft | null>('mathDraft')

// The draft lives in the view. Cancelling it doesn't insert an empty formula,
// replace selected text or create an undo step.
export const MathEditing = Extension.create({
  name: 'mathEditing',
  addProseMirrorPlugins() {
    return [new Plugin<MathDraft | null>({
      key: draftKey,
      state: {
        init: () => null,
        apply(tr, draft) {
          const action = tr.getMeta(draftKey) as MathDraft | null | undefined
          if (action !== undefined) return action
          if (!draft || !tr.docChanged) return draft
          const start = tr.mapping.mapResult(draft.from, 1)
          const end = draft.from === draft.to ? start : tr.mapping.mapResult(draft.to, -1)
          if (start.deleted || end.deleted || start.pos > end.pos) return null
          if (!tr.before.slice(draft.from, draft.to).eq(tr.doc.slice(start.pos, end.pos))) return null
          return {
            ...draft, from: start.pos, to: end.pos,
            decorations: draft.decorations.map(tr.mapping, tr.doc),
          }
        },
      },
      props: { decorations: state => draftKey.getState(state)?.decorations ?? null },
    })]
  },
})

export function openMathEditor(editor: Editor, type: MathType, pos?: number) {
  if (editor.isDestroyed || !editor.isEditable) return false
  const { state, view } = editor
  const current = draftKey.getState(state)
  if (current) {
    current.host.querySelector('textarea')?.focus()
    return true
  }
  const { selection } = state
  if (pos === undefined && selection.$from.parent.type.spec.code) return false
  const existing = pos === undefined ? null : state.doc.nodeAt(pos)
  if (pos !== undefined && existing?.type.name !== type + 'Math') return false
  const host = view.dom.ownerDocument.createElement('span')
  host.dataset.editingMath = type
  const from = pos ?? selection.from
  const to = existing ? from + existing.nodeSize : selection.to
  const decorations = [Decoration.widget(from, host, {
    side: 1, marks: [], stopEvent: () => true, ignoreSelection: true,
  })]
  if (existing) {
    decorations.push(Decoration.node(from, to, { class: 'math-draft-original' }))
  }
  const draft: MathDraft = {
    host, type, from, to,
    decorations: DecorationSet.create(state.doc, decorations),
    initialLatex: existing ? String(existing.attrs.latex ?? '') : undefined,
  }
  view.dispatch(state.tr.setMeta(draftKey, draft))
  return true
}

export function isEditingMath(editor: Editor) {
  return !editor.isDestroyed && !!draftKey.getState(editor.state)
}

export function closeMathEditor(editor: Editor) {
  if (isEditingMath(editor)) {
    editor.view.dispatch(editor.state.tr.setMeta(draftKey, null))
  }
}

export function MathDraftContent({ editor }: { editor: Editor }) {
  const draft = useEditorState<MathDraft | null>({
    editor,
    selector: ({ editor: current }) => draftKey.getState(current.state) ?? null,
    equalityFn: Object.is,
  })
  if (!draft) return null
  const apply = (latex: string, type: MathType) => {
    if (editor.isDestroyed || !editor.isEditable || draftKey.getState(editor.state) !== draft) return
    const { from, to, initialLatex } = draft
    if (initialLatex !== undefined && type !== draft.type) {
      const tr = editor.state.tr.setMeta(draftKey, null)
      if (tr.doc.nodeAt(from)?.type.name !== draft.type + 'Math') return
      const { nodes } = editor.schema
      const math = nodes[type + 'Math'].create({ latex })
      tr.replaceRangeWith(from, to, type === 'inline' ? nodes.paragraph.create(null, math) : math)
      if (!tr.docChanged) return
      tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(to))))
      editor.view.dispatch(closeHistory(tr))
    } else if (initialLatex !== undefined) {
      const tr = editor.state.tr.setMeta(draftKey, null)
      if (initialLatex !== latex) {
        const node = tr.doc.nodeAt(from)
        if (!node || node.type.name !== type + 'Math') return
        tr.setNodeMarkup(from, undefined, { ...node.attrs, latex })
      }
      tr.setSelection(Selection.near(tr.doc.resolve(to)))
      editor.view.dispatch(closeHistory(tr))
    } else {
      editor.chain().command(({ tr }) => {
        closeHistory(tr)
        tr.setMeta(draftKey, null)
        return true
      }).insertContentAt({ from, to }, { type: type + 'Math', attrs: { latex } }).run()
    }
    editor.view.focus()
  }
  return createPortal(
    <MathEditor
      type={draft.type}
      initialLatex={draft.initialLatex}
      loadKatex={getKatex}
      onApply={apply}
      onCancel={() => {
        if (editor.isDestroyed || draftKey.getState(editor.state) !== draft) return
        closeMathEditor(editor)
        editor.view.focus()
      }}
    />,
    draft.host,
  )
}

function MathView({ editor, node, getPos }: ReactNodeViewProps) {
  const block = node.type.name === 'blockMath'
  const t = useTranslations('editor.controls')
  const latex = String(node.attrs.latex || '')
  const { activate, elementRef, error, renderedHtml } = useLazyKatex<HTMLSpanElement>(latex, block)
  const placeholder = block && latex.length > BLOCK_MATH_PLACEHOLDER_LIMIT
    ? latex.slice(0, BLOCK_MATH_PLACEHOLDER_LIMIT) + '…'
    : latex
  const edit = () => {
    if (!editor.isEditable || editor.isDestroyed) return
    activate()
    const pos = getPos()
    if (typeof pos === 'number') openMathEditor(editor, block ? 'block' : 'inline', pos)
  }

  return (
    <NodeViewWrapper as={block ? 'div' : 'span'} className={block ? 'block-math-wrapper my-4' : 'inline-math-wrapper inline'}>
      <span
        role="button"
        tabIndex={editor.isEditable ? 0 : -1}
        aria-label={t('edit') + ' LaTeX'}
        title={latex}
        ref={elementRef}
        data-type={block ? 'block-math' : 'inline-math'}
        className={block
          ? 'tiptap-mathematics-render block cursor-pointer overflow-x-auto rounded-xl border border-transparent px-3 text-center hover:border-border hover:bg-muted/40'
          : 'tiptap-mathematics-render mx-0.5 inline-block cursor-pointer rounded px-0.5 hover:bg-muted'}
        onClick={edit}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            edit()
          }
        }}
      >
        {renderedHtml
          ? <span dangerouslySetInnerHTML={{ __html: renderedHtml }} />
          : <span className="font-mono text-sm">{placeholder}</span>}
        {error && <span className="text-xs text-destructive">{error}</span>}
      </span>
    </NodeViewWrapper>
  )
}

// A literal dollar must retain its escape on save, even next to another dollar.
export const EscapedDollar = Node.create({
  name: 'escapedDollar',
  group: 'inline',
  inline: true,
  selectable: false,
  parseHTML: () => [{ tag: 'span[data-type="escaped-dollar"]' }],
  renderHTML: () => ['span', { 'data-type': 'escaped-dollar' }, '$'],
  renderText: () => '$',
  parseMarkdown: () => ({ type: 'escapedDollar' }),
  renderMarkdown: () => '\\$',
  addInputRules() {
    return [nodeInputRule({ find: /(?<!\\)\\\$$/, type: this.type })]
  },
})

// Inline Math Extension
export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: '',
      },
    }
  },

  parseHTML() {
    return [
      { tag: 'span[data-type="inline-math"]', getAttrs: (node: HTMLElement | string) => {
        if (typeof node === 'string') return false
        return { latex: node.getAttribute('data-latex') || '' }
      }},
      { tag: 'span[data-latex]', getAttrs: (node: HTMLElement | string) => {
        if (typeof node === 'string') return false
        return { latex: node.getAttribute('data-latex') || '' }
      }},
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathView, { update: updateNodeViewOnMarkupChange })
  },

  addInputRules() {
    return [
      new InputRule({
        find: /(?<![$\\])\$([^$\n]+)(?<!\\)\$$/,
        handler: ({ state, range, match }) => {
          // Tiptap includes the rendered "$" of an escaped dollar in input matches.
          if (!state.doc.nodeAt(range.from)?.isText || looksLikeCurrencySpan(match[1])) return null
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match[1] }))
        },
      }),
      nodeInputRule({
        // Convert `\(...\)` to an inline math node.
        find: /\\\([^\n]+?\\\)$/,
        type: this.type,
        getAttributes: (match) => ({
          latex: match[0].slice(2, -2),
        }),
      }),
    ]
  },

  // Configure Markdown serialization for the Tiptap Markdown extension
  markdownTokenName: 'inline_math',

  // Custom tokenizer for $...$ syntax
  markdownTokenizer: inlineMathTokenizer,

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  renderMarkdown(node, _helpers) {
    const latex = node.attrs?.latex ?? ''
    return looksLikeCurrencySpan(latex) ? `\\(${latex}\\)` : `$${latex}$`
  },

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  parseMarkdown(token, _helpers) {
    return {
      type: 'inlineMath',
      attrs: { latex: token.content ?? (token.raw?.slice(1, -1) ?? '') },
    }
  },
})

// Block Math Extension
export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: '',
      },
    }
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="block-math"]', getAttrs: (node: HTMLElement | string) => {
        if (typeof node === 'string') return false
        return { latex: node.getAttribute('data-latex') || '' }
      }},
      { tag: 'div[data-latex]', getAttrs: (node: HTMLElement | string) => {
        if (typeof node === 'string') return false
        return { latex: node.getAttribute('data-latex') || '' }
      }},
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'block-math' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathView, { update: updateNodeViewOnMarkupChange })
  },

  addInputRules() {
    return [
      nodeInputRule({
        // Convert `$$...$$` within a paragraph to a block math node immediately.
        find: /^\$\$[\s\S]+?\$\$$/,
        type: this.type,
        getAttributes: (match) => ({
          latex: match[0].slice(2, -2).trim(),
        }),
      }),
      nodeInputRule({
        // Convert `\[...\]` within a paragraph to a block math node immediately.
        find: /^\\\[[\s\S]+?\\\]$/,
        type: this.type,
        getAttributes: (match) => ({
          latex: match[0].slice(2, -2).trim(),
        }),
      }),
    ]
  },

  // Configure Markdown serialization for the Tiptap Markdown extension
  markdownTokenName: 'block_math',

  // Custom tokenizer for $$...$$ syntax
  markdownTokenizer: blockMathTokenizer,

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  renderMarkdown(node, _helpers) {
    return `\n$$\n${node.attrs?.latex ?? ''}\n$$\n`
  },

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  parseMarkdown(token, _helpers) {
    return {
      type: 'blockMath',
      attrs: { latex: token.content ?? (token.raw?.slice(2, -2) ?? '') },
    }
  },
})
