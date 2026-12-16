import { mcpIntegration } from './integration'
import { recordEvent } from './diagnostics'
import { useMcpStore } from '@/stores/mcp'

/**
 * 初始化 MCP
 * 在应用启动时调用
 */
const subscriptions: Array<() => void> = []
export async function initMcp() {
  try {
    // 加载 MCP 数据
    await useMcpStore.getState().initMcpData()
    
    const [{ default: chat }, { default: settings }] = await Promise.all([import('@/stores/chat'), import('@/stores/setting')])
    const scope = () => useMcpStore.getState().setScope(settings.getState().workspacePath, chat.getState().currentConversationId)
    scope()
    if (!subscriptions.length) {
      subscriptions.push(chat.subscribe((state, old) => {
        if (old.currentConversationId !== state.currentConversationId) scope()
      }), settings.subscribe((state, old) => {
        if (old.workspacePath !== state.workspacePath) scope()
      }), useMcpStore.subscribe((state, old) => {
        if (state.servers !== old.servers) void mcpIntegration.connectEnabledServers()
      }))
      window.addEventListener('pagehide', cleanupMcp, { once: true })
    }
    await mcpIntegration.connectEnabledServers()
  } catch (error) {
    recordEvent('NoteGen', 'mcp/init', undefined, error)
  }
}

/**
 * 清理 MCP 资源
 * 在应用关闭时调用
 */
export async function cleanupMcp() {
  try {
    subscriptions.splice(0).forEach(unsubscribe => unsubscribe())
    await mcpIntegration.cleanup()
    // MCP 清理成功
  } catch {
    // 静默处理清理错误
  }
}
