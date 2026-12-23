'use client'

import { Check, CircleAlert, CircleCheck, CirclePause, CircleStop, Loader2, MessageSquare, Pin } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { Conversation } from '@/db/conversations'
import { isActiveTask, needsAttention, type ConversationTask } from '@/lib/agent/agent-session-manager'
import { cn } from '@/lib/utils'
import { ConversationActions } from './conversation-actions'
import { ScheduleBadge } from './conversation-schedule'

export function taskGroup(task?: ConversationTask): 'attention' | 'running' | 'unread' | undefined {
  if (needsAttention(task)) return 'attention'
  if (isActiveTask(task)) return 'running'
  if (task?.unread) return 'unread'
}

function TaskStatus({ task }: { task: ConversationTask }) {
  const t = useTranslations('record.chat.history')
  const { status, pending } = task
  const waiting = needsAttention(task)
  const active = isActiveTask(task)
  const Icon = waiting ? CirclePause : active ? Loader2
    : status === 'failed' ? CircleAlert : status === 'stopped' ? CircleStop : CircleCheck

  return (
    <span title={t(`status.${status}`)} className={cn(
      'inline-flex max-w-full flex-wrap items-center gap-1 text-xs font-medium',
      active || task.unread ? 'text-info-foreground' : 'text-muted-foreground',
      waiting && 'text-warning-foreground',
      status === 'failed' && 'text-destructive',
    )}>
      <Icon className={cn('size-3.5', active && !waiting && 'motion-safe:animate-spin')} />
      {active && !waiting ? t('groups.running') : t(`status.${status}`)}
      {pending > 0 && <span className="tabular-nums">· {t('queued', { count: pending })}</span>}
    </span>
  )
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return text
  const start = text.toLowerCase().indexOf(query.toLowerCase())
  if (start < 0) return text
  const end = start + query.length
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-warning/25 font-medium text-foreground">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  )
}

interface ConversationRowProps {
  conversation: Conversation
  task?: ConversationTask
  current?: boolean
  compact?: boolean
  disabled?: boolean
  opening?: boolean
  query?: string
  preview?: string
  time: string
  onOpen: () => void
  onArchived?: (id: number) => void
}

export function ConversationRow({
  conversation, task, current, compact, disabled, opening, query = '', preview, time, onOpen, onArchived,
}: ConversationRowProps) {
  const t = useTranslations('record.chat.history')
  const showStatus = compact ? !!taskGroup(task) : task && task.status !== 'idle'
  const title = conversation.title
  return (
    <div className={cn(
      'flex min-w-0 items-center rounded-lg pr-1 transition-colors hover:bg-accent focus-within:bg-accent has-[[aria-expanded=true]]:bg-accent',
      current && 'bg-primary/5',
    )}>
      <button
        type="button"
        disabled={disabled}
        data-conversation-id={conversation.id}
        aria-current={current || undefined}
        aria-busy={opening || undefined}
        title={title}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          compact ? 'min-h-8 px-1 py-1 text-xs' : 'px-3 py-2.5 text-sm',
        )}
        onClick={onOpen}
      >
        {opening && <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" />}
        {compact && (conversation.isPinned ? <Pin className="size-3.5 shrink-0" /> : <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />)}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 flex-[1_1_10rem] items-center gap-2">
              <span className="min-w-0 truncate font-medium">
                <Highlight text={title} query={query} />
              </span>
              {current && (
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Check className="size-3.5" />{t('current')}
                </span>
              )}
            </span>
            <ScheduleBadge conversation={conversation} compact={compact} showCadence={isActiveTask(task)} />
            {task && showStatus && <TaskStatus task={task} />}
          </span>
          {(!compact || preview) && (
            <span className="flex min-w-0 items-center gap-3 text-xs leading-4 text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" title={preview}>
                {preview
                  ? <Highlight text={preview} query={query} />
                  : t('messageCount', { count: conversation.messageCount })}
              </span>
              {!compact && <time className="shrink-0 tabular-nums" title={conversation.archivedAt ? t('archivedAt', { time }) : undefined}>{time}</time>}
            </span>
          )}
        </span>
        {compact && !showStatus && <time className="shrink-0 tabular-nums text-muted-foreground">{time}</time>}
      </button>
      <ConversationActions conversation={conversation} disabled={disabled} onArchived={onArchived} />
    </div>
  )
}
