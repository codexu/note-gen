'use client'

import {
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslations } from 'next-intl'
import './chat.css'
import { advanceStreamingSmoother } from './streaming-smoother'
import { cn } from '@/lib/utils'
import { StreamdownRenderer } from '@/components/markdown/streamdown-renderer'
import type { AgentArtifactPaths } from '@/lib/agent/artifacts'

type ChatPreviewProps = {
  text: string
  streaming?: boolean
  containerClassName?: string
  artifacts?: AgentArtifactPaths
  interactive?: boolean
  onDisplayComplete?: (text: string) => void
}

const MIN_RENDER_INTERVAL_MS = 33
const STREAM_BUFFER_CHARS = 2

function isMacOS() {
  if (typeof window === 'undefined') return false
  return /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
}

export default function ChatPreview({ text, streaming = false, containerClassName, artifacts, interactive = true, onDisplayComplete }: ChatPreviewProps) {
  const t = useTranslations('record.chat.messageControl')
  const streamdownTranslations = useMemo(() => ({
    copied: t('copied'),
    copyCode: t('copy'),
  }), [t])
  // Render existing history on the first frame. Only smooth incoming deltas.
  const [displayedText, setDisplayedText] = useState(text)
  const animationRef = useRef<number | null>(null)
  const displayedTextRef = useRef(text)
  const targetTextRef = useRef(text)
  const carryCharsRef = useRef(0)
  const lastFrameTimeRef = useRef<number | null>(null)
  const lastRenderTimeRef = useRef(0)
  const streamingRef = useRef(streaming)
  // Keep the streaming renderer active while the final buffered characters drain.
  const [hasStreamed, setHasStreamed] = useState(streaming)
  const animating = streaming || (hasStreamed && displayedText.length < text.length)
  if (hasStreamed !== animating) setHasStreamed(animating)

  const renderDisplayedText = useCallback((nextText: string) => {
    displayedTextRef.current = nextText
    lastRenderTimeRef.current = performance.now()
    setDisplayedText(nextText)
  }, [])

  const stopAnimation = useCallback(() => {
    if (animationRef.current !== null) {
      cancelAnimationFrame(animationRef.current)
      animationRef.current = null
    }
    lastFrameTimeRef.current = null
    carryCharsRef.current = 0
  }, [])

  const tickStreaming = useCallback(function tickStreaming(frameTime: number) {
    if (frameTime - lastRenderTimeRef.current < MIN_RENDER_INTERVAL_MS) {
      animationRef.current = requestAnimationFrame(tickStreaming)
      return
    }

    const lastFrameTime = lastFrameTimeRef.current ?? frameTime
    const elapsedMs = frameTime - lastFrameTime
    lastFrameTimeRef.current = frameTime
    const targetLength = streamingRef.current
      ? Math.max(
          displayedTextRef.current.length,
          targetTextRef.current.length - STREAM_BUFFER_CHARS,
        )
      : targetTextRef.current.length

    const next = advanceStreamingSmoother(
      {
        carryChars: carryCharsRef.current,
        displayedLength: displayedTextRef.current.length,
      },
      targetLength,
      elapsedMs,
    )

    carryCharsRef.current = next.carryChars

    if (next.charsAdded > 0) {
      renderDisplayedText(targetTextRef.current.slice(0, next.displayedLength))
    }

    if (next.displayedLength >= targetLength) {
      animationRef.current = null
      lastFrameTimeRef.current = null
      carryCharsRef.current = 0
      return
    }

    animationRef.current = requestAnimationFrame(tickStreaming)
  }, [renderDisplayedText])

  const ensureStreamingAnimation = useCallback(() => {
    if (animationRef.current !== null) {
      return
    }
    lastFrameTimeRef.current = null
    animationRef.current = requestAnimationFrame(tickStreaming)
  }, [tickStreaming])

  useEffect(() => {
    streamingRef.current = streaming

    if (!streaming) {
      targetTextRef.current = text

      if (animating) {
        ensureStreamingAnimation()
      } else {
        stopAnimation()
        renderDisplayedText(text)
      }
      return
    }

    targetTextRef.current = text

    if (text.length < displayedTextRef.current.length) {
      stopAnimation()
      renderDisplayedText(text)
      return
    }

    if (text.length === displayedTextRef.current.length) {
      if (text !== displayedTextRef.current) {
        renderDisplayedText(text)
      }
      return
    }

    ensureStreamingAnimation()
  }, [text, streaming, animating, ensureStreamingAnimation, renderDisplayedText, stopAnimation])

  useEffect(() => {
    return () => {
      stopAnimation()
    }
  }, [stopAnimation])

  useEffect(() => {
    // Receiving the last chunk does not mean the smoothing animation has
    // caught up. Notify the timeline only after the full text is rendered.
    if (!streaming && displayedText === text) {
      onDisplayComplete?.(text)
    }
  }, [displayedText, text, streaming, onDisplayComplete])

  const handleDragStart = (event: DragEvent) => {
    if (!isMacOS()) {
      event.preventDefault()
      return
    }

    const selectedText = window.getSelection()?.toString().trim()
    if (!selectedText) {
      event.preventDefault()
      return
    }

    event.dataTransfer.setData('text/plain', selectedText)
    event.dataTransfer.effectAllowed = 'copy'

    const dragPreview = document.createElement('div')
    dragPreview.style.position = 'absolute'
    dragPreview.style.left = '-9999px'
    dragPreview.style.padding = '8px 12px'
    dragPreview.style.backgroundColor = 'rgba(0, 0, 0, 0.8)'
    dragPreview.style.color = 'white'
    dragPreview.style.borderRadius = '4px'
    dragPreview.style.fontSize = '14px'
    dragPreview.style.maxWidth = '300px'
    dragPreview.style.overflowWrap = 'break-word'
    dragPreview.textContent = selectedText.length > 50 ? `${selectedText.substring(0, 50)}...` : selectedText

    document.body.appendChild(dragPreview)
    event.dataTransfer.setDragImage(dragPreview, 0, 0)
    window.setTimeout(() => dragPreview.remove(), 0)
  }

  if (!text.trim()) {
    return null
  }

  return (
    <div data-chat-preview="" className={cn('flex-1 max-w-[calc(100vw-30px)] md:max-w-[calc(100vw-440px)]', containerClassName)}>
      <div
        className="w-full select-text"
        onDragStart={handleDragStart}
        style={{ fontSize: 'var(--chat-body-size, 16px)' }}
      >
        <StreamdownRenderer
          markdown={displayedText}
          streaming={animating}
          translations={streamdownTranslations}
          artifacts={artifacts}
          interactive={interactive}
        />
      </div>
    </div>
  )
}
