'use client'

import { useCallback, useRef, type RefObject } from 'react'
import type { Editor as TipTapReactEditor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { MarkdownCollaborationController } from '@/lib/self-hosted-sync/markdown-collaboration'
import { serializeEditorMarkdown } from './markdown-snapshot'

interface PersistenceOptions {
  sourceMarkdownRef: RefObject<string>
  setSourceMarkdown: (source: string) => void
  isLargeDocumentRef: RefObject<boolean>
  classifyCanonicalMarkdownRef: RefObject<(source: string) => boolean>
  isSourceViewRef: RefObject<boolean>
  needsVisualMarkdownStateRef: RefObject<boolean>
  onChangeRef: RefObject<((source: string) => void) | undefined>
  selfHostedCollaborationRef: RefObject<MarkdownCollaborationController | null>
  externalUpdateCounterRef: RefObject<number>
}

export function useEditorPersistence({
  sourceMarkdownRef, setSourceMarkdown, isLargeDocumentRef, classifyCanonicalMarkdownRef,
  isSourceViewRef, needsVisualMarkdownStateRef, onChangeRef, selfHostedCollaborationRef, externalUpdateCounterRef,
}: PersistenceOptions) {
  const markdownChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const collaborationChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingCollaborationEditorRef = useRef<TipTapReactEditor | null>(null)
  const hasPendingMarkdownChangeRef = useRef(false)
  const visualMarkdownSnapshotRef = useRef<{
    doc: ProseMirrorNode
    markdown: string
  } | null>(null)

  const getVisualMarkdownSnapshot = useCallback((targetEditor: TipTapReactEditor) => {
    // ProseMirror documents are immutable; selection and metadata transactions
    // can share the canonical snapshot without walking the entire document.
    const doc = targetEditor.state.doc
    const cached = visualMarkdownSnapshotRef.current
    if (cached?.doc === doc) return cached.markdown

    const markdown = serializeEditorMarkdown(targetEditor)
    visualMarkdownSnapshotRef.current = { doc, markdown }
    return markdown
  }, [])

  const flushMarkdownChange = useCallback((targetEditor: TipTapReactEditor) => {
    if (markdownChangeTimerRef.current) {
      clearTimeout(markdownChangeTimerRef.current)
      markdownChangeTimerRef.current = null
    }

    if (
      !hasPendingMarkdownChangeRef.current
      || targetEditor.isDestroyed
    ) {
      return
    }

    const markdown = getVisualMarkdownSnapshot(targetEditor)
    hasPendingMarkdownChangeRef.current = false
    sourceMarkdownRef.current = markdown
    const wasLargeDocument = isLargeDocumentRef.current
    const nextIsLargeDocument = classifyCanonicalMarkdownRef.current(markdown)
    // Visual mode reads the latest text from the canonical ref. Keep the full
    // string out of React updates unless a visible consumer actually needs it.
    if (isSourceViewRef.current || needsVisualMarkdownStateRef.current || wasLargeDocument !== nextIsLargeDocument) {
      setSourceMarkdown(markdown)
    }
    onChangeRef.current?.(markdown)
    selfHostedCollaborationRef.current?.applyLocal(markdown)
  }, [getVisualMarkdownSnapshot, sourceMarkdownRef, isLargeDocumentRef, classifyCanonicalMarkdownRef,
    isSourceViewRef, needsVisualMarkdownStateRef, setSourceMarkdown, onChangeRef, selfHostedCollaborationRef])

  const scheduleMarkdownChange = useCallback((targetEditor: TipTapReactEditor) => {
    hasPendingMarkdownChangeRef.current = true
    if (markdownChangeTimerRef.current) {
      clearTimeout(markdownChangeTimerRef.current)
    }

    const save = () => {
      if (!targetEditor.isDestroyed && targetEditor.view.composing) {
        markdownChangeTimerRef.current = setTimeout(save, 150)
        return
      }
      markdownChangeTimerRef.current = null
      flushMarkdownChange(targetEditor)
    }
    markdownChangeTimerRef.current = setTimeout(save, 500)
  }, [flushMarkdownChange])

  const flushCollaborationChange = useCallback(() => {
    if (collaborationChangeTimerRef.current) {
      clearTimeout(collaborationChangeTimerRef.current)
      collaborationChangeTimerRef.current = null
    }
    const targetEditor = pendingCollaborationEditorRef.current
    pendingCollaborationEditorRef.current = null
    if (!targetEditor || targetEditor.isDestroyed || externalUpdateCounterRef.current > 0) return
    if (targetEditor.view.composing) return
    selfHostedCollaborationRef.current?.applyLocal(getVisualMarkdownSnapshot(targetEditor))
  }, [getVisualMarkdownSnapshot, externalUpdateCounterRef, selfHostedCollaborationRef])

  const scheduleCollaborationChange = useCallback((targetEditor: TipTapReactEditor) => {
    if (!selfHostedCollaborationRef.current || targetEditor.view.composing) return
    pendingCollaborationEditorRef.current = targetEditor
    if (collaborationChangeTimerRef.current) return
    collaborationChangeTimerRef.current = setTimeout(() => {
      collaborationChangeTimerRef.current = null
      flushCollaborationChange()
    }, isLargeDocumentRef.current ? 450 : 120)
  }, [flushCollaborationChange, selfHostedCollaborationRef, isLargeDocumentRef])

  return {
    hasPendingMarkdownChangeRef, visualMarkdownSnapshotRef, getVisualMarkdownSnapshot,
    flushMarkdownChange, scheduleMarkdownChange, flushCollaborationChange, scheduleCollaborationChange,
  }
}
