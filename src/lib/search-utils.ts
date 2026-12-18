import type { ConversationPreview } from '@/db/chats'
import { parseTodoMarkContent } from '@/app/core/main/mark/mark-list-item-content'
import type { Conversation } from '@/db/conversations'
import type { Mark } from '@/db/marks'
import type { Tag } from '@/db/tags'
import type { SearchCanvas } from '@/hooks/use-canvas-search-projects'
import type { Article } from '@/stores/article'
import { createKnowledgeSourceKey, type KnowledgeSourceType } from '@/types/knowledge'
import { getPathName, normalizeRelativePath } from './path'
import { recordTagIds } from './record-tags'

export type SearchFilter = 'all' | KnowledgeSourceType | 'conversation'
export type SearchOrder = 'relevance' | 'updated' | 'title'
export type Initials = (title: string) => string

export interface SearchResult {
  key: string
  type: KnowledgeSourceType | 'conversation'
  title: string
  snippet: string
  path?: string
  remote?: boolean
  markId?: number
  recordType?: Mark['type']
  tags?: string[]
  canvasId?: string
  nodeIds?: string[]
  // Only a term present in the document may be sent to the editor.
  locate?: string
  wiki?: boolean
  related?: boolean
  initials?: boolean
  timestamp?: number
  conversationId?: number
  conversationSyncId?: string
  chatId?: number
  latestMessage?: boolean
}

export function fileResult(path: string, remote = false): SearchResult {
  const name = getPathName(path)
  return {
    type: 'article',
    key: `article:${path}`,
    title: name.replace(/\.[^.]+$/, '') || name,
    path, remote, snippet: '',
  }
}

export function snippet(text: string, index = 0, length = 0) {
  const start = Math.max(0, index - 42)
  const end = Math.min(text.length, index + Math.max(180, length))
  return (start ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '')
}

export function recordMetadata(marks: Mark[], tags: Tag[]) {
  const names = new Map(tags.map(tag => [tag.id, tag.name]))
  return new Map(marks.map(mark => {
    const ids = recordTagIds(mark)
    const labels = ids.map(id => names.get(id)).filter((name): name is string => Boolean(name))
    const todo = mark.type === 'todo' ? parseTodoMarkContent(mark, { preserveFormatting: true }) : undefined
    return [mark.id, { mark, ids, labels, todo }]
  }))
}

interface SearchData {
  articles: Article[]
  records: ReturnType<typeof recordMetadata>
  canvases: SearchCanvas[]
}

function titleRank(title: string, query: string) {
  if (title === query) return 0
  if (title.startsWith(query)) return 1
  if (title.includes(query)) return 2
}

export function search(data: SearchData, value: string, filter: SearchFilter, tagId?: number, initials?: Initials) {
  const query = value.trim().toLowerCase()
  if (!query) return []
  const matches: { result: SearchResult; rank: number }[] = []
  function add(result: SearchResult, body: string, metadata = '', hasTitle = true) {
    const title = result.title.toLowerCase()
    const index = body.toLowerCase().indexOf(query)
    const rank = titleRank(title, query) ?? (index >= 0 ? 3 : metadata.toLowerCase().includes(query) ? 4 : -1)
    if (rank < 0) {
      if (!hasTitle || !initials || !initials(title).includes(query)) return
      result.initials = true
    }
    result.snippet = snippet(body, Math.max(index, 0), query.length)
    if (index >= 0 && (result.type === 'article' || result.type === 'record')) result.locate = value.trim()
    matches.push({ rank: rank < 0 ? 5 : rank, result })
  }

  if (filter === 'all' || filter === 'article') {
    for (const article of data.articles) {
      const path = normalizeRelativePath(article.path)
      if (!path) continue
      add(fileResult(path), article.article, path)
    }
  }
  if (filter === 'all' || filter === 'record') {
    for (const { mark, ids, labels, todo } of data.records.values()) {
      if (tagId && !ids.includes(tagId)) continue
      const body = todo?.description ?? (mark.content || mark.desc || '')
      const title = todo?.title || mark.desc || body.slice(0, 50) || mark.url || labels[0] || ''
      const urlHit = mark.url?.toLowerCase().includes(query)
      const result: SearchResult = {
        key: createKnowledgeSourceKey('record', mark.id), type: 'record', title,
        markId: mark.id, recordType: mark.type, timestamp: mark.createdAt, tags: labels, snippet: '',
      }
      add(result, body, [mark.url, ...labels].join('\n'), Boolean(todo?.title || mark.desc))
      if (!result.snippet && todo?.title) result.snippet = snippet(todo.title)
      if (urlHit && !result.locate) result.snippet = mark.url
    }
  }
  if (filter === 'all' || filter === 'canvas') {
    for (const project of data.canvases) {
      const result: SearchResult = {
        key: createKnowledgeSourceKey('canvas', project.id), type: 'canvas',
        title: project.title, canvasId: project.id, timestamp: project.updatedAt, snippet: '',
      }
      add(result, project.content)
      if (result.snippet) {
        result.nodeIds = project.nodes.filter(node =>
          node.fields.some(field => field.toLowerCase().includes(query))
        ).map(node => node.id)
      }
    }
  }
  return matches
}

export function conversationMatches(
  conversations: Conversation[],
  previews: Map<number, ConversationPreview> | undefined,
  query: string,
  initials?: Initials,
): ReturnType<typeof search> {
  const needle = query.toLowerCase()
  if (!needle) return []
  return conversations.flatMap(conversation => {
    const preview = previews?.get(conversation.id)
    const rank = titleRank(conversation.title.toLowerCase(), needle) ?? (preview ? 3 : 5)
    if (rank === 5 && !initials?.(conversation.title).includes(needle)) return []
    const result: SearchResult = {
      key: `conversation:${conversation.syncId}`, type: 'conversation', title: conversation.title,
      conversationId: conversation.id, conversationSyncId: conversation.syncId,
      chatId: preview?.chatId, snippet: preview?.preview ?? '', timestamp: conversation.updatedAt,
      initials: rank === 5,
    }
    return [{ result, rank }]
  })
}

// Directory batches can arrive frequently. Only score file paths again, never
// re-scan all Markdown bodies for a change in the file tree.
export function mergeFileMatches(
  content: ReturnType<typeof search>,
  files: { path: string; isLocale: boolean; item: { modifiedAt?: string } }[],
  value: string,
  initials?: Initials,
) {
  const query = value.toLowerCase()
  const matches = [...content]
  if (query) {
    const seen = new Set(content.map(({ result }) => result.key))
    for (const file of files) {
      const literal = file.path.toLowerCase().includes(query)
      if (!literal && !initials) continue
      const result = fileResult(file.path, !file.isLocale)
      if (seen.has(result.key)) continue
      if (!literal && !initials?.(result.title).includes(query)) continue
      seen.add(result.key)
      if (file.item.modifiedAt) result.timestamp = Date.parse(file.item.modifiedAt) || 0
      result.initials = !literal
      matches.push({ result, rank: literal ? titleRank(result.title.toLowerCase(), query) ?? 4 : 5 })
    }
  }
  return matches.sort((a, b) => a.rank - b.rank
    || a.result.title.localeCompare(b.result.title)
    || a.result.key.localeCompare(b.result.key)).map(match => match.result)
}
