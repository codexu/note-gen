'use client'

import type { ReactNode } from 'react'
import { create } from 'zustand'
import type { SearchFilter, SearchOrder, SearchResult } from '@/lib/search-utils'
import useSettingStore from '@/stores/setting'

export interface SearchPosition {
  query: string
  filter: SearchFilter
  tagId?: number
  order: SearchOrder
  limit: number
  key: string
  offset: number
  top: number
}

interface Session {
  workspace: string
  origin: string
  position?: SearchPosition
}

interface Destination {
  preview?: ReactNode
  session: Session
  route: string
  identity: string
  focus?: { conversationId: number; chatId: number }
}

interface MobileSearchState {
  session: Session | null
  destination: Destination | null
  history: Map<string, string[]>
}

// Queries stay in this WebView. Never put search text in navigation URLs,
// synced settings or the recently opened document list.
export const useMobileSearch = create<MobileSearchState>(() => ({
  session: null, destination: null, history: new Map(),
}))

export function startMobileSearch(origin: string, query = '') {
  useMobileSearch.setState({
    session: {
      origin, workspace: useSettingStore.getState().workspacePath,
      position: query ? { query, filter: 'all', order: 'relevance', limit: 50, key: '', offset: 0, top: 0 } : undefined,
    },
    destination: null,
  })
}

export function updateSearchHistory(workspace: string, query: string, remove = false) {
  const term = query.trim()
  if (!remove && (!term || term.length > 160)) return
  useMobileSearch.setState(state => {
    const history = new Map(state.history)
    const remaining = (history.get(workspace) ?? []).filter(value => value.toLowerCase() !== term.toLowerCase())
    if (!term) history.delete(workspace)
    else history.set(workspace, remove ? remaining : [term, ...remaining].slice(0, 12))
    return { history }
  })
}

export function resultIdentity(type: SearchResult['type'], id?: string | number | null) {
  return type + ':' + id
}

export function useSearchBackPreview(identity: string) {
  return useMobileSearch(state => state.destination?.identity === identity ? state.destination.preview : null)
}

export function rememberMobileResult(item: SearchResult, route: string, position: SearchPosition, preview?: ReactNode) {
  const { session } = useMobileSearch.getState()
  if (!session || session.workspace !== useSettingStore.getState().workspacePath) return
  // Related records and canvases can also carry an empty or linked file
  // path. The source type determines which identifier owns navigation.
  const id = item.type === 'article' ? item.path : item.type === 'record' ? item.markId
    : item.type === 'canvas' ? item.canvasId : item.conversationId
  updateSearchHistory(session.workspace, position.query)
  useMobileSearch.setState({
    session: null,
    destination: {
      preview,
      session: { ...session, position }, route: route.split('?')[0],
      identity: resultIdentity(item.type, id),
      focus: item.conversationId && item.chatId && !item.latestMessage
        ? { conversationId: item.conversationId, chatId: item.chatId } : undefined,
    },
  })
}

export function restoreMobileSearch(identity: string, router: { replace: (url: string, options: { scroll: boolean }) => void }) {
  const { destination } = useMobileSearch.getState()
  if (!destination || destination.identity !== identity
    || destination.session.workspace !== useSettingStore.getState().workspacePath) return false
  useMobileSearch.setState({ session: destination.session, destination: null })
  router.replace(destination.session.origin, { scroll: false })
  return true
}
