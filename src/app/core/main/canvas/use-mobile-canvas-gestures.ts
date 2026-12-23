'use client'

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useReactFlow } from '@xyflow/react'
import { mobileHaptic } from '@/lib/mobile-haptics'
import {
  beginCanvasLocalInteraction, clearCanvasDragPresence, endCanvasLocalInteraction, updateCanvasDragPresence,
} from '@/lib/self-hosted-sync/canvas-collaboration'
import type { CanvasTool, CanvasViewport } from '@/types/canvas'
import type { FlowCanvasNode } from './nodes/canvas-nodes'

type Point = { x: number; y: number }
type Positions = Map<string, Point>
interface GestureOptions {
  root: RefObject<HTMLDivElement | null>
  active: boolean
  canvasId: string
  tool: CanvasTool
  multi: boolean
  connecting: boolean
  grid: number
  nodes: FlowCanvasNode[]
  onMove: (positions: Positions, anchor: string) => void
  onBox: (ids: string[]) => void
  onHold: (id: string | undefined, point: Point) => void
  onViewport: (viewport: CanvasViewport) => void
  cancelInk: () => void
}

function point(touch: Touch): Point {
  return { x: touch.clientX, y: touch.clientY }
}

function between(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function distance(a: Point, b: Point) {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function dragOrigins(nodes: FlowCanvasNode[], anchor: FlowCanvasNode) {
  const selected = anchor.selected ? nodes.filter(node => node.selected && !node.data.locked) : [anchor]
  const ids = new Set(selected.map(node => node.id))
  for (const node of selected) {
    if (node.type === 'group') node.data.childIds?.forEach(id => ids.add(id))
  }
  const origins: Positions = new Map()
  for (const node of nodes) {
    if (ids.has(node.id) && !node.data.locked) origins.set(node.id, node.position)
  }
  return origins
}

// Native touch capture keeps the entire gesture under one owner when a
// second finger lands on a different node. Handles and form controls keep
// their own interactions. A drag is only committed at finger-up.
export function useMobileCanvasGestures(options: GestureOptions) {
  const { root, active, canvasId, tool } = options
  const changingView = useRef(false)
  const latest = useRef(options)
  useLayoutEffect(() => { latest.current = options })
  const { getViewport, setViewport } = useReactFlow()
  const [offsets, setOffsets] = useState<Positions | null>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const host = root.current
    const surface = host?.querySelector<HTMLElement>('.react-flow')
    if (!active || !host || !surface) return
    let mode: 'idle' | 'tap' | 'hold' | 'drag' | 'box' | 'pan' | 'pinch' = 'idle'
    let timer = 0
    let frame = 0
    let start = { x: 0, y: 0 }
    let end = start
    let initial = getViewport()
    let viewport = initial
    let spread = 0
    let scale = 1
    let bounds = surface.getBoundingClientRect()
    let anchor: FlowCanvasNode | undefined
    let origins: Positions = new Map()
    let positions: Positions = new Map()
    let suppressUntil = 0
    let blank = false
    let ink = false

    function discardPreview() {
      if (mode === 'drag') {
        setOffsets(null)
        endCanvasLocalInteraction(canvasId, 'drag')
        void clearCanvasDragPresence(canvasId)
      }
      if (mode === 'box') setBox(null)
    }

    function reset() {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      frame = 0
      discardPreview()
      mode = 'idle'
      anchor = undefined
      origins = new Map()
      positions = new Map()
      ink = false
      if (changingView.current) latest.current.onViewport(viewport)
      changingView.current = false
    }

    function render() {
      frame = 0
      const dx = end.x - start.x
      const dy = end.y - start.y
      if (mode === 'pinch' || mode === 'pan') {
        const zoom = Math.max(0.25, Math.min(2, initial.zoom * scale))
        const ratio = zoom / initial.zoom
        viewport = {
          x: end.x - bounds.left - (start.x - bounds.left - initial.x) * ratio,
          y: end.y - bounds.top - (start.y - bounds.top - initial.y) * ratio,
          zoom,
        }
        changingView.current = true
        void setViewport(viewport)
      } else if (mode === 'drag' && anchor) {
        const grid = latest.current.grid
        const delta = (value: number, origin: number) => {
          const change = value / initial.zoom
          return grid ? Math.round((origin + change) / grid) * grid - origin : change
        }
        const x = delta(dx, anchor.position.x)
        const y = delta(dy, anchor.position.y)
        positions = new Map()
        for (const [id, origin] of origins) positions.set(id, { x: origin.x + x, y: origin.y + y })
        setOffsets(positions)
        void updateCanvasDragPresence(canvasId, Array.from(positions, ([id, position]) => ({ id, position })))
      } else if (mode === 'box') {
        setBox({
          left: Math.min(start.x, end.x) - bounds.left, top: Math.min(start.y, end.y) - bounds.top,
          width: Math.abs(dx), height: Math.abs(dy),
        })
      }
    }

    function flush() {
      if (!frame) return
      cancelAnimationFrame(frame)
      render()
    }

    function begin(event: TouchEvent) {
      const touches = event.touches
      const target = event.target
      if (mode === 'idle' && !ink) {
        // Never take over a gesture that started on a port, a resizer or another control.
        if (touches.length !== event.changedTouches.length) return
        suppressUntil = 0
        if (!(target instanceof Element) || !target.closest('.react-flow, [data-canvas-ink]')) return
        if (target.closest('button, a, input, textarea, .react-flow__handle, .react-flow__resize-control, .react-flow__minimap')) return
        ink = !!target.closest('[data-canvas-ink]')
      }
      if (touches.length === 1) {
        if (ink || !(target instanceof Element)) return
        event.stopPropagation()
        bounds = surface!.getBoundingClientRect()
        start = end = point(touches[0])
        initial = viewport = getViewport()
        scale = 1
        mode = 'tap'
        const id = target.closest<HTMLElement>('.react-flow__node')?.dataset.id
        anchor = latest.current.nodes.find(node => node.id === id)
        blank = !id && !target.closest('.react-flow__edge')
        if (tool === 'select' && !latest.current.connecting && ((blank && !latest.current.multi) || anchor)) {
          timer = window.setTimeout(() => {
            if (mode !== 'tap') return
            mode = 'hold'
            mobileHaptic('pickup')
          }, 440)
        }
        return
      }
      clearTimeout(timer)
      if (event.cancelable) event.preventDefault()
      event.stopPropagation()
      if (touches.length !== 2) return
      if (ink) latest.current.cancelInk()
      flush()
      discardPreview()
      if (mode === 'idle') viewport = getViewport()
      bounds = surface!.getBoundingClientRect()
      initial = viewport
      const a = point(touches[0])
      const b = point(touches[1])
      start = end = between(a, b)
      spread = Math.max(1, distance(a, b))
      scale = 1
      mode = 'pinch'
    }

    function move(event: TouchEvent) {
      if (mode === 'idle') return
      const touches = event.touches
      event.stopPropagation()
      if (touches.length === 1 && mode !== 'pinch') {
        end = point(touches[0])
        if (mode === 'tap' || mode === 'hold') {
          if (distance(start, end) < 7) return
          clearTimeout(timer)
          const state = latest.current
          if (tool === 'select' && !state.connecting && anchor && !anchor.data.locked && (!state.multi || anchor.selected)) {
            mode = 'drag'
            origins = dragOrigins(state.nodes, anchor)
            beginCanvasLocalInteraction(canvasId, 'drag')
            mobileHaptic('selection')
          } else mode = blank && state.multi && tool === 'select' ? 'box' : 'pan'
        }
      } else if (touches.length === 2 && mode === 'pinch') {
        const a = point(touches[0])
        const b = point(touches[1])
        end = between(a, b)
        scale = distance(a, b) / spread
      } else return
      if (event.cancelable) event.preventDefault()
      if (!frame) frame = requestAnimationFrame(render)
    }

    function finish(event: TouchEvent) {
      if (mode === 'idle') { ink = false; return }
      event.stopPropagation()
      if (mode !== 'tap') {
        if (event.cancelable) event.preventDefault()
        suppressUntil = performance.now() + 400
      }
      flush()
      if (event.touches.length >= 2) return
      if (event.touches.length === 1 && mode === 'pinch') {
        mode = 'pan'
        start = end = point(event.touches[0])
        initial = viewport
        scale = 1
        return
      }
      if (mode === 'hold') latest.current.onHold(anchor?.id, start)
      if (mode === 'drag' && anchor) {
        const next = positions.get(anchor.id)
        if (next && distance(anchor.position, next) > 0) latest.current.onMove(positions, anchor.id)
      }
      if (mode === 'box') {
        const ids = latest.current.nodes.filter(node => {
          const x = bounds.left + initial.x + node.position.x * initial.zoom
          const y = bounds.top + initial.y + node.position.y * initial.zoom
          return x <= Math.max(start.x, end.x) && y <= Math.max(start.y, end.y)
            && x + (node.measured?.width ?? node.width ?? 0) * initial.zoom >= Math.min(start.x, end.x)
            && y + (node.measured?.height ?? node.height ?? 0) * initial.zoom >= Math.min(start.y, end.y)
        }).map(node => node.id)
        latest.current.onBox(ids)
      }
      reset()
    }

    function blockClick(event: MouseEvent) {
      if (event.detail && performance.now() < suppressUntil && event.target instanceof Element && event.target.closest('.react-flow')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    function cancel() {
      if (mode !== 'idle') suppressUntil = performance.now() + 400
      if (ink) latest.current.cancelInk()
      reset()
    }
    host.addEventListener('touchstart', begin, { capture: true, passive: false })
    host.addEventListener('touchmove', move, { capture: true, passive: false })
    host.addEventListener('touchend', finish, { capture: true, passive: false })
    host.addEventListener('touchcancel', cancel, true)
    host.addEventListener('click', blockClick, true)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      host.removeEventListener('touchstart', begin, true)
      host.removeEventListener('touchmove', move, true)
      host.removeEventListener('touchend', finish, true)
      host.removeEventListener('touchcancel', cancel, true)
      host.removeEventListener('click', blockClick, true)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      document.removeEventListener('visibilitychange', cancel)
      cancel()
    }
  }, [active, canvasId, root, tool, getViewport, setViewport])
  return { offsets, box, changingView }
}
