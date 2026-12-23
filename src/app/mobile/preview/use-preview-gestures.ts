import { useLayoutEffect, useRef, useState } from 'react'
import { mobileHaptic } from '@/lib/mobile-haptics'

type Point = { x: number; y: number }
type View = Point & { scale: number }
const home: View = { x: 0, y: 0, scale: 1 }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const clamp = (n: number, range: number) => Math.min(range, Math.max(-range, n))

interface Options {
  ready: boolean
  locked: boolean
  previous: boolean
  next: boolean
  change: (direction: number) => void
  close: () => void
  toggle: () => void
}

export function usePreviewGestures(options: Options) {
  const callbacks = useRef(options)
  const stage = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const zoom = useRef<(scale: number) => void>(() => {})
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => { callbacks.current = options })

  useLayoutEffect(() => {
    const area = stage.current
    const track = strip.current
    const shade = backdrop.current
    if (!area || !track || !shade) return
    const fingers = new Map<number, Point>()
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let view = home
    let start = home
    let origin: Point = home
    let gap = 1
    let mode: 'idle' | 'pan' | 'pinch' | 'slide' | 'close' = 'idle'
    let started = 0
    let lastMove = 0
    let velocity: Point = home
    let lastTap: { point: Point; time: number } | undefined
    let tapTimer = 0
    let settleTimer = 0
    let settling = false

    function center(p: Point, q: Point = p) {
      const rect = area!.getBoundingClientRect()
      return { x: (p.x + q.x - rect.left - rect.right) / 2, y: (p.y + q.y - rect.top - rect.bottom) / 2 }
    }

    function paint(next: View, animate = false) {
      const img = image.current
      if (!img || !img.naturalWidth) return
      const w = area!.clientWidth
      const h = area!.clientHeight
      const fit = Math.min(w / img.naturalWidth, h / img.naturalHeight)
      const scale = Math.max(1, Math.min(next.scale, 8))
      view = {
        scale,
        x: clamp(next.x, Math.max(0, (img.naturalWidth * fit * scale - w) / 2)),
        y: clamp(next.y, Math.max(0, (img.naturalHeight * fit * scale - h) / 2)),
      }
      img.style.transition = animate && !motion.matches ? 'transform 200ms ease-out' : 'none'
      img.style.transform = `translate3d(${view.x}px,${view.y}px,0) scale(${view.scale})`
      if (animate) setScale(view.scale)
    }

    // Project the original image point back under the moving finger midpoint.
    function magnify(base: View, from: Point, to: Point, target: number, animate = false) {
      const scale = Math.max(1, Math.min(8, target))
      paint({
        scale,
        x: to.x + (base.x - from.x) * scale / base.scale,
        y: to.y + (base.y - from.y) * scale / base.scale,
      }, animate)
    }
    zoom.current = target => magnify(view, home, home, target, true)

    function moveTrack(x: number, y: number, animate: boolean) {
      const duration = animate && !motion.matches ? 175 : 0
      const pull = Math.min(1, Math.abs(y) / Math.max(1, area!.clientHeight * 0.55))
      track!.style.overflow = y ? 'hidden' : 'visible'
      track!.style.transition = `transform ${duration}ms ease-out`
      track!.style.transform = `translate3d(${x}px,${y}px,0) scale(${1 - pull * 0.14})`
      shade!.style.transition = `opacity ${duration}ms ease-out`
      shade!.style.opacity = String(1 - pull * 0.85)
    }

    function down(e: PointerEvent) {
      if (e.target instanceof Element && e.target.closest('button')) return
      if (e.button !== 0 || callbacks.current.locked || settling || fingers.size >= 2) return
      area!.setPointerCapture(e.pointerId)
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const [a, b] = [...fingers.values()]
      started = lastMove = performance.now()
      velocity = home
      start = view
      origin = center(a, b)
      mode = b ? 'pinch' : 'idle'
      if (b) {
        window.clearTimeout(tapTimer)
        lastTap = undefined
        gap = Math.max(1, distance(a, b))
      }
      moveTrack(0, 0, false)
    }

    function move(e: PointerEvent) {
      if (!fingers.has(e.pointerId)) return
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const [a, b] = [...fingers.values()]
      const point = center(a, b)
      const dx = point.x - origin.x
      const dy = point.y - origin.y
      if (b) {
        if (callbacks.current.ready) magnify(start, origin, point, start.scale * distance(a, b) / gap)
        return
      }
      if (mode === 'idle') {
        if (Math.hypot(dx, dy) < 9) return
        mode = view.scale > 1 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'slide' : 'close'
        lastTap = undefined
        window.clearTimeout(tapTimer)
      }
      if (mode === 'pan') {
        const before = view
        paint({ scale: start.scale, x: start.x + dx, y: start.y + dy })
        const now = performance.now()
        const dt = Math.max(8, now - lastMove)
        velocity = { x: (view.x - before.x) / dt, y: (view.y - before.y) / dt }
        lastMove = now
      }
      if (mode === 'close') moveTrack(dx * 0.25, dy, false)
      if (mode === 'slide') {
        const allowed = dx > 0 ? callbacks.current.previous : callbacks.current.next
        moveTrack(allowed ? clamp(dx, area!.clientWidth) : dx * 0.22, 0, false)
      }
    }

    function cancel() {
      fingers.clear()
      lastTap = undefined
      window.clearTimeout(tapTimer)
      window.clearTimeout(settleTimer)
      settling = false
      moveTrack(0, 0, false)
      paint(view, true)
    }

    function up(e: PointerEvent) {
      if (!fingers.delete(e.pointerId)) return
      if (fingers.size) {
        // Lifting one finger after a pinch must never turn into a page swipe.
        mode = 'pan'
        velocity = home
        origin = center([...fingers.values()][0])
        start = view
        return
      }
      const point = center({ x: e.clientX, y: e.clientY })
      const dx = point.x - origin.x
      const dy = point.y - origin.y
      const now = performance.now()
      const elapsed = Math.max(1, now - started)
      const direction = dx < 0 ? 1 : -1
      const swipe = mode === 'slide' && (dx < 0 ? callbacks.current.next : callbacks.current.previous)
        && (Math.abs(dx) > area!.clientWidth * 0.22 || (Math.abs(dx) > 34 && Math.abs(dx) / elapsed > 0.5))
      const dismiss = mode === 'close' && (Math.abs(dy) > Math.min(156, area!.clientHeight * 0.21)
        || (Math.abs(dy) > 52 && Math.abs(dy) / elapsed > 0.65))
      if (swipe || dismiss) {
        settling = true
        moveTrack(swipe ? -direction * area!.clientWidth : 0, dismiss ? Math.sign(dy) * area!.clientHeight : 0, true)
        settleTimer = window.setTimeout(() => {
          settling = false
          if (dismiss) callbacks.current.close()
          else callbacks.current.change(direction)
        }, motion.matches ? 0 : 175)
        return
      }
      moveTrack(0, 0, true)
      if (mode === 'pan' && !motion.matches && now - lastMove < 65) {
        paint({ ...view, x: view.x + clamp(velocity.x * 90, 240), y: view.y + clamp(velocity.y * 90, 240) }, true)
      }
      setScale(view.scale)
      if (mode !== 'idle' || elapsed > 300 || distance(origin, point) > 12) return
      if (lastTap && now - lastTap.time < 285 && distance(point, lastTap.point) < 38 && callbacks.current.ready) {
        window.clearTimeout(tapTimer)
        lastTap = undefined
        magnify(view, point, point, view.scale > 1 ? 1 : 2.5, true)
        mobileHaptic('selection')
      } else {
        lastTap = { point, time: now }
        window.clearTimeout(tapTimer)
        tapTimer = window.setTimeout(() => callbacks.current.toggle(), 285)
      }
    }
    function lost(e: PointerEvent) {
      if (fingers.has(e.pointerId)) cancel()
    }

    const resize = new ResizeObserver(cancel)
    resize.observe(area)
    area.addEventListener('pointerdown', down)
    area.addEventListener('pointermove', move)
    area.addEventListener('pointerup', up)
    area.addEventListener('pointercancel', lost)
    area.addEventListener('lostpointercapture', lost)
    window.addEventListener('blur', cancel)
    return () => {
      resize.disconnect()
      window.clearTimeout(tapTimer)
      window.clearTimeout(settleTimer)
      area.removeEventListener('pointerdown', down)
      area.removeEventListener('pointermove', move)
      area.removeEventListener('pointerup', up)
      area.removeEventListener('pointercancel', lost)
      area.removeEventListener('lostpointercapture', lost)
      window.removeEventListener('blur', cancel)
    }
  }, [])
  return { stage, strip, image, backdrop, scale, zoom }
}
