'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { db } from '@/db'
import { isActiveTask } from '@/lib/agent/agent-session-manager'
import { fingerprintWorkspaceIdentity } from '@/lib/chat-ui/workspace'
import useChatScheduleStore from '@/stores/chat-schedule'
import { useConversationTasks } from './use-conversation-tasks'

interface Totals {
  runs: number
  successful: number
  notes: number
  tokens: number
}

async function readTotals(conversationId: number, workspace: string) {
  const now = Date.now()
  const fingerprint = await fingerprintWorkspaceIdentity(workspace)
  // Keep large traces in SQLite. Match the schedule marker and success rules
  // used by the scheduler, including finished manual runs but excluding previews.
  const [totals] = await db.select<Totals[]>(`
    with runs as (
      select case when json_valid(agentHistory) then
        case when json_type(agentHistory, '$.scheduledRun') = 'object'
          and json_extract(agentHistory, '$.workspaceFingerprint') = $1
          then json_extract(agentHistory, '$.scheduledRun') end
        end as run
      from chats
      where conversationId = $2 and role = 'system' and type = 'chat'
        and createdAt >= $3 and agentHistory is not null
    )
    select count(*) as runs,
      count(case when json_extract(run, '$.status') in ('completed', 'empty') then 1 end) as successful,
      count(case when json_extract(run, '$.status') = 'completed'
        and json_type(run, '$.notePath') = 'text' and json_extract(run, '$.notePath') <> '' then 1 end) as notes,
      total(case when json_type(run, '$.tokenCount') = 'integer' and json_extract(run, '$.tokenCount') > 0
        then json_extract(run, '$.tokenCount') end) as tokens
    from runs
    where json_type(run, '$.preview') = 'false' and json_type(run, '$.manual') in ('true', 'false')
      and json_type(run, '$.startedAt') = 'integer' and json_extract(run, '$.startedAt') between $3 and $4
      and json_extract(run, '$.status') in ('completed', 'empty', 'failed', 'stopped')`,
  [fingerprint, conversationId, now - 30 * 86_400_000, now])
  return totals
}

export function ScheduleStats({ conversationId }: { conversationId: number }) {
  const t = useTranslations('scheduleSettings')
  const running = isActiveTask(useConversationTasks().get(conversationId))
  const workspace = useChatScheduleStore(state => state.workspace)
  const [result, setResult] = useState<{ conversationId: number; workspace: string; totals: Totals | null }>()

  useEffect(() => {
    if (!workspace) return
    let active = true
    void readTotals(conversationId, workspace).catch(() => null).then(totals => {
      if (active) setResult({ conversationId, workspace, totals })
    })
    return () => { active = false }
  }, [conversationId, running, workspace])

  if (result?.conversationId !== conversationId || result.workspace !== workspace) return null
  const { totals } = result
  return (
    <p className="text-xs leading-5 text-muted-foreground tabular-nums">
      {totals ? t('summary', { runs: totals.runs, successful: totals.successful, notes: totals.notes }) : t('statsFailed')}
      {totals && totals.tokens > 0 && <span> · {t('tokens', { count: totals.tokens })}</span>}
    </p>
  )
}
