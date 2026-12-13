'use client'

import { useSyncExternalStore } from 'react'
import { agentSessionManager } from '@/lib/agent/agent-session-manager'

export function useConversationTasks() {
  return useSyncExternalStore(
    agentSessionManager.subscribeTasks,
    agentSessionManager.getTasks,
    agentSessionManager.getTasks,
  )
}
