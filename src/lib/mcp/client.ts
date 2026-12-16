import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { readReply, streamHttp, type Incoming } from './transport'
import { recordEvent } from './diagnostics'
import { useMcpStore } from '@/stores/mcp'
import { refreshAuthorization } from './oauth'
import type {
  MCPServerConfig,
  JSONRPCRequest,
  JSONRPCResponse,
  InitializeResult,
  MCPTool,
  MCPResource,
  MCPResourceTemplate,
  MCPReadResourceResult,
  CallToolResult,
} from './types'

/**
 * MCP 客户端
 * 支持 stdio 和 HTTP 两种传输协议
 */
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export class MCPClient {
  readonly transportId = crypto.randomUUID()
  private lifetime = new AbortController()
  private initializing?: Promise<InitializeResult>
  private refreshing?: Promise<void>
  onMessage?: (message: Incoming) => void
  private config: MCPServerConfig
  private requestId = 0
  private isInitialized = false
  private initializeResult?: InitializeResult
  private readonly defaultTimeout: number
  private sessionId?: string
  private readonly running = new Set<number | string>()
  
  constructor(config: MCPServerConfig) {
    this.config = config
    this.defaultTimeout = Math.min(600000, Math.max(1000, config.timeout ?? 30_000))
  }
  
  /**
   * 连接到 MCP 服务器
   */
  async connect(): Promise<void> {
    if (this.config.type === 'stdio') {
      await this.connectStdio()
    } else {
      await this.connectHttp()
    }
  }
  
  /**
   * 连接 stdio 服务器
   */
  private async connectStdio(): Promise<void> {
    try {
      await invoke('start_mcp_stdio_server', {
        serverId: this.transportId,
        command: useMcpStore.getState().runtimePaths[this.config.command ?? ''] || this.config.command,
        args: this.config.args || [],
        env: this.config.env || {},
      })
    } catch (error) {
      throw new Error(`Failed to start stdio server: ${error}`)
    }
  }
  
  /**
   * 连接 HTTP 服务器
   */
  private async connectHttp(): Promise<void> {
    // HTTP 连接不需要特殊的启动过程
    // 只需要验证 URL 是否可访问
    if (!this.config.url) {
      throw new Error('HTTP server URL is required')
    }
  }
  
  /**
   * 初始化协议
   */
  async initialize(): Promise<InitializeResult> {
    if (this.isInitialized && this.initializeResult) return this.initializeResult

    return this.initializing ??= this.handshake().finally(() => { this.initializing = undefined })
  }

  private async handshake() {
    const response = await this.sendRequest<InitializeResult>('initialize', {
      protocolVersion: versions[0],
      capabilities: {},
      clientInfo: {
        name: 'note-gen',
        version: await getVersion(),
      },
    })
    
    if (!versions.includes(response.protocolVersion)) throw new Error('Unsupported MCP protocol version: ' + response.protocolVersion)
    this.initializeResult = response
    await this.sendNotification('notifications/initialized')
    this.isInitialized = true
    return response
  }
  
  /**
   * 列出可用工具
   */
  async listTools(): Promise<MCPTool[]> {
    const initialized = await this.initialize()
    if (!initialized.capabilities.tools) return []
    return this.collectPages<MCPTool>('tools/list', 'tools')
  }
  
  /**
   * 调用工具
   */
  async callTool(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<CallToolResult> {
    if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError')
    if (!this.isInitialized) {
      await this.initialize()
    }
    
    const response = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    }, signal)
    
    const result = response as CallToolResult
    if (!Array.isArray(result?.content) && !result?.structuredContent) throw new Error('Invalid MCP tool result')
    return result
  }
  
  /**
   * 列出资源
   */
  async listResources(): Promise<MCPResource[]> {
    const initialized = await this.initialize()
    if (!initialized.capabilities.resources) return []
    return this.collectPages<MCPResource>('resources/list', 'resources')
  }
  
  /**
   * 读取资源
   */
  async listResourceTemplates(): Promise<MCPResourceTemplate[]> {
    const initialized = await this.initialize()
    if (!initialized.capabilities.resources) return []
    return this.collectPages<MCPResourceTemplate>('resources/templates/list', 'resourceTemplates')
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<MCPReadResourceResult> {
    if (!this.isInitialized) {
      await this.initialize()
    }
    
    return await this.sendRequest<MCPReadResourceResult>('resources/read', { uri }, signal)
  }
  
  /**
   * 断开连接
   */
  async disconnect(): Promise<void> {
    this.lifetime.abort()
    if (this.config.url && this.sessionId) {
      const response = await streamHttp(this.config.url, this.getHttpHeaders(), null, AbortSignal.timeout(2500)).catch(() => undefined)
      await response?.body?.cancel().catch(() => undefined)
    }
    if (this.config.type === 'stdio') {
      try {
        await invoke('stop_mcp_server', { serverId: this.transportId })
      } catch {
        // 静默处理错误
      }
    }
    this.isInitialized = false
    this.initializeResult = undefined
    this.sessionId = undefined
  }
  
  /**
   * 发送 JSON-RPC 请求
   */
  private async sendRequest<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    const request: JSONRPCRequest = {
      jsonrpc: '2.0',
      id: ++this.requestId,
      method,
      params,
    }
    
    const start = Date.now()
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = window.setTimeout(() => controller.abort(new Error('MCP timeout: ' + this.defaultTimeout + 'ms')), this.defaultTimeout)
    const active = controller.signal
    this.running.add(request.id)
    const cancel = () => {
      if (this.config.type === 'stdio') {
        void invoke('cancel_mcp_message', { serverId: this.transportId, requestId: String(request.id) }).catch(() => undefined)
      }
      if (method !== 'initialize' && !this.lifetime.signal.aborted) {
        void this.sendNotification('notifications/cancelled', { requestId: request.id }).catch(() => undefined)
      }
    }
    try {
      signal?.throwIfAborted()
      this.lifetime.signal.throwIfAborted()
      signal?.addEventListener('abort', abort, { once: true })
      this.lifetime.signal.addEventListener('abort', abort, { once: true })
      active.addEventListener('abort', cancel, { once: true })
      if (method === 'tools/call') request.params = { ...params as object, _meta: { progressToken: request.id } }
      const result = await Promise.race([
        this.config.type === 'stdio' ? this.sendStdioRequest<T>(request) : this.sendHttpRequest<T>(request, active),
        new Promise<never>((_, reject) => active.addEventListener('abort', () => reject(active.reason), { once: true })),
      ])
      recordEvent(this.config.name, method, start)
      return result
    } catch (error) {
      recordEvent(this.config.name, method, start, error)
      throw error
    } finally {
      this.running.delete(request.id)
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      this.lifetime.signal.removeEventListener('abort', abort)
      active.removeEventListener('abort', cancel)
    }
  }

  handleEvent(event: Incoming) {
    if (event.method === 'notifications/progress' && !this.running.has(event.params?.progressToken as number | string)) return
    this.onMessage?.(event)
  }

  async listPrompts() {
    if (!(await this.initialize()).capabilities.prompts) return []
    return this.collectPages<{ name: string; description?: string; arguments?: { name: string; required?: boolean }[] }>('prompts/list', 'prompts')
  }

  async getPrompt(name: string, args: Record<string, string>) {
    return this.sendRequest<{ messages: unknown[] }>('prompts/get', { name, arguments: args })
  }

  private async collectPages<T>(method: string, field: 'tools' | 'resources' | 'resourceTemplates' | 'prompts'): Promise<T[]> {
    const items: T[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined

    for (let page = 0; page < 1_000; page += 1) {
      const response = await this.sendRequest<Partial<Record<'tools' | 'resources' | 'resourceTemplates' | 'prompts', T[]>> & { nextCursor?: string }>(
        method,
        cursor ? { cursor } : {}
      )
      items.push(...(response[field] || []))
      if (!response.nextCursor) return items
      if (cursors.has(response.nextCursor)) throw new Error(`MCP ${method} returned a duplicate cursor`)
      cursors.add(response.nextCursor)
      cursor = response.nextCursor
    }
    throw new Error(`MCP ${method} exceeded the pagination limit`)
  }

  private async sendNotification(method: string, params: Record<string, unknown> = {}): Promise<void> {
    const notification = { jsonrpc: '2.0' as const, method, params }
    if (this.config.type === 'stdio') {
      await Promise.race([invoke('send_mcp_notification', {
        serverId: this.transportId,
        message: JSON.stringify(notification),
      }), new Promise<never>((_, reject) => AbortSignal.timeout(this.defaultTimeout)
        .addEventListener('abort', () => reject(new Error('MCP notification timeout')), { once: true }))])
      return
    }
    if (!this.config.url) throw new Error('HTTP server URL is required')
    const response = await streamHttp(this.config.url, this.getHttpHeaders(), JSON.stringify(notification), AbortSignal.timeout(this.defaultTimeout))
    await response.body?.cancel()
    if (!response.ok) throw new Error('MCP notification HTTP ' + response.status)
  }

  private async sendStdioRequest<T>(request: JSONRPCRequest): Promise<T> {
    try {
      const responseStr = await invoke<string>('send_mcp_message', {
        serverId: this.transportId,
        message: JSON.stringify(request),
        timeoutMs: this.defaultTimeout,
      })
      
      const response: JSONRPCResponse = JSON.parse(responseStr)
      
      if (response.id !== request.id || response.jsonrpc !== '2.0') throw new Error('Invalid MCP response')
      if (response.error) {
        throw new Error(response.error.message)
      }
      
      return response.result as T
    } catch (error) {
      throw new Error(`Stdio request failed: ${error}`)
    }
  }
  
  /**
   * 发送 HTTP 请求
   */
  private getHttpHeaders() {
    const customHeaders = Object.fromEntries(Object.entries(this.config.headers ?? {})
      .filter(([key]) => !/^(mcp-session-id|mcp-protocol-version|accept|content-type)$/i.test(key)))
    return {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.initializeResult?.protocolVersion ? { 'MCP-Protocol-Version': this.initializeResult.protocolVersion } : {}),
      ...customHeaders,
    }
  }

  private async sendHttpRequest<T>(request: JSONRPCRequest, signal: AbortSignal, retry = true): Promise<T> {
    const url = this.config.url
    if (!url) throw new Error('HTTP server URL is required')
    if (this.config.oauth?.refreshToken && (this.config.oauth.expiresAt ?? Infinity) <= Date.now() + 30000) {
      await this.refresh()
    }
    signal.throwIfAborted()
    const session = this.sessionId
    const response = await streamHttp(url, this.getHttpHeaders(), JSON.stringify(request), signal)
    if (response.status === 401 && retry && this.config.oauth?.refreshToken) {
      await this.refresh()
      return this.sendHttpRequest(request, signal, false)
    }
    if (response.status === 404 && session && retry && request.method !== 'initialize') {
      if (this.sessionId === session) {
        this.sessionId = undefined
        this.isInitialized = false
        this.initializeResult = undefined
      }
      await this.initialize()
      if (request.method === 'tools/call') throw new Error('MCP session restored. Check the previous operation before retrying.')
      return this.sendHttpRequest(request, signal, false)
    }
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const returnedSession = response.headers.get('mcp-session-id')
    if (returnedSession && request.method === 'initialize') this.sessionId = returnedSession
    const reply = await readReply(response, request.id, event => {
      if (event.id === undefined) this.handleEvent(event)
      else {
        const payload = event.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Unsupported method' } }
        void streamHttp(url, this.getHttpHeaders(), JSON.stringify({ jsonrpc: '2.0', id: event.id, ...payload }), AbortSignal.timeout(5000))
          .then(response => response.body?.cancel()).catch(() => undefined)
      }
    })
    if (reply.error) throw new Error(reply.error.message)
    return reply.result as T
  }

  private refresh() {
    return this.refreshing ??= refreshAuthorization(this.config).then(updated => {
      this.config = updated
    }).finally(() => { this.refreshing = undefined })
  }
}
