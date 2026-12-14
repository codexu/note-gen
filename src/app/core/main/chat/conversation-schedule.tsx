'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { CirclePause, Clock3, FlaskConical, Loader2, Pencil, Play, SkipForward, Trash2 } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ResponsiveActionMenu } from '@/components/responsive-action-menu'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { Conversation } from '@/db/conversations'
import { runSchedule } from '@/lib/chat-schedule/commands'
import { nextOccurrence, type ChatSchedule, type ScheduleDraft } from '@/lib/chat-schedule/plan'
import { cn } from '@/lib/utils'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'

export const ScheduleEditor = dynamic(() => import('./conversation-schedule-editor').then(module => module.ScheduleEditor), { ssr: false })

export function ScheduleTiming({ draft }: { draft: ScheduleDraft }) {
  const t = useTranslations('record.chat.schedule')
  const locale = useLocale()
  const { frequency, time, date, intervalHours, monthDay, weekdays } = draft
  if (frequency === 'interval') return t('everyHours', { count: intervalHours ?? 1 })
  let cadence = t(`frequency.${frequency}`)
  if (frequency === 'once' && date) cadence = date
  if (frequency === 'monthly') cadence = monthDay === -1 ? t('lastDay') : t('monthlyDay', { day: monthDay ?? 1 })
  if (frequency === 'weekly') {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    cadence = weekdays?.map(day => formatter.format(new Date(2023, 0, 1 + day))).join(' · ') || cadence
  }
  return `${cadence} ${time}`
}

export function useVisibleConversation() {
  const conversation = useChatStore(state => state.isTemporaryConversation ? undefined
    : state.conversations.find(item => item.id === state.currentConversationId))
  const scheduled = useChatScheduleStore(state => conversation && state.plans.has(conversation.syncId))
  return conversation?.messageCount || scheduled ? conversation : undefined
}

function planStatus(plan: ChatSchedule, archived: boolean) {
  if (archived) return 'paused'
  if (plan.running) return 'running'
  if (plan.enabled && plan.nextAt !== null) return 'scheduled'
  return nextOccurrence(plan, Date.now()) === null ? 'ended' : 'paused'
}

function usePlanLabel(plan: ChatSchedule, archived: boolean, showCadence = false) {
  const t = useTranslations('record.chat.schedule')
  const locale = useLocale()
  // When the row already shows the run status, keep the schedule alongside it.
  const status = showCadence && plan.running && !archived ? 'scheduled' : planStatus(plan, archived)
  const date = (time: number) => new Date(time).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
  const cadence = plan.frequency === 'interval' ? t('everyHours', { count: plan.intervalHours ?? 1 })
    : `${t(`frequency.${plan.frequency}`)} ${plan.time}`
  const label = status === 'scheduled' ? cadence : t(status)
  const next = status === 'scheduled' && plan.nextAt ? t('next', { time: date(plan.nextAt) }) : label
  const last = plan.lastAt && plan.lastStatus ? t('last', { time: date(plan.lastAt), status: t(`status.${plan.lastStatus}`) }) : ''
  const Icon = status === 'running' ? Loader2 : status === 'paused' ? CirclePause : Clock3
  return { status, label, next, last, Icon }
}

export function ScheduleBadge({ conversation, compact, showCadence }: {
  conversation: Conversation
  compact?: boolean
  showCadence?: boolean
}) {
  const plan = useChatScheduleStore(state => state.plans.get(conversation.syncId))
  return plan ? <PlanBadge plan={plan} archived={!!conversation.archivedAt} compact={compact} showCadence={showCadence} /> : null
}

function PlanBadge({ plan, archived, compact, showCadence }: {
  plan: ChatSchedule
  archived: boolean
  compact?: boolean
  showCadence?: boolean
}) {
  const { status, label, next, Icon } = usePlanLabel(plan, archived, showCadence)
  return (
    <span
      title={next}
      className={cn('inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground',
        status === 'scheduled' && 'text-info-foreground', plan.lastStatus === 'failed' && !archived && 'text-warning-foreground')}
    >
      <Icon className={cn('size-3.5', status === 'running' && 'motion-safe:animate-spin')} />
      <span className={compact ? 'sr-only' : undefined}>{label}</span>
    </span>
  )
}

export function ScheduleMenu({ compact }: { compact?: boolean }) {
  const conversation = useVisibleConversation()
  const plan = useChatScheduleStore(state => conversation && state.plans.get(conversation.syncId))
  if (!conversation || !plan) return null
  if (conversation.archivedAt) return <PlanBadge plan={plan} archived />
  return <PlanMenu key={conversation.syncId} conversation={conversation} plan={plan} compact={compact} />
}

type Command = 'pause' | 'resume' | 'skip' | 'remove' | 'run' | 'preview'

function PlanMenu({ conversation, plan, compact }: { conversation: Conversation; plan: ChatSchedule; compact?: boolean }) {
  const t = useTranslations('record.chat.schedule')
  const common = useTranslations('common')
  const { syncId } = conversation
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState<Exclude<Command, 'pause' | 'resume'>>()
  const [pending, setPending] = useState(false)

  async function execute(command: Command) {
    if (pending || plan.running) return
    setPending(true)
    try {
      if (command === 'run' || command === 'preview') {
        await runSchedule(syncId, command === 'preview')
      } else {
        await useChatScheduleStore.getState().action(syncId, command)
        toast.success(t(`done.${command}`))
      }
    } catch {
      toast.error(t('actionFailed'))
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <PlanActions
        plan={plan}
        compact={compact}
        pending={pending}
        edit={() => setEditing(true)}
        act={command => {
          if (command === 'pause' || command === 'resume') void execute(command)
          else setConfirm(command)
        }}
      />
      {editing && (
        <ScheduleEditor
          conversation={conversation}
          initial={plan}
          onClose={() => setEditing(false)}
        />
      )}
      {confirm && (
        <AlertDialog open onOpenChange={open => { if (!open) setConfirm(undefined) }}>
          <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>{t(confirm)}</AlertDialogTitle>
              <AlertDialogDescription className="wrap-anywhere">
                {t(`confirm.${confirm}`, { title: conversation.title })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="grid min-w-0 gap-2 text-sm wrap-anywhere">
              <div className="text-xs text-muted-foreground"><ScheduleTiming draft={plan} /></div>
              <p className="max-h-[30dvh] overflow-y-auto whitespace-pre-wrap">{plan.prompt}</p>
              {(confirm === 'run' || confirm === 'preview') && (
                <div className="grid gap-1 text-xs text-muted-foreground">
                  {plan.requireWeb && <span>{t('requireWebHint')}</span>}
                  {plan.readWorkspace && <span>{t('readWorkspaceHint')}</span>}
                  {plan.templatePath && <span>{t('templateHint')} {plan.templatePath}</span>}
                  {confirm === 'run' && plan.folder !== undefined && (
                    <span>{t('note')} · {plan.folder}/{plan.fileName || '{date} {title}.md'}</span>
                  )}
                </div>
              )}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>{common('cancel')}</AlertDialogCancel>
              <AlertDialogAction variant={confirm === 'remove' ? 'destructive' : 'default'} disabled={pending || plan.running} onClick={() => void execute(confirm)}>
                {t(confirm)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}

function PlanActions({ plan, compact, pending, edit, act }: {
  plan: ChatSchedule
  compact?: boolean
  pending: boolean
  edit: () => void
  act: (command: Command) => void
}) {
  const t = useTranslations('record.chat.schedule')
  const { status, label, next, last, Icon } = usePlanLabel(plan, false)
  const busy = plan.running || pending
  const toggle = plan.enabled ? 'pause' : 'resume'
  return (
    <ResponsiveActionMenu
      title={t('manage')}
      desktopAlign="start"
      desktopClassName="w-60"
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            'min-w-0 max-w-[50%] rounded-full bg-muted px-2 text-xs tabular-nums text-muted-foreground pointer-coarse:h-10',
            status === 'scheduled' && 'bg-info/10 text-info-foreground',
            plan.lastStatus === 'failed' && 'bg-warning/10 text-warning-foreground',
          )}
          title={next}
          aria-label={`${t('manage')} · ${next}`}
        >
          <Icon className={cn('size-3.5', plan.running && 'motion-safe:animate-spin')} />
          <span className={cn('hidden truncate', compact ? '@[8rem]:inline' : '@[13rem]:inline')}>
            {compact && status === 'scheduled' && plan.frequency !== 'interval' ? plan.time : label}
          </span>
        </Button>
      }
      items={[
        {
          key: 'edit', icon: <Pencil />, label: t('edit'), onSelect: edit, disabled: busy,
          groupLabel: (
            <span className="grid gap-1 whitespace-normal wrap-anywhere">
              <span>{next}</span>
              {last && <span className="text-muted-foreground">{last}</span>}
              {plan.lastSummary && <span className="line-clamp-2 text-muted-foreground">{plan.lastSummary}</span>}
              {!plan.enabled && plan.failures >= 3 && <span className="text-warning-foreground">{t('autoPaused')}</span>}
            </span>
          ),
        },
        { key: 'run', icon: <Play />, label: t('run'), onSelect: () => act('run'), disabled: busy },
        { key: 'preview', icon: <FlaskConical />, label: t('preview'), onSelect: () => act('preview'), disabled: busy },
        {
          key: 'toggle', separatorBefore: true, icon: plan.enabled ? <CirclePause /> : <Play />,
          label: t(toggle), onSelect: () => act(toggle), disabled: busy || status === 'ended',
        },
        { key: 'skip', icon: <SkipForward />, label: t('skip'), onSelect: () => act('skip'), disabled: busy || !plan.enabled || !plan.nextAt },
        { key: 'remove', icon: <Trash2 />, label: t('remove'), destructive: true, onSelect: () => act('remove'), disabled: busy },
      ]}
    />
  )
}
