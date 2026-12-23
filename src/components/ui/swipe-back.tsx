'use client'

import { animate, useMotionValue, useReducedMotion } from 'framer-motion'
import { forwardRef, useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useRouter } from 'next/navigation'
import { hasMobileOverlay, mobilePlatform, useMobileBack } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { swipeTransition } from '@/lib/mobile-swipe'
import { cn } from '@/lib/utils'

export interface SwipeBackHandle {
  back: () => void
  reset: () => void
}

interface SwipeBackProps {
  children: React.ReactNode
  edgeWidth?: number // 左侧边缘触发区域宽度（像素）
  threshold?: number // 触发返回的滑动距离阈值（像素）
  enabled?: boolean
  backIdentity?: string
  beforeBack?: () => boolean | Promise<boolean>
  onBack?: () => void
  className?: string
  backdrop?: React.ReactNode
  backdropRef?: RefObject<HTMLElement | null>
  inPlace?: boolean
}

export const SwipeBack = forwardRef<SwipeBackHandle, SwipeBackProps>(
  function SwipeBack({
    children,
    edgeWidth = 32,
    threshold = 72,
    enabled = true,
    backIdentity,
    beforeBack,
    onBack,
    className,
    backdrop,
    backdropRef,
    inPlace = false,
  }, ref) {
  const containerRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const reduceMotion = useReducedMotion()
  const x = useMotionValue(0)
  // Limit travel only when there is no separate destination to reveal.
  const inline = inPlace && !backdrop
  const width = useRef(0)
  const previewRef = useRef<HTMLDivElement>(null)
  const edgeRef = useRef<HTMLDivElement>(null)
  const hasPreview = Boolean(backdrop)
  const measureWidth = useCallback(() => {
    width.current = containerRef.current?.clientWidth || window.innerWidth
    return width.current
  }, [])

  // Both the live parent and the frozen preview must move in the same paint
  // as the foreground, including the first and last frames of the tween.
  useLayoutEffect(() => {
    const page = pageRef.current
    if (!page) return
    const parent = enabled && !inline ? (hasPreview ? previewRef.current : backdropRef?.current) : null
    const edge = edgeRef.current
    const paint = (offset: number) => {
      const travelled = Math.abs(offset)
      const remaining = Math.max(0, width.current - travelled)
      page.style.transform = offset ? `translate3d(${offset}px, 0, 0)` : ''
      if (parent) {
        parent.style.transform = offset && remaining
          ? `translate3d(${-Math.sign(offset) * remaining * 0.08}px, 0, 0)` : ''
      }
      if (edge) edge.style.opacity = String(Math.min(1, travelled / 24, remaining / 40))
    }
    paint(x.get())
    const unsubscribe = x.on('change', paint)
    return () => {
      unsubscribe()
      parent?.style.removeProperty('transform')
    }
  }, [backdropRef, enabled, hasPreview, inline, x])

  const [canGoBack, setCanGoBack] = useState(Boolean(onBack))

  const touchStartX = useRef<number | null>(null)
  const touchStartY = useRef<number | null>(null)
  const finger = useRef(-1)
  const peak = useRef(0)
  const ticked = useRef(false)
  const lastTouchX = useRef(0)
  const lastTouchTime = useRef(0)
  const gestureVelocityX = useRef(0)
  const gestureState = useRef<'idle' | 'pending' | 'dragging' | 'cancelled'>('idle')
  const navigating = useRef(false)
  const exiting = useRef(false)
  const exitRequest = useRef(0)

  // 检查是否可以返回
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setCanGoBack(Boolean(onBack) || window.history.length > 1)
    }
  }, [onBack])

  const handleTouchStart = useCallback((e: TouchEvent) => {
    if (navigating.current || exiting.current) return
    const touch = e.touches[0]
    const edge = containerRef.current?.getBoundingClientRect().left ?? 0
    if (touch.clientX < edge || touch.clientX - edge > edgeWidth || e.defaultPrevented || hasMobileOverlay()) return
    const target = e.target
    if (target instanceof Element && target.closest(
      '[data-swipe-back-ignore], .mobile-me-edge, input, textarea, select, audio, video, [role="slider"], [data-slot="slider"], [role="switch"], .react-flow, [role="toolbar"], .mobile-writing-toolbar, .mobile-editor-context-bar'
    )) return
    if (target instanceof Element) {
      // Keep the edge of a scrolled code block/table with its own scroller.
      for (let node: Element | null = target; node && node !== containerRef.current; node = node.parentElement) {
        if (node.scrollLeft > 0 && node.scrollWidth > node.clientWidth
          && /auto|scroll/.test(getComputedStyle(node).overflowX)) return
      }
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return
      // The editor stays focused while reading with the keyboard up. Reserve
      // only its outer padding, and leave selection handles to the editor.
      const surface = target.closest('.tiptap-editor, .cm-editor')
      if (surface && selection && !selection.isCollapsed && surface.contains(selection.anchorNode)) return
      if (target.closest('[contenteditable="true"], .ProseMirror, .cm-editor')
        && (!surface || touch.clientX - edge > 16)) return
    }

    measureWidth()
    finger.current = touch.identifier
    ticked.current = false
    peak.current = 0
    touchStartX.current = touch.clientX
    touchStartY.current = touch.clientY
    lastTouchX.current = touch.clientX
    lastTouchTime.current = performance.now()
    gestureVelocityX.current = 0
    gestureState.current = 'pending'
  }, [edgeWidth, measureWidth])

  const handleTouchMove = useCallback((e: TouchEvent) => {
    if (
      touchStartX.current === null
      || touchStartY.current === null
      || gestureState.current === 'idle'
      || gestureState.current === 'cancelled'
    ) {
      return
    }

    const touch = e.touches[0]
    if (e.defaultPrevented || e.touches.length !== 1 || touch.identifier !== finger.current) {
      gestureState.current = 'cancelled'
      return
    }
    let deltaX = touch.clientX - touchStartX.current
    const deltaY = touch.clientY - touchStartY.current

    if (gestureState.current === 'pending') {
      if (Math.hypot(deltaX, deltaY) < 7) return
      if (deltaX <= Math.abs(deltaY) * 1.35 || hasMobileOverlay()) {
        gestureState.current = 'cancelled'
        return
      }

      x.stop()
      // A second drag can catch the previous cancellation on its way back.
      // Continue from the visible position instead of jumping to the edge.
      touchStartX.current -= x.get()
      deltaX = touch.clientX - touchStartX.current
      gestureState.current = 'dragging'
    }

    if (gestureState.current !== 'dragging') return

    // The page and its vertical scrollers reserve horizontal panning in CSS.
    // A passive WebKit touchmove need not be cancelable to follow the finger.
    const now = performance.now()
    const elapsed = Math.max(now - lastTouchTime.current, 1)
    // A short sample interval can exaggerate the last pixel of movement.
    // Smooth jitter, but recognize a deliberate reversal immediately.
    const speed = (touch.clientX - lastTouchX.current) * 1000 / elapsed
    const previous = gestureVelocityX.current
    gestureVelocityX.current = previous * speed > 0 && elapsed < 32
      ? previous * 0.4 + speed * 0.6
      : speed
    peak.current = Math.max(peak.current, deltaX)
    if (deltaX >= threshold && !ticked.current) {
      ticked.current = true
      mobileHaptic('selection')
    } else if (deltaX < threshold - 16) ticked.current = false
    if (!reduceMotion) {
      x.set(Math.max(0, Math.min(inline ? 48 : width.current, deltaX)))
    }
    lastTouchX.current = touch.clientX
    lastTouchTime.current = now
  }, [inline, reduceMotion, threshold, x])

  const resetGesture = useCallback(() => {
    touchStartX.current = null
    touchStartY.current = null
    gestureState.current = 'idle'
  }, [])

  const navigateBack = useCallback(() => {
    if (navigating.current) return
    navigating.current = true

    if (onBack) {
      if (inline) {
        navigating.current = false
        exiting.current = false
        x.set(0)
      }
      onBack()
      return
    }

    router.back()
  }, [inline, onBack, router, x])

  const settleTo = useCallback((target: number, complete?: () => void) => {
    const distance = target - x.get()
    const remaining = Math.abs(distance)
    if (reduceMotion || remaining < 1) {
      x.jump(target)
      complete?.()
      return
    }

    // A pause (or an asynchronous save) should resume from rest.
    const velocity = performance.now() - lastTouchTime.current < 100 ? gestureVelocityX.current : 0
    const size = Math.max(1, width.current)
    animate(x, target, {
      ...swipeTransition(distance / size, velocity / size),
      onComplete: complete,
    })
  }, [reduceMotion, x])

  const resetPosition = useCallback(() => settleTo(0), [settleTo])

  const playExit = useCallback((request: number) => {
    const completeExit = () => {
      if (exitRequest.current === request) navigateBack()
    }

    if (inline || reduceMotion || (mobilePlatform() === 'android' && !x.get())) {
      completeExit()
      return
    }

    const offset = x.get()
    const size = offset && width.current ? width.current : measureWidth()
    settleTo(offset < 0 ? -size : size, completeExit)
  }, [inline, measureWidth, navigateBack, reduceMotion, settleTo, x])

  const finishBack = useCallback(() => {
    if (exiting.current || navigating.current) return
    exiting.current = true
    resetGesture()
    const request = ++exitRequest.current

    const completeBack = (allowed: boolean) => {
      if (exitRequest.current !== request) return
      if (allowed) {
        playExit(request)
      } else {
        exiting.current = false
        if (x.get() !== 0) resetPosition()
      }
    }
    try {
      const decision = beforeBack?.() ?? true
      if (typeof decision === 'boolean') {
        completeBack(decision)
        return
      }

      // Hold the release position during a save. Only a rejected navigation
      // should animate back to the detail page.
      void decision.then(completeBack, () => completeBack(false))
    } catch {
      completeBack(false)
    }
  }, [beforeBack, playExit, resetGesture, resetPosition, x])

  const reset = useCallback(() => {
    exitRequest.current++
    exiting.current = false
    navigating.current = false
    resetGesture()
    x.jump(0)
  }, [resetGesture, x])

  useMobileBack(enabled && canGoBack, finishBack, (progress, edge) => {
    if (reduceMotion || navigating.current || exiting.current) return
    if (progress === 0) {
      if (x.get()) resetPosition()
      else width.current = 0
      return
    }
    const size = width.current || measureWidth()
    const distance = Math.min(1, progress) * size
    x.stop()
    x.set((edge === 1 ? -1 : 1) * (inline ? Math.min(48, distance) : distance))
  }, backIdentity)

  // Reset before painting a reused page, especially when popping a directory.
  useLayoutEffect(() => {
    reset()
    width.current = 0
    return () => { exitRequest.current++ }
  }, [backIdentity, enabled, inPlace, reset])

  useImperativeHandle(ref, () => ({
    back: finishBack,
    reset,
  }), [finishBack, reset])

  // Use the latest save/navigation callbacks without replacing listeners
  // while a drag is in progress (e.g. when a chat reply streams in).
  const settleGesture = useEffectEvent((e: TouchEvent, cancelled = false) => {
    if (
      touchStartX.current === null
      || touchStartY.current === null
      || gestureState.current !== 'dragging'
    ) {
      resetGesture()
      return
    }

    const touch = e.changedTouches[0]
    if (!touch) {
      resetGesture()
      resetPosition()
      return
    }
    // Use touchend coordinates for intent only. Keep the last on-screen
    // position as the start of either continuation.
    const deltaX = touch.clientX - touchStartX.current
    const deltaY = Math.abs(touch.clientY - touchStartY.current)
    const recent = performance.now() - lastTouchTime.current < 100
    const reversing = peak.current - deltaX > 16 && (lastTouchX.current - touch.clientX > 8
      || (recent && gestureVelocityX.current < -260))
    const shouldGoBack = !cancelled && !e.defaultPrevented && !e.touches.length
      && touch.identifier === finger.current && !reversing && !hasMobileOverlay()
      && deltaX > deltaY
      && (deltaX >= threshold || (deltaX >= 24 && gestureVelocityX.current >= 650
        && recent))
    if (e.cancelable) e.preventDefault()

    resetGesture()

    if (shouldGoBack) {
      if (!ticked.current) mobileHaptic('selection')
      finishBack()
      return
    }

    resetPosition()
  })

  useEffect(() => {
    const container = containerRef.current
    if (!container || !enabled || !canGoBack || mobilePlatform() === 'android') return

    const stopTracking = () => {
      container.removeEventListener('touchend', end)
      container.removeEventListener('touchcancel', end)
    }
    const move = (event: TouchEvent) => {
      handleTouchMove(event)
      if (gestureState.current === 'cancelled') {
        stopTracking()
        resetGesture()
        if (x.get() && !x.isAnimating()) resetPosition()
      }
    }
    const end = (event: TouchEvent) => {
      stopTracking()
      settleGesture(event, event.type === 'touchcancel')
    }
    const track = () => {
      container.addEventListener('touchend', end, { passive: false })
      container.addEventListener('touchcancel', end)
    }
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 1) return
      handleTouchStart(event)
      if (gestureState.current === 'pending') track()
    }
    const interrupt = () => {
      if (gestureState.current === 'idle') return
      stopTracking()
      resetGesture()
      x.jump(0)
    }
    const multiTouch = (event: TouchEvent) => {
      if (event.touches.length > 1) interrupt()
    }
    if (gestureState.current === 'pending' || gestureState.current === 'dragging') track()
    document.addEventListener('touchstart', multiTouch, { passive: true, capture: true })
    document.addEventListener('visibilitychange', interrupt)
    window.addEventListener('blur', interrupt)
    window.addEventListener('orientationchange', interrupt)
    container.addEventListener('touchstart', start, { passive: true })
    container.addEventListener('touchmove', move, { passive: true })

    return () => {
      stopTracking()
      document.removeEventListener('touchstart', multiTouch, true)
      document.removeEventListener('visibilitychange', interrupt)
      window.removeEventListener('blur', interrupt)
      window.removeEventListener('orientationchange', interrupt)
      container.removeEventListener('touchstart', start)
      container.removeEventListener('touchmove', move)
    }
  }, [canGoBack, enabled, handleTouchStart, handleTouchMove, resetGesture, resetPosition, x])

  return (
    <div ref={containerRef} className={cn('relative h-full w-full overflow-hidden bg-muted/50', className)}>
      {backdrop ? (
        <div
          ref={previewRef}
          aria-hidden
          inert
          className="pointer-events-none absolute inset-0"
        >
          {backdrop}
        </div>
      ) : null}
      <div
        ref={pageRef}
        className={cn('relative h-full w-full bg-background', enabled && canGoBack && 'mobile-swipe-page')}
      >
        <div ref={edgeRef} aria-hidden className="pointer-events-none absolute inset-0 opacity-0 shadow-2xl" />
        {children}
      </div>
    </div>
  )
})
