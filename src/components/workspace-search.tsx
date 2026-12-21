'use client'

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { ArrowDownWideNarrow, Search, SearchX, X } from 'lucide-react'
import { toast } from 'sonner'
import { LeaveTemporaryConversationDialog } from '@/app/core/main/chat/conversation-actions'
import useChatStore from '@/stores/chat'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import { attachSearchResult, insertSearchSnippet } from '@/lib/search-actions'
import { useWorkspaceSearch } from '@/hooks/use-workspace-search'
import { openSearchResult } from '@/lib/open-search-result'
import type { SearchFilter, SearchOrder, SearchResult } from '@/lib/search-utils'
import { cn } from '@/lib/utils'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { useSidebarStore } from '@/stores/sidebar'
import { SearchResultItem } from './search-result-item'
import { Button } from './ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './ui/input-group'
import { Spinner } from './ui/spinner'

interface Props {
  children?: React.ReactNode
  mobile?: boolean
  onClose?: () => void
}

const filters = ['all', 'article', 'record', 'canvas', 'conversation'] as const
const pageSize = 50
const titleSizes: Record<string, string> = {
  xs: 'text-xs', sm: 'text-sm', md: 'text-base', lg: 'text-lg', xl: 'text-xl',
}

export function WorkspaceSearch(props: Props) {
  const workspace = useSettingStore(state => state.workspacePath)
  return <SearchSession key={workspace} {...props} />
}

function SearchSession({ children, mobile = false, onClose }: Props) {
  const t = useTranslations()
  const router = useRouter()
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const sidebarContent = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const activation = useRef<AbortController | null>(null)
  const previewTimer = useRef<number | undefined>(undefined)
  const composing = useRef(false)
  const [paused, setPaused] = useState(false)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [filter, setFilter] = useState<SearchFilter>('all')
  const [order, setOrder] = useState<SearchOrder>('relevance')
  const [leaveTarget, setLeaveTarget] = useState<{ item: SearchResult; keep: boolean }>()
  const workspace = useSettingStore(state => state.workspacePath)
  const fileTextSize = useSettingStore(state => state.fileManagerTextSize)
  const titleClassName = mobile ? 'text-sm' : titleSizes[fileTextSize] ?? 'text-sm'
  const path = useArticleStore(state => state.activeFilePath)
  const unavailable = useArticleStore(state => state.loading || state.aiGeneratingFilePath === state.activeFilePath)
  const readOnly = useEditorReadingStore(state => state.readOnlyFiles[readingKey(workspace, path)])
  const insertPath = !readOnly && !unavailable && /\.md$/i.test(path) ? path : undefined
  const [tagId, setTagId] = useState<number>()
  const [revision, setRevision] = useState(0)
  const [opening, setOpening] = useState<string>()
  const [limit, setLimit] = useState(pageSize)
  const [selected, setSelected] = useState<string | null>()
  const [missing, setMissing] = useState<string[]>([])
  const focusRequest = useSidebarStore(state => state.sidebarSearchFocusRequest)
  const reveal = useArticleStore(state => state.pendingFileRevealPath)
  const request = useMemo(() => ({ query: paused ? '' : query, filter, tagId }), [query, filter, tagId, paused])
  const showRecent = !paused && !draft && (focused || Boolean(onClose))
  const { results, tags, loading, failed, cloudFailed, related } = useWorkspaceSearch(request, {
    showRecent, mobile, revision, keepSources: Boolean(query), order, limit, selected,
  })
  const items = useMemo(() => results.filter(item => !missing.includes(item.key)), [results, missing])
  const expanded = Boolean(draft.trim()) || (showRecent && items.length > 0)
  const index = items.findIndex(item => item.key === selected)
  const visible = items.slice(0, Math.max(limit, index + 1))
  const active = items[index]
  const coverage = related.coverage
  const move = useRef(false)
  const anchor = useRef<{ key: string; offset: number } | null>(null)

  function cancelOpen() {
    window.clearTimeout(previewTimer.current)
    activation.current?.abort()
    activation.current = null
    setOpening(undefined)
  }

  function resetSelection() {
    cancelOpen()
    move.current = false
    setLimit(pageSize)
    setSelected(undefined)
    anchor.current = null
    if (list.current) list.current.scrollTop = 0
  }

  function clear() {
    resetSelection()
    composing.current = false
    setPaused(false)
    setFocused(false)
    setDraft('')
    setQuery('')
    setFilter('all')
    setTagId(undefined)
  }

  useEffect(() => () => {
    window.clearTimeout(previewTimer.current)
    activation.current?.abort()
  }, [])
  useEffect(() => {
    if (onClose || !focusRequest) return
    const frame = requestAnimationFrame(() => {
      if (useSidebarStore.getState().sidebarSearchFocusRequest !== focusRequest) return
      useSidebarStore.setState({ sidebarSearchFocusRequest: 0 })
      if (!input.current?.getClientRects().length || input.current.closest('[inert]')) return
      input.current.focus()
      input.current.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequest, onClose])

  useEffect(() => {
    if (reveal && !onClose) {
      const pending = activation.current
      const frame = requestAnimationFrame(() => {
        if (activation.current !== pending || composing.current) return
        clear()
        input.current?.blur()
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [reveal, onClose])

  // undefined permits a first selection. null means a previously selected
  // source disappeared, so Enter must stay inert until explicit navigation.
  if (selected === undefined && request.query && items.length) setSelected(items[0].key)
  else if (selected && !active) setSelected(null)

  useLayoutEffect(() => {
    const container = list.current
    const row = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!container || !row || !active) {
      anchor.current = null
      return
    }
    const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
    if (move.current) row.scrollIntoView({ block: 'nearest' })
    else if (anchor.current?.key === active.key) container.scrollTop += offset - anchor.current.offset
    move.current = false
    anchor.current = { key: active.key, offset }
  }, [items, active, index])

  async function attach(item: SearchResult) {
    cancelOpen()
    const controller = new AbortController()
    activation.current = controller
    setOpening(item.key)
    try {
      const accepted = await attachSearchResult(item, mobile, controller.signal)
      if (controller.signal.aborted) return
      if (!accepted) {
        toast.error(t('search.attachFailed'))
        return
      }
      onClose?.()
      toast.success(t('search.attached'))
    } catch {
      if (!controller.signal.aborted) toast.error(t('search.attachFailed'))
    } finally {
      if (!controller.signal.aborted) setOpening(undefined)
    }
  }

  async function insert(item: SearchResult) {
    if (!insertPath || !item.snippet || opening) return
    cancelOpen()
    const controller = new AbortController()
    if (!mobile) activation.current = controller
    setOpening(item.key)
    if (mobile) {
      onClose?.()
      router.push('/mobile/writing')
    }
    try {
      const inserted = await insertSearchSnippet(insertPath, item.snippet, mobile, controller.signal)
      if (controller.signal.aborted) return
      if (inserted) toast.success(t('search.inserted', { path: insertPath }))
      else toast.error(t('search.insertFailed'))
    } catch {
      if (!controller.signal.aborted) toast.error(t('search.insertFailed'))
    } finally {
      if (!controller.signal.aborted) setOpening(undefined)
    }
  }

  async function open(item: SearchResult, confirmed = false, keep = false) {
    if (composing.current || opening === item.key) return
    if (item.type === 'conversation' && !confirmed) {
      const chat = useChatStore.getState()
      if (chat.isTemporaryConversation && chat.chats.length) {
        cancelOpen()
        setLeaveTarget({ item, keep })
        return
      }
    }
    cancelOpen()
    const controller = new AbortController()
    activation.current = controller
    setSelected(item.key)
    setOpening(item.key)
    try {
      const target = await openSearchResult(item, mobile, controller.signal, type => t(`record.mark.type.${type}`), keep ? 'regular' : 'preview')
      if (controller.signal.aborted || !target) return
      if (target === 'missing') {
        setMissing(previous => [...previous, item.key])
        setRevision(value => value + 1)
        toast.error(t('search.missing'))
      } else if (target === 'download' || target === 'blocked') {
        toast.error(t(target === 'download' ? 'search.downloadFailed' : 'search.openFailed'))
      } else {
        if (keep && !mobile && !onClose) {
          // Preview keeps the input focused. Only an explicit open transfers focus.
          const tab = useArticleStore.getState().activeTabId
          requestAnimationFrame(() => {
            if (controller.signal.aborted) return
            const canFocus = document.activeElement === input.current || document.activeElement === document.body
            if (item.type === 'conversation') {
              if (!canFocus || useChatStore.getState().currentConversationId !== item.conversationId) return
              const composer = document.querySelector<HTMLElement>('#right #onboarding-chat-composer:not(:disabled)')
              const chat = composer ?? document.getElementById('right')
              chat?.focus({ preventScroll: true })
            } else if (useArticleStore.getState().activeTabId === tab) {
              // Revealing a file clears the search session on the following frame.
              if (item.type === 'article' && item.path) useArticleStore.getState().setPendingFileRevealPath(item.path)
              if (!canFocus) return
              const pane = document.querySelector<HTMLElement>('#center .editor-group-active [data-active-document]')
              const editor = pane?.querySelector<HTMLElement>('[data-canvas-editor], .cm-content, .ProseMirror')
              const target = editor?.getClientRects().length ? editor : pane
              target?.focus({ preventScroll: true })
            }
          })
        }
        if (mobile && target !== '/mobile/chat') router.push(target)
        onClose?.()
      }
    } catch {
      if (!controller.signal.aborted) toast.error(t('search.openFailed'))
    } finally {
      if (!controller.signal.aborted) setOpening(undefined)
    }
  }

  function change(value: string) {
    setDraft(value)
    if (composing.current) return
    const next = value.trim()
    if (next !== query) {
      resetSelection()
      setMissing([])
      setQuery(next)
    }
    if (!next) {
      setFilter('all')
      setTagId(undefined)
    }
  }

  function handleKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      if (draft) {
        clear()
        if (!mobile && !onClose) setFocused(true)
      } else {
        cancelOpen()
        input.current?.blur()
        if (onClose) onClose()
        else {
          const target = previousFocus.current
          previousFocus.current = null
          requestAnimationFrame(() => {
            if (document.activeElement !== document.body) return
            if (target?.isConnected && target.getClientRects().length && !target.closest('[inert]')) {
              target.focus({ preventScroll: true })
            }
            if (document.activeElement === document.body) {
              const content = sidebarContent.current
              const panel = content?.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')
              const fallback = panel?.querySelector<HTMLElement>('#article-sidebar') ?? panel ?? content
              fallback?.focus({ preventScroll: true })
            }
          })
        }
      }
    } else if (event.key === 'Enter') {
      if (!event.repeat && active) void open(active, false, true)
    } else if (items.length) {
      const down = event.key === 'ArrowDown'
      const next = index === -1 ? (down ? 0 : items.length - 1)
        : Math.max(0, Math.min(index + (down ? 1 : -1), items.length - 1))
      move.current = next !== index
      const candidate = items[next]
      setSelected(candidate.key)
      if (!mobile && !onClose) {
        cancelOpen()
        if (candidate.type === 'article' && candidate.path && !candidate.remote) {
          const controller = new AbortController()
          activation.current = controller
          previewTimer.current = window.setTimeout(() => {
            if (document.activeElement !== input.current || composing.current) return
            // Locating text focuses the editor. Keep focus in the search box until Enter.
            void openSearchResult({ ...candidate, locate: undefined }, false, controller.signal, type => t(`record.mark.type.${type}`), 'preview', false)
              .catch(() => { if (!controller.signal.aborted) toast.error(t('search.openFailed')) })
          }, 140)
        }
      }
      if (next >= limit) setLimit(Math.ceil((next + 1) / pageSize) * pageSize)
    }
  }

  const busy = loading || related.loading
  const incomplete = failed || cloudFailed || related.offline || related.active?.limited
    || Boolean(coverage && coverage.ready < coverage.total)
  const hasFilter = filter !== 'all'
  const section = (item: SearchResult) => !query ? 'recent'
    : item.related ? 'relatedContent' : item.initials ? 'initials' : 'exactMatches'
  const counts = { recent: 0, exactMatches: 0, initials: 0, relatedContent: 0 }
  for (const item of items) counts[section(item)]++

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
    >
      {leaveTarget && <LeaveTemporaryConversationDialog
        onClose={() => setLeaveTarget(undefined)}
        onConfirm={() => { setLeaveTarget(undefined); void open(leaveTarget.item, true, leaveTarget.keep) }}
      />}
      <div className="shrink-0 space-y-2 p-2">
        <InputGroup focusRing="subtle" className={cn('bg-background shadow-none', mobile && 'h-10')}>
          <InputGroupAddon>{busy ? <Spinner /> : <Search />}</InputGroupAddon>
          <InputGroupInput
            data-workspace-search
            ref={input} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-activedescendant={active ? `${listId}-${index}` : undefined}
            aria-label={t('search.placeholder')} placeholder={t('search.placeholder')}
            autoComplete="off" spellCheck={false} value={draft}
            className={mobile ? 'text-base' : 'text-sm'}
            onClick={() => setFocused(true)}
            onFocus={event => {
              if (!focused) previousFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
              setFocused(true)
            }}
            onCompositionStart={() => {
              composing.current = true
              resetSelection()
              setPaused(true)
            }}
            onCompositionEnd={event => {
              composing.current = false
              setPaused(false)
              change(event.currentTarget.value)
            }}
            onChange={event => change(event.target.value)}
            onKeyDown={handleKey}
          />
          {draft && <InputGroupAddon align="inline-end">
            <InputGroupButton aria-label={t('search.clear')} size="icon-xs"
              onMouseDown={event => event.preventDefault()}
              onClick={() => { input.current?.focus(); clear() }}
            ><X /></InputGroupButton>
          </InputGroupAddon>}
        </InputGroup>
        {query && (
          <div className="flex flex-wrap items-center gap-1">
            {filters.map(type => (
              <Button key={type} size={mobile ? 'sm' : 'xs'} variant={type === filter ? 'secondary' : 'ghost'}
                aria-pressed={type === filter}
                className={cn('px-1.5', type !== filter && 'text-muted-foreground')}
                onClick={() => {
                  if (type !== filter) {
                    resetSelection()
                    setFilter(type)
                    setTagId(undefined)
                  }
                  input.current?.focus()
                }}
              >{t(type === 'all' ? 'common.all' : `search.item.${type}`)}</Button>
            ))}
            <label className="relative ml-auto flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1 text-xs hover:bg-muted focus-within:ring-1 focus-within:ring-ring"
              title={t(`search.sort.${order}`)}>
              <ArrowDownWideNarrow className={cn('size-4', order === 'relevance' && 'text-muted-foreground')} />
              {order !== 'relevance' && t(`search.sort.${order}`)}
              <select aria-label={t('search.sort.label')} value={order}
                className="absolute inset-0 w-full cursor-pointer opacity-0"
                onChange={event => {
                  setOrder(event.target.value as SearchOrder)
                  input.current?.focus()
                }}>
                {(['relevance', 'updated', 'title'] as const).map(value =>
                  <option key={value} value={value}>{t(`search.sort.${value}`)}</option>
                )}
              </select>
            </label>
            {filter === 'record' && tags.length > 0 && (
              <select className="h-7 w-full truncate rounded-md border bg-background px-1.5 text-xs"
                aria-label={t('search.allTags')} value={tagId ?? ''}
                onChange={event => {
                  resetSelection()
                  setTagId(Number(event.target.value) || undefined)
                  input.current?.focus()
                }}
              >
                <option value="">{t('search.allTags')}</option>
                {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
              </select>
            )}
          </div>
        )}
        {request.query && incomplete && (
          <div role="status" className="space-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
            {coverage && coverage.ready < coverage.total && (
              <p>{t(coverage.paused ? 'search.indexPaused' : coverage.failed ? 'search.indexPartial' : 'search.indexingProgress', { ready: coverage.ready, total: coverage.total })}</p>
            )}
            {failed && <p>{t('search.partialLocal')}</p>}
            {related.offline ? <p>{t('search.offline')}</p> : (
              <>
                {cloudFailed && <p>{t('search.partialCloud')}</p>}
                {related.active?.limited && <p>{t('search.limited')}</p>}
              </>
            )}
            {(failed || (!related.offline && (cloudFailed || related.active?.limited))) && !busy && (
              <Button variant="outline" size="xs" onClick={() => setRevision(value => value + 1)}>{t('search.retry')}</Button>
            )}
          </div>
        )}
      </div>
      {children && <div ref={sidebarContent} tabIndex={-1} className={cn('min-h-0 flex-1 flex-col', expanded ? 'hidden' : 'flex')}>{children}</div>}
      {!expanded && onClose && !draft && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-10 text-sm text-muted-foreground">
          <Search className="size-5" />{t('search.placeholder')}
        </div>
      )}
      {expanded && (
        <div ref={list} id={listId} role="listbox" aria-label={t('search.placeholder')} aria-busy={busy}
          className="app-panel-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3 [overflow-anchor:none]">
          {visible.map((item, i) => (
            <div key={item.key}>
              {(!i || section(item) !== section(visible[i - 1])) && (
                <div className="flex justify-between px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  <span>{t(`search.${section(item)}`)}</span>
                  <span className="tabular-nums">{counts[section(item)]}</span>
                </div>
              )}
              <SearchResultItem item={item} query={query} id={`${listId}-${i}`} mobile={mobile}
                titleClassName={titleClassName} selected={active?.key === item.key} opening={opening === item.key}
                insertPath={insertPath} onInsert={() => void insert(item)} onAttach={() => void attach(item)}
                onOpen={() => void open(item)} onSelect={() => setSelected(item.key)} />
            </div>
          ))}
          {visible.length < items.length && (
            <Button size="sm" variant="ghost" className="w-full" onClick={() => setLimit(visible.length + pageSize)}>
              {t('search.more', { count: items.length - visible.length })}
            </Button>
          )}
          {request.query && !busy && !items.length && (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-muted-foreground">
              <SearchX className="size-5" />
              {t(incomplete ? 'search.partialEmpty' : 'search.noResults')}
              {hasFilter ? (
                <Button size="xs" variant="outline" onClick={() => {
                  resetSelection()
                  setFilter('all')
                  setTagId(undefined)
                  input.current?.focus()
                }}>{t('search.resetFilters')}</Button>
              ) : <span>{t('search.tryDifferentKeywords')}</span>}
            </div>
          )}
          {request.query && <div role="status" className="space-y-1 px-2 pt-2 text-xs text-muted-foreground">
            {busy && <div className="flex items-center gap-2"><Spinner className="size-3" />
              {t(loading ? 'search.loadingLocal' : 'search.searchingRelated')}</div>}
          </div>}
        </div>
      )}
    </div>
  )
}
