import { AgentSessionController } from './agent-session'
import type { AgentRunStatus } from './types'

export interface ConversationTask {
  automatic?: boolean
  status: AgentRunStatus
  pending: number
  unread?: boolean
}

export function needsAttention(task?: ConversationTask) {
  return task?.status === 'waiting_approval' || task?.status === 'waiting_answer'
}

export function isActiveTask(task?: ConversationTask) {
  return !!task && (task.pending > 0 || !['idle', 'stopped', 'completed', 'failed'].includes(task.status))
}

function conversationIdFor(sessionId: string) {
  return sessionId.startsWith('conversation:') ? Number(sessionId.slice('conversation:'.length)) : undefined
}

class AgentSessionManager {
  private readonly sessions = new Map<string, AgentSessionController<unknown>>()
  private tasks = new Map<number, ConversationTask>()
  private readonly listeners = new Set<() => void>()
  private visibleId: number | null = null

  setVisibleConversation(id: number | null) {
    this.visibleId = id
    const task = id && this.tasks.get(id)
    if (id && task && task.unread) this.publish(id, { ...task, unread: false })
  }

  getTasks = (): ReadonlyMap<number, ConversationTask> => this.tasks

  subscribeTasks = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // Publish only task transitions, never token-by-token model output.
  private publish(id: number, task?: ConversationTask) {
    const previous = this.tasks.get(id)
    if (previous?.status === task?.status && previous?.pending === task?.pending && previous?.unread === task?.unread
      && previous?.automatic === task?.automatic) return
    this.tasks = new Map(this.tasks)
    if (task) this.tasks.set(id, task)
    else this.tasks.delete(id)
    this.listeners.forEach(listener => listener())
  }

  setStatus(id: number, status: AgentRunStatus) {
    const session = this.sessions.get(`conversation:${id}`)
    if (!session) return
    session.status = status
    if (status === 'idle') return this.publish(id)
    // The runtime reports completion before the response has been saved.
    if (session.isStreaming && (status === 'completed' || status === 'failed' || status === 'stopped')) return
    const unread = id !== this.visibleId && ((status === 'completed' && !session.quietCompletion) || status === 'failed')
    this.publish(id, { status, pending: this.tasks.get(id)?.pending ?? 0, unread, automatic: session.automatic })
  }

  getOrCreate<TRequest>(sessionId: string) {
    const existing = this.sessions.get(sessionId)
    if (existing) return existing as unknown as AgentSessionController<TRequest>

    const session = new AgentSessionController<TRequest>()
    session.conversationId = conversationIdFor(sessionId)
    this.sessions.set(sessionId, session as unknown as AgentSessionController<unknown>)
    session.subscribe(event => {
      const id = session.conversationId
      if (!id) return
      const task = this.tasks.get(id)
      if (event.type === 'queue_changed') {
        if (task) this.publish(id, { ...task, pending: event.pending })
      } else if (event.isStreaming) {
        this.setStatus(id, 'preparing_context')
      } else if (task) {
        const status = session.status
        this.setStatus(id, session.isStopRequested ? 'stopped'
          : status === 'completed' || status === 'stopped' ? status : 'failed')
      }
    })
    return session
  }

  get(sessionId: string) {
    return this.sessions.get(sessionId)
  }

  rekey(currentSessionId: string, nextSessionId: string) {
    if (currentSessionId === nextSessionId) return this.sessions.get(currentSessionId)
    const session = this.sessions.get(currentSessionId)
    if (!session) return this.sessions.get(nextSessionId)

    const existing = this.sessions.get(nextSessionId)
    if (existing && existing !== session) {
      if (existing.isStreaming || existing.pendingMessages.length > 0) return existing
      existing.dispose()
    }

    this.sessions.delete(currentSessionId)
    this.sessions.set(nextSessionId, session)
    session.conversationId = conversationIdFor(nextSessionId)
    if (session.conversationId && session.isStreaming) {
      session.status = 'preparing_context'
      this.publish(session.conversationId, { status: session.status, pending: session.pendingMessages.length })
    }
    return session
  }

  dispose(sessionId: string) {
    const session = this.sessions.get(sessionId)
    session?.dispose()
    this.sessions.delete(sessionId)
    if (session?.conversationId) this.publish(session.conversationId)
  }

  disposeAll() {
    for (const sessionId of this.sessions.keys()) this.dispose(sessionId)
  }
}

export const agentSessionManager = new AgentSessionManager()
