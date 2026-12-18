'use client'

import { useEffect, useMemo, useRef } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import Image from '@tiptap/extension-image'
import { useTranslations } from 'next-intl'
import { editorExtensions } from './editor-extensions'
import { parseEditorMarkdown } from './schema-markdown'
import { rememberMarkdown, serializeEditorMarkdown } from './markdown-snapshot'
import { SourceMarkdownEditor } from './source-markdown-editor'
import './style.css'

// Image paths are resolved only when a destination is committed. Never request
// URLs produced by the model while rendering an unconfirmed draft.
const DraftImage = Image.extend({
  renderHTML({ node }) {
    return ['span', { class: 'rounded bg-muted px-2 py-1 text-sm text-muted-foreground' },
      String(node.attrs.alt || node.attrs.src || '')]
  },
})

interface DraftEditorProps {
  markdown: string
  generating: boolean
  editable: boolean
  source: boolean
  mobile: boolean
  onParseFailure: () => void
  onChange: (markdown: string) => void
}

// The draft owns its document and history. It has no active file binding,
// autosave callback or global editor listeners that could mutate another tab.
export function OrganizeDraftEditor(props: DraftEditorProps) {
  const { markdown, generating, editable, source, mobile, onChange } = props
  const t = useTranslations('record.chat.note')
  if (source) {
    return <SourceMarkdownEditor value={markdown} onChange={onChange} editable={editable}
      mobileActive={mobile} showLineNumbers={false} lineWrapping fontSize={15} lineHeight={1.7}
      ariaLabel={t('draft')} placeholder={generating ? t('generating') : t('emptyDraft')} />
  }
  return <VisualDraft {...props} />
}

function VisualDraft({ markdown, generating, editable, onChange, onParseFailure }: DraftEditorProps) {
  const t = useTranslations('record.chat.note')
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const applied = useRef<string | undefined>(undefined)
  const extensions = useMemo(() => [...editorExtensions('', () => true), DraftImage], [])
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions,
    editable,
    editorProps: {
      attributes: { 'aria-label': t('draft') },
      handleClick: (_, __, event) => {
        if (!(event.target instanceof Element && event.target.closest('a'))) return false
        event.preventDefault()
        return true
      },
    },
    onUpdate({ editor }) {
      if (!editable || !editor.isEditable) return
      const next = serializeEditorMarkdown(editor)
      applied.current = next
      onChange(next)
    },
  })

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (applied.current !== markdown) {
      try {
        const { json, blocks } = parseEditorMarkdown(editor, markdown)
        const loaded = editor.chain().setMeta('addToHistory', false)
          .setContent(json, { contentType: 'json', emitUpdate: false }).run()
        if (!loaded) return onParseFailure()
        rememberMarkdown(editor, markdown, blocks)
        applied.current = markdown
      } catch {
        onParseFailure()
        return
      }
    }
    if (editor.isEditable !== editable) editor.setEditable(editable, false)
    const container = scroller.current
    if (!generating || !container) return
    if (!markdown) follow.current = true
    if (!follow.current) return
    const frame = requestAnimationFrame(() => {
      if (follow.current) container.scrollTop = container.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, markdown, editable, generating, onParseFailure])

  return (
    <div ref={scroller} className="tiptap-editor min-h-0 overflow-y-auto overscroll-contain"
      onScroll={event => {
        const el = event.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
      }}>
      <EditorContent editor={editor} className="mx-auto h-full max-w-3xl select-text sm:px-4" />
    </div>
  )
}
