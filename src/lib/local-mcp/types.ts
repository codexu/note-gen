export interface LocalMcpConnection {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
  permission: 'read' | 'write' | 'full'
  folder?: string
  workspace?: string
  expiresAt?: number
  activity: [number, string][]
}

export interface LocalMcpStatus {
  enabled: boolean
  tls?: { cert: string; key: string } | null
  ready: boolean
  port: number
  host: string
  serverError?: string | null
}

export interface LocalMcpConnectionSecret {
  connection: LocalMcpConnection
  token: string
}

export interface LocalMcpBridgeRequest {
  requestId: string
  connection: LocalMcpConnection
  toolName: string
  arguments: unknown
}

export interface LocalMcpBridgeError {
  code: string
  message: string
  data?: unknown
}

export interface LocalMcpToolResult {
  content: Array<{
    type: 'text'
    text: string
  }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}
