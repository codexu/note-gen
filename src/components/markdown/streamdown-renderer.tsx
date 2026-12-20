'use client'

import { createMathPlugin } from '@streamdown/math'
import { cjk } from '@streamdown/cjk'
import { createContext, useContext, useMemo, type ComponentProps } from 'react'
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type AnimateOptions,
  type Components,
  type ControlsConfig,
  type CodeHighlighterPlugin,
  type PluginConfig,
  type StreamdownTranslations,
} from 'streamdown'
import { normalizeLatexForKatex } from '@/lib/latex'
import { cn } from '@/lib/utils'
import { normalizeTextColor } from '@/lib/text-colors'
import { codeHighlighter } from '@/lib/code-highlighter'
import type { AgentArtifactPaths } from '@/lib/agent/artifacts'
import { ArtifactLink, ArtifactLinksContext, EMPTY_ARTIFACT_LINKS, artifactLinkIndex } from './artifact-link'
import { remarkArtifacts } from './remark-artifacts'
import { remarkSourceLinks, sourceLinkIndex } from './remark-source-links'
import { conversationLinkIndex, remarkConversationLinks } from './remark-conversation-links'
import { noteLinkIndex, remarkNoteLinks, UNAVAILABLE_NOTE_LINK } from './remark-note-links'
import { CreatedConversationLinksContext, useChatResponseContext } from '@/components/chat-ui/response-context'
import { ResponseInlineNoteLink, ResponseSourceLink } from '@/components/chat-ui/response-controls'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'
import './streamdown-renderer.css'

interface StreamdownRendererProps {
  markdown: string
  streaming?: boolean
  className?: string
  interactiveCodeBlocks?: boolean
  interactive?: boolean
  translations?: Partial<StreamdownTranslations>
  artifacts?: AgentArtifactPaths
  /** Export images stay inert until the caller resolves their sources. */
  deferImages?: boolean
  preparePdfLink?: (href: string) => string
  exportCodeHighlighter?: CodeHighlighterPlugin
}

const math = createMathPlugin({
  singleDollarTextMath: true,
  errorColor: 'var(--color-destructive)',
})

const plugins: PluginConfig = { cjk, code: codeHighlighter, math }
const linkSafety = { enabled: false }
const interactiveControls: ControlsConfig = {
  code: {
    copy: true,
    download: false,
  },
  mermaid: false,
  table: false,
}
const streamingAnimation: AnimateOptions = {
  animation: 'fadeIn',
  duration: 180,
  easing: 'ease-out',
  sep: 'char',
  stagger: 8,
}

const MarkdownInteractionContext = createContext(true)

function StreamdownLink({ children, node, ...props }: ComponentProps<'a'> & { node?: unknown }) {
  const interactive = useContext(MarkdownInteractionContext)
  const conversations = useContext(CreatedConversationLinksContext)
  const { sources, workspaceNotes } = useChatResponseContext()
  void node
  if (!interactive) return <span>{children}</span>
  const conversationIndex = conversationLinkIndex(props.href)
  if (conversationIndex !== null) {
    if (!conversations?.titles[conversationIndex]) return <span>{children}</span>
    return (
      <button
        type="button"
        className="inline cursor-pointer text-left font-medium text-info-foreground underline underline-offset-4 hover:decoration-2 focus-visible:outline-ring disabled:cursor-default"
        disabled={conversations.disabled}
        onClick={event => {
          event.stopPropagation()
          conversations.open(conversationIndex)
        }}
      >{children}</button>
    )
  }
  const index = artifactLinkIndex(props.href)
  if (index !== null) return <ArtifactLink index={index} href={props.href!}>{children}</ArtifactLink>
  const sourceIndex = sourceLinkIndex(props.href)
  if (sourceIndex !== null) {
    const source = sources[sourceIndex]
    return source ? <ResponseSourceLink sourceKey={source.sourceKey} href={props.href!}>{children}</ResponseSourceLink> : <span>{children}</span>
  }
  if (props.href === UNAVAILABLE_NOTE_LINK) return <span>{children}</span>
  const noteIndex = noteLinkIndex(props.href)
  if (noteIndex !== null) {
    const path = workspaceNotes?.links.notes[noteIndex]
    return path ? <ResponseInlineNoteLink path={path} href={props.href!}>{children}</ResponseInlineNoteLink> : <span>{children}</span>
  }
  return (
    <a {...props} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

// Keep raw CSS filtered by Streamdown. Reconstruct only a validated color.
const colorTags = { span: ['dataNotegenColor'], mark: ['dataNotegenColor'] }
const exportTags = { ...colorTags, img: ['dataNotegenExportSrc'] }
type RehypePlugins = NonNullable<ComponentProps<typeof Streamdown>['rehypePlugins']>
interface ExportSanitizeSchema {
  tagNames?: string[]
  attributes?: Record<string, unknown[]>
}

function exportSanitizer(tags: Record<string, string[]> = exportTags): RehypePlugins[number] {
  const sanitizer = defaultRehypePlugins.sanitize
  if (!Array.isArray(sanitizer)) return sanitizer
  const schema = sanitizer[1] as ExportSanitizeSchema
  const attributes = { ...schema.attributes }
  for (const [tag, names] of Object.entries(tags)) attributes[tag] = [...(attributes[tag] ?? []), ...names]
  // Streamdown extends allowedTags only for its unchanged default plugin list.
  return [sanitizer[0], {
    ...schema,
    tagNames: [...(schema.tagNames ?? []), ...Object.keys(tags)],
    attributes,
  }] as RehypePlugins[number]
}
interface ExportElementTree {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: ExportElementTree[]
}

// Run before raw HTML is parsed so only Markdown links can opt into PDF handling.
function preparePdfLinks(prepare: (href: string) => string) {
  return () => {
    const visit = (node: ExportElementTree) => {
      if (node.tagName === 'a' && typeof node.properties?.href === 'string') {
        node.properties.href = prepare(node.properties.href)
      }
      node.children?.forEach(visit)
    }
    return visit
  }
}

/** Preserve workspace-relative and raster data references before URL hardening. */
function deferExportImageSources() {
  return (tree: ExportElementTree) => {
    const visit = (node: ExportElementTree) => {
      if (node.type === 'element' && node.tagName === 'img' && node.properties) {
        node.properties.dataNotegenExportSrc = typeof node.properties.src === 'string' ? node.properties.src : ''
        // The component below drops this URL; it is never mounted in the DOM.
        node.properties.src = 'https://notegen-export.invalid/image'
        delete node.properties.srcSet
      }
      node.children?.forEach(visit)
    }
    visit(tree)
  }
}

const exportRehypePlugins: RehypePlugins = [
  defaultRehypePlugins.raw,
  deferExportImageSources,
  exportSanitizer(),
  defaultRehypePlugins.harden,
]
type ColorProps = ComponentProps<'span'> & { 'data-notegen-color'?: string; node?: unknown }
function ColoredText({ children, 'data-notegen-color': value, node, style, ...props }: ColorProps) {
  void node
  const color = normalizeTextColor(value)
  return <span {...props} style={color ? { ...style, color } : style}>{children}</span>
}
function ColoredHighlight({ children, 'data-notegen-color': value, node, style, ...props }: ColorProps) {
  void node
  const color = normalizeTextColor(value)
  return <mark {...props} style={color ? { ...style, backgroundColor: color, color: '#1f2937' } : style}>{children}</mark>
}

const components: Components = {
  a: StreamdownLink as Components['a'],
  span: ColoredText as Components['span'],
  mark: ColoredHighlight as Components['mark'],
}
const previewComponents: Components = {
  ...components,
  img: (({ alt }: ComponentProps<'img'>) => <span>{alt}</span>) as Components['img'],
}
const exportComponents: Components = {
  ...components,
  img: (({ alt, title, width, height, 'data-notegen-export-src': source }: ComponentProps<'img'> & { 'data-notegen-export-src'?: string }) => (
    <img alt={alt ?? ''} title={title} width={width} height={height} data-notegen-export-src={source ?? ''} />
  )) as Components['img'],
}

export function StreamdownRenderer({
  markdown,
  streaming = false,
  className,
  interactiveCodeBlocks = true,
  interactive = true,
  translations,
  artifacts = EMPTY_ARTIFACT_LINKS,
  deferImages = false,
  preparePdfLink,
  exportCodeHighlighter,
}: StreamdownRendererProps) {
  const { sources, workspaceFingerprint, workspaceNotes } = useChatResponseContext()
  const conversationTitles = useContext(CreatedConversationLinksContext)?.titles
  const noteLinks = interactive && !streaming ? workspaceNotes : undefined
  const rehypePlugins = useMemo<RehypePlugins | undefined>(() => {
    const base = deferImages ? exportRehypePlugins : undefined
    if (!preparePdfLink) return base
    return [preparePdfLinks(preparePdfLink), ...(base ?? [
      defaultRehypePlugins.raw,
      exportSanitizer(colorTags),
      defaultRehypePlugins.undoubleClobberPrefix,
      defaultRehypePlugins.harden,
    ])]
  }, [deferImages, preparePdfLink])
  const rendererPlugins = useMemo<PluginConfig>(() => exportCodeHighlighter
    ? { ...plugins, code: exportCodeHighlighter }
    : plugins, [exportCodeHighlighter])
  const remarkPlugins = useMemo<NonNullable<ComponentProps<typeof Streamdown>['remarkPlugins']>>(() => [
    ...Object.values(defaultRemarkPlugins),
    [remarkArtifacts, { targets: artifacts.artifacts, paths: artifacts.paths }],
    [remarkSourceLinks, { sourceKeys: sources.map(source => source.sourceKey) }],
    [remarkConversationLinks, { titles: conversationTitles }],
    [remarkNoteLinks, { links: noteLinks?.links }],
  ], [artifacts, sources, noteLinks, conversationTitles])
  // Streamdown's memo comparison ignores remarkPlugins; new output metadata
  // must also update an otherwise unchanged final reply.
  const artifactKey = JSON.stringify({ paths: artifacts.paths, targets: artifacts.allowedPaths,
    sources: sources.map(source => source.sourceKey), workspaceFingerprint, noteRevision: noteLinks?.revision, conversationTitles })
  return (
    <div className={cn('streamdown-document w-full text-foreground', className)}>
      <MarkdownInteractionContext.Provider value={interactive}>
        <ArtifactLinksContext.Provider value={artifacts}>
          <Streamdown
          key={`${artifactKey}:${interactive ? 'interactive' : 'preview'}`}
          animated={streaming ? streamingAnimation : false}
          components={deferImages ? exportComponents : interactive ? components : previewComponents}
          allowedTags={deferImages ? exportTags : colorTags}
          rehypePlugins={rehypePlugins}
          controls={interactive && interactiveCodeBlocks ? interactiveControls : false}
          isAnimating={streaming}
          linkSafety={linkSafety}
          lineNumbers={interactiveCodeBlocks}
          mode={streaming ? 'streaming' : 'static'}
          plugins={rendererPlugins}
          remarkPlugins={remarkPlugins}
          translations={translations}
          >
            {normalizeLatexForKatex(markdown)}
          </Streamdown>
        </ArtifactLinksContext.Provider>
      </MarkdownInteractionContext.Provider>
    </div>
  )
}

export default StreamdownRenderer
