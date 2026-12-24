import { useMcpStore } from '@/stores/mcp'
import { create } from 'zustand'
import { Chat, clearChatsByConversationId, clearChatsByTagId, deleteChat, insertChat, updateChat, updateChatsInsertedById, getChatsByConversation } from '@/db/chats'
import { initChatDatabases } from '@/db'
import { hasChatSchedule } from '@/db/chat-schedules'
import useChatScheduleStore from '@/stores/chat-schedule'
import { Store } from '@tauri-apps/plugin-store';
import { locales } from '@/lib/locales';
import type { AgentState } from '@/lib/agent/types'
import { agentSessionManager, isActiveTask } from '@/lib/agent/agent-session-manager'
import { LinkedResource } from '@/lib/files'
import type { Conversation } from '@/db/conversations'
import type { ChatReasoningOverride } from '@/lib/ai/chat-reasoning'
import { redactPotentialSecrets } from '@/lib/memory/safety'

export interface PendingQuote {
  quote: string
  fullContent: string
  fileName: string
  startLine: number
  endLine: number
  from: number
  to: number
  selectionToken?: string
  articlePath: string
}

export interface MobileActiveContexts {
  articlePath: string | null
  markId: number | null
  canvasId: string | null
}

function getPendingQuoteIdentity(quote: PendingQuote | null) {
  if (!quote) {
    return ''
  }

  return [
    quote.articlePath,
    quote.from,
    quote.to,
    quote.selectionToken || '',
    quote.startLine,
    quote.endLine,
    quote.fullContent,
  ].join('|')
}

// MCP 工具调用记录（临时，不保存到数据库）
export interface McpToolCall {
  id: string
  chatId: number // 关联的 chat ID
  toolName: string
  serverId: string
  serverName: string
  params: Record<string, any>
  result: string
  status: 'calling' | 'success' | 'error'
  timestamp: number
}

interface ChatState {
  reasoningOverride: ChatReasoningOverride | null
  setReasoningOverride: (value: ChatReasoningOverride | null) => void
  loading: boolean
  setLoading: (loading: boolean) => void

  // 兼容旧代码：按标签加载（内部映射到默认会话）
  chats: Chat[]
  init: (tagId?: number) => Promise<void> // 初始化 chats
  insert: (
    chat: Omit<Chat, 'id' | 'createdAt'>,
    generateTitle?: (text: string) => Promise<string | null>,
    preserveOrder?: boolean,
  ) => Promise<Chat | null>
  updateChat: (chat: Chat) => void // 更新一条 chat
  saveChat: (chat: Chat, isSave?: boolean) => Promise<void> // 保存一条 chat，用于动态 AI 回复结束后保存数据库
  deleteChat: (id: number) => Promise<void> // 删除一条 chat

  locale: string
  getLocale: () => Promise<void>
  setLocale: (locale: string) => void

  clearChats: (tagId: number) => Promise<void> // 清空 chats（兼容旧代码）
  updateInsert: (id: number) => Promise<void> // 更新 inserted

  // 同步
  syncState: boolean
  setSyncState: (syncState: boolean) => void
  lastSyncTime: string
  setLastSyncTime: (lastSyncTime: string) => void
  uploadChats: () => Promise<boolean>
  downloadChats: () => Promise<Chat[]>

  // MCP 工具调用记录（临时缓存）
  mcpToolCalls: McpToolCall[]
  addMcpToolCall: (toolCall: McpToolCall) => void
  updateMcpToolCall: (id: string, updates: Partial<McpToolCall>) => void
  getMcpToolCallsByChatId: (chatId: number) => McpToolCall[]
  clearMcpToolCalls: () => void

  // Agent 模式
  agentState: AgentState
  backgroundAgents: ReadonlyMap<number, AgentState>
  getAgentState: (conversationId: number | null) => AgentState
  setAgentState: (state: Partial<AgentState>, conversationId?: number | null) => void
  resetAgentState: (conversationId?: number | null) => void
  agentAutoApproveConversationId: number | null
  setAgentAutoApproveConversationId: (conversationId: number | null) => void
  agentAutoApproveRuntimeScriptKey: string | null
  setAgentAutoApproveRuntimeScriptKey: (permissionKey: string | null) => void

  // Placeholder 状态
  isPlaceholderEnabled: boolean
  setPlaceholderEnabled: (enabled: boolean) => void

  // 关联的文件或文件夹（用于 Agent 工具调用时判断内容是否已在上下文中）
  linkedResource: LinkedResource | null
  setLinkedResource: (resource: LinkedResource | null) => void

  // 关联文件的行号预览（用于 AI 对话时快速了解文件结构）
  linkedResourcePreview: string | null
  setLinkedResourcePreview: (preview: string | null) => void

  mobileActiveContexts: MobileActiveContexts
  setMobileActiveContexts: (contexts: Partial<MobileActiveContexts>) => void

  pendingQuote: PendingQuote | null
  setPendingQuote: (quote: PendingQuote | null) => void
  clearPendingQuote: () => void

  editorSelectionQuote: PendingQuote | null
  setEditorSelectionQuote: (quote: PendingQuote | null) => void
  clearEditorSelectionQuote: () => void

  canvasPromptDraft: string | null
  setCanvasPromptDraft: (prompt: string | null) => void

  // === 新增：会话管理 ===
  // 当前会话
  currentConversationId: number | null
  placeholderSequence: number
  conversations: Conversation[]
  isTemporaryConversation: boolean // 临时会话仅保存在内存中

  // 会话初始化和管理
  initConversations: () => Promise<void> // 初始化会话列表
  createConversation: (title?: string) => Promise<number> // 创建新会话
  switchConversation: (id: number, shouldActivate?: () => boolean, onActivated?: () => void) => Promise<void> // 切换会话
  updateConversationTitle: (id: number, title: string) => Promise<void> // 更新会话标题
  setConversationArchived: (id: number, archived: boolean) => Promise<void>
  deleteArchivedConversation: (id: number) => Promise<void>
  toggleConversationPin: (id: number) => Promise<boolean> // 切换会话置顶状态
  startNewConversation: () => Promise<void> // 开始新对话（保存当前会话后创建新会话）
  startTemporaryConversation: () => void // 开始不保存记录的临时会话
}

export function currentArchivedConversation(state: ChatState) {
  if (!state.currentConversationId) return undefined
  return state.conversations.find(item => item.id === state.currentConversationId && item.archivedAt != null)
}

const LAST_CONVERSATION_KEY = 'chat.lastConversationSyncId'

// History is ordered by pin status. Restoring a chat must ignore that order.
export function conversationToResume(conversations: Conversation[], preferredSyncId?: string | null) {
  let latest: Conversation | undefined
  for (const item of conversations) {
    if (item.archivedAt != null || item.messageCount <= 0) continue
    if (item.syncId === preferredSyncId) return item
    if (!latest || item.updatedAt > latest.updatedAt
      || (item.updatedAt === latest.updatedAt && item.id > latest.id)) {
      latest = item
    }
  }
  return latest
}

let nextTemporaryChatId = -1
let conversationListRequest = 0
let appliedConversationListRequest = 0

// Advance only on explicit new chats. The first message just assigns a database ID.
let placeholderSequence = 0
const conversationPlaceholders = new Map<number, number>()

// Keep the mobile textarea mounted when a new draft receives its first ID.
// Existing database conversations can all share placeholder sequence zero.
export function mobileComposerKey(state: ChatState) {
  const id = state.currentConversationId
  return id !== null && !conversationPlaceholders.has(id)
    ? `conversation:${id}`
    : `draft:${state.placeholderSequence}`
}

function idleAgent(): AgentState {
  return {
    status: 'idle',
    isRunning: false,
    isThinking: false,
    currentThought: '',
    thoughtHistory: [],
    completedSteps: [],
    toolCalls: [],
    traceEvents: [],
    changes: [],
    maxIterations: 15,
    currentIteration: 0,
    confirmationHistory: [],
  }
}

// Swap the visible snapshot together with the messages, including any pending
// approvals. Only running sessions need to keep a full trace in memory.
function activateAgent(store: ChatState, id: number | null) {
  const previous = store.currentConversationId
  const backgroundAgents = new Map(store.backgroundAgents)
  if (previous && previous !== id && agentSessionManager.get(`conversation:${previous}`)?.isStreaming) {
    backgroundAgents.set(previous, store.agentState)
  }
  const agentState = id ? store.getAgentState(id) : idleAgent()
  if (id) backgroundAgents.delete(id)
  return {
    currentConversationId: id,
    agentState,
    backgroundAgents,
    loading: Boolean(id && agentSessionManager.get(`conversation:${id}`)?.isStreaming),
  }
}

function agentSnapshot(store: ChatState, id: number | null, agentState: AgentState) {
  if (id === store.currentConversationId) return { agentState }
  if (id === null) return store
  const backgroundAgents = new Map(store.backgroundAgents)
  if (!agentState.isRunning && agentState.activeChatId === undefined && agentState.status !== 'preparing_context') backgroundAgents.delete(id)
  else backgroundAgents.set(id, agentState)
  return { backgroundAgents }
}

let chatRestoration: Promise<void> | undefined
let conversationSwitchRequest = 0

async function restoreConversation(): Promise<void> {
  const get = useChatStore.getState
  const before = get()
  const initialSwitch = conversationSwitchRequest
  await initChatDatabases()
  await get().initConversations()

  // Ignore a stale restore if the user switched, started a draft or sent a
  // message while the database was opening.
  const { currentConversationId, placeholderSequence } = before
  const unchanged = () => {
    const current = get()
    return current.currentConversationId === currentConversationId
      && current.placeholderSequence === placeholderSequence
      && current.chats === before.chats && !current.isTemporaryConversation && !current.loading
  }
  if (!unchanged() || initialSwitch !== conversationSwitchRequest) return
  if (currentConversationId === null) {
    if (placeholderSequence) return
    let preferredSyncId: string | null = null
    try {
      preferredSyncId = window.localStorage.getItem(LAST_CONVERSATION_KEY)
    } catch {
      // Storage can be unavailable in a restricted webview.
    }
    const target = conversationToResume(get().conversations, preferredSyncId)
    if (target) {
      await get().switchConversation(target.id, () => unchanged()
        && get().conversations.some(item => item.syncId === target.syncId && item.archivedAt == null))
    }
    return
  }

  const streaming = () => agentSessionManager.get(`conversation:${currentConversationId}`)?.isStreaming
  if (before.loading || streaming()) return
  const data = await getChatsByConversation(currentConversationId)
  if (initialSwitch === conversationSwitchRequest && unchanged() && !streaming()) {
    useChatStore.setState({ chats: data })
  }
}

const useChatStore = create<ChatState>((set, get) => ({
  reasoningOverride: null,
  setReasoningOverride: (reasoningOverride) => set({ reasoningOverride }),
  loading: false,

  setLoading: (loading: boolean) => {
    set({ loading })
  },

  agentState: idleAgent(),
  backgroundAgents: new Map(),
  getAgentState: id => {
    const state = get()
    if (id === state.currentConversationId) return state.agentState
    return (id && state.backgroundAgents.get(id)) || idleAgent()
  },
  setAgentState: (patch, id = get().currentConversationId) => {
    if (id && patch.status) agentSessionManager.setStatus(id, patch.status)
    set(state => agentSnapshot(state, id, { ...state.getAgentState(id), ...patch }))
  },
  resetAgentState: (id = get().currentConversationId) => {
    if (id && !agentSessionManager.get(`conversation:${id}`)?.isStreaming) {
      agentSessionManager.setStatus(id, 'idle')
    }
    set(state => agentSnapshot(state, id, idleAgent()))
  },

  agentAutoApproveConversationId: null,
  setAgentAutoApproveConversationId: (conversationId: number | null) => {
    set({ agentAutoApproveConversationId: conversationId })
  },
  agentAutoApproveRuntimeScriptKey: null,
  setAgentAutoApproveRuntimeScriptKey: (permissionKey: string | null) => {
    set({ agentAutoApproveRuntimeScriptKey: permissionKey })
  },

  isPlaceholderEnabled: true,
  setPlaceholderEnabled: (enabled: boolean) => {
    set({ isPlaceholderEnabled: enabled })
  },

  linkedResource: null,
  setLinkedResource: (resource: LinkedResource | null) => {
    set({ linkedResource: resource })
  },

  linkedResourcePreview: null,
  setLinkedResourcePreview: (preview: string | null) => {
    set({ linkedResourcePreview: preview })
  },

  mobileActiveContexts: {
    articlePath: null,
    markId: null,
    canvasId: null,
  },
  setMobileActiveContexts: (contexts) => {
    set(state => ({
      mobileActiveContexts: {
        ...state.mobileActiveContexts,
        ...contexts,
      },
    }))
  },

  pendingQuote: null,
  setPendingQuote: (pendingQuote: PendingQuote | null) => {
    set({ pendingQuote })
  },
  clearPendingQuote: () => {
    set({ pendingQuote: null })
  },

  editorSelectionQuote: null,
  setEditorSelectionQuote: (editorSelectionQuote: PendingQuote | null) => {
    set((state) => {
      if (getPendingQuoteIdentity(state.editorSelectionQuote) === getPendingQuoteIdentity(editorSelectionQuote)) {
        return state
      }

      return { editorSelectionQuote }
    })
  },
  clearEditorSelectionQuote: () => {
    set({ editorSelectionQuote: null })
  },

  canvasPromptDraft: null,
  setCanvasPromptDraft: (prompt: string | null) => {
    set({ canvasPromptDraft: prompt })
  },

  chats: [],
  init: () => {
    chatRestoration ??= restoreConversation().finally(() => { chatRestoration = undefined })
    return chatRestoration
  },
  insert: async (chat, generateTitle, preserveOrder = false) => {
    const { currentConversationId, isTemporaryConversation } = get()
    // Clipboard and context events target the visible chat implicitly. An already
    // running task supplies its own conversation ID and can still finish.
    if (!chat.conversationId && currentArchivedConversation(get())) return null

    if (isTemporaryConversation && !chat.conversationId) {
      const data: Chat = {
        ...chat,
        id: nextTemporaryChatId--,
        conversationId: undefined,
        createdAt: Date.now(),
      }
      set({ chats: [...get().chats, data] })
      return data
    }

    // 确保有 conversationId，如果没有则创建新会话
    let conversationId = chat.conversationId || currentConversationId
    const firstText = !conversationId && chat.type === 'chat' && chat.role === 'user'
      ? chat.content?.trim()
      : undefined
    const initialTitle = firstText
      ? Array.from(redactPotentialSecrets(firstText).replace(/\s+/g, ' ').slice(0, 60)).slice(0, 30).join('')
      : '新对话'
    if (!conversationId) {
      // 没有当前会话，创建一个新会话
      const { createConversation } = await import('@/db/conversations')
      conversationId = await createConversation(initialTitle)
      // 设置为当前会话并刷新会话列表
      conversationPlaceholders.set(conversationId, get().placeholderSequence)
      if (chat.tagId !== undefined) {
        agentSessionManager.rekey(`draft:${chat.tagId}`, `conversation:${conversationId}`)
      }
      useMcpStore.getState().promoteDraft(conversationId)
      set({ currentConversationId: conversationId })
      await get().initConversations()
    }

    const res = await insertChat({ ...chat, conversationId })
    if (res.lastInsertId) {
      const data: Chat = {
        id: res.lastInsertId,
        createdAt: Date.now(),
        ...chat,
        conversationId
      }
      if (get().currentConversationId === conversationId && !get().chats.some(item => item.id === data.id)) {
        set({ chats: [...get().chats, data] })
      }

      // 更新会话的消息数量和更新时间
      if (conversationId) {
        const { updateConversationMessageCount, updateConversationTime, saveGeneratedConversationTitle } = await import('@/db/conversations')
        await updateConversationMessageCount(conversationId, 1, preserveOrder)
        if (!preserveOrder) await updateConversationTime(conversationId)
        await get().initConversations()

        // 仅为本次发送新建的会话拟标题，不阻塞首轮回复，也不覆盖已有会话的名称。
        if (firstText && generateTitle) {
          const created = get().conversations.find(item => item.id === conversationId)
          if (created?.title === initialTitle && created.messageCount === 1) {
            void generateTitle(firstText).then(async title => {
              if (!title || title === initialTitle) return
              if (await saveGeneratedConversationTitle(created, data.id, title)) {
                await get().initConversations()
              }
            }).catch(() => {
              // 标题生成或回写失败时保留本地短标题。
            })
          }
        }
      }

      return data
    }
    return null
  },
  updateChat: (chat) => {
    const chats = get().chats
    if (!chats.some(item => item.id === chat.id)) return
    const newChats = chats.map(item => {
      if (item.id === chat.id) {
        // 合并更新，只覆盖非 undefined 的字段，保留已存在的字段（如 ragSources）
        const result = { ...item }
        for (const key in chat) {
          if ((chat as any)[key] !== undefined) {
            (result as any)[key] = (chat as any)[key]
          }
        }
        return result
      }
      return item
    })
    set({ chats: newChats })
  },
  saveChat: async (chat, isSave = false) => {
    // A background run can become visible while its response is being written.
    if (isSave && chat.id >= 0) {
      await updateChat(chat)
    }
    get().updateChat(chat)
  },
  deleteChat: async (id) => {
    const { chats, currentConversationId } = get()
    if (currentArchivedConversation(get()) || !chats.some(chat => chat.id === id)) return
    const newChats = chats.filter(item => item.id !== id)
    set({ chats: newChats })

    if (get().isTemporaryConversation) {
      return
    }

    await deleteChat(id)

    // 更新会话的消息数量
    if (currentConversationId) {
      const { deleteConversationCompactions } = await import('@/db/conversation-compactions')
      await deleteConversationCompactions(currentConversationId)
      const { updateConversationMessageCount } = await import('@/db/conversations')
      await updateConversationMessageCount(currentConversationId, -1)
      await get().initConversations()
    }
  },


  locale: locales[0],
  getLocale: async () => {
    const store = await Store.load('store.json');
    const res = (await store.get<string>('note_locale')) || locales[0]
    set({ locale: res })
  },
  setLocale: async (locale) => {
    set({ locale })
    const store = await Store.load('store.json');
    await store.set('note_locale', locale)
  },

  // 兼容旧代码：clearChats 现在会清空当前会话的聊天记录
  clearChats: async (tagId) => {
    if (currentArchivedConversation(get())) return
    const { currentConversationId, isTemporaryConversation, chats } = get()
    set({ chats: [] })
    // 清空聊天记录时同步清理 Agent 状态
    get().resetAgentState()
    get().clearMcpToolCalls()
    get().clearPendingQuote()
    get().clearEditorSelectionQuote()

    if (isTemporaryConversation) {
      return
    }

    // 更新会话的消息数量
    if (currentConversationId) {
      // 获取当前消息数量
      const count = chats.length

      // 删除数据库中的记录
      await clearChatsByConversationId(currentConversationId)
      const { deleteConversationCompactions } = await import('@/db/conversation-compactions')
      await deleteConversationCompactions(currentConversationId)

      const { updateConversationMessageCount } = await import('@/db/conversations')
      await updateConversationMessageCount(currentConversationId, -count)
      await get().initConversations()
    } else {
      // 兼容旧代码：如果没有 conversationId，使用 tagId
      await clearChatsByTagId(tagId)
    }
  },

  updateInsert: async (id) => {
    if (!get().isTemporaryConversation) {
      await updateChatsInsertedById(id)
    }
    const chats = get().chats
    const newChats = chats.map(item => {
      if (item.id === id) {
        item.inserted = true
      }
      return item
    })
    set({ chats: newChats })
  },

  // 同步
  syncState: false,
  setSyncState: (syncState) => {
    set({ syncState })
  },
  lastSyncTime: '',
  setLastSyncTime: (lastSyncTime) => {
    set({ lastSyncTime })
  },
  uploadChats: async () => {
    set({ syncState: true })
    try {
      const { uploadConversations } = await import('@/lib/sync/conversation-sync')
      const { runIndexedDataSyncWrite } = await import('@/lib/sync/auto-data-sync-queue')
      return await runIndexedDataSyncWrite('conversations', uploadConversations)
    } finally {
      set({ syncState: false })
    }
  },
  // MCP 工具调用记录
  mcpToolCalls: [],

  addMcpToolCall: (toolCall: McpToolCall) => {
    const mcpToolCalls = get().mcpToolCalls
    set({ mcpToolCalls: [...mcpToolCalls, toolCall] })
  },

  updateMcpToolCall: (id: string, updates: Partial<McpToolCall>) => {
    const mcpToolCalls = get().mcpToolCalls.map(call =>
      call.id === id ? { ...call, ...updates } : call
    )
    set({ mcpToolCalls })
  },

  getMcpToolCallsByChatId: (chatId: number) => {
    return get().mcpToolCalls.filter(call => call.chatId === chatId)
  },

  clearMcpToolCalls: () => {
    set({ mcpToolCalls: [] })
  },

  downloadChats: async () => {
    set({ syncState: true })
    try {
      const { downloadConversations } = await import('@/lib/sync/conversation-sync')
      const { runDirectDataSync } = await import('@/lib/sync/auto-data-sync-queue')
      await runDirectDataSync('conversations', downloadConversations)
      return get().chats
    } finally {
      set({ syncState: false })
    }
  },

  // === 新增：会话管理方法 ===
  currentConversationId: null,
  placeholderSequence: 0,
  conversations: [],
  isTemporaryConversation: false,

  initConversations: async () => {
    const request = ++conversationListRequest
    const { getAllConversations } = await import('@/db/conversations')
    const conversations = await getAllConversations()
    // Background replies can refresh the list concurrently with an archive or restore.
    if (request < appliedConversationListRequest) return
    appliedConversationListRequest = request
    set({ conversations })
    const schedules = useChatScheduleStore.getState()
    if (schedules.plans.size) {
      const bySyncId = new Map(conversations.map(item => [item.syncId, item]))
      if (Array.from(schedules.plans.values()).some(plan => {
        const conversation = bySyncId.get(plan.syncId)
        return !conversation || (conversation.archivedAt != null && plan.enabled)
      })) await schedules.refresh()
    }
  },

  createConversation: async (title = '新对话') => {
    const { createConversation: createConv } = await import('@/db/conversations')
    const id = await createConv(title)
    // 设置为当前会话并刷新会话列表
    conversationPlaceholders.set(id, ++placeholderSequence)
    set({ ...activateAgent(get(), id), chats: [], placeholderSequence, isTemporaryConversation: false, reasoningOverride: null })
    await get().initConversations()
    return id
  },

  switchConversation: async (id: number, shouldActivate, onActivated) => {
    // A user selection can overtake an automatic restore, before either read finishes.
    const request = ++conversationSwitchRequest
    const previousConversationId = get().currentConversationId
    const target = get().conversations.find(item => item.id === id)
    if (previousConversationId && previousConversationId !== id) {
      const { scheduleConversationMemoryExtraction } = await import('@/lib/memory/auto-memory')
      scheduleConversationMemoryExtraction(previousConversationId)
    }
    const data = await getChatsByConversation(id)
    if (request !== conversationSwitchRequest || (shouldActivate && !shouldActivate())) return
    // 加载期间已删除的对话不能再成为当前会话。
    if (target && !get().conversations.some(item => item.id === id && item.syncId === target.syncId)) return
    set({
      ...activateAgent(get(), id),
      placeholderSequence: conversationPlaceholders.get(id) ?? 0,
      reasoningOverride: previousConversationId === id ? get().reasoningOverride : null,
      chats: data,
      isTemporaryConversation: false,
      pendingQuote: null,
      editorSelectionQuote: null,
    })
    onActivated?.()

    // A normal switch already has both the header and the messages. Only
    // repair a stale count after showing the conversation.
    if (target?.messageCount !== data.length) {
      try {
        if (!agentSessionManager.get(`conversation:${id}`)?.isStreaming) {
          const { syncConversationMessageCount } = await import('@/db/conversations')
          await syncConversationMessageCount(id)
        }
        await get().initConversations()
      } catch (error) {
        console.warn('Could not refresh the conversation message count', error)
      }
    }
  },

  updateConversationTitle: async (id: number, title: string) => {
    const { updateConversationTitle: updateTitle } = await import('@/db/conversations')
    await updateTitle(id, title)
    // 刷新会话列表
    await get().initConversations()
  },

  setConversationArchived: async (id, archived) => {
    const { setConversationArchived } = await import('@/db/conversations')
    // 归档只更改列表归属，当前正在查看的消息、队列和确认请求都保持原状。
    await setConversationArchived(id, archived)
    await get().initConversations()
  },

  deleteArchivedConversation: async id => {
    const { deleteArchivedConversation } = await import('@/db/conversations')
    const state = get()
    const conversation = state.conversations.find(item => item.id === id)
    if (conversation?.archivedAt == null) throw new Error('CONVERSATION_NOT_ARCHIVED')
    const session = agentSessionManager.get(`conversation:${id}`)
    if (session?.isStreaming || session?.pendingMessages.length || isActiveTask(agentSessionManager.getTasks().get(id))
      || state.getAgentState(id).isRunning || (state.currentConversationId === id && state.loading)
      || useChatScheduleStore.getState().plans.get(conversation.syncId)?.running) {
      throw new Error('CONVERSATION_BUSY')
    }
    await deleteArchivedConversation(conversation)
    conversationPlaceholders.delete(id)
    agentSessionManager.dispose(`conversation:${id}`)
    // 较早发起的列表查询不能再把这条记录带回来。只清空仍在查看的目标会话。
    appliedConversationListRequest = ++conversationListRequest
    set(current => {
      const conversations = current.conversations.filter(item => item.syncId !== conversation.syncId)
      const backgroundAgents = new Map(current.backgroundAgents)
      backgroundAgents.delete(id)
      const changes = { conversations, backgroundAgents }
      if (current.currentConversationId !== id) return changes
      return {
        ...activateAgent(current, null),
        ...changes,
        placeholderSequence: ++placeholderSequence,
        chats: [],
        isTemporaryConversation: false,
        reasoningOverride: null,
        pendingQuote: null,
        editorSelectionQuote: null,
        agentAutoApproveConversationId: null,
        agentAutoApproveRuntimeScriptKey: null,
        mcpToolCalls: [],
      }
    })
    // 删除已提交，刷新失败不能把它误报为删除失败。
    await get().initConversations().catch(error => console.warn('Unable to refresh deleted conversation', error))
  },

  toggleConversationPin: async (id: number) => {
    const { toggleConversationPin: togglePin } = await import('@/db/conversations')
    const isPinned = await togglePin(id)
    // 刷新会话列表
    await get().initConversations()
    return isPinned
  },

  startNewConversation: async () => {
    const { currentConversationId } = get()
    if (currentConversationId) {
      const { scheduleConversationMemoryExtraction } = await import('@/lib/memory/auto-memory')
      scheduleConversationMemoryExtraction(currentConversationId)
    }

    // 如果当前会话无消息，删除它（从数据库查询最新状态）
    if (currentConversationId) {
      const { getConversation } = await import('@/db/conversations')
      const currentConv = await getConversation(currentConversationId)
      if (currentConv && !currentConv.archivedAt && currentConv.messageCount === 0
        && !(await getChatsByConversation(currentConversationId)).length
        && !await hasChatSchedule(currentConv.syncId)
        && !agentSessionManager.get(`conversation:${currentConversationId}`)?.isStreaming) {
        // 空会话，直接删除
        const { deleteConversation: deleteConv } = await import('@/db/conversations')
        await deleteConv(currentConversationId)
        conversationPlaceholders.delete(currentConversationId)
      }
      // 刷新会话列表
      await get().initConversations()
    }

    // 清空聊天，不立即创建新会话
    // 等到用户发送第一条消息时才创建会话
    set({
      ...activateAgent(get(), null),
      placeholderSequence: ++placeholderSequence,
      chats: [],
      isTemporaryConversation: false,
      reasoningOverride: null,
      pendingQuote: null,
      editorSelectionQuote: null,
      agentAutoApproveConversationId: null,
      agentAutoApproveRuntimeScriptKey: null
    })
    get().clearMcpToolCalls()
  },

  startTemporaryConversation: () => {
    set({
      ...activateAgent(get(), null),
      placeholderSequence: ++placeholderSequence,
      chats: [],
      isTemporaryConversation: true,
      reasoningOverride: null,
      pendingQuote: null,
      editorSelectionQuote: null,
      agentAutoApproveConversationId: null,
      agentAutoApproveRuntimeScriptKey: null,
    })
    get().clearMcpToolCalls()
  },
}))

useChatStore.subscribe((state, previous) => {
  if (state.currentConversationId !== previous.currentConversationId) {
    agentSessionManager.setVisibleConversation(state.currentConversationId)
  }
  // New conversations receive their ID before their first message reaches the list.
  if (!state.currentConversationId || state.isTemporaryConversation
    || (state.currentConversationId === previous.currentConversationId && state.conversations === previous.conversations)) return
  const current = state.conversations.find(item => item.id === state.currentConversationId)
  if (!current?.syncId || current.archivedAt != null || !current.messageCount) return
  try {
    if (window.localStorage.getItem(LAST_CONVERSATION_KEY) !== current.syncId) {
      window.localStorage.setItem(LAST_CONVERSATION_KEY, current.syncId)
    }
  } catch {
    // Remembering the selection is optional and must not interrupt chat updates.
  }
})

export default useChatStore
