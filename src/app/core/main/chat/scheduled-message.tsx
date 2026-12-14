'use client'

import { useState, type ReactNode } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { ChevronDown, CircleAlert, Clock3, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { type Chat, getChatById, updateChatAgentHistory } from '@/db/chats'
import { ChatResponseContext } from '@/components/chat-ui/response-context'
import { ResponseNoteLink } from '@/components/chat-ui/response-controls'
import { EMPTY_ARTIFACT_LINKS } from '@/components/markdown/artifact-link'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { assertResponseWorkspace, getChatResponseWorkspaceFingerprint } from '@/lib/chat-ui/response-host'
import { readScheduleRecord, type ScheduleRecord } from '@/lib/chat-schedule/record'
import { previewSchedulePath, writeScheduleNote } from '@/lib/chat-schedule/output'
import { cn } from '@/lib/utils'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'

interface MessageGroup {
  chat: Chat
  record?: ScheduleRecord
  emptyRuns?: Chat[]
  latest?: boolean
}

// Keep the message IDs intact for search. A matching result breaks its group
// so that scroll-to-message can still target any individual run.
export function groupScheduledMessages(chats: Chat[], focusedId: number | null) {
  const rows: MessageGroup[] = []
  let latest: MessageGroup | undefined
  for (const chat of chats) {
    const record = chat.role === 'system' ? readScheduleRecord(chat.agentHistory) : undefined
    const prev = rows.at(-1)
    if (record?.status === 'empty' && !record.manual && chat.id !== focusedId
      && prev?.record?.status === 'empty' && !prev.record.manual && prev.chat.id !== focusedId) {
      prev.emptyRuns ??= []
      prev.emptyRuns.push(prev.chat)
      prev.chat = chat
      prev.record = record
      continue
    }
    const row = { chat, record }
    if (record && record.status !== 'empty') latest = row
    rows.push(row)
  }
  if (latest) latest.latest = true
  return rows
}

const savingPreviews = new Set<number>()

function SavePreview({ chat, record }: { chat: Chat; record: ScheduleRecord }) {
  const t = useTranslations('scheduleRun')
  const [saving, setSaving] = useState(false)
  const conversation = useChatStore(state => state.conversations.find(item => item.id === chat.conversationId))
  const plan = useChatScheduleStore(state => conversation && state.plans.get(conversation.syncId))
  const path = plan && conversation && previewSchedulePath(plan, conversation.title, record.startedAt)
  if (!plan || !conversation || !path || conversation.archivedAt || !chat.content || !chat.agentHistory) return null
  const save = async () => {
    if (savingPreviews.has(chat.id)) return
    savingPreviews.add(chat.id)
    setSaving(true)
    try {
      const original = await getChatById(chat.id)
      if (!original?.agentHistory || original.agentHistory !== chat.agentHistory || !original.content
        || useChatScheduleStore.getState().plans.get(conversation.syncId)?.updatedAt !== plan.updatedAt) throw new Error('STALE_PREVIEW')
      await assertResponseWorkspace(getChatResponseWorkspaceFingerprint(original.agentHistory))
      const notePath = await writeScheduleNote(plan, conversation.title, original.content, plan.workspace, record.startedAt)
      const history = JSON.stringify({ ...JSON.parse(original.agentHistory), scheduledRun: { ...record, notePath } })
      if (await updateChatAgentHistory(chat.id, original.agentHistory, history)) {
        useChatStore.getState().updateChat({ ...original, agentHistory: history })
      }
      toast.success(t('saved', { path: notePath }))
    } catch {
      toast.error(t('noteFailed'))
    } finally {
      savingPreviews.delete(chat.id)
      setSaving(false)
    }
  }
  return (
    <Button type="button" variant="outline" size="sm" className="max-w-full" title={path} disabled={saving} onClick={() => void save()}>
      <span className="truncate">{t('saveAs', { path })}</span>
    </Button>
  )
}

export function ScheduledMessage({ chat, record, children, expanded, focused, onDismissFocus, running, emptyRuns }: {
  chat: Chat
  record: ScheduleRecord
  children: ReactNode
  expanded: boolean
  focused: boolean
  onDismissFocus: () => void
  running: boolean
  emptyRuns?: Chat[]
}) {
  const t = useTranslations('scheduleRun')
  const locale = useLocale()
  const [open, setOpen] = useState<boolean>()
  const interrupted = record.status === 'running' && !running
  const status = interrupted ? 'stopped' : record.status
  const Icon = running ? Loader2 : status === 'failed' ? CircleAlert : Clock3
  const date = (time: number) => new Date(time).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const time = date(record.startedAt)
  const label = record.preview ? t('preview') : record.manual ? t('manual') : t('scheduled')
  const shown = focused || (open ?? expanded)
  return (
    <Collapsible open={shown} onOpenChange={next => {
      setOpen(next)
      if (!next && focused) onDismissFocus()
    }} className="min-w-0 space-y-2">
      <CollapsibleTrigger className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-2 text-left text-xs text-muted-foreground hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
        <Icon className={cn('size-3.5 shrink-0', running && 'motion-safe:animate-spin text-info-foreground', status === 'failed' && 'text-destructive')} />
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {emptyRuns ? t('range', { first: date(emptyRuns[0].createdAt), last: time }) : time + ' · ' + label}
        </span>
        <span className={cn('shrink-0', status === 'failed' && 'text-destructive')}>
          {emptyRuns ? t('emptyRuns', { count: emptyRuns.length + 1 }) : record.goalReached && !record.preview ? t('goalReached') : t(status)}
        </span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', shown && 'rotate-180')} />
      </CollapsibleTrigger>
      {record.notePath && (
        <ChatResponseContext.Provider value={{
          sources: [], artifacts: EMPTY_ARTIFACT_LINKS,
          workspaceFingerprint: getChatResponseWorkspaceFingerprint(chat.agentHistory),
        }}>
          <ResponseNoteLink path={record.notePath} />
        </ChatResponseContext.Provider>
      )}
      <CollapsibleContent className="min-w-0 space-y-2">
        {interrupted ? <p className="text-sm text-muted-foreground">{t('interrupted')}</p> : children}
        {record.preview && !record.notePath && status === 'completed' && <SavePreview chat={chat} record={record} />}
      </CollapsibleContent>
    </Collapsible>
  )
}
