import type { MCPServerConfig } from './types'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected JSON object')
  return value as Record<string, unknown>
}

export function stringMap(value: unknown): Record<string, string> {
  const map = object(value)
  if (Object.entries(map).some(([key, v]) => !key.trim() || typeof v !== 'string' || /\0/.test(key + v))) {
    throw new Error('Expected string keys and values')
  }
  return map as Record<string, string>
}

function words(value: string) {
  const result: string[] = []
  let quote = '', token = '', started = false
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (!quote && /\s/.test(c)) {
      if (started) result.push(token)
      token = ''
      started = false
      continue
    }
    started = true
    if (c === quote) quote = ''
    else if (!quote && (c === "'" || c === '"')) quote = c
    else if (c === '\\' && quote !== "'" && (value[i + 1] === '"' || (!quote && value[i + 1] === ' '))) token += value[++i]
    else token += c
  }
  if (quote) throw new Error('Unclosed quote')
  if (started) result.push(token)
  return result
}

function stringArgs(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string' && !v.includes('\0'))) throw new Error('Expected string[]')
  return value
}

export function parseLaunch(command: string, args: string) {
  const parsed = args.trim().startsWith('[') ? stringArgs(JSON.parse(args)) : words(args)
  if (/^(\/|[a-z]:[\\/])/i.test(command.trim())) return { command: command.trim(), args: parsed }
  const [executable, ...rest] = words(command)
  if (!executable) throw new Error('Missing command')
  return { command: executable, args: [...rest, ...parsed] }
}

export function httpUrl(value: unknown) {
  const url = new URL(String(value))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid HTTP URL')
  return url.href
}

export function parseServers(text: string, mobile: boolean): MCPServerConfig[] {
  const value: unknown = JSON.parse(text)
  const root = Array.isArray(value) ? undefined : object(value)
  const entries = root && !root.command && !root.url
    ? Object.entries(object(root.mcpServers ?? root)).map(([name, entry]) => ({ ...object(entry), name }))
    : Array.isArray(value) ? value : [value]
  if (!entries.length) throw new Error('Empty configuration')
  return entries.map((value: unknown): MCPServerConfig => {
    const item = object(value)
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!name || Boolean(item.url) === Boolean(item.command)) throw new Error('Expected name and one command or URL')
    const base = { name, id: crypto.randomUUID(), createdAt: Date.now(), enabled: false }
    if (item.url && (!item.type || item.type === 'http' || item.type === 'streamable-http')) {
      return { ...base, type: 'http', url: httpUrl(item.url), headers: stringMap(item.headers ?? {}) }
    }
    if (mobile || (item.type && item.type !== 'stdio') || typeof item.command !== 'string' || !item.command.trim()) {
      throw new Error('Unsupported transport')
    }
    return { ...base, type: 'stdio', command: item.command.trim(), args: stringArgs(item.args ?? []), env: stringMap(item.env ?? {}) }
  })
}
