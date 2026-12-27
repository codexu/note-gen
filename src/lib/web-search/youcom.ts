// You.com search helpers. Kept free of Tauri imports so the parsing stays easy to test.
//
// Keyed:  POST https://ydc-index.io/v1/search with X-API-Key
//         https://docs.you.com/api-reference/search/v1-search
// No key: the free MCP server at https://api.you.com/mcp/free, tool `you-search`.
//         It returns the same JSON as the keyed API, as text in the tool result.
//
// Both return: { results: { web: [{ url, title, description, snippets, page_age }] } }

export const YOUCOM_USER_AGENT = 'youdotcom-integration/codexu-note-gen'
export const YOUCOM_SEARCH_URL = 'https://ydc-index.io/v1/search'
export const YOUCOM_FREE_MCP_URL = 'https://api.you.com/mcp/free'
export const YOUCOM_API_KEY_URL = 'https://you.com/platform/api-keys'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** `results.web` from a You.com search response (keyed API or free MCP tool result). */
export function youComWebResults(payload: unknown): unknown[] {
  const web = asRecord(asRecord(payload)?.results)?.web
  return Array.isArray(web) ? web : []
}

/**
 * Read the JSON-RPC reply of a streamable-HTTP MCP `tools/call`. The server answers
 * with either plain JSON or `text/event-stream`; the reply is the message with our id.
 * Returns the search response JSON that the tool wraps as text content.
 */
export function parseYouComMcpSearch(body: string, requestId: number): unknown {
  const messages: unknown[] = []
  const trimmed = body.trim()
  if (trimmed.startsWith('{')) {
    messages.push(JSON.parse(trimmed))
  } else {
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      try {
        messages.push(JSON.parse(line.slice(5).trim()))
      } catch {
        // Ignore keep-alives and partial lines.
      }
    }
  }

  const reply = messages
    .map(asRecord)
    .find(message => message?.id === requestId)
  if (!reply) throw new Error('You.com MCP returned no result')
  const error = asRecord(reply.error)
  if (error) throw new Error(`You.com MCP error: ${String(error.message || 'unknown')}`)

  const result = asRecord(reply.result)
  const content = Array.isArray(result?.content) ? result.content : []
  const text = content
    .map(asRecord)
    .map(item => (item?.type === 'text' && typeof item.text === 'string' ? item.text : ''))
    .join('')
  if (result?.isError) throw new Error(`You.com MCP search failed: ${text.slice(0, 200)}`)
  return JSON.parse(text)
}
