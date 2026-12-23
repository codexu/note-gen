'use client'

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { captureBackPreview } from '@/app/mobile/components/back-preview'
import { MobileSearchHistory } from '@/app/mobile/components/mobile-search-history'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { rememberMobileResult, updateSearchHistory, useMobileSearch } from '@/stores/mobile-search'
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
  const session = useMobileSearch(state => mobile ? state.session : null)
  const initial = session?.position
  const resume = useRef(initial?.key ? initial : undefined)
  const keyboardSelection = useRef(false)
  const touchY = useRef<number | null>(null)
  const [draft, setDraft] = useState(initial?.query ?? '')
  const [query, setQuery] = useState(initial?.query ?? '')
  const [focused, setFocused] = useState(false)
  const [filter, setFilter] = useState<SearchFilter>(initial?.filter ?? 'all')
  const [order, setOrder] = useState<SearchOrder>(initial?.order ?? 'relevance')
  const [leaveTarget, setLeaveTarget] = useState<{ item: SearchResult; keep: boolean }>()
  const workspace = useSettingStore(state => state.workspacePath)
  const hasHistory = useMobileSearch(state => mobile && !!state.history.get(workspace)?.length)
  const fileTextSize = useSettingStore(state => state.fileManagerTextSize)
  const titleClassName = mobile ? 'text-base' : titleSizes[fileTextSize] ?? 'text-sm'
  const path = useArticleStore(state => state.activeFilePath)
  const unavailable = useArticleStore(state => state.loading || state.aiGeneratingFilePath === state.activeFilePath)
  const readOnly = useEditorReadingStore(state => state.readOnlyFiles[readingKey(workspace, path)])
  const editorAccessible = !mobile || session?.origin === '/mobile/chat' || session?.origin === '/mobile/writing'
  const insertPath = editorAccessible && !readOnly && !unavailable && /\.md$/i.test(path) ? path : undefined
  const [tagId, setTagId] = useState<number | undefined>(initial?.tagId)
  const [revision, setRevision] = useState(0)
  const [opening, setOpening] = useState<string>()
  const [limit, setLimit] = useState(initial?.limit ?? pageSize)
  // Undefined permits automatic desktop selection. Null keeps a cleared selection empty.
  const [selected, setSelected] = useState<string | null | undefined>(initial?.key || undefined)
  const [missing, setMissing] = useState<string[]>([])
  const focusRequest = useSidebarStore(state => state.sidebarSearchFocusRequest)
  const reveal = useArticleStore(state => state.pendingFileRevealPath)
  const request = useMemo(() => ({ query: paused ? '' : query, filter, tagId }), [query, filter, tagId, paused])
  const showRecent = !paused && !draft.trim() && (focused || Boolean(onClose))
  const { results, tags, loading, failed, cloudFailed, related, matchedInitials } = useWorkspaceSearch(request, {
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
    resume.current = undefined
    keyboardSelection.current = false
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
  if (!mobile && selected === undefined && request.query && items.length) setSelected(items[0].key)
  else if (selected && !active && (!mobile || (query && !loading && !related.loading))) setSelected(null)

  useLayoutEffect(() => {
    const container = list.current
    const row = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    const position = resume.current
    if (container && position) {
      if (row && active?.key === position.key) {
        container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top - position.offset
        resume.current = undefined
      } else if (query && !loading && !related.loading) {
        container.scrollTop = position.top
        resume.current = undefined
      }
    }
    if (!container || !row || !active) {
      anchor.current = null
      return
    }
    const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
    if (move.current) row.scrollIntoView({ block: 'nearest' })
    else if (anchor.current?.key === active.key) container.scrollTop += offset - anchor.current.offset
    move.current = false
    anchor.current = { key: active.key, offset }
  }, [items, active, index, query, loading, related.loading])

  async function attach(item: SearchResult) {
    if (mobile && activation.current) return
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
      if (activation.current === controller && mobile) activation.current = null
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
      router.replace('/mobile/writing')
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
    if (composing.current || opening === item.key || (mobile && activation.current)) return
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
    const container = list.current
    const row = mobile
      ? document.getElementById(listId + '-' + items.findIndex(candidate => candidate.key === item.key))
      : null
    const position = {
      query, filter, order, tagId, limit, key: item.key, top: container?.scrollTop ?? 0,
      offset: row && container ? row.getBoundingClientRect().top - container.getBoundingClientRect().top : 0,
    }
    const preview = mobile ? captureBackPreview(container?.closest<HTMLElement>('[data-search-view]') ?? null) : null
    if (mobile) {
      input.current?.blur()
      mobileHaptic('selection')
    }
    setSelected(item.key)
    setOpening(item.key)
    try {
      const target = await openSearchResult(item, mobile, controller.signal, type => t(`record.mark.type.${type}`), keep ? 'regular' : 'preview')
      if (controller.signal.aborted) return
      if (!target) {
        if (mobile) toast.error(t('search.openFailed'))
        return
      }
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
        if (mobile) {
          rememberMobileResult(item, target, position, preview)
          router.replace(target, { scroll: false })
        }
        onClose?.()
      }
    } catch {
      if (!controller.signal.aborted) toast.error(t('search.openFailed'))
    } finally {
      if (activation.current === controller && mobile) activation.current = null
      if (!controller.signal.aborted) setOpening(undefined)
    }
  }

  function change(value: string) {
    keyboardSelection.current = false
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
      if (event.repeat) return
      if (mobile && !keyboardSelection.current) {
        updateSearchHistory(workspace, query)
        input.current?.blur()
      } else if (active) void open(active, false, true)
    } else if (items.length) {
      const down = event.key === 'ArrowDown'
      const next = index === -1 ? (down ? 0 : items.length - 1)
        : Math.max(0, Math.min(index + (down ? 1 : -1), items.length - 1))
      keyboardSelection.current = true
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
    : item.related ? 'relatedContent' : item.initials ? 'initials'
    : mobile && !hasFilter ? item.type : 'exactMatches'
  const filterBar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!mobile || !query) return
    const bar = filterBar.current
    const button = bar?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!bar || !button) return
    const delta = button.getBoundingClientRect().left - bar.getBoundingClientRect().left
    if (delta < 0 || delta + button.offsetWidth > bar.clientWidth) {
      bar.scrollLeft += delta - (bar.clientWidth - button.offsetWidth) / 2
    }
  }, [mobile, filter, query, tags.length, order])

  const sourceCounts = { article: 0, record: 0, canvas: 0, conversation: 0, all: items.length }
  const counts = { article: 0, record: 0, canvas: 0, conversation: 0, recent: 0, exactMatches: 0, initials: 0, relatedContent: 0 }
  for (const item of items) {
    counts[section(item)]++
    sourceCounts[item.type]++
  }

  function sectionLabel(item: SearchResult) {
    const key = section(item)
    if (key === 'article' || key === 'record' || key === 'canvas' || key === 'conversation') return t(`search.item.${key}`)
    return t(`search.${key}`)
  }

  function chooseHistory(term: string) {
    mobileHaptic('selection')
    updateSearchHistory(workspace, term)
    change(term)
    input.current?.blur()
  }

  return (
    <div data-search-view={mobile || undefined} className="flex min-h-0 min-w-0 flex-1 flex-col"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
    >
      {leaveTarget && <LeaveTemporaryConversationDialog
        onClose={() => setLeaveTarget(undefined)}
        onConfirm={() => { setLeaveTarget(undefined); void open(leaveTarget.item, true, leaveTarget.keep) }}
      />}
      <div className={cn('shrink-0 space-y-2 p-2', mobile && 'mobile-search-controls')}>
        <div className="flex min-w-0 items-center gap-1">
          <InputGroup focusRing="subtle" className={cn('bg-background shadow-none', mobile && 'h-11 min-w-0 flex-1 rounded-xl border-transparent bg-muted')}>
            <InputGroupAddon>{busy ? <Spinner /> : <Search />}</InputGroupAddon>
            <InputGroupInput
              data-workspace-search
              ref={input} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
              aria-controls={expanded ? listId : undefined}
              aria-activedescendant={active ? `${listId}-${index}` : undefined}
              aria-label={t('search.placeholder')} placeholder={t('search.placeholder')}
              autoComplete="off" spellCheck={false} value={draft}
              autoCapitalize="none" autoCorrect="off" enterKeyHint={mobile ? 'search' : undefined}
              className={mobile ? 'text-base' : 'text-sm'}
              onClick={() => { keyboardSelection.current = false; setFocused(true) }}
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
                if (!composing.current) return
                composing.current = false
                setPaused(false)
                change(event.currentTarget.value)
              }}
              onChange={event => change(event.target.value)}
              onKeyDown={handleKey}
            />
            {draft && <InputGroupAddon align="inline-end">
              <InputGroupButton aria-label={t('search.clear')} size="icon-xs"
                onPointerDown={event => event.preventDefault()}
                onClick={() => { clear(); input.current?.focus({ preventScroll: true }) }}
              ><X /></InputGroupButton>
            </InputGroupAddon>}
          </InputGroup>
          {mobile && <Button data-search-cancel variant="ghost" className="px-2" onClick={() => {
            cancelOpen()
            input.current?.blur()
            onClose?.()
          }}>{t('common.cancel')}</Button>}
        </div>
        {query && (
          <div className={cn('flex items-center gap-1', !mobile && 'flex-wrap')} data-vaul-no-drag>
            <div ref={filterBar} className={mobile ? 'scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto' : 'contents'}>
              {filters.map(type => (
                <Button key={type} size={mobile ? 'sm' : 'xs'} variant={type === filter ? 'secondary' : 'ghost'}
                  aria-pressed={type === filter}
                  className={cn('px-1.5', type !== filter && 'text-muted-foreground', mobile && 'min-w-11 rounded-xl px-3')}
                  onPointerDown={event => { if (mobile) event.preventDefault() }}
                  onClick={() => {
                    if (type !== filter) {
                      resetSelection()
                      setFilter(type)
                      setTagId(undefined)
                      if (mobile) mobileHaptic('selection')
                    }
                    if (!mobile) input.current?.focus()
                  }}
                >
                  {t(type === 'all' ? 'common.all' : `search.item.${type}`)}
                  {mobile && (!hasFilter || type === filter) && sourceCounts[type] > 0 && (
                    <span className="text-xs tabular-nums text-muted-foreground">{sourceCounts[type]}</span>
                  )}
                </Button>
              ))}
            </div>
            <label className="relative ml-auto flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1 text-xs hover:bg-muted focus-within:ring-1 focus-within:ring-ring"
              title={t(`search.sort.${order}`)}>
              <ArrowDownWideNarrow className={cn('size-4', order === 'relevance' && 'text-muted-foreground')} />
              {order !== 'relevance' && t(`search.sort.${order}`)}
              <select aria-label={t('search.sort.label')} value={order}
                className="absolute inset-0 w-full cursor-pointer opacity-0"
                onChange={event => {
                  if (mobile) resetSelection()
                  setOrder(event.target.value as SearchOrder)
                  if (!mobile) input.current?.focus()
                }}>
                {(['relevance', 'updated', 'title'] as const).map(value =>
                  <option key={value} value={value}>{t(`search.sort.${value}`)}</option>
                )}
              </select>
            </label>
            {filter === 'record' && tags.length > 0 && (
              <select className={cn('h-7 truncate rounded-md border bg-background px-1.5 text-xs', mobile ? 'max-w-[28%]' : 'w-full')}
                aria-label={t('search.allTags')} value={tagId ?? ''}
                onChange={event => {
                  resetSelection()
                  setTagId(Number(event.target.value) || undefined)
                  if (!mobile) input.current?.focus()
                }}
              >
                <option value="">{t('search.allTags')}</option>
                {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
              </select>
            )}
          </div>
        )}
      </div>
      {children && <div ref={sidebarContent} tabIndex={-1} className={cn('min-h-0 flex-1 flex-col', expanded ? 'hidden' : 'flex')}>{children}</div>}
      {(expanded || mobile) && (
        <div ref={list} data-vaul-no-drag={mobile ? '' : undefined}
          onTouchStart={event => { touchY.current = event.touches[0]?.clientY ?? null }}
          onTouchMove={event => {
            if (!mobile || touchY.current === null || !event.touches.length) return
            if (Math.abs(event.touches[0].clientY - touchY.current) > 12) {
              touchY.current = null
              input.current?.blur()
            }
          }}
          className={cn('app-panel-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3 [overflow-anchor:none]', mobile && 'mobile-search-list')}>
          {mobile && showRecent && !hasHistory && !items.length && (
            <div className="mx-auto flex max-w-xs flex-col items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground">
              <Search aria-hidden className="size-6" />{t('search.mobile.hint')}
            </div>
          )}
          {mobile && showRecent && <MobileSearchHistory workspace={workspace} onChoose={chooseHistory} />}
          {mobile && query && !paused && <p role="status" className="sr-only">{busy ? t('search.loadingLocal') : t('search.results', { count: items.length })}</p>}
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
          <div id={listId} role="listbox" aria-label={t('search.placeholder')} aria-busy={busy}>
            {visible.map((item, i) => (
              <div key={item.key} data-search-returned={initial?.key === item.key && selected === item.key || undefined}>
                {(!i || section(item) !== section(visible[i - 1])) && (
                  <div className={cn('flex justify-between px-2 py-1.5 text-xs font-medium text-muted-foreground', mobile && 'mt-1 border-b py-2 text-sm')}>
                    <span>{sectionLabel(item)}</span>
                    <span className="tabular-nums">{counts[section(item)]}</span>
                  </div>
                )}
                {mobile && initial?.key === item.key && selected === item.key && <span role="status" className="sr-only">{t('search.mobile.returned')}</span>}
                <SearchResultItem allowAttach={!mobile || session?.origin === '/mobile/chat'}
                  item={item} query={query} id={`${listId}-${i}`} mobile={mobile}
                  titleClassName={titleClassName} selected={active?.key === item.key} opening={opening === item.key}
                  matchedInitials={matchedInitials}
                  insertPath={insertPath} onInsert={() => void insert(item)} onAttach={() => void attach(item)}
                  onOpen={() => void open(item)} onSelect={() => { keyboardSelection.current = false; setSelected(item.key) }} />
              </div>
            ))}
          </div>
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
                  if (!mobile) input.current?.focus()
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
      {!mobile && !expanded && onClose && !draft && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-10 text-sm text-muted-foreground">
          <Search className="size-5" />{t('search.placeholder')}
        </div>
      )}
    </div>
  )
}
