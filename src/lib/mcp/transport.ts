import { Channel, invoke } from '@tauri-apps/api/core'
import type { JSONRPCResponse } from './types'

export type Incoming = { method: string; params?: Record<string, unknown>; id?: number | string }
const MAX_BYTES = 16 * 1024 * 1024

export async function readReply(response: Response, id: string | number, onMessage: (event: Incoming) => void) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty MCP response')
  const stream = response.headers.get('content-type')?.includes('text/event-stream')
  const decoder = new TextDecoder()
  let pending = '', bytes = 0
  const parse = (text: string) => {
    const message: Incoming | JSONRPCResponse = JSON.parse(text)
    if ('method' in message) {
      onMessage(message)
      return
    }
    if (message.id === id && message.jsonrpc === '2.0') return message
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      bytes += value?.byteLength ?? 0
      if (bytes > MAX_BYTES) throw new Error('MCP response exceeds 16 MiB')
      pending += decoder.decode(value, { stream: !done })
      if (stream) {
        if (done) pending += '\n\n'
        const frames = pending.split(/\r?\n\r?\n/)
        pending = frames.pop() ?? ''
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.replace(/^data: ?/, '')).join('\n')
          if (!data.trim()) continue
          const result = parse(data)
          if (result) return result
        }
      }
      if (done) break
    }
    if (!stream) {
      const result = parse(pending)
      if (result) return result
    }
    throw new Error('Missing matching MCP response')
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

interface Chunk {
  status?: number
  session?: string
  contentType?: string
  data?: number[]
  done?: boolean
}

// The bundled HTTP plugin buffers the full body. Use a per-request IPC channel
// so a live SSE response can finish as soon as its matching result arrives.
export function streamHttp(url: string, headers: Record<string, string>, body: string | null, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    const events = new Channel<Chunk>()
    let closed = false
    let controller: ReadableStreamDefaultController<Uint8Array>
    const cancel = () => {
      if (closed) return
      closed = true
      signal.removeEventListener('abort', abort)
      void invoke('cancel_mcp_http', { id }).catch(() => undefined)
    }
    const abort = () => {
      cancel()
      controller.error(signal.reason)
      reject(signal.reason)
    }
    const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel })
    events.onmessage = chunk => {
      if (closed) return
      if (chunk.status) {
        const headers = new Headers()
        if (chunk.session) headers.set('mcp-session-id', chunk.session)
        if (chunk.contentType) headers.set('content-type', chunk.contentType)
        const noBody = chunk.status >= 300 || [204, 205].includes(chunk.status)
        resolve(new Response(noBody ? null : stream, { status: chunk.status, headers }))
        if (noBody) cancel()
      }
      if (chunk.data) controller.enqueue(new Uint8Array(chunk.data))
      if (chunk.done) {
        closed = true
        signal.removeEventListener('abort', abort)
        controller.close()
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    void invoke('mcp_http', { id, url, headers, body, events }).catch(error => {
      if (closed) return
      signal.removeEventListener('abort', abort)
      closed = true
      controller.error(error)
      reject(error)
    })
  })
}
