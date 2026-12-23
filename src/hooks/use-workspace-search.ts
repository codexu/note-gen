'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useMemo, useState } from 'react'
import { conversationMatches, mergeFileMatches, search, snippet, type SearchOrder, type SearchResult } from '@/lib/search-utils'
import { useConversationPreviews } from '@/app/core/main/chat/use-conversation-previews'
import useChatStore from '@/stores/chat'
import { useSearchOrder } from './use-search-order'
import { recentNotes } from '@/lib/search-recent'
import { useSearchSources } from './use-search-sources'
import { useRelatedSearch, type SearchRequest } from './use-related-search'

export function useWorkspaceSearch(request: SearchRequest, options: {
  showRecent: boolean
  mobile: boolean
  revision: number
  keepSources: boolean
  order: SearchOrder
  limit: number
  selected?: string | null
}) {
  const { showRecent, mobile, revision, keepSources, order, limit, selected } = options
  const [settled, setSettled] = useState<SearchRequest>()
  const [recent, setRecent] = useState<SearchResult[]>([])
  const related = useRelatedSearch(request, revision)
  const sources = useSearchSources(keepSources && request.filter !== 'conversation', revision, related.offline)
  const history = useChatStore(state => state.conversations)
  const searchChats = request.filter === 'all' || request.filter === 'conversation'
  const withChats = Boolean(request.query) && searchChats
  const loadChatList = mobile && keepSources && searchChats
  // Search may be the first place a mobile user visits after launch.
  // Read the list without activating a conversation or touching its draft.
  const [chatStatus, setChatStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  if (useInputsChanged([loadChatList, revision])) setChatStatus('loading')
  useEffect(() => {
    if (!loadChatList) return
    let cancelled = false
    async function load() {
      const { initChatDatabases } = await import('@/db')
      await initChatDatabases()
      if (!cancelled) await useChatStore.getState().initConversations()
      if (!cancelled) setChatStatus('ready')
    }
    void load().catch(() => { if (!cancelled) setChatStatus('failed') })
    return () => { cancelled = true }
  }, [loadChatList, revision])

  const conversations = useMemo(() => withChats
    ? history.filter(item => item.archivedAt == null && item.messageCount > 0) : [], [withChats, history])
  const ids = useMemo(() => conversations.map(item => item.id), [conversations])
  // The preview hook refreshes when history changes. Keep the previous matches
  // visible during that refresh so a background reply can't erase the selection.
  const chatRequest = useMemo(() => ({ request, revision }), [request, revision])
  const previews = useConversationPreviews({ query: ids.length ? request.query : '', ids, request: chatRequest })
  const [dictionary, setDictionary] = useState<typeof import('@/lib/search-initials')>()
  const [dictionaryFailed, setDictionaryFailed] = useState(false)
  const useInitials = /^[a-z]{2,}$/i.test(request.query)
  const initials = useInitials ? dictionary?.titleInitials : undefined

  if (useInputsChanged([useInitials, dictionary, revision])) {
    setDictionaryFailed(false)
  }

  useEffect(() => {
    if (!useInitials || dictionary) return
    let current = true
    void import('@/lib/search-initials').then(module => {
      if (current) setDictionary(module)
    }).catch(() => { if (current) setDictionaryFailed(true) })
    return () => { current = false }
  }, [useInitials, dictionary, revision])

  useEffect(() => {
    if (!showRecent) return
    let current = true
    void recentNotes(mobile).then(items => {
      if (current) setRecent(items)
    }).catch(() => { if (current) setRecent([]) })
    return () => { current = false }
  }, [mobile, showRecent, revision])

  useEffect(() => {
    if (!request.query) return
    const timer = window.setTimeout(() => setSettled(request), 150)
    return () => window.clearTimeout(timer)
  }, [request])

  // Compare the request object, not just the text. A → B → A must invalidate
  // the first A immediately, even during the local debounce window.
  const ready = settled === request
  const content = useMemo(() => ready
    ? search(sources.data, request.query, request.filter, request.tagId, initials)
    : [], [sources.data, request, ready, initials])

  const chats = useMemo(() => ready
    ? conversationMatches(conversations, previews?.previews, request.query, initials) : [],
  [ready, conversations, previews, request, initials])
  const exact = useMemo(() => mergeFileMatches([...content, ...chats], sources.files,
    ready && (request.filter === 'all' || request.filter === 'article') ? request.query : '', initials
  ), [content, chats, sources.files, ready, request, initials])

  const results = useMemo(() => {
    if (!request.query) return showRecent ? recent : []
    const keys = new Set(exact.map(item => item.key))
    const extra: SearchResult[] = []
    for (const item of related.active?.items ?? []) {
      if (keys.has(item.key) || (request.filter !== 'all' && item.type !== request.filter)) continue
      if (item.markId) {
        const record = sources.data.records.get(item.markId)
        if (!record || (request.tagId && !record.ids.includes(request.tagId))) continue
        extra.push({ ...item, recordType: record.mark.type, tags: record.labels })
      } else {
        extra.push(item)
      }
    }
    return exact.concat(extra)
  }, [request, recent, showRecent, exact, related.active, sources.data.records])

  const ordered = useSearchOrder(results, request.query ? order : 'relevance')
  // Keep semantic matches and initials separate. In All, give each exact
  // source a section, ordered by its best hit. Preserve order inside each group.
  const grouped = useMemo(() => {
    if (!mobile || !request.query || request.filter !== 'all') return ordered.results
    const groups = new Map<SearchResult['type'], SearchResult[]>()
    const initials: SearchResult[] = []
    const related: SearchResult[] = []
    for (const item of ordered.results) {
      if (item.related) related.push(item)
      else if (item.initials) initials.push(item)
      else {
        const group = groups.get(item.type)
        if (group) group.push(item)
        else groups.set(item.type, [item])
      }
    }
    return [...groups.values(), initials, related].flat()
  }, [ordered.results, request, mobile])

  // Parse the latest Markdown preview only for title-only matches on the displayed page.
  const end = Math.max(limit, grouped.findIndex(item => item.key === selected) + 1)
  const latestIds = useMemo(() => {
    if (!previews || previews.failed) return []
    return grouped.slice(0, end).flatMap(item =>
      item.conversationId && !item.chatId ? [item.conversationId] : []
    )
  }, [grouped, previews, end])
  const latest = useConversationPreviews({ ids: latestIds, request: chatRequest })
  const displayed = useMemo(() => latest ? grouped.map(item => {
    const row = item.conversationId && !item.chatId && latest.previews.get(item.conversationId)
    return row && row.preview
      ? { ...item, snippet: snippet(row.preview), chatId: row.chatId, latestMessage: true }
      : item
  }) : grouped, [grouped, latest])
  return {
    results: displayed, tags: sources.tags,
    matchedInitials: mobile ? dictionary?.matchedInitials : undefined,
    loading: Boolean(request.query) && (sources.loading || !ready || ordered.loading
      || (mobile && withChats && chatStatus === 'loading')
      || (ids.length > 0 && !previews) || (latestIds.length > 0 && !latest)
      || (useInitials && !dictionary && !dictionaryFailed)),
    failed: sources.failed || (mobile && withChats && chatStatus === 'failed') || previews?.failed || latest?.failed || (useInitials && dictionaryFailed),
    cloudFailed: sources.cloudFailed && request.filter !== 'conversation', related,
  }
}
