'use client'

import type { Editor, NodeViewRendererProps } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { CODE_BLOCK_LANGUAGE_OPTIONS, type CodeBlockLanguageOption } from './code-block-languages'
import { codeLineBackground, supportsCodeLines } from './code-line-decorations'
import { CodeLineButton } from './color-menu'
import { codeLineProvider, usePluginResources } from '@/lib/plugins/resources'
import { Check, ChevronDown, Copy, WrapText, SquareCode, ListOrdered, ChevronsDownUp, ChevronsUpDown, Expand, Shrink, CornerDownLeft } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { toast } from '@/hooks/use-toast'
import { useTranslations } from 'next-intl'
import { writeClipboardText } from './editor-clipboard'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import useArticleStore from '@/stores/article'
import { CodeBlockPluginDiscovery, PluginCodeBlockPreview, useCodeBlockRenderer } from '@/components/plugins/plugin-code-block-preview'

const recentLanguagesKey = 'notegen.editor.recentLanguages'

function recentLanguages(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentLanguagesKey) ?? '[]')
    if (Array.isArray(value)) return value.filter(item => typeof item === 'string').slice(0, 4)
  } catch { /* Keep the default order when storage is unavailable. */ }
  return []
}

const COPY_FEEDBACK_TIMEOUT_MS = 1200
const AUTO_LANGUAGE_VALUE = '__auto__'

const CODE_BLOCK_LANGUAGE_BY_VALUE = new Map(
  CODE_BLOCK_LANGUAGE_OPTIONS.map((option) => [option.value, option])
)

function normalizeLanguage(language: unknown) {
  if (typeof language !== 'string') {
    return null
  }

  const trimmedLanguage = language.trim()
  return trimmedLanguage || null
}

function createCustomLanguageOption(language: string): CodeBlockLanguageOption {
  return {
    value: language,
    label: language,
    shortLabel: language.toUpperCase(),
  }
}

function getLanguageOption(language: string | null) {
  if (!language) {
    return CODE_BLOCK_LANGUAGE_BY_VALUE.get(AUTO_LANGUAGE_VALUE) ?? CODE_BLOCK_LANGUAGE_OPTIONS[0]
  }

  return CODE_BLOCK_LANGUAGE_BY_VALUE.get(language) ?? createCustomLanguageOption(language)
}

function isSelectAllShortcut(event: KeyboardEvent<HTMLElement>) {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'a'
  )
}

export interface CodeBlockViewProps {
  editor: Editor
  node: ProseMirrorNode
  getPos: NodeViewRendererProps['getPos']
  updateAttributes(attributes: Record<string, unknown>): void
  element: HTMLDivElement
  initialShowSource: boolean
  shouldRevealSource(): boolean
  onSourceVisibilityChange(visible: boolean): void
}

export function CodeBlockView({ editor, node, updateAttributes, getPos, element, initialShowSource, shouldRevealSource, onSourceVisibilityChange }: CodeBlockViewProps) {
  const t = useTranslations('editor.controls')
  const [languagesOpen, setLanguagesOpen] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [numbered, setNumbered] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [copied, setCopied] = useState(false)

  const focusFrameRef = useRef<number | null>(null)
  const focusEpochRef = useRef(0)
  const lifetimeRef = useRef({ active: true })
  useEffect(() => {
    const lifetime = { active: true }
    lifetimeRef.current = lifetime
    const unsubscribe = useArticleStore.subscribe((state, previous) => {
      if (state.activeFilePath === previous.activeFilePath && state.activeTabId === previous.activeTabId) return
      focusEpochRef.current += 1
      setExpanded(false)
      setLanguagesOpen(false)
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
    })
    return () => {
      lifetime.active = false
      unsubscribe()
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
    }
  }, [editor])
  const language = normalizeLanguage(node.attrs.language)
  const selectedLanguageValue = language ?? AUTO_LANGUAGE_VALUE
  const selectedLanguageOption = getLanguageOption(language)
  const allLanguages = CODE_BLOCK_LANGUAGE_BY_VALUE.has(selectedLanguageValue)
    ? CODE_BLOCK_LANGUAGE_OPTIONS
    : [selectedLanguageOption, ...CODE_BLOCK_LANGUAGE_OPTIONS]
  const languageOptions = recent.length ? [
    ...recent.flatMap(value => allLanguages.filter(option => option.value === value)),
    ...allLanguages.filter(option => !recent.includes(option.value)),
  ] : allLanguages
  const label = (option: CodeBlockLanguageOption) => {
    if (option.value === AUTO_LANGUAGE_VALUE) return t('auto')
    return option.value === 'plaintext' ? t('plain') : option.label
  }
  const codeText = node.textContent
  const { providers, provider, select } = useCodeBlockRenderer(language ?? '')
  const [showSource, setShowSource] = useState(() => initialShowSource || shouldRevealSource())
  const sourceVisible = !providers.length || !provider || showSource
  useLayoutEffect(() => {
    onSourceVisibilityChange(sourceVisible)
  }, [onSourceVisibilityChange, sourceVisible])
  useLayoutEffect(() => {
    const pre = element.querySelector('pre')
    if (!pre) return
    if (numbered && sourceVisible) {
      pre.dataset.lineNumbers = codeText.split('\n').map((_, i) => i + 1).join('\n')
    }
    return () => { delete pre.dataset.lineNumbers }
  }, [codeText, element, numbered, sourceVisible])

  const lineEntry = usePluginResources(codeLineProvider)
  const lineRule = lineEntry && supportsCodeLines(editor) ? lineEntry.codeLines : undefined
  // With soft wrapping, logical line numbers no longer equal visual rows.
  // Measure only highlighted boundaries, after ProseMirror has updated its DOM.
  useLayoutEffect(() => {
    if (!wrap || !lineRule || !sourceVisible || collapsed || !node.attrs.fenceMeta) return
    const pre = element.querySelector('pre')
    const code = pre?.querySelector('code')
    if (!pre || !code) return
    const paint = () => {
      if (editor.isDestroyed || !code.getClientRects().length) return
      const pos = getPos()
      if (typeof pos !== 'number' || editor.state.doc.nodeAt(pos) !== node) return
      const top = editor.view.coordsAtPos(pos + 1).top
      const background = codeLineBackground(node, lineRule, offset =>
        `${editor.view.coordsAtPos(pos + 1 + offset).top - top}px`)
      pre.style.setProperty('--wrapped-lines-background', background)
    }
    const frame = requestAnimationFrame(paint)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(paint)
    observer?.observe(code)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      pre.style.removeProperty('--wrapped-lines-background')
    }
  }, [collapsed, editor, element, getPos, node, sourceVisible, lineRule, wrap])

  useLayoutEffect(() => {
    element.classList.toggle('code-collapsed', collapsed && sourceVisible)
    element.classList.toggle('code-expanded', expanded && sourceVisible)
    if (!collapsed && !expanded) return
    const reveal = () => {
      if (editor.isDestroyed) return
      const pos = getPos()
      const { head } = editor.state.selection
      const inside = typeof pos === 'number' && head > pos && head < pos + node.nodeSize
      if (inside) setCollapsed(false)
      else setExpanded(false)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented || !expanded
        || !element.getClientRects().length || editor.isDestroyed || editor.view.composing) return
      event.preventDefault()
      setExpanded(false)
      editor.view.focus()
    }
    editor.on('selectionUpdate', reveal)
    if (collapsed) editor.on('focus', reveal)
    document.addEventListener('keydown', escape)
    return () => {
      editor.off('selectionUpdate', reveal)
      if (collapsed) editor.off('focus', reveal)
      document.removeEventListener('keydown', escape)
      element.classList.remove('code-collapsed', 'code-expanded')
    }
  }, [collapsed, expanded, element, editor, getPos, node.nodeSize, sourceVisible])

  const handleShowSource = useCallback((value: boolean, focus = false) => {
    if (editor.isDestroyed) return
    if (!value) editor.commands.blur()
    setShowSource(value)
    if (value && focus && editor.isEditable) {
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = window.requestAnimationFrame(() => {
        focusFrameRef.current = null
        if (editor.isDestroyed) return
        const pos = typeof getPos === 'function' ? getPos() : undefined
        if (typeof pos !== 'number') return
        const { from, to } = editor.state.selection
        const selection = from > pos && to < pos + node.nodeSize ? { from, to } : pos + 1
        editor.chain().setTextSelection(selection).focus().run()
      })
    }
  }, [editor, getPos, node.nodeSize])

  useLayoutEffect(() => {
    if (!provider) return
    // Restoring focus must preserve the default preview. Reveal source only when
    // the selection moves into the block or the user starts editing its text.
    const revealSelection = () => {
      if (!provider || editor.isDestroyed) return
      const pos = typeof getPos === 'function' ? getPos() : undefined
      const { from, to } = editor.state.selection
      if (editor.isFocused && typeof pos === 'number' && from < pos + node.nodeSize && to > pos) setShowSource(true)
    }
    const dom = element
    editor.on('selectionUpdate', revealSelection)
    dom.addEventListener('beforeinput', revealSelection, true)
    dom.addEventListener('paste', revealSelection, true)
    dom.addEventListener('drop', revealSelection, true)
    // React controls or the renderer provider can arrive after the selection
    // event. Only catch up an actual selection change made after creation.
    if (shouldRevealSource()) revealSelection()
    return () => {
      editor.off('selectionUpdate', revealSelection)
      dom.removeEventListener('beforeinput', revealSelection, true)
      dom.removeEventListener('paste', revealSelection, true)
      dom.removeEventListener('drop', revealSelection, true)
    }
  }, [editor, element, getPos, node.nodeSize, provider, shouldRevealSource])

  useEffect(() => {
    if (!copied) {
      return
    }

    const timeout = window.setTimeout(() => {
      setCopied(false)
    }, COPY_FEEDBACK_TIMEOUT_MS)

    return () => window.clearTimeout(timeout)
  }, [copied])

  const restoreEditorFocus = useCallback((isCurrent = () => lifetimeRef.current.active) => {
    if (!isCurrent()) return
    if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
    focusFrameRef.current = window.requestAnimationFrame(() => {
      focusFrameRef.current = null
      if (!isCurrent() || editor.isDestroyed || element.classList.contains('code-collapsed')) return
      editor.commands.focus()
    })
  }, [editor, element])

  const selectCodeBlockContent = useCallback(() => {
    if (editor.isDestroyed) return
    const pos = typeof getPos === 'function' ? getPos() : null

    if (typeof pos !== 'number') {
      editor.commands.focus()
      return
    }

    const { doc, tr } = editor.state
    const from = pos + 1
    const to = pos + node.nodeSize - 1

    editor.view.dispatch(
      tr
        .setSelection(TextSelection.create(doc, from, to))
        .scrollIntoView()
    )
    editor.view.focus()
  }, [editor, getPos, node.nodeSize])

  const handleToolbarKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || !isSelectAllShortcut(event)) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    selectCodeBlockContent()
  }, [selectCodeBlockContent])

  const handleLanguageChange = useCallback((value: string) => {
    setLanguagesOpen(false)
    if (!editor.isEditable || editor.isDestroyed) return
    const next = [value, ...recentLanguages().filter(item => item !== value)].slice(0, 4)
    try { localStorage.setItem(recentLanguagesKey, JSON.stringify(next)) } catch { /* Optional preference. */ }
    setRecent(next)
    updateAttributes({
      language: value === AUTO_LANGUAGE_VALUE ? null : value,
    })
    restoreEditorFocus()
  }, [editor, restoreEditorFocus, updateAttributes, setLanguagesOpen])

  const handleCopy = useCallback(async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const lifetime = lifetimeRef.current
    const focusEpoch = focusEpochRef.current
    const documentSnapshot = editor.state.doc
    const path = useArticleStore.getState().activeFilePath
    const isCurrent = () => lifetime.active && focusEpoch === focusEpochRef.current && !editor.isDestroyed
      && editor.state.doc === documentSnapshot && useArticleStore.getState().activeFilePath === path
      && Boolean(element.isConnected && element.getClientRects().length)

    try {
      await writeClipboardText(codeText)
      if (!isCurrent()) return
      setCopied(true)
    } catch {
      if (!isCurrent()) return
      toast({
        title: t('copyFailed'),
        variant: 'destructive',
      })
    } finally {
      restoreEditorFocus(isCurrent)
    }
  }, [codeText, editor, element, restoreEditorFocus, t])

  return (
    <>
      {sourceVisible ? (
        <div
          className="code-block-toolbar"
          contentEditable={false}
          onKeyDown={handleToolbarKeyDown}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Popover open={languagesOpen} onOpenChange={open => {
            if (open) setRecent(recentLanguages())
            setLanguagesOpen(open && editor.isEditable)
          }}>
            <PopoverTrigger asChild>
              <button type="button" className="code-block-language-trigger" aria-label={t('language')}
                title={t('language')}>
                <SquareCode className="size-4" />
                <span className="truncate">{label(selectedLanguageOption)}</span>
                <ChevronDown className="size-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="editor-panel w-56 p-0" align="start" collisionPadding={8}
              onEscapeKeyDown={() => restoreEditorFocus()}
              onCloseAutoFocus={event => event.preventDefault()}>
              <Command label={t('language')}>
                <CommandInput placeholder={t('findLanguage')} />
                <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3.5rem))]">
                  <CommandEmpty>{t('noLanguage')}</CommandEmpty>
                  {languageOptions.map(option => (
                    <CommandItem key={option.value} value={option.value} keywords={[option.shortLabel, label(option)]}
                      onSelect={() => handleLanguageChange(option.value)}
                      data-checked={option.value === selectedLanguageValue}>
                      <span className="min-w-0 flex-1 truncate">{label(option)}</span>
                      <span className="text-xs text-muted-foreground">{option.shortLabel}</span>
                    </CommandItem>
                  ))}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          {!providers.length ? <CodeBlockPluginDiscovery language={language ?? ''} active compact /> : null}
          {lineEntry && lineRule && !collapsed && (
            <CodeLineButton editor={editor} node={node} getPos={getPos} entry={lineEntry} />
          )}
          <button type="button" aria-expanded={!collapsed} title={t(collapsed ? 'expandCode' : 'foldCode')}
            aria-label={t(collapsed ? 'expandCode' : 'foldCode')} onClick={() => {
              if (!collapsed) editor.commands.blur()
              setExpanded(false)
              setCollapsed(!collapsed)
            }}>
            {collapsed ? <><ChevronsUpDown className="size-4" />{codeText.split('\n').length}</> : <ChevronsDownUp className="size-4" />}
          </button>
          <button type="button" aria-pressed={numbered} title={t('lineNumbers')} aria-label={t('lineNumbers')}
            onMouseDown={event => event.preventDefault()} onClick={() => {
              setNumbered(!numbered)
              if (!numbered) setWrap(false)
            }}><ListOrdered className="size-4" /></button>
          <button type="button" className="code-block-wrap-button" aria-pressed={wrap}
            title={t('wrap')} aria-label={t('wrap')} onMouseDown={event => event.preventDefault()}
            onClick={() => {
              setWrap(!wrap)
              if (!wrap) setNumbered(false)
            }}>
            <WrapText className="size-4" />
          </button>
          <button type="button" title={t(expanded ? 'restoreCode' : 'expandEditor')} aria-label={t(expanded ? 'restoreCode' : 'expandEditor')}
            aria-pressed={expanded} onClick={() => {
              setCollapsed(false)
              setExpanded(!expanded)
              if (editor.isEditable) handleShowSource(true, true)
            }}>{expanded ? <Shrink className="size-4" /> : <Expand className="size-4" />}</button>
          {editor.isEditable && <button type="button" title={t('exitCode')} aria-label={t('exitCode')} onClick={() => {
            const pos = getPos()
            if (typeof pos !== 'number' || editor.isDestroyed) return
            setExpanded(false)
            const end = pos + node.nodeSize
            const next = editor.state.doc.resolve(end).nodeAfter
            if (next?.type.name === 'paragraph') editor.chain().focus().setTextSelection(end + 1).run()
            else editor.chain().focus().setTextSelection(end - 1).exitCode().run()
          }}><CornerDownLeft className="size-4" /></button>}
          <button
            type="button"
            className="code-block-copy-button"
            title={t(copied ? 'copied' : 'copy')}
            aria-label={t(copied ? 'copied' : 'copy')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleCopy}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </button>
        </div>
      ) : null}
      {providers.length ? <PluginCodeBlockPreview
        source={codeText} language={language ?? ''} providers={providers} provider={provider} select={select}
        active showSource={sourceVisible} onShowSource={handleShowSource}
      /> : null}
    </>
  )
}
