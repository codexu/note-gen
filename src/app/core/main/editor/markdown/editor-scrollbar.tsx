'use client'

import { useLayoutEffect, useRef, useCallback, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { cn } from '@/lib/utils'
import { type EditorViewMode } from '@/lib/editor-layout-styles'

const EDITOR_SCROLLBAR_MIN_THUMB_SIZE = 44
interface EditorScrollMetrics {
  clientHeight: number
  scrollHeight: number
  scrollTop: number
}

export function EditorScrollbar({
  refreshKey,
  scrollContainerId,
  scrollContainerRef,
}: {
  refreshKey: EditorViewMode
  scrollContainerId: string
  scrollContainerRef: { current: HTMLDivElement | null }
}) {
  const dragStateRef = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null)
  const [metrics, setMetrics] = useState<EditorScrollMetrics>({
    clientHeight: 0,
    scrollHeight: 0,
    scrollTop: 0,
  })

  const updateMetrics = useCallback(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    setMetrics({
      clientHeight: scrollContainer.clientHeight,
      scrollHeight: scrollContainer.scrollHeight,
      scrollTop: scrollContainer.scrollTop,
    })
  }, [scrollContainerRef])

  useLayoutEffect(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    const resizeObserver = new ResizeObserver(updateMetrics)
    resizeObserver.observe(scrollContainer)
    if (scrollContainer.firstElementChild) {
      resizeObserver.observe(scrollContainer.firstElementChild)
    }
    const editorContent = scrollContainer.querySelector(
      '.ProseMirror, textarea'
    )
    if (editorContent) {
      resizeObserver.observe(editorContent)
    }

    scrollContainer.addEventListener('scroll', updateMetrics, { passive: true })
    updateMetrics()

    return () => {
      resizeObserver.disconnect()
      scrollContainer.removeEventListener('scroll', updateMetrics)
    }
  }, [refreshKey, scrollContainerRef, updateMetrics])

  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight)
  const thumbHeight = metrics.scrollHeight > 0
    ? Math.min(
      metrics.clientHeight,
      Math.max(EDITOR_SCROLLBAR_MIN_THUMB_SIZE, metrics.clientHeight ** 2 / metrics.scrollHeight)
    )
    : metrics.clientHeight
  const thumbTravel = Math.max(0, metrics.clientHeight - thumbHeight)
  const thumbTop = maxScrollTop > 0 ? metrics.scrollTop / maxScrollTop * thumbTravel : 0
  const hasOverflow = maxScrollTop > 1

  const scrollToThumbPosition = useCallback((thumbPosition: number) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || thumbTravel <= 0) return

    const clampedPosition = Math.max(0, Math.min(thumbTravel, thumbPosition))
    scrollContainer.scrollTop = clampedPosition / thumbTravel * maxScrollTop
  }, [maxScrollTop, scrollContainerRef, thumbTravel])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !hasOverflow) return

    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)

    const clickedThumb = event.target instanceof Element
      && event.target.closest('[data-editor-scrollbar-thumb]')

    if (!clickedThumb) {
      const trackRect = event.currentTarget.getBoundingClientRect()
      scrollToThumbPosition(event.clientY - trackRect.top - thumbHeight / 2)
    }

    dragStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startScrollTop: scrollContainerRef.current?.scrollTop ?? 0,
    }
  }, [hasOverflow, scrollContainerRef, scrollToThumbPosition, thumbHeight])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current
    const scrollContainer = scrollContainerRef.current
    if (!dragState || dragState.pointerId !== event.pointerId || !scrollContainer || thumbTravel <= 0) return

    event.preventDefault()
    const scrollDelta = (event.clientY - dragState.startY) / thumbTravel * maxScrollTop
    scrollContainer.scrollTop = Math.max(0, Math.min(maxScrollTop, dragState.startScrollTop + scrollDelta))
  }, [maxScrollTop, scrollContainerRef, thumbTravel])

  const handlePointerEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current?.pointerId !== event.pointerId) return
    dragStateRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || !hasOverflow) return

    const pageSize = Math.max(40, scrollContainer.clientHeight * 0.85)
    const scrollBy = event.key === 'ArrowUp'
      ? -40
      : event.key === 'ArrowDown'
        ? 40
        : event.key === 'PageUp'
          ? -pageSize
          : event.key === 'PageDown'
            ? pageSize
            : null

    if (scrollBy !== null) {
      event.preventDefault()
      scrollContainer.scrollBy({ top: scrollBy })
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      scrollContainer.scrollTo({ top: event.key === 'Home' ? 0 : maxScrollTop })
    }
  }, [hasOverflow, maxScrollTop, scrollContainerRef])

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || !hasOverflow || event.deltaY === 0) return

    event.preventDefault()
    const deltaY = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * scrollContainer.clientHeight
        : event.deltaY
    scrollContainer.scrollTop += deltaY
  }, [hasOverflow, scrollContainerRef])

  return (
    <div
      role="scrollbar"
      aria-label="编辑器滚动条"
      aria-controls={scrollContainerId}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(maxScrollTop)}
      aria-valuenow={Math.round(metrics.scrollTop)}
      tabIndex={hasOverflow ? 0 : -1}
      className={cn(
        'editor-custom-scrollbar absolute inset-y-0 right-0 z-30 w-3 touch-none select-none',
        !hasOverflow && 'pointer-events-none opacity-0'
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
    >
      <div
        data-editor-scrollbar-thumb
        className="editor-custom-scrollbar-thumb absolute left-0 right-0"
        style={{ height: thumbHeight, transform: `translateY(${thumbTop}px)` }}
      />
    </div>
  )
}
