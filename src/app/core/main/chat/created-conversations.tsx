'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, CirclePause, Loader2, MessageSquare } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { validate as isUuid } from 'uuid'
import { CreatedConversationLinksContext } from '@/components/chat-ui/response-context'
import { Button } from '@/components/ui/button'
import { findHandoffConversation } from '@/db/chats'
import { isActiveTask, needsAttention } from '@/lib/agent/agent-session-manager'
import type { ToolCall } from '@/lib/agent/types'
import { getChatResultEvidence } from '@/lib/chat-ui/results'
import { cn } from '@/lib/utils'
import useChatStore from '@/stores/chat'
import { LeaveTemporaryConversationDialog } from './conversation-actions'
import { useConversationTasks } from './use-conversation-tasks'

interface CreatedConversationsProps {
  parentId?: number
  agentHistory?: string
  toolCalls?: ToolCall[]
  children: ReactNode
}

interface CreatedChat {
  title: string
  failedToStart: boolean
  syncId?: string
  handoff?: { createdAt: number; content: string }
}

function createdChats(agentHistory?: string, toolCalls?: ToolCall[]) {
  const result: CreatedChat[] = []
  for (const call of getChatResultEvidence({ agentHistory }, { toolCalls }).toolCalls) {
    if (call.toolName !== 'conversation_create' || !call.result) continue
    const failedToStart = call.result.error === 'TASK_NOT_STARTED'
    if (!call.result.success && !failedToStart) continue
    const title = typeof call.params.title === 'string' ? call.params.title.trim().replace(/[\r\n]+/g, ' ') : ''
    for (const change of call.result.changes ?? []) {
      if (change.type !== 'chat') continue
      if (isUuid(change.target)) {
        result.push({ title, failedToStart, syncId: change.target })
        continue
      }
      // Never follow an old device-local row ID directly.
      const saved = call.result.data?.conversation
      const content = typeof call.params.content === 'string' ? call.params.content.trim() : ''
      if (saved && String(saved.id) === change.target && content) {
        result.push({ title, failedToStart, handoff: { createdAt: saved.updatedAt, content } })
      }
    }
  }
  return result
}

export function CreatedConversations({ parentId, agentHistory, toolCalls, children }: CreatedConversationsProps) {
  const t = useTranslations('record.chat.history')
  const tasks = useConversationTasks()
  const conversations = useChatStore(state => state.conversations)
  const temporaryBusy = useChatStore(state => state.isTemporaryConversation && state.loading)
  const [opening, setOpening] = useState(false)
  const [leaveTarget, setLeaveTarget] = useState<string>()
  const references = useMemo(() => createdChats(agentHistory, toolCalls), [agentHistory, toolCalls])
  const [verified, setVerified] = useState<Map<CreatedChat, string>>()

  useEffect(() => {
    const handoffs = references.filter(item => item.handoff)
    if (!handoffs.length) return
    let cancelled = false
    const matches = new Map<CreatedChat, string>()
    void Promise.all(handoffs.map(async item => {
      if (!item.handoff) return
      const { createdAt, content } = item.handoff
      const id = await findHandoffConversation(createdAt, content).catch(() => undefined)
      if (id) matches.set(item, id)
    })).then(() => { if (!cancelled) setVerified(matches) })
    return () => { cancelled = true }
  }, [references])

  const { targets, titles, destinations } = useMemo(() => {
    const aliases = new Map<string, string | null>()
    const seen = new Set<string>()
    const targets = references.flatMap(item => {
      const syncId = item.syncId ?? verified?.get(item)
      if (!syncId || seen.has(syncId)) return []
      const target = conversations.find(entry => entry.syncId === syncId)
      if (!target || target.id === parentId) return []
      seen.add(syncId)
      // Preserve the original title after a rename. Ambiguous titles stay
      // plain text, with a separate progress button for each conversation.
      for (const title of new Set([item.title, target.title])) {
        if (title) aliases.set(title, aliases.has(title) ? null : syncId)
      }
      return [{ target, failedToStart: item.failedToStart }]
    })
    const titles: string[] = []
    const destinations: string[] = []
    for (const [title, syncId] of aliases) {
      if (!syncId) continue
      titles.push(title)
      destinations.push(syncId)
    }
    return { targets, titles, destinations }
  }, [references, verified, conversations, parentId])

  async function open(syncId: string, confirmed = false) {
    const state = useChatStore.getState()
    if (opening || state.currentConversationId !== (parentId ?? null)) return
    if (state.isTemporaryConversation) {
      if (state.loading) return
      if (!confirmed) return setLeaveTarget(syncId)
    }
    const target = state.conversations.find(item => item.syncId === syncId)
    if (!target) {
      toast.error(t('openFailed'))
      return
    }
    setOpening(true)
    try {
      await state.switchConversation(target.id)
    } catch {
      toast.error(t('openFailed'))
    } finally {
      setOpening(false)
    }
  }

  if (!targets.length) return children
  const disabled = opening || temporaryBusy
  return (
    <>
      <CreatedConversationLinksContext.Provider value={{ titles, disabled, open: index => void open(destinations[index]) }}>
        {children}
      </CreatedConversationLinksContext.Provider>
      <div className="flex min-w-0 flex-col gap-1.5">
        {targets.map(({ target, failedToStart }) => {
          const task = tasks.get(target.id)
          const notStarted = !task && failedToStart && target.messageCount === 1
          const waiting = needsAttention(task) || notStarted
          const running = isActiveTask(task) && !waiting
          const Icon = waiting ? CirclePause : running ? Loader2 : MessageSquare
          return (
            <Button
              key={target.syncId}
              variant="outline"
              type="button"
              className="h-auto w-full min-w-0 cursor-pointer justify-start gap-2.5 px-3 py-2 text-left"
              title={target.title}
              disabled={disabled}
              onClick={() => void open(target.syncId)}
            >
              <Icon className={cn('text-muted-foreground', waiting && 'text-warning-foreground', running && 'text-info-foreground motion-safe:animate-spin')} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate">{target.title}</span>
                <span className={cn(
                  'flex flex-wrap gap-x-2 whitespace-normal text-xs font-normal text-muted-foreground',
                  (running || task?.unread) && 'text-info-foreground',
                  waiting && 'text-warning-foreground',
                  task?.status === 'failed' && 'text-destructive',
                )}>
                  <span title={task ? t(`status.${task.status}`) : undefined}>
                    {running ? t('groups.running') : task ? t(`status.${task.status}`) : notStarted ? t('taskNotStarted') : t('messageCount', { count: target.messageCount })}
                  </span>
                  {task && task.pending > 0 && <span>{t('queued', { count: task.pending })}</span>}
                  {Boolean(target.archivedAt) && <span>{t('archivedTab')}</span>}
                </span>
              </span>
              <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground group-hover/button:text-foreground">
                {t('openCreated')}<ChevronRight />
              </span>
            </Button>
          )
        })}
      </div>
      {leaveTarget && (
        <LeaveTemporaryConversationDialog
          onClose={() => setLeaveTarget(undefined)}
          onConfirm={() => void open(leaveTarget, true)}
        />
      )}
    </>
  )
}
