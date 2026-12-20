'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper, ReactNodeViewProps } from '@tiptap/react'
import { useState, useEffect, useRef, useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { Code, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useViewportActivation } from './viewport-activation'
import { updateNodeViewOnMarkupChange } from './node-view-update'
import { detectMermaidDiagramType, mermaidTokenizer } from './markdown-tokenizers'

type MermaidApi = (typeof import('mermaid'))['default']

let mermaidPromise: Promise<MermaidApi> | null = null
let mermaidRenderId = 0
let mermaidRenderQueue = Promise.resolve()

async function getMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'strict',
        suppressErrorRendering: true,
        fontFamily: 'inherit',
      })
      return mermaid
    })
  }

  return await mermaidPromise
}

export async function renderMermaid(
  code: string,
  shouldRender: () => boolean
): Promise<string | null> {
  const render = async () => {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
    if (!shouldRender()) return null

    const mermaid = await getMermaid()
    if (!shouldRender()) return null

    const id = `mermaid-${++mermaidRenderId}`
    return (await mermaid.render(id, code)).svg
  }
  const result = mermaidRenderQueue.then(render, render)

  mermaidRenderQueue = result.then(() => undefined, () => undefined)
  return await result
}

// Mermaid Diagram View Component
function MermaidDiagramView({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const t = useTranslations('editor.mermaid')

  const [isEditing, setIsEditing] = useState(false)
  const controls = useTranslations('editor.controls')
  const [code, setCode] = useState<string>(node.attrs.code || '')
  const diagramType = detectMermaidDiagramType(code)
  const [svg, setSvg] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isRendering, setIsRendering] = useState(false)
  const renderVersionRef = useRef(0)
  const { elementRef, isActive, activate } = useViewportActivation<HTMLDivElement>()

  const renderDiagram = useCallback(async () => {
    const renderVersion = ++renderVersionRef.current
    if (!code.trim()) {
      setSvg('')
      setError(null)
      setIsRendering(false)
      return
    }

    setError(null)
    setIsRendering(true)

    try {
      const renderedSvg = await renderMermaid(
        code,
        () => renderVersionRef.current === renderVersion
      )
      if (renderedSvg === null || renderVersionRef.current !== renderVersion) return
      setSvg(renderedSvg)
    } catch (err) {
      if (renderVersionRef.current !== renderVersion) return
      const message = err instanceof Error ? err.message : t('renderError')
      setError(message)
      setSvg('')
    } finally {
      if (renderVersionRef.current === renderVersion) {
        setIsRendering(false)
      }
    }
  }, [code, t])

  useEffect(() => {
    if (!isActive) return
    const timer = window.setTimeout(() => { void renderDiagram() }, isEditing ? 320 : 0)
    return () => {
      window.clearTimeout(timer)
      renderVersionRef.current++
    }
  }, [isActive, isEditing, renderDiagram])

  if (useInputsChanged([isEditing, node.attrs.code, node.attrs.type]) && !isEditing) {

    setCode(node.attrs.code || '')
  }

  const edit = () => {
    if (editor.isDestroyed || !editor.isEditable) return
    activate()
    setIsEditing(true)
  }

  const cancel = () => {
    setCode(node.attrs.code || '')
    setIsEditing(false)
  }

  const handleUpdate = () => {
    if (editor.isDestroyed || !editor.isEditable) return
    updateAttributes({ code, type: diagramType })
    setIsEditing(false)
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      handleUpdate()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
  }

  return (
    <NodeViewWrapper className="mermaid-diagram-wrapper my-4 border bg-card">
      <div ref={elementRef} className={isEditing ? 'mermaid-editor' : undefined}>
        <div className="flex min-h-10 items-center gap-2 border-b bg-muted/40 px-2 py-1">
          <Code className="ml-1 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">
            Mermaid · {t(`diagramTypes.${diagramType}`)}
          </span>
          {isEditing ? (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={cancel}>{controls('cancel')}</Button>
              <Button type="button" size="sm" title={t('done') + ' (⌘ / Ctrl ↵)'} onClick={handleUpdate}>
                <Check />{t('done')}
              </Button>
            </>
          ) : (
            <Button type="button" className="mermaid-edit-button" size="sm" variant="ghost" aria-label={controls('diagram')} onClick={edit}>
              {controls('edit')}
            </Button>
          )}
        </div>
        <div className={isEditing ? 'mermaid-workspace' : undefined}>
          {isEditing && (
            <Textarea
              autoFocus
              aria-label="Mermaid"
              value={code}
              onChange={event => setCode(event.target.value)}
              onKeyDown={handleKeyDown}
              onCopyCapture={event => event.stopPropagation()}
              rows={8}
              maxRows={20}
              className="min-h-48 min-w-0 resize-y rounded-none border-0 bg-muted/20 p-3 font-mono text-sm leading-6 shadow-none focus-visible:ring-0"
              placeholder={t('placeholder')}
              spellCheck={false}
            />
          )}
          <div
            className={'mermaid-preview min-w-0 overflow-auto' + (isEditing ? ' max-h-96' : ' cursor-pointer')}
            onClick={isEditing ? undefined : edit}
            aria-busy={isRendering}
          >
            {isEditing && <div className="px-3 pt-2 text-xs text-muted-foreground">{t(isRendering ? 'rendering' : 'preview')}</div>}
            {error ? (
              <div role="status" className="break-words p-4 text-sm text-destructive">
                <div className="font-medium">{t('renderError')}</div>
                <div className="mt-1 whitespace-pre-wrap font-mono text-xs">{error}</div>
              </div>
            ) : svg ? (
              <div className="mermaid-svg flex justify-center p-4" dangerouslySetInnerHTML={{ __html: svg }} />
            ) : !isActive || isRendering ? (
              <Skeleton className="m-4 h-32" />
            ) : (
              <div className="p-8 text-center text-muted-foreground">{t('clickToAdd')}</div>
            )}
          </div>
        </div>
      </div>
    </NodeViewWrapper>
  )
}

// Mermaid Code Block Extension
export const MermaidDiagram = Node.create({
  name: 'mermaidDiagram',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      code: {
        default: '',
      },
      type: {
        default: 'flowchart',
      },
    }
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="mermaid-diagram"]' },
      { tag: 'pre[data-mermaid]' },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid-diagram' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MermaidDiagramView, { update: updateNodeViewOnMarkupChange })
  },

  markdownTokenName: 'mermaid',

  markdownTokenizer: mermaidTokenizer,

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  renderMarkdown(node, _helpers) {
    return `\n\`\`\`mermaid\n${node.attrs?.code ?? ''}\n\`\`\`\n`
  },

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  parseMarkdown(token, _helpers) {
    const code = token.content || ''
    const type = detectMermaidDiagramType(code)
    return {
      type: 'mermaidDiagram',
      attrs: { code, type },
    }
  },
})

export default MermaidDiagram
