import type { Mark } from '@/db/marks'
import { hashKnowledgeContent } from '@/lib/knowledge-content'
import { SOURCE_PREFIX } from './mark-record-tab'

export function sourceKey(record: Mark) {
  // Pre-sourceId records must not resolve to a different record after a database restore.
  return record.sourceId ? `s:${record.sourceId}` : `l:${record.id}:${hashKnowledgeContent(
    JSON.stringify([record.createdAt, record.type, record.content, record.desc, record.url]),
  )}`
}

export function sourcesMarkdown(records: Mark[], label: string) {
  const payload = btoa(encodeURIComponent(JSON.stringify(records.map(sourceKey))))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return `[${label}](${SOURCE_PREFIX}${payload})`
}

export function decodeSources(href: string): string[] {
  // Links can also come from imported Markdown. Bound the work before decoding or querying SQLite.
  if (!href.startsWith(SOURCE_PREFIX) || href.length > 2_000_000) throw new Error('Invalid sources')
  const payload = href.slice(SOURCE_PREFIX.length).replaceAll('-', '+').replaceAll('_', '/')
  const keys: unknown = JSON.parse(decodeURIComponent(atob(payload)))
  if (!Array.isArray(keys) || !keys.length || !keys.every(key =>
    typeof key === 'string' && (/^s:.{1,256}$/.test(key) || /^l:[1-9]\d{0,15}:[a-f0-9]{64}$/.test(key))
  ) || new Set(keys).size !== keys.length) throw new Error('Invalid sources')
  return keys
}
