'use client'

import { Clock3 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { approveSchedule, proposedSchedule } from '@/lib/agent/tools/schedule-tools'
import type { ScheduleDraft } from '@/lib/chat-schedule/plan'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'
import type { PendingAgentConfirmation } from './agent-approval-panel'
import { ScheduleEditor, ScheduleTiming } from './conversation-schedule'

// Preserve edits across a conversation switch without saving drafts to history.
// The live tool arguments identify the request, even for two identical proposals.
const drafts = new WeakMap<Record<string, unknown>, {
  draft: ScheduleDraft
  revision?: number
  workspace: string
}>()

export function ScheduleApproval({ pending, onConfirm, onCancel }: {
  pending: PendingAgentConfirmation
  onConfirm?: () => void
  onCancel?: () => void
}) {
  const t = useTranslations()
  const conversation = useChatStore(state => state.conversations.find(item => item.id === pending.conversationId))
  const plan = useChatScheduleStore(state => conversation && state.plans.get(conversation.syncId))
  const workspace = useChatScheduleStore(state => state.workspace)
  const saving = pending.toolName === 'conversation_schedule'
  const previous = drafts.get(pending.params)
  const stale = previous && (previous.workspace !== workspace || previous.revision !== plan?.updatedAt)
  const available = !!(conversation && !conversation.archivedAt && !plan?.running && !stale && onConfirm && onCancel)

  function cancel() {
    drafts.delete(pending.params)
    onCancel?.()
  }

  function approve(draft?: ScheduleDraft) {
    const state = useChatStore.getState()
    const live = state.agentState.pendingConfirmation
    if (!available || !conversation || !onConfirm || !pending.id || !live || live.id !== pending.id
      || live.params !== pending.params || state.currentConversationId !== conversation.id
      || !state.agentState.isRunning || live.chatId !== state.agentState.activeChatId
      || live.runId !== state.agentState.runId || (saving && !draft)) return false
    approveSchedule(pending.params, { syncId: conversation.syncId, revision: plan?.updatedAt, draft })
    onConfirm()
    if (useChatStore.getState().agentState.pendingConfirmation?.id === pending.id) return false
    drafts.delete(pending.params)
    return true
  }

  if (saving && available && conversation) {
    const initial = previous?.draft ?? proposedSchedule(pending.params, plan)
    if (initial) return (
      <ScheduleEditor
        key={pending.id}
        conversation={conversation}
        initial={initial}
        onClose={cancel}
        proposal={{
          remember: draft => drafts.set(pending.params, { draft, revision: plan?.updatedAt, workspace }),
          approve,
        }}
      />
    )
  }

  const action = pending.toolName === 'conversation_run'
    ? pending.params.preview === true ? 'preview' : 'run'
    : pending.toolName === 'conversation_schedule_update'
      ? ['pause', 'resume', 'skip', 'remove'].find(item => item === pending.params.action)
      : undefined
  return (
    <section className="grid min-w-0 gap-3 rounded-lg border bg-card p-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <Clock3 className="size-4 shrink-0 text-muted-foreground" />
        {t(`record.chat.schedule.${action || 'manage'}`)}
      </div>
      {available && action && plan && conversation ? (
        <div className="grid min-w-0 gap-1.5">
          <span className="text-muted-foreground"><ScheduleTiming draft={plan} /></span>
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words">{plan.prompt}</p>
          {plan.folder !== undefined && action !== 'preview' && <span className="truncate text-xs text-muted-foreground">{t('record.chat.schedule.note')} · {plan.folder || '/'}</span>}
          {plan.templatePath && (action === 'resume' || action === 'run' || action === 'preview') && (
            <span className="text-xs wrap-anywhere text-muted-foreground">
              {t('record.chat.schedule.templateHint')} <span className="font-mono">{plan.templatePath}</span>
            </span>
          )}
          {plan.requireWeb && <span className="text-xs text-muted-foreground">{t('record.chat.schedule.requireWebHint')}</span>}
          {plan.readWorkspace && <span className="text-xs text-muted-foreground">{t('record.chat.schedule.readWorkspaceHint')}</span>}
          {['remove', 'run', 'preview', 'skip'].includes(action) && (
            <p>{t(`record.chat.schedule.confirm.${action}`, { title: conversation.title })}</p>
          )}
        </div>
      ) : <span role="alert" className="text-muted-foreground">{t(plan?.running ? 'record.chat.schedule.busy' : 'record.chat.schedule.changed')}</span>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={cancel}>{t('common.cancel')}</Button>
        {available && action && plan && <Button type="button" size="sm" onClick={() => approve()}>{t(`record.chat.schedule.${action}`)}</Button>}
      </div>
    </section>
  )
}
