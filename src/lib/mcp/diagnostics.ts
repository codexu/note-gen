import { create } from 'zustand'

export interface McpEvent {
  at: number
  server: string
  method: string
  elapsed?: number
  error?: string
}

export function sanitizeMcpError(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/[^\s]+/gi, '[URL]')
    .replace(/(bearer\s+)\S+/gi, '$1[REDACTED]')
    .replace(/((?:key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[REDACTED]')
    .slice(0, 400)
}

export const useMcpEvents = create<{ events: McpEvent[] }>(() => ({ events: [] }))

export function recordEvent(server: string, method: string, start?: number, error?: unknown) {
  const at = Date.now()
  const event = { server, method, at, elapsed: start === undefined ? undefined : at - start,
    error: error === undefined ? undefined : sanitizeMcpError(error) }
  useMcpEvents.setState(({ events }) => ({ events: [event, ...events].slice(0, 100) }))
}
