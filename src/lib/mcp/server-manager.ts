import { recordEvent, sanitizeMcpError } from './diagnostics'
import { isMobileDevice } from '@/lib/check'
import type { Incoming } from './transport'

import { MCPClient } from './client'
import { listen } from '@tauri-apps/api/event'
import { useMcpStore } from '@/stores/mcp'
import type {
  MCPServerConfig,
  MCPTool,
  MCPResource,
  MCPResourceTemplate,
  MCPReadResourceResult,
  CallToolResult,
} from './types'

interface MCPBatchTestResult {
  total: number
  success: number
  failed: number
  results: Array<{
    serverId: string
    success: boolean
  }>
}

export interface MCPConnectionTestResult {
  success: boolean
  error?: string
}

/**
 * MCP 服务器管理器
 * 管理多个 MCP 服务器的连接和工具调用
 */
export class MCPServerManager {
  private static instance: MCPServerManager
  private clients: Map<string, MCPClient> = new Map()
  private eventSetup?: Promise<void>
  
  private constructor() {}
  
  static getInstance(): MCPServerManager {
    if (!MCPServerManager.instance) {
      MCPServerManager.instance = new MCPServerManager()
    }
    return MCPServerManager.instance
  }

  private paused = new Set<string>()
  private pending = new Map<string, Promise<void>>()
  private retries = new Map<string, { timer: number; count: number }>()

  private find(transportId: string) {
    return [...this.clients].find(([, client]) => client.transportId === transportId)
  }

  private ensureEventListeners() {
    return this.eventSetup ??= Promise.all([
      listen<{serverId: string; message: Incoming}>('mcp://notification', ({ payload }) => {
        this.find(payload.serverId)?.[1].handleEvent(payload.message)
      }),
      listen<{serverId: string; error?: string}>('mcp://closed', ({ payload }) => {
        const found = this.find(payload.serverId)
        if (!found) return
        const [id, client] = found
        this.clients.delete(id)
        // A retry must not join the handshake of the transport that just closed.
        this.pending.delete(id)
        void client.disconnect()
        this.failed(id, payload.error || 'Connection closed')
      }),
    ]).then(() => undefined)
  }

  private failed(id: string, cause: unknown) {
    const store = useMcpStore.getState()
    const server = store.servers.find(s => s.id === id)
    if (!server?.enabled || this.paused.has(id)) return
    const error = sanitizeMcpError(cause)
    const auth = /HTTP (401|403)/.test(error)
    const count = (this.retries.get(id)?.count ?? 0) + 1
    const delay = Math.min(30000, 1000 * 2 ** (count - 1))
    const retry = !auth && count <= 5 && !/not found|No such file|Unsupported MCP/i.test(error)
    store.setServerState(id, { id, status: auth ? 'needs_auth' : 'error', tools: [], resources: [], error,
      retryAt: retry ? Date.now() + delay : undefined })
    recordEvent(server.name, 'connection', undefined, error)
    if (retry) {
      const timer = window.setTimeout(() => {
        const latest = useMcpStore.getState().servers.find(s => s.id === id)
        if (latest?.enabled) void this.connectServer(latest).catch(() => undefined)
      }, delay)
      this.retries.set(id, { timer, count })
    } else {
      // No timer is outstanding. Let the next request try again.
      this.retries.delete(id)
    }
  }

  private async message(id: string, client: MCPClient, event: Incoming) {
    const store = useMcpStore.getState()
    const state = store.getServerState(id)
    if (!state || state.status !== 'connected') return
    try {
      const patch: Partial<typeof state> = {}
      if (event.method === 'notifications/tools/list_changed') patch.tools = await client.listTools()
      else if (event.method === 'notifications/resources/list_changed') patch.resources = await client.listResources()
      else if (event.method === 'notifications/progress') {
        const params = event.params ?? {}
        patch.progress = { value: Number(params.progress), total: Number(params.total) || undefined,
          message: typeof params.message === 'string' ? sanitizeMcpError(params.message) : undefined }
      } else return
      if (this.clients.get(id) === client) store.setServerState(id, { ...store.getServerState(id)!, ...patch })
    } catch (error) { recordEvent(id, event.method, undefined, error) }
  }

  connectServer(config: MCPServerConfig): Promise<void> {
    const { id } = config
    if (!config.enabled || (config.type === 'stdio' && isMobileDevice())) return Promise.resolve()
    this.paused.delete(id)
    const existing = this.pending.get(id)
    if (existing) return existing
    if (this.clients.has(id)) return Promise.resolve()
    window.clearTimeout(this.retries.get(id)?.timer)
    const client = new MCPClient(config)
    client.onMessage = event => { void this.message(id, client, event) }
    this.clients.set(id, client)
    const task = this.connect(config, client).finally(() => {
      if (this.pending.get(id) === task) this.pending.delete(id)
    })
    this.pending.set(id, task)
    return task
  }

  private async connect(config: MCPServerConfig, client: MCPClient) {
    const { id } = config
    const start = Date.now()
    const store = useMcpStore.getState()
    store.setServerState(id, { id, status: 'connecting', tools: [], resources: [] })
    try {
      await this.ensureEventListeners()
      if (this.clients.get(id) !== client) return
      await client.connect()
      if (this.clients.get(id) !== client) return await client.disconnect()
      const initialized = await client.initialize()
      const tools = await client.listTools()
      const resources = await client.listResources().catch(error => {
        recordEvent(config.name, 'resources/list', undefined, error)
        return []
      })
      if (this.clients.get(id) !== client) return
      this.retries.delete(id)
      recordEvent(config.name, 'connected', start)
      store.setServerState(id, { id, status: 'connected', tools, resources, connectedAt: Date.now(),
        protocolVersion: initialized.protocolVersion, capabilities: initialized.capabilities, instructions: initialized.instructions })
    } catch (error) {
      if (this.clients.get(id) === client) {
        this.clients.delete(id)
        await client.disconnect()
        if (this.pending.has(id) && !this.clients.has(id)) this.failed(id, error)
      }
      throw new Error(sanitizeMcpError(error))
    }
  }

  async disconnectServer(id: string) {
    this.paused.add(id)
    window.clearTimeout(this.retries.get(id)?.timer)
    this.retries.delete(id)
    const client = this.clients.get(id)
    this.clients.delete(id)
    this.pending.delete(id)
    useMcpStore.getState().setServerState(id, { id, status: 'disconnected', tools: [], resources: [] })
    await client?.disconnect()
  }

  async reconnectServer(config: MCPServerConfig) {
    await this.disconnectServer(config.id)
    await this.connectServer(config)
  }

  async connectEnabledServers(servers: MCPServerConfig[]) {
    // Callers supply the startup list or the sending conversation's selection.
    const queue = servers.filter(server => server.enabled)
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, async () => {
      while (queue.length) {
        const id = queue.shift()?.id
        const latest = useMcpStore.getState().servers.find(s => s.id === id)
        if (!latest?.enabled || this.paused.has(latest.id)) continue
        if (this.retries.has(latest.id) && !this.pending.has(latest.id)) continue
        await this.connectServer(latest).catch(() => undefined)
      }
    }))
  }

  getClient(id: string) { return this.clients.get(id) }

  /**
   * 获取服务器的所有工具
   */
  getServerTools(serverId: string): MCPTool[] {
    const store = useMcpStore.getState()
    const state = store.getServerState(serverId)
    const server = store.servers.find(s => s.id === serverId)
    return server?.enabled && state?.status === 'connected'
      ? state.tools.filter(tool => server.toolPolicy?.[tool.name] !== 'disabled') : []
  }
  
  /**
   * 获取所有已连接服务器的工具
   */
  getAllTools(): Map<string, MCPTool[]> {
    const store = useMcpStore.getState()
    const toolsMap = new Map<string, MCPTool[]>()
    
    for (const server of store.servers) {
      if (server.enabled) {
        const state = store.getServerState(server.id)
        if (state?.status === 'connected') {
          toolsMap.set(server.id, this.getServerTools(server.id))
        }
      }
    }
    
    return toolsMap
  }
  
  /**
   * 调用工具
   */
  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<CallToolResult> {
    const client = this.clients.get(serverId)
    if (!client) {
      throw new Error(`Server ${serverId} is not connected`)
    }
    
    if (!this.getServerTools(serverId).some(tool => tool.name === toolName)) throw new Error('MCP tool unavailable')
    const start = Date.now()
    const serverName = useMcpStore.getState().servers.find(server => server.id === serverId)?.name ?? serverId
    try {
      const result = await client.callTool(toolName, args, signal)
      recordEvent(serverName, toolName, start, result.isError ? 'Tool error' : undefined)
      return result
    } catch (error) {
      if (this.clients.get(serverId) === client && /HTTP (401|403|5\d\d)|error sending request/i.test(String(error))) {
        this.clients.delete(serverId)
        this.failed(serverId, error)
        void client.disconnect()
      }
      const uncertain = signal?.aborted || /abort|timed out|timeout|connection closed/i.test(String(error))
      const detail = uncertain ? 'Request interrupted. Verify any changes before retrying.' : sanitizeMcpError(error)
      recordEvent(serverName, toolName, start, detail)
      throw new Error(detail)
    } finally {
      const store = useMcpStore.getState()
      const state = store.getServerState(serverId)
      if (state?.progress && this.clients.get(serverId) === client) store.setServerState(serverId, { ...state, progress: undefined })
    }
  }
  
  /**
   * 获取服务器资源
   */
  getServerResources(serverId: string): MCPResource[] {
    const store = useMcpStore.getState()
    const state = store.getServerState(serverId)
    return state?.status === 'connected' && store.servers.some(s => s.id === serverId && s.enabled) ? state.resources : []
  }
  
  /**
   * 读取资源
   */
  async listResourceTemplates(serverId: string): Promise<MCPResourceTemplate[]> {
    const client = this.clients.get(serverId)
    if (!client) throw new Error(`Server ${serverId} is not connected`)
    return await client.listResourceTemplates()
  }

  async readResource(serverId: string, uri: string, signal?: AbortSignal): Promise<MCPReadResourceResult> {
    const client = this.clients.get(serverId)
    if (!client) {
      throw new Error(`Server ${serverId} is not connected`)
    }
    
    return await client.readResource(uri, signal)
  }
  
  /**
   * 断开所有服务器
   */
  async disconnectAll(): Promise<void> {
    const promises = Array.from(new Set([...this.clients.keys(), ...this.retries.keys()])).map(id =>
      this.disconnectServer(id)
    )
    await Promise.all(promises)
  }
  
  /**
   * 测试服务器连接
   * 注意：测试时不会更新 store 中的服务器状态
   */
  async testConnectionDetailed(config: MCPServerConfig): Promise<MCPConnectionTestResult> {
    if (config.type === 'stdio' && isMobileDevice()) return { success: false, error: 'HTTP only' }
    const testConfig: MCPServerConfig = {
      ...config,
      id: `mcp-test-${config.id}-${Date.now()}`,
    }
    const client = new MCPClient(testConfig)
    try {
      await client.connect()
      const initialized = await client.initialize()
      if (initialized.capabilities.tools) await client.listTools()
      if (initialized.capabilities.resources) await client.listResources()
      return { success: true }
    } catch (error) {
      const sanitizedError = sanitizeMcpError(error)
      console.error('MCP connection test failed:', sanitizedError)
      return { success: false, error: sanitizedError }
    } finally {
      try {
        await client.disconnect()
      } catch {
        // The connection may have failed before a transport was created.
      }
    }
  }

  async testConnection(config: MCPServerConfig): Promise<boolean> {
    return (await this.testConnectionDetailed(config)).success
  }

  async testConnections(configs: MCPServerConfig[]): Promise<MCPBatchTestResult> {
    const results: MCPBatchTestResult['results'] = []
    const queue = [...configs]
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, async () => {
      let config
      while ((config = queue.shift())) {
        results.push({ serverId: config.id, success: await this.testConnection(config) })
      }
    }))

    const success = results.filter(result => result.success).length

    return {
      total: results.length,
      success,
      failed: results.length - success,
      results,
    }
  }
}

// 导出单例
export const mcpServerManager = MCPServerManager.getInstance()
