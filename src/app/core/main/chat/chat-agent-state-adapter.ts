import useChatStore from '@/stores/chat'
import type { AgentStateAdapter } from '@/lib/agent/agent-state-adapter'

export function createChatAgentStateAdapter(owner: { conversationId?: number }): AgentStateAdapter {
  const getState = () => useChatStore.getState().getAgentState(owner.conversationId ?? null)
  const setState: AgentStateAdapter['setState'] = state =>
    useChatStore.getState().setAgentState(state, owner.conversationId ?? null)
  return {
    getState,
    reset: () => useChatStore.getState().resetAgentState(owner.conversationId ?? null),
    setState,
    upsertToolCall: call => {
      const { toolCalls } = getState()
      setState({
        toolCalls: toolCalls.some(item => item.id === call.id)
          ? toolCalls.map(item => item.id === call.id ? { ...item, ...call } : item)
          : [...toolCalls, call],
      })
    },
  }
}
