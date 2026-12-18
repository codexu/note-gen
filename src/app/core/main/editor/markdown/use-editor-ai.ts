'use client'

import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { useEffect, type RefObject } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import emitter from '@/lib/emitter'
import {
  fetchCompletionStream, fetchEditorAiGenerationStream,
  sanitizeCompletionOutput, sanitizeEditorAiGenerationOutput,
} from '@/lib/ai/completion'

interface WritingOptions {
  enabled: boolean
  editor: Editor | null
  mobile: boolean
  requests: RefObject<Set<AbortController>>
  suggestion: RefObject<AbortController | null>
  capture: (controller: AbortController) => () => boolean
  getMarkdown: (editor: Editor) => string
}

// Reuse the selection suggestion UI for streaming. Partial chunks and loading
// indicators never become saved text, collaboration updates or undo entries.
export function useEditorAi({ enabled, editor, mobile, requests, suggestion, capture, getMarkdown }: WritingOptions) {
  const t = useTranslations('editor.writingAi')
  useEffect(() => {
    if (!enabled || !editor || editor.isDestroyed) return
    const dom = editor.view.dom
    let pending: AbortController | null = null
    const cancel = () => pending?.abort()
    const generate = async (event: Event) => {
      if (pending || editor.isDestroyed || editor.view.composing || !editor.isEditable) return
      const detail = (event as CustomEvent<{ action?: string; instruction?: string; suppressKeyboard?: boolean }>).detail
      const action = event.type === 'tiptap-ai-continue' ? 'continue' : detail?.action
      if (action !== 'continue' && action !== 'section' && action !== 'summary' && action !== 'custom') return
      const instruction = detail?.instruction?.trim()
      const { doc, selection: { from } } = editor.state
      const context = doc.textBetween(Math.max(0, from - 1000), from, '\n').slice(-500)
      if (action === 'custom' ? !instruction : action === 'continue' ? !context.trim() : !doc.textContent.trim()) {
        toast({ title: t(action === 'custom' ? 'instruction' : 'empty'), variant: 'destructive' })
        return
      }

      const controller = new AbortController()
      suggestion.current?.abort()
      suggestion.current = controller
      pending = controller
      const current = capture(controller)
      const valid = () => !controller.signal.aborted && current() && !editor.view.composing
        && editor.isEditable && editor.state.doc === doc
      let output = ''
      let completed = false
      try {
        const position = editor.view.coordsAtPos(from)
        emitter.emit('start-ai-streaming', {
          originalText: '', originalPreserved: true, type: action, position, controller,
        })
        const onChunk = (chunk: string) => {
          if (!valid()) { controller.abort(); return }
          output += chunk
          emitter.emit('update-ai-streaming-content', { suggestedText: output, position })
        }
        if (action === 'continue') {
          await fetchCompletionStream(context, onChunk, controller.signal)
        } else {
          await fetchEditorAiGenerationStream({
            action, instruction, fullText: getMarkdown(editor),
            textBeforeCursor: doc.textBetween(0, from, '\n'),
            textAfterCursor: doc.textBetween(from, doc.content.size, '\n'),
          }, onChunk, controller.signal)
        }
        if (!valid()) return
        const text = action === 'continue' ? sanitizeCompletionOutput(output) : sanitizeEditorAiGenerationOutput(output)
        if (!text.trim()) throw new Error(t('noResult'))

        const chain = editor.chain().command(({ tr }) => { closeHistory(tr); return true })
        if (!(mobile && detail?.suppressKeyboard)) chain.focus()
        const inserted = action === 'continue'
          ? chain.insertContentAt(from, { type: 'text', text }).run()
          : chain.insertContentAt(from, text, { contentType: 'markdown' }).run()
        if (!inserted) return
        editor.view.dispatch(closeHistory(editor.state.tr))
        const to = from + editor.state.doc.content.size - doc.content.size
        if (to <= from) return
        completed = true
        emitter.emit('ai-streaming-complete', {
          before: doc, type: action, originalText: '', suggestedText: text,
          position: editor.view.coordsAtPos(to), generatedRange: { from, to },
        })
      } catch (error) {
        if (!controller.signal.aborted && current()) {
          toast({ title: t('failed'), description: error instanceof Error ? error.message : undefined, variant: 'destructive' })
        }
      } finally {
        requests.current.delete(controller)
        if (pending === controller) pending = null
        if (suggestion.current === controller) {
          suggestion.current = null
          if (!completed && current()) emitter.emit('ai-streaming-complete')
        }
      }
    }
    dom.addEventListener('compositionstart', cancel)
    document.addEventListener('tiptap-ai-continue', generate)
    document.addEventListener('tiptap-ai-generate', generate)
    return () => {
      cancel()
      dom.removeEventListener('compositionstart', cancel)
      document.removeEventListener('tiptap-ai-continue', generate)
      document.removeEventListener('tiptap-ai-generate', generate)
    }
  }, [enabled, editor, mobile, requests, suggestion, capture, getMarkdown, t])
}
