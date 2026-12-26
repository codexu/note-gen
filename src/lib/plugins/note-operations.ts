import { parseDocument } from 'yaml'
import { PluginError, type NoteSnapshot, type ListNotesOptions, type ListNotesResult } from '@notegen/plugin-api'

export interface NoteQueryOptions {
  folder?: string
  cursor?: string
  /** Number of saved files to inspect before filtering, 1–32. */
  limit?: number
  tag?: string
  equals?: Readonly<Record<string, string | boolean | number | null>>
  include?: readonly ('properties' | 'headings' | 'tasks')[]
}
export interface NoteTask {
  text: string
  checked: boolean
  line: number
  /** UTF-16 position of the space, x or X between the brackets. */
  offset: number
  marker: string
  due?: string
}
export interface NoteQueryItem {
  path: string
  revision: number
  modifiedAt?: number
  tags: string[]
  properties: Record<string, string | number | boolean | null | string[]>
  headings: { line: number; level: number; title: string; offset: number }[]
  tasks: NoteTask[]
}
export interface NoteQueryResult {
  items: NoteQueryItem[]
  nextCursor?: string
  /** True when more files remain or some data was omitted. */
  truncated: boolean
  incomplete: boolean
}
export interface NotePatchOptions {
  path: string
  expectedRevision: number
  /** Non-overlapping UTF-16 ranges in the same saved revision. */
  edits: readonly { from: number; to: number; expectedText: string; text: string }[]
}

function invalid(): never {
  throw new PluginError('InvalidPath', 'Invalid note operation')
}
function scalar(value: unknown): value is string | boolean | number | null {
  return value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
}
function readProperties(source: string, item: NoteQueryItem) {
  if (source.length > 16384) return false
  const doc = parseDocument(source, { schema: 'core', resolveKnownTags: false })
  if (doc.errors.length || doc.warnings.length) return false
  const fields: unknown = doc.toJS({ maxAliasCount: 0, mapAsMap: true })
  if (fields == null) return true
  if (!(fields instanceof Map) || fields.size > 128) return false
  for (const [name, value] of fields) {
    if (typeof name !== 'string' || !name || name.length > 128 || ['constructor', 'prototype', '__proto__'].includes(name)) continue
    if (scalar(value)) item.properties[name] = value
    else if (Array.isArray(value) && value.every(scalar)) item.properties[name] = value.map(String)
  }
  return true
}

function summarize(note: NoteSnapshot, include: Set<string>) {
  const item: NoteQueryItem = {
    path: note.path, revision: note.revision, properties: {}, tags: [], tasks: [], headings: [],
    ...(note.modifiedAt === undefined ? {} : { modifiedAt: note.modifiedAt }),
  }
  let incomplete = false
  let offset = 0
  let number = 0
  const front = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m
  const header = /^\uFEFF?---[ \t]*\r?\n/.test(note.content) ? front.exec(note.content) : null
  if (header) {
    offset = header[0].length
    number = (header[0].match(/\n/g) ?? []).length
    try { incomplete = !readProperties(header[1], item) } catch { incomplete = true }
  }
  const tags = new Set<string>()
  const addTag = (value: string) => {
    const tag = value.trim().replace(/^#/, '')
    if (!tag) return
    if (tags.size < 64 && tag.length <= 120) tags.add(tag)
    else incomplete = true
  }
  const field = item.properties.tags ?? item.properties.tag
  if (typeof field === 'string') field.split(/[\s,]+/).forEach(addTag)
  if (Array.isArray(field)) field.forEach(addTag)
  let fence = ''
  let nestedList = false
  let html = false
  while (offset < note.content.length) {
    const start = offset
    const newline = note.content.indexOf('\n', start)
    offset = newline < 0 ? note.content.length : newline + 1
    number++
    const line = note.content.slice(start, newline < 0 ? offset : newline).replace(/\r$/, '')
    // Four columns outside a list introduce indented code, not a checkbox.
    if (!fence && !html && /^(?: {4}|\t)/.test(line) && !nestedList) continue
    const delimiter = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = ''
      continue
    }
    if (html || /^\s*<(?:pre|code|script|style)(?:\s|>)/i.test(line)) {
      html = !/<\/(?:pre|code|script|style)>/i.test(line)
      continue
    }
    if (delimiter) { fence = delimiter[1]; continue }
    if (/^ {0,3}\S/.test(line)) nestedList = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+/.test(line)
    if (line.length > 16384) { incomplete = true; continue }
    for (const match of line.replace(/`[^`]*`/g, ' ').matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) addTag(match[1])
    if (include.has('headings')) {
      const h = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line)
      if (h && item.headings.length < 128) item.headings.push({ line: number, level: h[1].length, title: h[2].trim().slice(0, 200), offset: start })
      else if (h) incomplete = true
    }
    if (include.has('tasks')) {
      const task = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])\](?:[ \t]+(.*)|$)/.exec(line)
      if (!task) continue
      if (item.tasks.length >= 256) { incomplete = true; continue }
      const body = (task[3] ?? '').trim()
      const date = /(?:📅\s*|\bdue::?\s*)(\d{4}-\d{2}-\d{2})\b/i.exec(body)?.[1]
      const due = date && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : undefined
      if (body.length > 500) incomplete = true
      item.tasks.push({ text: body.slice(0, 500).replace(/[\uD800-\uDBFF]$/, ''), checked: task[2] !== ' ', marker: task[2],
        line: number, offset: start + task[1].length, ...(due ? { due } : {}) })
    }
  }
  item.tags = [...tags]
  return { item, incomplete }
}

export async function querySavedNotes(options: NoteQueryOptions, access: {
  list: (options: ListNotesOptions) => Promise<ListNotesResult>
  read: (path: string) => Promise<NoteSnapshot>
  allowed: (path: string) => boolean
}): Promise<NoteQueryResult> {
  const { folder = '', cursor, limit = 20, tag = '', equals = {}, include = ['properties'] } = options
  if (typeof folder !== 'string' || typeof tag !== 'string' || tag.length > 121 ||
    (cursor !== undefined && typeof cursor !== 'string') || !Number.isInteger(limit) || limit < 1 || limit > 32 ||
    !Array.isArray(include) || include.some(v => !['properties', 'tasks', 'headings'].includes(v)) ||
    !equals || typeof equals !== 'object' || Array.isArray(equals) || Object.keys(equals).length > 16 ||
    !Object.values(equals).every(scalar)) invalid()
  const page = await access.list({ folder, cursor, limit, recursive: true })
  const fields = new Set<string>(include)
  const entries = Object.entries(equals)
  const filter = tag.trim().replace(/^#/, '').toLowerCase()
  let remaining = 16 * 1024 * 1024
  let budget = 420000
  let incomplete = false
  const items: NoteQueryItem[] = []
  for (const entry of page.entries) {
    if (!access.allowed(entry.path)) continue
    if (entry.size > 2097152 || entry.size > remaining) { incomplete = true; continue }
    remaining -= entry.size
    let note: NoteSnapshot
    try { note = await access.read(entry.path) } catch (error) {
      if (error instanceof PluginError && ['NotFound', 'QuotaExceeded'].includes(error.code)) { incomplete = true; continue }
      throw error
    }
    const data = summarize(note, fields)
    if (data.incomplete) incomplete = true
    const item = data.item
    if (filter && !item.tags.some(t => t.toLowerCase() === filter)) continue
    if (entries.some(([key, value]) => !Object.prototype.hasOwnProperty.call(item.properties, key) || item.properties[key] !== value)) continue
    if (!fields.has('properties')) item.properties = {}
    if (fields.size === 1 && fields.has('tasks') && !item.tasks.length) continue
    const size = JSON.stringify(item).length
    if (size > budget) { incomplete = true; continue }
    budget -= size
    items.push(item)
  }
  return { items, incomplete, truncated: incomplete || page.truncated, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
}

export function applySavedNotePatch(note: NoteSnapshot, options: NotePatchOptions): string {
  const { edits, expectedRevision } = options
  if (!Number.isSafeInteger(expectedRevision) || !Array.isArray(edits) || !edits.length || edits.length > 100) invalid()
  if (note.revision !== expectedRevision) throw new PluginError('StaleRevision', 'The saved note changed')
  const source = note.content
  let previous = -1
  let end = 0
  let output = ''
  const split = (pos: number) => /[\uD800-\uDBFF]/.test(source.charAt(pos - 1)) && /[\uDC00-\uDFFF]/.test(source.charAt(pos))
  for (const edit of edits) {
    if (!edit || typeof edit.text !== 'string' || typeof edit.expectedText !== 'string' ||
      !Number.isSafeInteger(edit.from) || !Number.isSafeInteger(edit.to)) invalid()
  }
  for (const { from, to, expectedText, text } of [...edits].sort((a, b) => a.from - b.from)) {
    if (from < end || from === previous || from > to || to > source.length || split(from) || split(to) ||
      /[\uD800-\uDFFF]/u.test(text)) invalid()
    if (source.slice(from, to) !== expectedText) throw new PluginError('StaleRevision', 'Original text no longer matches')
    output += source.slice(end, from) + text
    previous = from
    end = to
  }
  return output + source.slice(end)
}
