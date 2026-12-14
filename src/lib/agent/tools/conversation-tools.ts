import { v4 as uuid } from 'uuid'
import { createConversationWithFirstMessage, getConversationPreviews, getConversationTextPage } from '@/db/chats'
import { getAllConversations, getConversation, type Conversation } from '@/db/conversations'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'
import useTagStore from '@/stores/tag'
import { agentSessionManager, isActiveTask } from '../agent-session-manager'
import type { AgentTool, AgentToolResult } from '../types'

const idField = { type: 'integer', minimum: 1, description: 'Saved conversation ID, distinct from a message ID.' }
const titleField = { type: 'string', minLength: 1, maxLength: 120 }
const pageFields = {
  query: { type: 'string', maxLength: 200, description: 'Optional literal search phrase.' },
  offset: { type: 'integer', minimum: 0, default: 0 },
  limit: { type: 'integer', minimum: 1, maximum: 10, default: 10 },
}

function pageParams({ query = '', offset = 0, limit = 10 }: Record<string, unknown>) {
  if (typeof query !== 'string' || query.length > pageFields.query.maxLength
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > pageFields.limit.maximum) return null
  return { query: query.trim(), offset, limit }
}

function isSavedId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function readTitle(value: unknown) {
  const title = typeof value === 'string' ? value.trim().replace(/[\r\n]+/g, ' ') : ''
  return title.length <= titleField.maxLength ? title : ''
}

function summary({ id, syncId, title, updatedAt, isPinned, messageCount, archivedAt }: Conversation) {
  const task = agentSessionManager.getTasks().get(id)
  const plan = useChatScheduleStore.getState().plans.get(syncId)
  return {
    id, title: title.length > 240 ? title.slice(0, 240) + '…' : title, updatedAt, isPinned: Boolean(isPinned), messageCount,
    archived: Boolean(archivedAt), archivedAt: archivedAt ?? null,
    task: task ? { status: task.status, queued: task.pending } : undefined,
    schedule: plan ? { enabled: plan.enabled, nextAt: plan.nextAt, lastStatus: plan.lastStatus } : undefined,
  }
}

function saved(conversation: Conversation, message: string): AgentToolResult {
  return {
    ok: true,
    message,
    data: { conversation: summary(conversation) },
    changes: [{ id: uuid(), type: 'chat', target: conversation.syncId, summary: message, reversible: false }],
  }
}

const invalidPage = { ok: false, error: 'INVALID_PAGE', message: '请使用简短关键词、非负整数 offset 和 1 至 10 的整数 limit。' }
const notFound = { ok: false, error: 'CONVERSATION_NOT_FOUND', message: '找不到该对话，请使用 conversation_list 核对对话 ID。' }

async function setArchived(id: unknown, archived: boolean): Promise<AgentToolResult> {
  if (!isSavedId(id)) return notFound
  const current = await getConversation(id)
  if (!current) return notFound
  if (Boolean(current.archivedAt) === archived) {
    return { ok: true, message: archived ? '对话已在归档中。' : '对话未归档。', data: { conversation: summary(current) } }
  }
  await useChatStore.getState().setConversationArchived(id, archived)
  const updated = await getConversation(id)
  if (!updated || updated.syncId !== current.syncId) return notFound
  if (Boolean(updated.archivedAt) !== archived) {
    return { ok: false, error: 'ARCHIVE_STATE_CHANGED', message: '归档状态已变化，请重新核对。' }
  }
  const scheduled = useChatScheduleStore.getState().plans.has(updated.syncId)
  return saved(updated, (archived ? '已归档对话。' : '已将对话移回历史列表。') + (scheduled ? '关联任务已暂停，需要手动恢复。' : ''))
}

export const conversationTools: AgentTool[] = [
  {
    name: 'conversation_list',
    title: '查找历史对话',
    description: 'List saved NoteGen conversations, pinned first then most recently updated. Search titles and message text with query. Archives are excluded by default. Includes task status and queue size when known in this app session. Follow nextOffset for more matches.',
    category: 'chat',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        ...pageFields,
        archived: { type: 'boolean', default: false, description: 'Set true to search only archived conversations.' },
        activeOnly: { type: 'boolean', description: 'Only include running tasks and tasks waiting for user input.' },
        scheduledOnly: { type: 'boolean', description: 'Only include chats with a local schedule, including paused plans.' },
      },
      additionalProperties: false,
    },
    execute: async (input, { context }) => {
      const page = pageParams(input)
      if (!page) return invalidPage
      const { archived = false, activeOnly = false, scheduledOnly = false } = input
      if (typeof archived !== 'boolean' || typeof activeOnly !== 'boolean' || typeof scheduledOnly !== 'boolean') {
        return { ok: false, error: 'INVALID_FILTER', message: 'archived、scheduledOnly 和 activeOnly 必须是布尔值。' }
      }
      const { query, offset, limit } = page
      const [all, previews] = await Promise.all([getAllConversations(), query ? getConversationPreviews(query) : []])
      const byId = new Map(previews.map(row => [row.conversationId, row.preview]))
      const keyword = query.toLowerCase()
      const tasks = agentSessionManager.getTasks()
      const plans = useChatScheduleStore.getState().plans
      const matches = all.filter(item => (item.messageCount > 0 || archived || plans.has(item.syncId))
        && Boolean(item.archivedAt) === archived
        && (!activeOnly || isActiveTask(tasks.get(item.id)))
        && (!scheduledOnly || plans.has(item.syncId))
        && (!keyword || item.title.toLowerCase().includes(keyword) || byId.has(item.id)))
      const conversations = matches.slice(offset, offset + limit).map(item => ({
        ...summary(item), isCurrent: item.id === context.conversationId, preview: byId.get(item.id),
      }))
      return {
        ok: true,
        message: `找到 ${matches.length} 个对话。`,
        data: { conversations, offset, nextOffset: offset + limit < matches.length ? offset + limit : null },
      }
    },
  },
  {
    name: 'conversation_read',
    title: '读取历史对话',
    description: 'Read visible text messages in chronological order. Optional query shows excerpts around matches. Use nextOffset for later messages. To read one long message in 2000-character parts, pass its messageId and start (0, then nextStart) without query or offset.',
    category: 'chat',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        id: idField,
        ...pageFields,
        messageId: { type: 'integer', minimum: 1, description: 'Read a single message belonging to this conversation.' },
        start: { type: 'integer', minimum: 0, description: 'Character offset within messageId.' },
      },
      required: ['id'], additionalProperties: false,
    },
    execute: async input => {
      const page = pageParams(input)
      if (!page) return invalidPage
      if (!isSavedId(input.id)) return notFound
      let segment: { messageId: number; start: number } | undefined
      if (input.messageId !== undefined || input.start !== undefined) {
        const { messageId, start = 0 } = input
        if (!isSavedId(messageId) || typeof start !== 'number' || !Number.isSafeInteger(start)
          || start < 0 || page.query || page.offset) {
          return { ok: false, error: 'INVALID_SEGMENT', message: '分段读取请提供消息 ID 和非负整数 start，省略 query 和 offset。' }
        }
        segment = { messageId, start }
      }
      const conversation = await getConversation(input.id)
      if (!conversation) return notFound
      const { query, offset, limit } = page
      const rows = await getConversationTextPage(input.id, query, offset, limit + 1, segment)
      // 为标题和分页信息留出空间，避免上下文管理器在消息中间裁剪 JSON。
      let remaining = 9_000
      const messages: typeof rows = []
      for (const message of rows) {
        remaining -= JSON.stringify(message).length
        if (messages.length === limit || (messages.length > 0 && remaining < 0)) break
        messages.push(message)
      }
      const nextOffset = messages.length < rows.length ? offset + messages.length : null
      return {
        ok: true,
        message: `已读取 ${messages.length} 条文字消息。`,
        data: { conversation: summary(conversation), messages, offset, nextOffset },
      }
    },
  },
  {
    name: 'conversation_create',
    title: '创建对话',
    description: 'Create a new NoteGen chat and start a task there. For a request to do work in a new chat, use run with the complete standalone user task in content. Only use handoff when explicitly asked to save context without execution. The current chat stays open. The app shows its own navigation button.',
    category: 'chat',
    risk: 'medium',
    inputSchema: {
      type: 'object', properties: {
        title: titleField,
        content: { type: 'string', minLength: 1, maxLength: 4000, description: 'The task itself, in the user’s language. Omit any instruction to create another chat.' },
        mode: { type: 'string', enum: ['run', 'handoff'], default: 'run' },
      },
      required: ['title', 'content'], additionalProperties: false,
    },
    execute: async (input, { startConversationTask, signal }) => {
      const title = readTitle(input.title)
      const content = typeof input.content === 'string' ? input.content.trim() : ''
      const { mode = 'run' } = input
      if (!title || !content || content.length > 4000 || (mode !== 'run' && mode !== 'handoff')) {
        return { ok: false, error: 'INVALID_CONVERSATION', message: '请提供 1 至 120 字的标题、1 至 4000 字的任务内容和有效模式。' }
      }
      if (signal?.aborted || (mode === 'run' && !startConversationTask)) {
        return { ok: false, error: 'TASK_UNAVAILABLE', message: '当前无法启动新任务，未创建对话。' }
      }
      const { syncId, message } = await createConversationWithFirstMessage(
        title, content, useTagStore.getState().currentTagId || 1, mode === 'run' ? 'user' : 'system',
      )
      let started = false
      if (mode === 'run' && message && startConversationTask && !signal?.aborted) {
        try {
          startConversationTask(message)
          started = true
        } catch (error) {
          console.error('Unable to start the saved conversation task:', error)
        }
      }
      await useChatStore.getState().initConversations()
      const created = useChatStore.getState().conversations.find(item => item.syncId === syncId)
      if (!created) return { ok: false, error: 'CONVERSATION_UNAVAILABLE', message: '创建后未找到对话，请先刷新列表核对。' }
      const failedToStart = mode === 'run' && !started
      const result = saved(created, started
        ? `已在新对话“${title}”启动任务。结果将在该对话中显示。`
        : failedToStart
          ? `对话“${title}”已保存，但未启动任务。请打开该对话继续，不要重复创建。`
          : `已保存新对话“${title}”，未启动任务。`)
      return {
        ...result,
        ...(failedToStart && { ok: false, error: 'TASK_NOT_STARTED' }),
        data: { conversation: summary(created), started },
      }
    },
  },
  {
    name: 'conversation_rename',
    title: '重命名对话',
    description: 'Rename one saved NoteGen conversation by its exact ID. Only change the title when requested.',
    category: 'chat',
    risk: 'medium',
    inputSchema: {
      type: 'object', properties: { id: idField, title: titleField }, required: ['id', 'title'], additionalProperties: false,
    },
    execute: async input => {
      const title = readTitle(input.title)
      if (!title) return { ok: false, error: 'INVALID_TITLE', message: '请提供 1 至 120 字的对话标题。' }
      if (!isSavedId(input.id)) return notFound
      const current = await getConversation(input.id)
      if (!current) return notFound
      if (current.title === title) return { ok: true, message: '对话标题未变。', data: { conversation: summary(current) } }
      await useChatStore.getState().updateConversationTitle(current.id, title)
      const renamed = useChatStore.getState().conversations.find(item => item.syncId === current.syncId)
      if (!renamed) return notFound
      if (renamed.title !== title) return { ok: false, error: 'TITLE_CHANGED', message: '对话标题已变化，请重新核对。' }
      return saved(renamed, `已将对话重命名为“${title}”。`)
    },
  },
  {
    name: 'conversation_archive',
    title: '归档对话',
    description: 'Archive one saved conversation by ID when requested. This preserves messages and running tasks.',
    category: 'chat',
    risk: 'medium',
    inputSchema: { type: 'object', properties: { id: idField }, required: ['id'], additionalProperties: false },
    execute: input => setArchived(input.id, true),
  },
  {
    name: 'conversation_restore',
    title: '取消归档',
    description: 'Restore one archived conversation to the regular history list by ID when requested.',
    category: 'chat',
    risk: 'medium',
    inputSchema: { type: 'object', properties: { id: idField }, required: ['id'], additionalProperties: false },
    execute: input => setArchived(input.id, false),
  },
]
