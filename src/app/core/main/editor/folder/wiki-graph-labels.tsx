'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import type cytoscape from 'cytoscape'
import type { WikiGraphNode } from './wiki-graph-model'

type Rect = { x: number; y: number; width: number; height: number }
type Placement = Rect & { side: number; dim: boolean }

// Screen-space cells keep placement inexpensive even when thousands of nodes fit in the viewport.
function labelSpace(width: number, height: number) {
  const cell = 4
  const columns = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const occupied = new Uint8Array(columns * rows)

  function visit(box: Rect, reserve: boolean) {
    const left = Math.max(0, Math.floor(box.x / cell))
    const right = Math.min(columns, Math.ceil((box.x + box.width) / cell))
    const top = Math.max(0, Math.floor(box.y / cell))
    const bottom = Math.min(rows, Math.ceil((box.y + box.height) / cell))
    if (left >= right || top >= bottom) return true
    for (let y = top; y < bottom; y++) {
      const start = y * columns + left
      const end = y * columns + right
      if (reserve) occupied.fill(1, start, end)
      else if (occupied.subarray(start, end).includes(1)) return false
    }
    return true
  }

  return {
    reserve: (box: Rect) => visit(box, true),
    fits: (box: Rect) => box.x >= 0 && box.y >= 0 && box.x + box.width <= width &&
      box.y + box.height <= height && visit(box, false),
  }
}

interface Props {
  cy?: cytoscape.Core
  nodes: ReadonlyMap<string, WikiGraphNode>
  controls: RefObject<HTMLDivElement | null>
  onSelect: (id: string | null) => void
}

export function WikiGraphLabels({ cy, nodes, controls, onSelect }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const refreshLabels = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    const root = layer.current
    if (!root || !cy || cy.destroyed()) return
    let labels: HTMLSpanElement[] = []
    let titles = new Map<string, HTMLSpanElement>()
    const container = cy.container()
    let targets = new Map<HTMLSpanElement, Placement>()
    let hovered: HTMLSpanElement | undefined
    let dragged: HTMLSpanElement | undefined
    let frame = 0
    let held = false
    let moving = false
    let settleTimer = 0

    function place() {
      frame = 0
      if (!root || !cy || cy.destroyed()) return
      const width = root.clientWidth
      const height = root.clientHeight
      const maxLabelWidth = `${Math.max(10, Math.min(22, Math.round(14 * cy.zoom())))}rem`
      if (!moving && root.style.getPropertyValue('--wiki-label-width') !== maxLabelWidth) {
        root.style.setProperty('--wiki-label-width', maxLabelWidth)
      }
      const space = labelSpace(width, height)
      const toolbar = controls.current
      if (toolbar) space.reserve({ x: toolbar.offsetLeft, y: toolbar.offsetTop,
        width: toolbar.offsetWidth, height: toolbar.offsetHeight })
      const placements = new Map<HTMLSpanElement, Placement>()
      const candidates = labels.flatMap(label => {
        const node = cy.getElementById(label.dataset.node ?? '')
        if (!node.length) return []
        const { x, y } = node.renderedPosition()
        const radius = node.renderedOuterWidth() / 2 + 2
        if (x + radius < 0 || y + radius < 0 || x - radius > width || y - radius > height) return []
        space.reserve({ x: x - radius, y: y - radius, width: radius * 2, height: radius * 2 })
        const priority = node.hasClass('hovered') ? 4 : node.hasClass('focused') ? 3 : node.hasClass('near') ? 2 :
          node.data('kind') === 'topic' ? 1 : 0
        return [{ label, x, y, radius, priority, previous: targets.get(label), degree: Number(node.data('degree')), dim: label !== dragged && node.hasClass('dim'),
          w: label.offsetWidth, h: label.offsetHeight }]
      })
      candidates.sort((a, b) => (moving ? Number(!!b.previous) - Number(!!a.previous) : 0) ||
        b.priority - a.priority || b.degree - a.degree)

      for (const { label, x, y, radius, priority, previous, dim, w, h } of candidates) {
        const gap = radius + 4
        const positions = [
          { x: x - w / 2, y: y + gap }, { x: x - w / 2, y: y - gap - h },
          { x: x + gap, y: y - h / 2 }, { x: x - gap - w, y: y - h / 2 },
        ]
        const fits = (p: { x: number; y: number }) => space.fits({ ...p, width: w, height: h })
        // Keep painted titles on the same side of their node throughout a gesture.
        // Newcomers can use the space left over as the viewport pans.
        let side = previous?.side ?? -1
        let position = positions[side]
        if (!(moving && previous) && (!position || !fits(position))) {
          side = positions.findIndex(fits)
          position = positions[side]
        }
        // A hovered or selected node still needs a name in a tightly packed cluster.
        if (!position && (label === dragged || (moving && previous) || (priority >= 3 && !placements.size)) && w <= width && h <= height) {
          const left = Math.max(0, Math.min(x - w / 2, width - w))
          const bottom = toolbar && left + w > toolbar.offsetLeft ? toolbar.offsetTop - 2 : height
          if (bottom >= h) position = { x: left, y: Math.max(0, Math.min(y + gap, bottom - h)) }
        }
        if (!position) continue
        space.reserve({ x: position.x - 2, y: position.y - 2, width: w + 4, height: h + 4 })
        placements.set(label, { x: Math.round(position.x), y: Math.round(position.y), width: w, height: h, side, dim })
      }

      targets = placements
      for (const label of labels) {
        const p = placements.get(label)
        const visibility = p ? 'visible' : 'hidden'
        if (label.style.visibility !== visibility) label.style.visibility = visibility
        if (!p) continue
        const transform = `translate(${p.x}px, ${p.y}px)`
        if (label.style.transform !== transform) label.style.transform = transform
        const opacity = p.dim ? '0.4' : '1'
        if (label.style.opacity !== opacity) label.style.opacity = opacity
      }
    }

    // Hit-test the painted titles without placing DOM buttons over the canvas.
    // A drag or pinch starting on a title still reaches Cytoscape's gesture recognizer.
    function titleAt({ x, y }: cytoscape.Position) {
      for (const [label, box] of targets) {
        if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) return label
      }
    }

    function select(event: cytoscape.EventObject) {
      const label = titleAt(event.renderedPosition)
      onSelect(label?.dataset.node ?? (event.target !== cy && event.target.isNode() ? event.target.id() : null))
    }

    function clearHover() {
      hovered?.removeAttribute('data-hot')
      hovered = undefined
      if (container) {
        container.removeAttribute('data-over-node')
        container.removeAttribute('title')
      }
    }

    function hover(event: cytoscape.EventObject) {
      if (!container || moving) return
      const label = titleAt(event.renderedPosition)
      const id = label?.dataset.node ?? (event.target !== cy && event.target.isNode() ? event.target.id() : null)
      if (hovered !== label) {
        hovered?.removeAttribute('data-hot')
        label?.setAttribute('data-hot', '')
        hovered = label
      }
      container.toggleAttribute('data-over-node', Boolean(id))
      const title = id && titles.get(id)?.textContent
      if (title && container.title !== title) container.title = title
      else if (!title && container.title) container.removeAttribute('title')
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(place)
    }
    function clearDraggedLabel() {
      dragged?.removeAttribute('data-dragging')
      dragged = undefined
    }
    function settle() {
      window.clearTimeout(settleTimer)
      moving = false
      clearDraggedLabel()
      schedule()
    }
    function hold() {
      held = true
      window.clearTimeout(settleTimer)
    }
    function release() {
      held = false
      if (moving) settle()
    }
    function move(event: cytoscape.EventObject) {
      if (event.type === 'drag') {
        const label = titles.get(event.target.id())
        if (label !== dragged) {
          clearDraggedLabel()
          label?.setAttribute('data-dragging', '')
          dragged = label
        }
      }
      if (!moving) clearHover()
      moving = true
      schedule()
      if (!held) {
        window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(settle, 120)
      }
    }
    const events = 'resize position add remove data class'
    cy.on(events, schedule)
    cy.on('viewport drag', move)
    cy.on('tapstart', hold)
    cy.on('tapend', release)
    cy.on('free', clearDraggedLabel)
    cy.on('tap', select)
    cy.on('mousemove', hover)
    cy.on('grab', clearHover)
    container?.addEventListener('pointerleave', clearHover)
    window.addEventListener('blur', release)
    container?.addEventListener('pointercancel', release)
    const observer = new ResizeObserver(schedule)
    // A maintenance refresh can update the DOM in the middle of a drag.
    // Reuse this gesture and its placements when refreshing the label elements.
    refreshLabels.current = () => {
      observer.disconnect()
      labels = Array.from(root.querySelectorAll<HTMLSpanElement>('[data-node]'))
      titles = new Map(labels.map(label => [label.dataset.node ?? '', label]))
      observer.observe(root)
      for (const label of labels) observer.observe(label)
      cancelAnimationFrame(frame)
      place()
    }
    document.fonts.addEventListener('loadingdone', schedule)
    return () => {
      cy.off(events, schedule)
      cy.off('viewport drag', move)
      cy.off('tapstart', hold)
      cy.off('tapend', release)
      cy.off('free', clearDraggedLabel)
      cy.off('tap', select)
      cy.off('mousemove', hover)
      cy.off('grab', clearHover)
      container?.removeEventListener('pointerleave', clearHover)
      window.removeEventListener('blur', release)
      container?.removeEventListener('pointercancel', release)
      window.clearTimeout(settleTimer)
      clearHover()
      clearDraggedLabel()
      refreshLabels.current = null
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', schedule)
      cancelAnimationFrame(frame)
    }
  }, [cy, controls, onSelect])

  useLayoutEffect(() => {
    refreshLabels.current?.()
  }, [cy, nodes, controls, onSelect])

  return <div ref={layer} aria-hidden="true" className="pointer-events-none absolute inset-0 isolate overflow-hidden select-none">
    {Array.from(nodes.values(), node => <span key={node.id} data-node={node.id}
      className={`invisible absolute top-0 left-0 w-max max-w-[min(var(--wiki-label-width,10rem),100%)] truncate rounded-sm bg-background/90 px-1 text-xs leading-5 data-dragging:z-10 data-dragging:bg-background data-hot:bg-accent data-hot:text-foreground data-hot:underline ${node.kind === 'topic' ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
      {node.title}
    </span>)}
  </div>
}
