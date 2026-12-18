'use client'

import { Editor } from '@tiptap/react'
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { blockStatistics } from '../block-statistics'
import { Type } from 'lucide-react'

import {
  countWritingCharacters,
  getEditorStatistics,
  markdownToPlainText,
  type EditorStatistics,
} from '@/lib/editor-statistics'

interface WordCountProps {
  editor: Editor
  sourceMarkdown?: string
  sourceRange?: { from: number; to: number } | null
  selectionOnly?: boolean
  compact?: boolean
}

const EMPTY_STATISTICS: EditorStatistics = {
  characters: 0,
  readingMinutes: 0,
}
const SOURCE_STATISTICS_DEBOUNCE_MS = 600
const SOURCE_STATISTICS_IDLE_TIMEOUT_MS = 1_500

export function WordCount({ editor, sourceMarkdown, sourceRange, selectionOnly = false, compact = false }: WordCountProps) {
  const t = useTranslations('settings.editor.stats')
  const [statistics, setStatistics] = useState<EditorStatistics>(() => (
    sourceMarkdown === undefined && !selectionOnly
      ? blockStatistics(editor.state.doc)
      : EMPTY_STATISTICS
  ))

  useEffect(() => {
    if (selectionOnly || sourceMarkdown === undefined) return

    let idleCallbackId: number | null = null
    const updateTimer = window.setTimeout(() => {
      const updateStatistics = () => {
        setStatistics(getEditorStatistics(markdownToPlainText(sourceMarkdown)))
      }

      if (typeof window.requestIdleCallback === 'function') {
        idleCallbackId = window.requestIdleCallback(updateStatistics, {
          timeout: SOURCE_STATISTICS_IDLE_TIMEOUT_MS,
        })
      } else {
        updateStatistics()
      }
    }, SOURCE_STATISTICS_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(updateTimer)
      if (idleCallbackId !== null) {
        window.cancelIdleCallback(idleCallbackId)
      }
    }
  }, [selectionOnly, sourceMarkdown])

  useEffect(() => {
    if (selectionOnly || sourceMarkdown !== undefined) return

    let updateTimer: ReturnType<typeof setTimeout> | null = null

    const updateCharacters = () => {
      if (updateTimer) {
        clearTimeout(updateTimer)
      }

      updateTimer = setTimeout(() => {
        updateTimer = null
        setStatistics(blockStatistics(editor.state.doc))
      }, 400)
    }

    setStatistics(blockStatistics(editor.state.doc))
    editor.on('create', updateCharacters)
    editor.on('update', updateCharacters)

    return () => {
      if (updateTimer) {
        clearTimeout(updateTimer)
      }
      editor.off('create', updateCharacters)
      editor.off('update', updateCharacters)
    }
  }, [editor, selectionOnly, sourceMarkdown])

  const [selected, setSelected] = useState<number | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      if (timer) clearTimeout(timer)
      const selection = editor.state.selection
      const range = sourceMarkdown === undefined ? selection : sourceRange
      if (!range || range.from === range.to) {
        setSelected(null)
        return
      }
      const { from, to } = range
      timer = setTimeout(() => {
        if (editor.isDestroyed) return
        const text = sourceMarkdown === undefined
          ? selection.$from.doc.textBetween(from, to, '\n')
          : sourceMarkdown.slice(from, to)
        setSelected(countWritingCharacters(text))
      }, 75)
    }
    update()
    if (sourceMarkdown === undefined) {
      editor.on('selectionUpdate', update)
      editor.on('update', update)
    }
    return () => {
      if (timer) clearTimeout(timer)
      editor.off('selectionUpdate', update)
      editor.off('update', update)
    }
  }, [editor, sourceMarkdown, sourceRange])

  if (selected !== null) {
    return <span className="flex items-center gap-1 whitespace-nowrap text-xs"><Type className="size-3" />{t('selected', { count: selected })}</span>
  }
  if (selectionOnly) return null
  if (compact) {
    return <span className="flex items-center gap-1 text-xs"><Type className="size-3" />{t('characters', { count: statistics.characters })}</span>
  }

  return (
    <span className="flex items-center gap-1.5 text-xs">
      <Type className="size-3" />
      <span>{t('characters', { count: statistics.characters })}</span>
      <span aria-hidden="true">·</span>
      <span>{t('readingTime', { count: statistics.readingMinutes })}</span>
    </span>
  )
}
