'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { normalizeLatexForKatex } from '@/lib/latex'

type KatexApi = (typeof import('katex'))['default']

interface MathEditorProps {
  loadKatex: () => Promise<KatexApi>
  initialLatex?: string
  type: 'inline' | 'block'
  onApply: (latex: string, type: 'inline' | 'block') => void
  onCancel: () => void
}

const templates = [
  ['fraction', 'a/b', '\\frac{', 'a', '}{b}'],
  ['power', 'x²', '', 'x', '^{2}'],
  ['subscript', 'xₙ', '', 'x', '_{n}'],
  ['root', '√x', '\\sqrt{', 'x', '}'],
  ['sum', '∑', '\\sum_{i=1}^{n} ', 'a_i', ''],
  ['integral', '∫', '\\int_a^b ', 'f(x)', '\\,dx'],
  ['limit', 'lim', '\\lim_{x\\to\\infty} ', 'f(x)', ''],
  ['matrix', '[ ]', '\\begin{bmatrix}', 'a', ' & b \\\\ c & d\\end{bmatrix}'],
  ['greek', 'αβ', '', '\\alpha', ' \\beta \\pi'],
] as const

const commands = ['frac', 'sqrt', 'sum', 'int', 'lim', 'alpha', 'beta', 'pi', 'theta', 'infty', 'times', 'cdot', 'leq', 'geq', 'neq', 'rightarrow', 'begin{bmatrix}']

export default function MathEditor({ initialLatex, type, loadKatex, onApply, onCancel }: MathEditorProps) {
  const t = useTranslations('editor.controls')
  const [latex, setLatex] = useState(initialLatex ?? '')
  const [mode, setMode] = useState(type)
  const [completion, setCompletion] = useState('')
  const [active, setActive] = useState(0)
  const matches = completion ? commands.filter(item => item.startsWith(completion.slice(1))).slice(0, 6) : []
  const field = useRef<HTMLTextAreaElement>(null)
  const editing = initialLatex !== undefined

  const [katex, setKatex] = useState<KatexApi | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    loadKatex().then(api => {
      if (active) setKatex(api)
    }).catch((error: unknown) => {
      if (active) setLoadError(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false }
  }, [loadKatex])

  useLayoutEffect(() => {
    const input = field.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
    input.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])

  const preview = useMemo<{ html?: string; error?: string } | null>(() => {
    if (!latex.trim()) return null
    if (!katex) return loadError ? { error: loadError } : null
    try {
      return { html: katex.renderToString(normalizeLatexForKatex(latex), {
        throwOnError: true,
        displayMode: mode === 'block',
      }) }
    } catch (error) {
      return { error: error instanceof Error ? error.message.replace(/^KaTeX parse error: /, '') : String(error) }
    }
  }, [katex, latex, loadError, mode])
  const multiline = mode === 'inline' && latex.includes('\n')
  const apply = () => {
    if (!latex.trim() || multiline) return
    onApply(latex.trim(), mode)
  }
  const insertTemplate = (prefix: string, sample: string, suffix: string, token = '') => {
    const input = field.current
    if (!input) return
    const start = input.selectionStart - token.length
    if (start < 0 || (token && input.value.slice(start, input.selectionStart) !== token)) return
    const value = token ? sample : latex.slice(start, input.selectionEnd) || sample
    setCompletion('')
    input.setRangeText(prefix + value + suffix, start, input.selectionEnd, 'end')
    setLatex(input.value)
    input.focus({ preventScroll: true })
    input.setSelectionRange(start + prefix.length, start + prefix.length + value.length)
  }

  const complete = (name: string) => {
    const template = templates.find(([, , prefix]) => prefix.startsWith('\\' + name))
    if (template) insertTemplate(template[2], template[3], template[4], completion)
    else insertTemplate('\\' + name, '', '', completion)
  }

  const moveSlot = (backwards: boolean) => {
    const input = field.current
    if (!input) return false
    const slots = Array.from(input.value.matchAll(/\{([^{}\n]*)\}/g))
      .map(match => ({ start: match.index + 1, end: match.index + 1 + match[1].length }))
    const slot = backwards
      ? slots.reverse().find(item => item.end < input.selectionStart)
      : slots.find(item => item.start > input.selectionEnd)
    if (!slot) return false
    input.setSelectionRange(slot.start, slot.end)
    return true
  }

  const errorOffset = Number(preview?.error?.match(/at position (\d+)/)?.[1]) - 1
  const submitLabel = editing ? t('save') : t('insert')
  const block = mode === 'block'
  return (
    <span
      role="group"
      aria-label={t(mode)}
      className={block ? 'math-draft math-draft-block' : 'math-draft math-draft-inline'}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.target === field.current && matches.length && !event.ctrlKey && !event.metaKey) {
          if (event.key === 'Escape') {
            event.preventDefault()
            setCompletion('')
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
            return
          }
          if (!event.shiftKey && (event.key === 'Tab' || event.key === 'Enter')) {
            event.preventDefault()
            complete(matches[active])
            return
          }
        }
        if (event.target === field.current && event.key === 'Tab' && moveSlot(event.shiftKey)) {
          event.preventDefault()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
        } else if (event.target === field.current && event.key === 'Enter'
          && (event.metaKey || event.ctrlKey || (!block && !event.shiftKey))) {
          event.preventDefault()
          apply()
        }
      }}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1 border-b border-border/60 px-1 py-0.5">
        {(['inline', 'block'] as const).map(value => (
          <button key={value} type="button" className="px-2 text-xs aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            aria-pressed={mode === value} onClick={() => { setMode(value); field.current?.focus() }}>
            {t(value)}
          </button>
        ))}
        <span className="ml-auto" />
        <button type="button" title={t('cancel') + ' (Esc)'} aria-label={t('cancel')} onClick={onCancel}>
          <X className="size-4" />
        </button>
        <button type="button" title={submitLabel + (block ? ' (⌘ / Ctrl ↵)' : ' (↵)')}
          aria-label={submitLabel} disabled={!latex.trim() || multiline} onClick={apply}>
          <Check className="size-4" />
        </button>
      </span>
      <textarea
        ref={field}
        rows={block ? 3 : 1}
        aria-label="LaTeX"
        value={latex}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-invalid={multiline || !!preview?.error}
        onChange={event => {
          const input = event.target
          setLatex(input.value)
          const prefix = input.value.slice(0, input.selectionStart)
          setCompletion(prefix.match(/(?:^|[^\\])(\\[a-z]*)$/)?.[1] ?? '')
          setActive(0)
        }}
        onClick={() => setCompletion('')}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) setCompletion('')
        }}
        placeholder={'\\frac{a}{b}'}
        className="field-sizing-content min-w-0 resize-none bg-transparent px-2.5 py-2 font-mono text-sm leading-5 outline-none"
      />
      <span className="flex min-w-0 gap-0.5 overflow-x-auto overscroll-contain px-1 pb-1">
        {matches.length ? matches.map((name, index) => (
          <button key={name} type="button" aria-pressed={index === active} className="px-2 font-mono text-xs"
            ref={el => { if (el && index === active) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}
            onMouseDown={event => event.preventDefault()} onClick={() => complete(name)}>{'\\' + name}</button>
        )) : templates.map(([key, symbol, prefix, sample, suffix]) => (
          <button key={key} type="button" title={t(key)} aria-label={t(key)} className="font-serif text-base"
            onMouseDown={event => event.preventDefault()}
            onClick={() => insertTemplate(prefix, sample, suffix)}>
            {symbol}
          </button>
        ))}
      </span>
      <span className="min-w-0 overflow-x-auto border-t border-border/60 px-2 py-2 text-center" aria-label={t('preview')}>
        {multiline || preview?.error ? (
          <span role="status" className="block text-left text-xs whitespace-pre-wrap wrap-anywhere text-destructive">
            {multiline ? t('multi') : t('invalid')}
            {!multiline && errorOffset >= 0 && <button type="button" className="px-1 underline" onClick={() => {
              field.current?.focus()
              field.current?.setSelectionRange(errorOffset, errorOffset + 1)
            }}>{t('locateError')}</button>}
            {!multiline && <span className="mt-1 block font-mono">{preview?.error}</span>}
          </span>
        ) : preview?.html ? (
          <span className="inline-block min-w-max" dangerouslySetInnerHTML={{ __html: preview.html }} />
        ) : (
          <span className="text-xs text-muted-foreground">{t('empty')}</span>
        )}
      </span>
    </span>
  )
}
