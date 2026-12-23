'use client'

import dynamic from 'next/dynamic'
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Archive, ChevronDown, ChevronRight, CirclePause, Clock3, History, Loader2, Pin, Search, SearchX, X } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogHeader,
  ResponsiveDialogTitle, ResponsiveDialogTrigger,
} from '@/components/responsive-dialog'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MobileLoading, MobileNotice } from '@/app/mobile/components/mobile-feedback'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { useIsMobileApp, useIsMobile } from '@/hooks/use-mobile'
import { isActiveTask, needsAttention, type ConversationTask } from '@/lib/agent/agent-session-manager'
import emitter from '@/lib/emitter'
import { cn } from '@/lib/utils'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'
import { LeaveTemporaryConversationDialog, UndoArchiveButton } from './conversation-actions'
import { ConversationRow, taskGroup } from './conversation-row'
import { useVisibleConversation } from './conversation-schedule'
import { useConversationPreviews } from './use-conversation-previews'
import { useConversationTasks } from './use-conversation-tasks'

const ScheduleDefaults = dynamic(() => import('./schedule-defaults'))
const PAGE_SIZE = 40
const scopes = ['history', 'scheduled', 'archive'] as const
type Scope = (typeof scopes)[number]
const scopeInfo = {
  history: { icon: History, tab: 'record.chat.history.historyTab', empty: 'record.chat.empty.noConversationHistory', hint: 'record.chat.history.emptyHint' },
  scheduled: { icon: Clock3, tab: 'record.chat.schedule.tab', empty: 'record.chat.schedule.empty', hint: 'record.chat.schedule.emptyHint' },
  archive: { icon: Archive, tab: 'record.chat.history.archivedTab', empty: 'record.chat.history.noArchive', hint: 'record.chat.history.archiveHint' },
} as const
const groups = ['attention', 'running', 'unread', 'pinned', 'today', 'yesterday', 'week', 'earlier'] as const

type HistoryTarget = { conversationId: number; chatId?: number }

export function ConversationHistory({ variant = 'header' }: { variant?: 'header' | 'icon' | 'all' }) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const mobile = useIsMobile()
  const mobileApp = useIsMobileApp()
  const session = useRef<AbortController | null>(null)
  const [sessionId, setSessionId] = useState(0)
  useEffect(() => () => session.current?.abort(), [])

  function changeOpen(next: boolean) {
    session.current?.abort()
    if (next) {
      session.current = new AbortController()
      setSessionId(id => id + 1)
      if (mobileApp && document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur()
    }
    setOpen(next)
  }

  const current = useVisibleConversation()
  const temporary = useChatStore(state => state.isTemporaryConversation)
  const creating = useChatStore(state => state.loading && state.currentConversationId === null)
  const tasks = useConversationTasks()
  const allTasks = Array.from(tasks.values())
  const active = allTasks.filter(isActiveTask)
  const unread = allTasks.filter(task => task.unread).length
  const waiting = active.some(needsAttention)
  const history = t('record.chat.empty.conversationHistory')
  const title = temporary ? t('record.chat.input.temporaryChat') : current?.title || history
  const label = [
    history,
    active.length > 0 && t('record.chat.history.activeCount', { count: active.length }),
    unread > 0 && t('record.chat.history.unreadCount', { count: unread }),
  ].filter(Boolean).join(' · ')
  const iconOnly = variant === 'icon'

  return (
    <ResponsiveDialog open={open} onOpenChange={changeOpen}>
      <ResponsiveDialogTrigger asChild>
        {variant === 'all' ? (
          <Button size="xs" variant="ghost" className="text-muted-foreground pointer-coarse:h-11" disabled={creating}>
            {t('record.chat.history.viewAll')}<ChevronRight />
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size={iconOnly ? 'icon' : 'default'}
            className={cn('relative', iconOnly ? 'size-11' : 'min-w-0 shrink justify-start px-2')}
            aria-label={title === history ? label : `${label} · ${title}`}
            title={iconOnly || title === history ? label : `${label} · ${title}`}
            disabled={creating}
          >
            <span className="relative shrink-0">
              <History className="text-muted-foreground" />
              {unread > 0 && <span className="absolute -bottom-0.5 -left-0.5 size-2 rounded-full bg-info ring-2 ring-background" />}
            </span>
            {!iconOnly && <span className="truncate">{title}</span>}
            {active.length > 0 && (
              <span className={cn(
                'inline-flex shrink-0 items-center justify-center gap-1 rounded-full text-xs tabular-nums',
                waiting ? 'bg-warning/15 text-warning-foreground' : 'bg-info/10 text-info-foreground',
                iconOnly ? 'absolute top-0.5 right-0 min-w-4 bg-background px-1 text-[10px] ring-1 ring-border' : 'px-1.5 py-0.5',
              )}>
                {!iconOnly && (waiting ? <CirclePause className="size-3" /> : <Loader2 className="size-3 motion-safe:animate-spin" />)}
                {active.length}
              </span>
            )}
            {!iconOnly && <ChevronDown className="size-3.5 text-muted-foreground" />}
          </Button>
        )}
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent
        aria-describedby={undefined}
        className={cn('flex min-h-0 flex-col gap-0 overflow-hidden p-0', mobile
          ? 'chat-history-drawer h-[78dvh]' : 'h-[min(38rem,82dvh)] sm:max-w-xl')}
        onOpenAutoFocus={event => { if (mobile) event.preventDefault() }}
      >
        <HistoryBrowser key={sessionId} tasks={tasks} activeCount={active.length} session={session} onClose={() => changeOpen(false)} />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function HistoryBrowser({ tasks, activeCount, session, onClose }: {
  session: React.RefObject<AbortController | null>
  tasks: ReadonlyMap<number, ConversationTask>
  activeCount: number
  onClose: () => void
}) {
  const t = useTranslations()
  const locale = useLocale()
  const mobileApp = useIsMobileApp()
  const conversations = useChatStore(state => state.conversations)
  const currentId = useChatStore(state => state.currentConversationId)
  const plans = useChatScheduleStore(state => state.plans)
  const [scope, setScope] = useState<Scope>(() =>
    conversations.some(item => item.archivedAt) && !conversations.some(item => !item.archivedAt && (item.messageCount > 0 || plans.has(item.syncId)))
      ? 'archive' : 'history'
  )
  const archived = scope === 'archive'
  const [lastArchivedId, setLastArchivedId] = useState<number>()
  const lastArchived = conversations.find(item => item.id === lastArchivedId && item.archivedAt)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [openFailure, setOpenFailure] = useState<HistoryTarget>()
  const [previewRequest, setPreviewRequest] = useState<object>()
  const [openingId, setOpeningId] = useState<number>()
  const switching = openingId !== undefined
  const [leaveTarget, setLeaveTarget] = useState<HistoryTarget>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const submittedQuery = useRef<string | null>(null)
  const query = search.trim()
  const EmptyIcon = query ? SearchX : scopeInfo[scope].icon
  const result = useConversationPreviews({ query, activeCount, request: previewRequest })
  const searching = !!query && !result && conversations.length > 0

  useEffect(() => {
    if (lastArchivedId === undefined) return
    const timer = window.setTimeout(() => setLastArchivedId(undefined), 7000)
    return () => window.clearTimeout(timer)
  }, [lastArchivedId])

  useEffect(() => {
    if (!result || submittedQuery.current !== query) return
    submittedQuery.current = null
    if (document.activeElement === input.current) {
      list.current?.querySelector<HTMLButtonElement>('[data-conversation-id]')?.click()
    }
  }, [query, result])

  const matches = useMemo(() => {
    const keyword = query.toLowerCase()
    const visible = conversations.filter(item => (item.messageCount > 0 || item.archivedAt || plans.has(item.syncId)) && (
      !keyword || item.title.toLowerCase().includes(keyword) || result?.previews.has(item.id)
      || plans.get(item.syncId)?.prompt.toLowerCase().includes(keyword)
    ))
    return {
      history: visible.filter(item => !item.archivedAt),
      scheduled: visible.filter(item => !item.archivedAt && plans.has(item.syncId)),
      archive: visible.filter(item => item.archivedAt),
    }
  }, [conversations, query, result, plans])

  const otherCount = scope === 'history' ? matches.archive.length : matches.history.length
  const rows = useMemo(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const yesterday = new Date(today).setDate(today.getDate() - 1)
    const week = new Date(today).setDate(today.getDate() - 6)
    return matches[scope].map(item => {
      const task = tasks.get(item.id)
      const timestamp = item.archivedAt ?? (scope === 'scheduled' ? plans.get(item.syncId)?.lastAt : undefined) ?? item.updatedAt
      const priority = scope === 'history' && task?.automatic && task.status !== 'failed' ? undefined : taskGroup(task)
      const group: (typeof groups)[number] = priority ?? (item.isPinned && !item.archivedAt ? 'pinned'
        : timestamp >= today.getTime() ? 'today' : timestamp >= yesterday ? 'yesterday'
          : timestamp >= week ? 'week' : 'earlier')
      return { item, task, group, timestamp }
    }).sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || b.timestamp - a.timestamp)
  }, [matches, scope, tasks, plans])

  // Format dates and request previews only for the displayed page.
  const visible = useMemo(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
    const fullDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' })
    return rows.slice(0, limit).map(row => {
      const formatter = row.timestamp >= today.getTime() ? clock
        : new Date(row.timestamp).getFullYear() === now.getFullYear() ? date : fullDate
      return { ...row, time: formatter.format(row.timestamp) }
    })
  }, [rows, limit, locale])
  const previewIds = useMemo(() => searching ? [] : visible
    .filter(({ item }) => !result?.previews.has(item.id))
    .map(({ item }) => item.id), [visible, searching, result])
  const latest = useConversationPreviews({ ids: previewIds, activeCount, request: previewRequest })

  function changeSearch(value: string) {
    setOpenFailure(undefined)
    submittedQuery.current = null
    setSearch(value)
    setLimit(PAGE_SIZE)
    if (list.current) list.current.scrollTop = 0
  }

  function switchList(next: Scope) {
    if (mobileApp && next !== scope) mobileHaptic('selection')
    setScope(next)
    setLastArchivedId(undefined)
    changeSearch(search)
  }

  async function openConversation(target: HistoryTarget, confirmed = false) {
    const state = useChatStore.getState()
    const signal = session.current?.signal
    if (!signal || signal.aborted || switching || (state.loading && state.currentConversationId === null)) return
    if (state.isTemporaryConversation && (mobileApp || state.chats.length) && !confirmed) {
      setLeaveTarget(target)
      return
    }
    setOpenFailure(undefined)
    setOpeningId(target.conversationId)
    if (mobileApp) input.current?.blur()
    const activated = () => {
      if (mobileApp && target.conversationId !== state.currentConversationId) mobileHaptic('selection')
      if (target.chatId !== undefined) {
        emitter.emit('chat-history-focus', { conversationId: target.conversationId, chatId: target.chatId })
      }
      onClose()
    }
    if (target.conversationId === state.currentConversationId) return activated()
    try {
      await state.switchConversation(target.conversationId, () => {
        const current = useChatStore.getState()
        return !signal.aborted && current.currentConversationId === state.currentConversationId
          && current.placeholderSequence === state.placeholderSequence
      }, activated)
      if (!signal.aborted) setOpeningId(undefined)
    } catch {
      if (!signal.aborted) {
        if (mobileApp) setOpenFailure(target)
        else toast.error(t('record.chat.history.openFailed'))
        setOpeningId(undefined)
      }
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !list.current) return
    const fromInput = event.target === input.current
    if (!fromInput && !(event.target instanceof HTMLElement && event.target.hasAttribute('data-conversation-id'))) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && !(fromInput && event.key === 'Enter')) return
    event.preventDefault()
    if (mobileApp && event.key === 'Enter') {
      input.current?.blur()
      return
    }
    if (searching && event.key === 'Enter') {
      submittedQuery.current = query
      return
    }
    const buttons = Array.from(list.current.querySelectorAll<HTMLButtonElement>('[data-conversation-id]'))
    if (event.key === 'Enter') return buttons[0]?.click()
    const index = fromInput ? -1 : buttons.indexOf(event.target as HTMLButtonElement)
    const next = index + (event.key === 'ArrowDown' ? 1 : -1)
    if (next < 0) input.current?.focus()
    else buttons[next]?.focus()
  }

  return (
    <Tabs
      className="min-h-0 flex-1 gap-0"
      value={scope}
      onValueChange={value => switchList(value as Scope)}
      onKeyDown={navigate}
    >
      <ResponsiveDialogHeader className="gap-3 border-b px-4 pt-4 pb-1">
        <div className="chat-history-heading flex items-center justify-between">
          <ResponsiveDialogTitle className="flex items-center gap-2">
            {t('record.chat.empty.conversationHistory')}
            <span className="text-xs font-normal tabular-nums text-muted-foreground" aria-live="polite">
              {searching ? <Loader2 className="size-3.5 motion-safe:animate-spin" /> : query && t('search.results', { count: rows.length })}
            </span>
          </ResponsiveDialogTitle>
          {mobileApp && (
            <Button size="icon" variant="ghost" aria-label={t('common.close')} onClick={onClose}>
              <X />
            </Button>
          )}
        </div>
        <InputGroup focusRing="subtle" className="h-11 md:h-9">
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput
            ref={input}
            role="searchbox"
            enterKeyHint={mobileApp ? 'search' : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            value={search}
            onChange={event => changeSearch(event.target.value)}
            placeholder={t('record.chat.empty.searchPlaceholder')}
            aria-label={t('record.chat.empty.searchPlaceholder')}
            autoComplete="off"
            spellCheck={false}
          />
          {search && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label={t('search.clear')}
                onPointerDown={event => event.preventDefault()}
                onClick={() => { changeSearch(''); input.current?.focus({ preventScroll: true }) }}
              >
                <X />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <TabsList variant="line" className="max-w-full gap-1 sm:gap-3 pointer-coarse:h-11" aria-label={t('record.chat.empty.conversationHistory')}>
            {scopes.map(key => {
              const Icon = scopeInfo[key].icon
              const hasUpdates = matches[key].some(item => {
                const task = tasks.get(item.id)
                return isActiveTask(task) || task?.unread
              })
              return (
                <TabsTrigger key={key} value={key} className="gap-1 px-1 text-xs sm:gap-1.5 sm:px-1.5 sm:text-sm">
                  {key !== 'history' && <Icon className="hidden size-3.5 sm:block" />}
                  {t(scopeInfo[key].tab)}
                  <span className="text-xs tabular-nums text-muted-foreground">{matches[key].length}</span>
                  {hasUpdates && <span className="size-1.5 rounded-full bg-info" />}
                </TabsTrigger>
              )
            })}
          </TabsList>
          {scope === 'scheduled' && <ScheduleDefaults />}
        </div>
      </ResponsiveDialogHeader>
      {mobileApp && openFailure && (
        <MobileNotice title={t('record.chat.history.openFailed')} onRetry={() => void openConversation(openFailure)}
          onDismiss={() => setOpenFailure(undefined)} />
      )}
      <TabsContent
        key={scope}
        value={scope}
        ref={list}
        aria-busy={searching || switching}
        onPointerDown={event => {
          // Keep the row under the finger until click, even with search focused.
          if (mobileApp && input.current === document.activeElement && event.target instanceof Element
            && event.target.closest('[data-conversation-id]')) event.preventDefault()
        }}
        className="app-panel-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-1 pb-[calc(0.5rem+var(--mobile-safe-bottom,env(safe-area-inset-bottom)))]"
        onScroll={event => {
          const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
          if (limit < rows.length && scrollHeight - scrollTop - clientHeight < 240) setLimit(limit + PAGE_SIZE)
        }}
      >
        {(result?.failed || latest?.failed) && (mobileApp
          ? <MobileNotice title={t('record.chat.history.previewFailed')} onRetry={() => setPreviewRequest({})} />
          : <p role="alert" className="px-3 py-2 text-xs text-muted-foreground">{t('record.chat.history.previewFailed')}</p>)}
        {!rows.length && mobileApp && searching && <MobileLoading layout="history" />}
        {!rows.length && !searching && !(mobileApp && result?.failed) && (
          <Empty className="min-h-44">
            <EmptyHeader>
              <EmptyMedia variant="icon"><EmptyIcon /></EmptyMedia>
              <EmptyTitle>{t(query ? 'record.chat.empty.noMatchingConversations' : scopeInfo[scope].empty)}</EmptyTitle>
              {otherCount > 0 && (query || scope === 'history') ? (
                <Button variant="outline" size="sm" onClick={() => switchList(scope === 'history' ? 'archive' : 'history')}>
                  {t(scope === 'history' ? 'record.chat.history.showArchive' : 'record.chat.history.showChats', { count: otherCount })}
                  <ChevronRight />
                </Button>
              ) : (
                <EmptyDescription>{t(query ? 'search.tryDifferentKeywords' : scopeInfo[scope].hint)}</EmptyDescription>
              )}
            </EmptyHeader>
          </Empty>
        )}
        {visible.map(({ item, group, task, time }, index) => {
          const preview = result?.previews.get(item.id)
          return (
            <Fragment key={item.id}>
              {group !== rows[index - 1]?.group && (
                <h3 className="flex items-center gap-1.5 px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">
                  {group === 'pinned' && <Pin className="size-3" />}
                  {group === 'today' || group === 'yesterday' ? t(`common.${group}`) : t(`record.chat.history.groups.${group}`)}
                </h3>
              )}
              <ConversationRow
                conversation={item}
                current={item.id === currentId}
                disabled={switching}
                opening={item.id === openingId}
                task={task}
                time={time}
                query={query}
                preview={preview?.preview ?? latest?.previews.get(item.id)?.preview}
                onArchived={setLastArchivedId}
                onOpen={() => void openConversation({ conversationId: item.id, chatId: query ? preview?.chatId : undefined })}
              />
            </Fragment>
          )
        })}
        {limit < rows.length && (
          <Button className="w-full" variant="ghost" onClick={() => setLimit(limit + PAGE_SIZE)}>{t('record.chat.empty.viewMore')}</Button>
        )}
      </TabsContent>
      {lastArchived && !archived && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-t bg-muted/40 px-4 py-2 text-sm">
          <Archive className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            {t(plans.has(lastArchived.syncId) ? 'record.chat.history.archivedSchedule' : 'record.chat.history.archivedNamed', { title: lastArchived.title })}
          </span>
          <UndoArchiveButton conversation={lastArchived} />
        </div>
      )}
      {leaveTarget && (
        <LeaveTemporaryConversationDialog
          onClose={() => setLeaveTarget(undefined)}
          onConfirm={() => void openConversation(leaveTarget, true)}
        />
      )}
    </Tabs>
  )
}
