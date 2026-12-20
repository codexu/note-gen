'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useTheme } from 'next-themes'
import { Maximize, Minus, Plus } from 'lucide-react'
import type cytoscape from 'cytoscape'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import useSettingStore from '@/stores/setting'
import type { WikiPageListEntry } from '@/db/wiki'
import type { WikiSourceState } from '@/types/wiki'
import { WikiGraphLabels } from './wiki-graph-labels'
import { WikiGraphNodeDetails } from './wiki-graph-node-details'
import { WikiGraphTopicPicker } from './wiki-graph-topic-picker'
import { buildWikiGraph, type WikiGraphNode } from './wiki-graph-model'

type WikiGraph = ReturnType<typeof buildWikiGraph>
type Runtime = { cy: cytoscape.Core; create: typeof cytoscape }
type CameraTarget = { id: string; viewport?: { zoom: number; pan: cytoscape.Position } }
interface GraphProps {
  pages: WikiPageListEntry[]
  sources: WikiSourceState[]
  contextId: string
  receiving: boolean
}

function canvasStyle(host: HTMLElement): cytoscape.StylesheetJson {
  const css = getComputedStyle(host)
  const ink = css.color
  const color = (name: string) => `hsl(${css.getPropertyValue(name).trim().split(/\s+/).join(', ')})`
  const source = color('--muted-foreground')
  const topic = color('--info')
  return [
    { selector: 'node', style: { width: 'data(diameter)', height: 'data(diameter)', 'background-color': source } },
    { selector: 'node[kind = "topic"]', style: { 'background-color': topic } },
    { selector: 'edge', style: { width: 1.3, 'line-color': source, opacity: 0.36, 'curve-style': 'haystack', 'haystack-radius': 0 } },
    { selector: '.dim', style: { opacity: 0.17 } },
    { selector: 'edge.near', style: { 'line-color': topic, opacity: 0.92, width: 2 } },
    { selector: 'node.focused, node.hovered', style: {
      'border-width': 2, 'border-color': ink, 'z-index': 2,
    } },
    { selector: '.outside-topic', style: { display: 'none' } },
  ]
}

function fitGraph(cy: cytoscape.Core, animate = false) {
  const nodes = cy.nodes(':visible')
  const width = cy.width()
  const height = cy.height()
  if (!nodes.length || !width || !height) return
  const box = nodes.boundingBox()
  const padding = Math.min(42, width / 10, height / 10)
  const zoom = Math.max(cy.minZoom(), Math.min(1.5, (width - 2 * padding) / box.w, (height - 2 * padding) / box.h))
  const pan = { x: (width - zoom * (box.x1 + box.x2)) / 2, y: (height - zoom * (box.y1 + box.y2)) / 2 }
  cy.stop(true)
  if (animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cy.animate({ zoom, pan }, { duration: 280, easing: 'ease-out-cubic', queue: false })
  } else cy.viewport({ zoom, pan })
}

function centerCamera(cy: cytoscape.Core, target: CameraTarget) {
  const node = cy.getElementById(target.id)
  const width = cy.width()
  const height = cy.height()
  if (!node.length || !node.visible() || !width || !height) return
  const position = node.position()
  const bounds = node.closedNeighborhood().nodes(':visible').boundingBox({ includeLabels: false, includeOverlays: false })
  // Keep the selected node at the center even when all its neighbors lie on one side.
  const radiusX = Math.max(position.x - bounds.x1, bounds.x2 - position.x, 1)
  const radiusY = Math.max(position.y - bounds.y1, bounds.y2 - position.y, 1)
  const padding = Math.min(52, width / 8, height / 8)
  const fitZoom = Math.min((width / 2 - padding) / radiusX, (height / 2 - padding) / radiusY)
  const zoom = Math.max(cy.minZoom(), Math.min(fitZoom, cy.maxZoom(), 2))
  const pan = { x: width / 2 - position.x * zoom, y: height / 2 - position.y * zoom }
  const previous = target.viewport
  if (previous && previous.zoom === zoom && previous.pan.x === pan.x && previous.pan.y === pan.y) return
  const viewport = { zoom, pan }
  target.viewport = viewport

  cy.stop(true)
  const rendered = node.renderedPosition()
  const distance = Math.hypot(rendered.x - width / 2, rendered.y - height / 2)
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || (distance < 1 && zoom === cy.zoom())) {
    cy.viewport(viewport)
    return
  }
  cy.animate(viewport, { duration: Math.min(360, 220 + distance * 0.22), easing: 'ease-out-cubic', queue: false })
}

function updateElements(cy: cytoscape.Core, graph: WikiGraph) {
  let changed = false
  const added: WikiGraphNode[] = []
  cy.batch(() => {
    cy.elements().forEach(element => {
      if (!graph.nodes.has(element.id()) && !graph.edges.has(element.id())) {
        element.remove()
        changed = true
      }
    })

    for (const node of graph.nodes.values()) {
      const existing = cy.getElementById(node.id)
      const degree = node.neighbors.length
      const diameter = (node.kind === 'topic' ? 18 : 14) + Math.min(26, Math.sqrt(degree) * 4)
      if (existing.length) {
        if (existing.data('degree') !== degree) existing.data({ diameter, degree })
      } else {
        cy.add({ group: 'nodes', data: { id: node.id, kind: node.kind, diameter, degree } })
        added.push(node)
        changed = true
      }
    }
    for (const edge of graph.edges.values()) {
      if (!cy.getElementById(edge.id).length) {
        cy.add({ group: 'edges', data: edge, selectable: false })
        changed = true
      }
    }

    // Grow new branches out from existing neighbours first, even when a sync
    // batch brings in both the topic and its sources in an arbitrary order.
    const unplaced = new Map(added.map(node => [node.id, node]))
    const frontier = added.filter(node => node.neighbors.some(id => !unplaced.has(id)))
    let head = 0
    let index = 0
    while (unplaced.size) {
      const next = head < frontier.length ? frontier[head++] : unplaced.values().next().value
      if (!next || !unplaced.delete(next.id)) continue
      const neighbors = next.neighbors.filter(id => !unplaced.has(id))
      const anchor = { x: 0, y: 0 }
      for (const id of neighbors) {
        const position = cy.getElementById(id).position()
        anchor.x += position.x / neighbors.length
        anchor.y += position.y / neighbors.length
      }
      const angle = (index + graph.nodes.size) * Math.PI * (3 - Math.sqrt(5))
      const radius = neighbors.length ? 100 + 10 * Math.sqrt(index) : 75 * Math.sqrt(index + 1)
      cy.getElementById(next.id).position({ x: anchor.x + Math.cos(angle) * radius, y: anchor.y + Math.sin(angle) * radius })
      index++
      for (const id of next.neighbors) {
        const dependent = unplaced.get(id)
        if (dependent) frontier.push(dependent)
      }
    }
  })
  return changed
}

// Run the initial force simulation on a separate graph. A cancelled layout cannot
// move visible nodes after the workspace changes or a newer topology arrives.
function arrangeInitialGraph({ cy, create }: Runtime, onComplete: () => void) {
  const elements: cytoscape.ElementDefinition[] = cy.elements().map(element => ({
    group: element.group(), data: { ...element.data() }, position: element.isNode() ? { ...element.position() } : undefined,
  }))
  // An unstyled headless graph treats every node as 1 × 1. Reserve space around each
  // marker here, then place its actual title in screen coordinates at the current zoom.
  const layoutGraph = create({
    headless: true, styleEnabled: true, elements, layout: { name: 'preset' },
    style: [{ selector: 'node', style: { width: 96, height: 96 } }],
  })
  let active = true
  const layout = layoutGraph.layout({
    name: 'cose', randomize: false, fit: false, animate: true,
    refresh: layoutGraph.nodes().length > 350 ? 1 : 12,
    numIter: layoutGraph.nodes().length > 350 ? 90 : 280,
    initialTemp: 110, coolingFactor: 0.97, nodeRepulsion: 9000, idealEdgeLength: 55, componentSpacing: 85,
    stop: () => {
      if (!active) return
      cy.batch(() => {
        for (const node of layoutGraph.nodes()) {
          const visible = cy.getElementById(node.id())
          if (!visible.scratch('dragged')) visible.position(node.position())
        }
      })
      onComplete()
      layoutGraph.destroy()
    },
  })
  layout.run()
  return () => {
    active = false
    if (!layoutGraph.destroyed()) {
      layout.stop()
      layoutGraph.destroy()
    }
  }
}

export function WikiKnowledgeGraph({ pages, sources, contextId, receiving }: GraphProps) {
  const t = useTranslations('wiki.folder.graph')
  const { resolvedTheme } = useTheme()
  const wheelBehavior = useSettingStore(state => state.canvasWheelBehavior)
  const model = useMemo(() => buildWikiGraph(pages, sources), [pages, sources])
  const topics = useMemo(() => Array.from(model.nodes.values()).filter(node => node.kind === 'topic'), [model])
  const [topicId, setTopicId] = useState<string | null>(null)
  const topic = topicId ? model.nodes.get(topicId) : undefined
  const visibleNodes = useMemo(() => {
    if (!topic) return model.nodes
    const nodes = new Map([[topic.id, topic]])
    for (const id of topic.neighbors) {
      const source = model.nodes.get(id)
      if (source) nodes.set(id, source)
    }
    return nodes
  }, [model, topic])
  const topicCount = topic ? 1 : topics.length
  const fitLabel = t(topic ? 'fitView' : 'fit')
  const section = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const cancelLayout = useRef<(() => void) | undefined>(undefined)
  const layoutSettled = useRef(false)
  const viewportTouched = useRef(false)
  const cameraTarget = useRef<CameraTarget | null>(null)
  const appliedTopicId = useRef<string | null>(null)
  const [runtime, setRuntime] = useState<Runtime>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [trail, setTrail] = useState<string[]>([])
  const lastNodeId = trail.at(-1)
  const selected = lastNodeId ? visibleNodes.get(lastNodeId) : undefined
  const selectedId = selected?.id
  const selectNode = useCallback((id: string | null) => {
    setTrail(current => {
      if (id === null) return []
      // Tapping the current node again restores the framing after a manual pan or zoom.
      return current.at(-1) === id ? [...current] : [...current.slice(-49), id]
    })
    if (!id) {
      runtime?.cy.stop(true)
      cameraTarget.current = null
      section.current?.focus({ preventScroll: true })
    }
  }, [runtime])

  useEffect(() => {
    const canvas = host.current
    if (!canvas) return
    let active = true
    let cy: cytoscape.Core | undefined
    let observer: ResizeObserver | undefined
    void import('cytoscape').then(({ default: create }) => {
      if (!active) return
      cy = create({ container: canvas, layout: { name: 'preset' }, style: canvasStyle(canvas),
        minZoom: 0.025, maxZoom: 4, boxSelectionEnabled: false, autounselectify: true })
      layoutSettled.current = false
      viewportTouched.current = false
      cameraTarget.current = null
      cy.on('mouseover', 'node', event => event.target.addClass('hovered'))
      cy.on('mouseout', 'node', event => event.target.removeClass('hovered'))
      cy.on('drag', 'node', event => { event.target.scratch('dragged', true) })
      observer = new ResizeObserver(() => {
        if (!cy || cy.destroyed()) return
        cy.resize()
        if (!layoutSettled.current) return
        if (cameraTarget.current) centerCamera(cy, cameraTarget.current)
        else if (!viewportTouched.current) fitGraph(cy)
      })
      observer.observe(canvas)
      setRuntime({ cy, create })
    }).catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      cancelLayout.current?.()
      observer?.disconnect()
      cy?.destroy()
    }
  }, [attempt])

  useEffect(() => {
    if (runtime && host.current) runtime.cy.style(canvasStyle(host.current))
  }, [runtime, resolvedTheme])

  if (runtime && topicId && !topic) setTopicId(null)

  useLayoutEffect(() => {
    if (!runtime) return
    const { cy } = runtime
    const scope = topic?.id ?? null
    const scopeChanged = scope !== appliedTopicId.current
    appliedTopicId.current = scope
    const changed = updateElements(cy, model)
    if (!changed && !scopeChanged) return
    if (scopeChanged || topic) {
      // Keep every node in the layout, including positions the user dragged.
      // Hiding a node also hides its incident edges in Cytoscape.
      cy.batch(() => cy.nodes().forEach(node => {
        const hidden = !visibleNodes.has(node.id())
        if (node.hasClass('outside-topic') !== hidden) node.toggleClass('outside-topic', hidden)
      }))
    }
    if (scopeChanged) {
      cameraTarget.current = null
      viewportTouched.current = false
      cy.resize()
    }
    setTrail(current => {
      if (scopeChanged && current.length) return []
      if (current.every(id => visibleNodes.has(id))) return current
      return current.filter(id => visibleNodes.has(id))
    })
    if (!cy.nodes().length) {
      cancelLayout.current?.()
      layoutSettled.current = false
      viewportTouched.current = false
      return
    }
    if (!viewportTouched.current && (scopeChanged || topic || !layoutSettled.current)) fitGraph(cy, scopeChanged)
    if (layoutSettled.current) {
      if (cameraTarget.current) centerCamera(cy, cameraTarget.current)
      return
    }
    if (!changed) return
    cancelLayout.current?.()
    cancelLayout.current = arrangeInitialGraph(runtime, () => {
      layoutSettled.current = true
      if (cameraTarget.current) centerCamera(cy, cameraTarget.current)
      else if (!viewportTouched.current) fitGraph(cy)
    })
  }, [runtime, model, topicId, topic, visibleNodes])

  useEffect(() => {
    if (!runtime) return
    const { cy } = runtime
    cy.batch(() => {
      const elements = cy.elements()
      elements.removeClass('focused near dim')
      if (!selected) return
      const node = cy.getElementById(selected.id)
      elements.difference(node.closedNeighborhood()).addClass('dim')
      node.neighborhood().addClass('near')
      node.addClass('focused')
    })
  }, [runtime, selected, model])

  useLayoutEffect(() => {
    if (!runtime) return
    const { cy } = runtime
    if (!selectedId) {
      if (cameraTarget.current) cy.stop(true)
      cameraTarget.current = null
      return
    }
    viewportTouched.current = true
    cameraTarget.current = { id: selectedId }
    // React has committed the side panel, so this measures the remaining canvas.
    cy.resize()
    if (layoutSettled.current) centerCamera(cy, cameraTarget.current)
  }, [runtime, selectedId, trail])

  function changeTopic(id: string | null) {
    if (id === topicId) return
    selectNode(null)
    setTopicId(id)
  }

  function previousNode() {
    setTrail(current => current.length > 1 ? current.slice(0, -1) : current)
  }

  const touchViewport = useCallback(() => {
    viewportTouched.current = true
    cameraTarget.current = null
    runtime?.cy.stop(true)
  }, [runtime])

  useEffect(() => {
    const canvas = host.current
    const viewport = canvas?.parentElement
    if (!runtime || !canvas || !viewport || !visibleNodes.size) return
    const { cy } = runtime
    function wheel(event: WheelEvent) {
      if (!(event.target instanceof Node) || !canvas?.contains(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      touchViewport()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? cy.height() : 1
      if (wheelBehavior === 'pan' && !event.ctrlKey && !event.metaKey) {
        cy.panBy({ x: -event.deltaX * unit, y: -event.deltaY * unit })
        return
      }
      const rect = canvas.getBoundingClientRect()
      const delta = Math.max(-120, Math.min(120, event.deltaY * unit))
      const gain = event.ctrlKey ? 0.012 : 0.0025
      cy.zoom({ level: Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * Math.exp(-delta * gain))),
        renderedPosition: { x: event.clientX - rect.left, y: event.clientY - rect.top } })
    }
    viewport.addEventListener('wheel', wheel, { capture: true, passive: false })
    cy.on('pinchzoom', touchViewport)
    return () => {
      viewport.removeEventListener('wheel', wheel, true)
      cy.off('pinchzoom', touchViewport)
    }
  }, [runtime, wheelBehavior, touchViewport, visibleNodes.size])

  function overview() {
    selectNode(null)
    viewportTouched.current = false
    if (runtime) {
      runtime.cy.stop(true)
      fitGraph(runtime.cy)
    }
  }

  function zoom(factor: number) {
    if (!runtime) return
    touchViewport()
    const { cy } = runtime
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } })
  }

  return <section ref={section} tabIndex={-1} aria-label={t('title')} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      !event.currentTarget.contains(event.target as Node)) return
    if (event.key === 'Escape' && selected) {
      event.preventDefault()
      overview()
    }
  }} className="@container/graph relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background outline-none">
    <header className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 @sm/graph:px-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{t('title')}</h3>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className="size-2 rounded-full bg-info" />{t('topics')} {topicCount}
        </span>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground" />{t('sources')} {visibleNodes.size - topicCount}
        </span>
        <span className="text-xs text-muted-foreground">{t('links', { count: topic ? topic.neighbors.length : model.edges.size })}</span>
      </div>
      <WikiGraphTopicPicker topics={topics} value={topic?.id ?? null} onValueChange={changeTopic} shortcutScope={section} />
    </header>

    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${selected ? 'invisible @md/graph:visible' : ''}`}>
        {/* Cytoscape sets position: relative on its host. Flex sizes it independently of positioning. */}
        <div ref={host} aria-hidden="true" onPointerDown={touchViewport}
          className="min-h-0 flex-1 touch-none cursor-grab active:cursor-grabbing data-over-node:cursor-pointer" />
        <WikiGraphLabels cy={runtime?.cy} nodes={visibleNodes} controls={controls} onSelect={selectNode} />
        {failed || !runtime || !visibleNodes.size ? <Empty className="pointer-events-none absolute inset-0">
          <EmptyDescription role="status">{t(failed ? 'loadError' : !runtime || receiving ? 'loading' : 'empty')}</EmptyDescription>
          {failed && <Button size="sm" variant="outline" className="pointer-events-auto" onClick={() => {
            setFailed(false)
            setAttempt(value => value + 1)
          }}>{t('retry')}</Button>}
        </Empty> : <div ref={controls} className="absolute right-3 bottom-3 flex items-center rounded-lg border bg-background/95 p-0.5 shadow-xs">
          <Button variant="ghost" size="icon-sm" aria-label={t('zoomOut')} title={t('zoomOut')} onClick={() => zoom(0.8)}><Minus /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={t('zoomIn')} title={t('zoomIn')} onClick={() => zoom(1.25)}><Plus /></Button>
          <Button variant="ghost" size="sm" aria-label={fitLabel} title={fitLabel} onClick={overview}>
            <Maximize data-icon="inline-start" /><span className="hidden @sm/graph:inline">{fitLabel}</span>
          </Button>
        </div>}
      </div>

      {selected && <WikiGraphNodeDetails node={selected} nodes={visibleNodes} contextId={contextId}
        onFocus={selectNode} onBack={trail.length > 1 ? previousNode : undefined} onClose={() => selectNode(null)} />}
    </div>
  </section>
}
