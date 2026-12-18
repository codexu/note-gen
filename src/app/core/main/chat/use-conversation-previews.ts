'use client'

import { useEffect, useState } from 'react'
import { getConversationPreviews, type ConversationPreview } from '@/db/chats'
import useChatStore from '@/stores/chat'

export function useConversationPreviews({ query = '', activeCount = 0, ids, request }: {
  request?: object
  query?: string
  activeCount?: number
  ids?: readonly number[]
}) {
  const conversations = useChatStore(state => state.conversations)
  const [result, setResult] = useState<{
    request?: object
    query: string
    previews: Map<number, ConversationPreview>
    failed: boolean
  }>()
  const enabled = conversations.length > 0 && Boolean(query || ids?.length)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const rows = await getConversationPreviews(query, ids)
        if (!cancelled) setResult({ request, query, previews: new Map(rows.map(row => [row.conversationId, row])), failed: false })
      } catch {
        if (!cancelled) setResult({ request, query, previews: new Map(), failed: true })
      }
    }, query ? 180 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, query, ids, conversations, activeCount, request])

  return enabled && result?.query === query && result.request === request ? result : undefined
}
