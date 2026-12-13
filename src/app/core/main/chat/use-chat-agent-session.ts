"use client"

import { agentSessionManager } from "@/lib/agent/agent-session-manager"
import useChatStore from "@/stores/chat"
import useTagStore from "@/stores/tag"
import type { AgentRequestSnapshot } from "./agent-session-context"

export function useChatAgentSession() {
  const currentConversationId = useChatStore(state => state.currentConversationId)
  const currentTagId = useTagStore(state => state.currentTagId)
  const sessionId = currentConversationId === null
    ? `draft:${currentTagId}`
    : `conversation:${currentConversationId}`
  return { session: agentSessionManager.getOrCreate<AgentRequestSnapshot>(sessionId), sessionId }
}
