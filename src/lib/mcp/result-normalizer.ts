import { estimateTokens } from '@/lib/ai/token-counter'
import type { AgentToolResult } from '@/lib/agent/types'
import type { CallToolResult } from './types'

const MAX_MCP_RESULT_TOKENS = 11_800

function pageLength(value: string) {
  if (estimateTokens(JSON.stringify(value)) <= MAX_MCP_RESULT_TOKENS) return value.length

  let low = 0
  let high = value.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (estimateTokens(JSON.stringify(value.slice(0, middle))) <= MAX_MCP_RESULT_TOKENS) low = middle
    else high = middle - 1
  }
  return low
}

// Keep only a small, short-lived result cache in memory. Never expose raw
// protocol metadata, binary blobs or an unbounded structured copy to the model.
const pages = new Map<string, { serverId: string; runId: string; text: string; expires: number }>()

export function readMcpPage(id: string, offset: number, selected: string[], runId: string): AgentToolResult {
  const cached = pages.get(id)
  if (!cached || cached.runId !== runId || !selected.includes(cached.serverId) || cached.expires <= Date.now() ||
    !Number.isInteger(offset) || offset < 0 || offset >= cached.text.length) {
    return { ok: false, message: 'Unavailable MCP result page.' }
  }
  return page(cached.text, cached.serverId, runId, id, offset)
}

function page(text: string, serverId: string, runId: string, id: string = crypto.randomUUID(), offset = 0): AgentToolResult {
  const slice = text.slice(offset, offset + 32000)
  let length = pageLength(slice)
  if (/[\uD800-\uDBFF]/.test(slice.charAt(length - 1))) length--
  const next = offset + length
  if (next >= text.length) return { ok: true, message: slice }
  const now = Date.now()
  for (const [key, item] of pages) if (item.expires <= now) pages.delete(key)
  while (pages.size >= 4 && !pages.has(id)) pages.delete(pages.keys().next().value!)
  pages.set(id, { serverId, runId, text, expires: now + 300000 })
  setTimeout(() => { if ((pages.get(id)?.expires ?? Infinity) <= Date.now()) pages.delete(id) }, 300001)
  return { ok: true, message: slice.slice(0, length), data: { truncated: true, next: { tool: 'mcp_read_page', id, offset: next } } }
}

export function normalizeMcpToolResult(result: CallToolResult, serverId = '', runId = ''): AgentToolResult {
  const parts: string[] = []

  for (const item of result.content || []) {
    if (item.type === 'text') parts.push(item.text)
    else if (item.type === 'image' || item.type === 'audio') {
      const bytes = Math.max(0, Math.floor((item.data.replace(/\s/g, '').length * 3) / 4))
      parts.push(`[MCP ${item.type}: ${item.mimeType}, ${bytes} bytes]`)
    } else if (item.type === 'resource') {
      if (item.resource.text) parts.push(item.resource.text)
      else if (item.resource.blob) parts.push(`[Binary MCP resource omitted: ${item.resource.uri} (${item.resource.mimeType || 'application/octet-stream'})]`)
      else parts.push(`[MCP resource: ${item.resource.uri}]`)
    } else if (item.type === 'resource_link') {
      parts.push(`[MCP resource link: ${item.title || item.name}](${item.uri})`)
    }
  }

  if (result.structuredContent) {
    const json = JSON.stringify(result.structuredContent)
    if (!parts.includes(json)) parts.push(json)
  }
  const text = parts.join('\n\n') || (result.isError ? 'MCP tool error' : 'MCP tool completed.')
  if (result.isError) return { ok: false, message: text.slice(0, pageLength(text.slice(0, 32000))), error: 'MCP_TOOL_ERROR' }
  return page(text, serverId, runId)
}
