import { getConversation } from '@/db/conversations'
import { runSchedule } from '@/lib/chat-schedule/commands'
import { defaultSchedule, normalizeSchedule, validateSchedule, type ScheduleDraft } from '@/lib/chat-schedule/plan'
import { missedRunModes, notificationModes, withScheduleDefaults } from '@/lib/chat-schedule/preferences'
import { validateScheduleOutput } from '@/lib/chat-schedule/output'
import useChatScheduleStore from '@/stores/chat-schedule'
import { agentSessionManager } from '../agent-session-manager'
import type { AgentTool, AgentToolExecutionContext, AgentToolResult } from '../types'

interface Approval {
  syncId: string
  revision?: number
  draft?: ScheduleDraft
}

// The inline form edits a copy. Only the live tool call can consume this approval,
// never a replayed history record or an ID supplied by the model.
const approvals = new WeakMap<Record<string, unknown>, Approval>()
export function approveSchedule(params: Record<string, unknown>, approval: Approval) {
  approvals.set(params, approval)
}

const frequencies = ['once', 'interval', 'daily', 'weekdays', 'weekly', 'monthly'] as const

// An incomplete proposal is editable. Only the approved draft goes through
// strict validation and workspace checks before the store can save it.
export function proposedSchedule(params: Record<string, unknown>, existing?: ScheduleDraft): ScheduleDraft | null {
  const base = existing ? normalizeSchedule(existing) : withScheduleDefaults(defaultSchedule())
  if (!base) return null
  const frequency = frequencies.find(item => item === params.frequency) ?? base.frequency
  const time = typeof params.time === 'string' ? params.time.trim()
    : params.time === undefined && existing && existing.frequency !== 'interval' ? existing.time : ''
  const draft: ScheduleDraft = {
    ...base,
    frequency,
    prompt: params.prompt === undefined ? base.prompt : typeof params.prompt === 'string' ? params.prompt.trim() : '',
    // Intervals ignore the clock field but the persisted draft still requires a valid HH:mm.
    time: /^([01]?\d|2[0-3]):[0-5]\d$/.test(time) ? time.padStart(5, '0') : frequency === 'interval' ? base.time : '',
    notify: notificationModes.find(item => item === params.notify) ?? base.notify,
    missed: missedRunModes.find(item => item === params.missed) ?? base.missed,
  }
  for (const field of ['date', 'endDate', 'stopWhen', 'modelId'] as const) {
    const value = params[field]
    if (typeof value === 'string') draft[field] = value.trim()
  }
  if (frequency === 'once') {
    delete draft.endDate
    delete draft.stopWhen
  }
  if (frequency === 'weekly' && (params.weekdays !== undefined || !existing?.weekdays)) {
    const days = params.weekdays
    draft.weekdays = Array.isArray(days) && days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
      ? [...new Set<number>(days)].sort((a, b) => a - b) : []
  }
  if (frequency === 'monthly' && params.monthDay !== undefined) {
    const day = params.monthDay
    draft.monthDay = typeof day === 'number' && Number.isInteger(day) && (day === -1 || (day > 0 && day <= 31)) ? day : 1
  }
  if (frequency === 'interval' && (params.intervalHours !== undefined || !existing?.intervalHours)) {
    draft.intervalHours = typeof params.intervalHours === 'number' && Number.isInteger(params.intervalHours)
      ? params.intervalHours : undefined
  }
  for (const field of ['readWorkspace', 'requireWeb'] as const) {
    if (params[field] !== undefined) draft[field] = params[field] === true
  }
  // Keep invalid path strings visible for correction. Never coerce a malformed
  // folder to the empty string, which explicitly enables writes at the root.
  for (const field of ['folder', 'fileName', 'templatePath'] as const) {
    const value = params[field]
    if (params.chatOnly !== undefined && params.chatOnly !== false) delete draft[field]
    else if (value !== undefined) draft[field] = typeof value === 'string' ? value : undefined
  }
  return draft
}

async function currentChat({ context, workspaceIdentity, signal }: AgentToolExecutionContext) {
  if (!context.conversationId || signal?.aborted) return
  const chat = await getConversation(context.conversationId)
  const store = useChatScheduleStore.getState()
  if (signal?.aborted || !chat || chat.archivedAt || !workspaceIdentity || workspaceIdentity !== store.workspace) return
  return { chat, store, plan: store.plans.get(chat.syncId) }
}

const unavailable = { ok: false, error: 'SCHEDULE_UNAVAILABLE', message: '当前任务不可用或已变化，请重新确认。' }
const actions = ['pause', 'resume', 'skip', 'remove'] as const

async function apply(input: Record<string, unknown>, ctx: AgentToolExecutionContext, operation: 'save' | 'update' | 'run'): Promise<AgentToolResult> {
  const approval = approvals.get(input)
  approvals.delete(input)
  const target = await currentChat(ctx)
  if (!target || !approval || target.chat.syncId !== approval.syncId
    || target.plan?.updatedAt !== approval.revision || target.plan?.running) return unavailable
  const { store, chat, plan } = target
  const syncId = chat.syncId
  if (operation === 'save') {
    const draft = approval.draft
    if (!draft || !validateSchedule(draft)) return unavailable
    await validateScheduleOutput(draft, store.workspace)
    const live = useChatScheduleStore.getState()
    if (ctx.signal?.aborted || store.workspace !== live.workspace || live.plans.get(syncId)?.updatedAt !== approval.revision) return unavailable
    await store.save(syncId, draft)
  } else if (!plan) {
    return unavailable
  } else if (operation === 'update') {
    const action = actions.find(item => item === input.action)
    if (!action) return unavailable
    await store.action(syncId, action)
  } else {
    // A scheduled turn in this same session must start only after the
    // assistant has finished acknowledging the request.
    const session = agentSessionManager.get('conversation:' + chat.id)
    if (!session?.isStreaming) return unavailable
    void session.waitForIdle().then(async () => {
      const live = useChatScheduleStore.getState()
      if (session.isStopRequested || live.workspace !== plan.workspace
        || live.plans.get(syncId)?.updatedAt !== plan.updatedAt) return
      await runSchedule(syncId, input.preview === true)
    }).catch(error => console.error('Failed to start queued scheduled turn:', error))
    return { ok: true, message: '已排队，将在当前对话回复结束后执行一次。', data: { queued: true } }
  }
  const current = useChatScheduleStore.getState().plans.get(syncId)
  return {
    ok: true,
    message: current ? '当前对话的任务设置已更新。' : '已移除任务，保留对话。',
    data: current ? { ...normalizeSchedule(current), enabled: current.enabled, nextAt: current.nextAt } : null,
  }
}

export const scheduleTools: AgentTool[] = [
  {
    name: 'conversation_schedule_read', title: '查看任务设置', category: 'chat', risk: 'read',
    description: 'Read the existing local schedule and task instructions for this chat before editing it.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_, ctx) => {
      const target = await currentChat(ctx)
      if (!target) return unavailable
      const plan = target.plan
      return {
        ok: true, message: plan ? '已读取当前对话的任务设置。' : '此对话尚未创建任务。',
        data: plan ? { ...normalizeSchedule(plan), enabled: plan.enabled, nextAt: plan.nextAt, lastAt: plan.lastAt, lastStatus: plan.lastStatus } : null,
      }
    },
  },
  {
    name: 'conversation_schedule', title: '设置任务', category: 'chat', risk: 'medium',
    description: [
      'Open the editable schedule form in this chat even when details are missing. The user can fill them in and must confirm before saving. One local plan per chat. No immediate run.',
      'Use clear details from the conversation. Leave unknown task text or time empty for the form. For “每天早上九点搜索” with no known topic, set frequency to "daily", time to "09:00", requireWeb to true and prompt to "".',
      'Require web search for news. Only request local note access or output when the task calls for it. Omitted fields keep existing settings when editing.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', maxLength: 32000, description: 'Standalone instructions for one run. Exclude scheduling instructions. Leave empty when the topic is unknown.' },
        frequency: { type: 'string', enum: [...frequencies] },
        time: { type: 'string', description: 'Local HH:mm, or empty if unknown. Omit for intervals.' },
        date: { type: 'string', description: 'Local YYYY-MM-DD for once.' },
        weekdays: { type: 'array', description: 'Weekly days, 0 Sunday through 6 Saturday.', items: { type: 'integer', minimum: 0, maximum: 6 } },
        monthDay: { type: 'integer', description: 'Day 1–31 or -1 for the last day.' },
        intervalHours: { type: 'integer', minimum: 1, maximum: 8760 },
        endDate: { type: 'string', description: 'Last local date, inclusive, YYYY-MM-DD.' },
        stopWhen: { type: 'string', maxLength: 500, description: 'Evidence-based condition for pausing after a successful report.' },
        requireWeb: { type: 'boolean', description: 'Enable and require a fresh web search each run.' },
        readWorkspace: { type: 'boolean', description: 'Allow searching local notes and records only if necessary for this task.' },
        folder: { type: 'string', description: 'Workspace-relative output folder without a trailing slash. The form asks before creating missing folders. Do not create them separately. Empty string means root. Omit for chat-only.' },
        chatOnly: { type: 'boolean', description: 'Set true to stop writing notes when editing a plan.' },
        fileName: { type: 'string', description: 'Filename pattern without directories, e.g. {date} {title}.md. Also supports {YYYY}, {MM}, {DD}, {HH}, {mm}.' },
        templatePath: { type: 'string', description: 'Optional existing workspace-relative .md template.' },
        notify: { type: 'string', enum: [...notificationModes] },
        missed: { type: 'string', enum: [...missedRunModes] },
        modelId: { type: 'string', description: 'Preserve existing modelId when editing. Never guess IDs.' },
      },
      required: [], additionalProperties: false,
    },
    execute: (input, ctx) => apply(input, ctx, 'save'),
  },
  {
    name: 'conversation_schedule_update', title: '管理任务', category: 'chat', risk: 'medium',
    description: 'After confirmation, pause, resume, skip the next occurrence or remove this chat’s schedule. Never deletes the chat.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: [...actions] } }, required: ['action'], additionalProperties: false },
    execute: (input, ctx) => apply(input, ctx, 'update'),
  },
  {
    name: 'conversation_run', title: '执行任务', category: 'chat', risk: 'medium',
    description: 'Queue one run of this chat’s existing schedule after the current turn. Preview produces only a chat report without saving a note or advancing the plan.',
    inputSchema: { type: 'object', properties: { preview: { type: 'boolean' } }, additionalProperties: false },
    execute: (input, ctx) => apply(input, ctx, 'run'),
  },
]
