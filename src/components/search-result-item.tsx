'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Cloud, Copy, Ellipsis, FileInput, FileText, FolderTree, MessageSquarePlus, MessagesSquare, NotebookPen, Palette } from 'lucide-react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { CanvasThumbnail } from '@/app/core/main/canvas/canvas-thumbnail'
import { toast } from 'sonner'
import type { SearchResult } from '@/lib/search-utils'
import { cn } from '@/lib/utils'
import useCanvasStore from '@/stores/canvas'
import { Button } from './ui/button'
import { Spinner } from './ui/spinner'

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return text
  const lower = text.toLowerCase()
  const needle = query.toLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0
  let index = lower.indexOf(needle)
  while (index !== -1) {
    parts.push(text.slice(cursor, index), (
      <mark key={index} className="rounded-sm bg-primary/15 text-foreground">{text.slice(index, index + query.length)}</mark>
    ))
    cursor = index + needle.length
    index = lower.indexOf(needle, cursor)
  }
  return <>{parts}{text.slice(cursor)}</>
}

interface ResultProps {
  item: SearchResult
  id: string
  query: string
  titleClassName: string
  selected: boolean
  opening: boolean
  mobile: boolean
  onOpen: () => void
  onSelect: () => void
  insertPath?: string
  onInsert: () => void
  onAttach: () => void
}

export function SearchResultItem({ item, id, query, titleClassName, selected, opening, mobile, onOpen, onSelect, insertPath, onInsert, onAttach }: ResultProps) {
  const t = useTranslations()
  const project = useCanvasStore(state => item.canvasId ? state.projects.find(p => p.id === item.canvasId) : null)
  const [actions, setActions] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const pressed = useRef(false)
  const origin = useRef({ x: 0, y: 0 })
  const cancel = () => window.clearTimeout(timer.current)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  if (useInputsChanged([selected])) {
    if (!selected) setActions(false)
  }

  async function copy(text: string) {
    try {
      await writeText(text)
      toast.success(t('search.copied'))
      setActions(false)
    } catch {
      toast.error(t('search.copyFailed'))
    }
  }

  const Icon = item.type === 'article' ? FileText : item.type === 'record' ? NotebookPen
    : item.type === 'conversation' ? MessagesSquare : Palette
  const meta = item.path || [
    item.recordType ? t(`record.mark.type.${item.recordType}`) : t(`search.item.${item.type}`),
    ...(item.tags ?? []),
  ].join(' · ')
  const path = item.path
  const canAttach = item.type === 'article' ? /\.(md|markdown|txt)$/i.test(path ?? '')
    : item.type !== 'conversation' || Boolean(item.snippet)
  const hasActions = item.snippet || path || canAttach
  return (
    <div className={cn('group relative rounded-md hover:bg-muted/65', selected && 'bg-muted')}>
      <button
        type="button" role="option" aria-selected={selected} id={id} tabIndex={-1}
        className={cn('flex w-full min-w-0 select-none items-start gap-2 px-2 py-2 text-left', mobile && 'py-3')}
        onMouseDown={event => event.preventDefault()}
        onPointerDown={event => {
          pressed.current = false
          if (!mobile || !hasActions || event.pointerType !== 'touch') return
          cancel()
          origin.current = { x: event.clientX, y: event.clientY }
          timer.current = window.setTimeout(() => {
            pressed.current = true
            onSelect()
            setActions(true)
          }, 480)
        }}
        onContextMenu={event => { if (mobile) event.preventDefault() }}
        onPointerMove={event => {
          if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 8) cancel()
        }}
        onPointerUp={cancel} onPointerCancel={cancel}
        onClick={() => {
          if (pressed.current) { pressed.current = false; return }
          onOpen()
        }}
      >
        {opening ? <Spinner /> : project ? <CanvasThumbnail project={project} compact /> : (
          <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className={cn('flex items-center gap-1 pr-6 font-medium', titleClassName)}>
            <span className="truncate"><Highlight text={item.title || meta} query={query} /></span>
            {item.remote && <Cloud aria-label={t('search.remote')} className="size-3.5 shrink-0 text-muted-foreground" />}
          </span>
          <span title={meta} className={cn('block text-xs text-muted-foreground', !mobile && 'leading-[18px]', selected ? 'break-all' : 'truncate')}>
            <Highlight text={meta} query={query} />
          </span>
          {item.snippet && (
            <span className={cn('break-words text-muted-foreground', mobile ? 'text-xs' : 'text-[13px] leading-5',
              actions && selected ? 'block max-h-36 overflow-y-auto whitespace-pre-wrap' : selected ? 'line-clamp-4' : 'line-clamp-2')}>
              {item.wiki && <span className="mr-1 font-medium">{t('search.wikiSummary')}</span>}
              {item.latestMessage && <span className="mr-1 font-medium">{t('search.latestMessage')}</span>}
              <Highlight text={item.snippet} query={query} />
            </span>
          )}
        </span>
      </button>
      {hasActions && (
        <Button
          size="icon-xs" variant="ghost" aria-label={t('search.actions')} aria-expanded={actions}
          className={cn('absolute right-1 top-1.5', mobile ? 'size-8' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100', selected && 'opacity-100')}
          onMouseDown={event => event.preventDefault()}
          onClick={() => { onSelect(); setActions(!actions) }}
        ><Ellipsis /></Button>
      )}
      {actions && selected && (
        <div key={item.snippet} className="flex flex-wrap gap-1 px-2 pb-2" onMouseDown={event => event.preventDefault()}>
          {item.snippet && (
            <span className="w-full break-all text-xs text-muted-foreground">
              {insertPath ? t('search.insertInto', { path: insertPath }) : t('search.noEditor')}
            </span>
          )}
          {item.snippet && <Button variant="outline" size="xs" onClick={() => void copy(item.snippet)}><Copy />{t('search.copySnippet')}</Button>}
          {item.snippet && (
            <Button variant="outline" size="xs" disabled={!insertPath || opening}
              title={insertPath ? t('search.insertInto', { path: insertPath }) : t('search.noEditor')}
              onClick={() => { setActions(false); onInsert() }}><FileInput />{t('search.insert')}</Button>
          )}
          {canAttach && (
            <Button variant="outline" size="xs" disabled={opening}
              onClick={() => { setActions(false); onAttach() }}><MessageSquarePlus />
              {t(item.type === 'conversation' ? 'search.attachExcerpt' : 'search.attach')}
            </Button>
          )}
          {path && <Button variant="outline" size="xs" onClick={() => void copy(path)}><FolderTree />{t('search.copyPath')}</Button>}
        </div>
      )}
    </div>
  )
}
