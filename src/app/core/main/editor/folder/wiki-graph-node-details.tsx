'use client'

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, FileText, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { KnowledgeSourceLink } from '@/components/chat-ui/knowledge-source-link'
import { useWikiNavigation } from '@/components/wiki/use-wiki-navigation'
import { useWikiGraphSummary } from './use-wiki-graph-summary'
import type { WikiGraphNode } from './wiki-graph-model'

interface WikiGraphNodeDetailsProps {
  node: WikiGraphNode
  nodes: ReadonlyMap<string, WikiGraphNode>
  contextId: string
  onFocus: (id: string) => void
  onClose: () => void
  onBack?: () => void
}

function SummaryText({ text }: { text: string }) {
  const t = useTranslations('wiki.folder.graph')
  const id = useId()
  const preview = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)

  useLayoutEffect(() => {
    const element = preview.current
    if (!element || expanded) return
    // The same paragraph may fit in a wide pane and wrap in a split editor.
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, expanded])

  return <>
    <p ref={preview} id={id} className={`wrap-anywhere whitespace-pre-line text-sm leading-relaxed ${expanded ? '' : 'line-clamp-4'}`}>{text}</p>
    {(expanded || clipped) && <Button type="button" variant="link" size="xs" className="mt-1 px-0"
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      {t(expanded ? 'collapseSummary' : 'expandSummary')}
    </Button>}
  </>
}

export function WikiGraphNodeDetails({ node, nodes, contextId, onFocus, onClose, onBack }: WikiGraphNodeDetailsProps) {
  const t = useTranslations('wiki.folder.graph')
  const titleId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const { openPage } = useWikiNavigation()
  const summary = useWikiGraphSummary(node, contextId)
  const neighbors = useMemo(() => node.neighbors.flatMap(id => {
    const neighbor = nodes.get(id)
    return neighbor ? [neighbor] : []
  }), [node.neighbors, nodes])
  const titleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const neighbor of neighbors) counts.set(neighbor.title, (counts.get(neighbor.title) ?? 0) + 1)
    return counts
  }, [neighbors])
  const isTopic = node.kind === 'topic'
  const Icon = isTopic ? BookOpen : FileText
  const RelatedIcon = isTopic ? FileText : BookOpen

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [node.id])

  return (
    <aside aria-labelledby={titleId} className="absolute inset-y-0 right-0 z-10 flex w-full min-w-0 flex-col bg-card text-card-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-200 @md/graph:static @md/graph:w-[clamp(14rem,38%,21rem)] @md/graph:shrink-0 @md/graph:border-l">
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Icon aria-hidden="true" className={`size-3.5 ${isTopic ? 'text-info' : ''}`} />{t(isTopic ? 'topic' : 'source')}
        </span>
        <div className="flex items-center gap-1">
          {onBack && <Button type="button" variant="ghost" size="icon-sm" aria-label={t('previousNode')}
            title={t('previousNode')} onClick={onBack}><ArrowLeft /></Button>}
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('close')} title={t('close')} onClick={onClose}><X /></Button>
        </div>
      </div>
      <div key={node.id} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="px-4">
          <h4 id={titleId} ref={heading} tabIndex={-1} className="mt-2 wrap-anywhere text-base font-semibold leading-snug tracking-tight outline-none">{node.title}</h4>
        </div>

        <section className="px-4 py-4">
          <h5 className="mb-1.5 text-xs font-medium text-muted-foreground">{t('summaryHeading')}</h5>
          {summary.status === 'ready' ? <SummaryText text={summary.text} /> :
            <div role="status" className="text-sm text-muted-foreground">
              {t(summary.status === 'loading' ? 'summaryLoading' : summary.status === 'empty' ? 'noSummary' : 'summaryError')}
              {summary.status === 'error' && <Button type="button" variant="link" size="xs" onClick={summary.retry}>{t('retry')}</Button>}
            </div>}
        </section>

        <section className="border-t px-4 py-4">
          <h5 className="mb-2 text-sm font-semibold">{t(isTopic ? 'relatedSources' : 'relatedTopics', { count: neighbors.length })}</h5>
          {neighbors.length ? <ul className="-mx-2">
            {neighbors.map(neighbor => {
              const path = neighbor.source?.locator.filePath || neighbor.filePath
              return <li key={neighbor.id}>
                <Button type="button" variant="ghost" className="h-auto min-h-9 w-full justify-start gap-2 whitespace-normal px-2 py-2 text-left text-sm font-normal"
                  onClick={() => onFocus(neighbor.id)}>
                  <RelatedIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {neighbor.title}
                    {(titleCounts.get(neighbor.title) ?? 0) > 1 && path && <span className="block text-xs text-muted-foreground">{path}</span>}
                  </span>
                  <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Button>
              </li>
            })}
          </ul> : <p className="text-sm text-muted-foreground">{t(isTopic ? 'noRelatedSources' : 'noRelatedTopics')}</p>}
        </section>
      </div>

      {(node.pageId || node.source) && <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-2.5">
        {node.pageId && <Button type="button" size="sm" variant="outline" onClick={() => void openPage(node.pageId, contextId)}>
          {t(isTopic ? 'openTopic' : 'openSummary')}<ArrowUpRight data-icon="inline-end" />
        </Button>}
        {node.source && <KnowledgeSourceLink source={node.source} tabOpenMode="regular" />}
      </div>}
    </aside>
  )
}
