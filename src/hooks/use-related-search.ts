'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useState } from 'react'
import { getKnowledgeIndexStats } from '@/db/knowledge'
import { searchKnowledgeWithWiki } from '@/lib/knowledge-search'
import { getKnowledgeSettings } from '@/lib/knowledge-settings'
import { normalizeRelativePath } from '@/lib/path'
import { snippet, type SearchFilter, type SearchResult } from '@/lib/search-utils'
import { getWikiSettings } from '@/lib/wiki/settings'
import { isAbsoluteFsPath, toWorkspaceRelativePath } from '@/lib/workspace'
import useRagSettingsStore from '@/stores/ragSettings'
import { createKnowledgeSourceKey, type KnowledgeSearchResults } from '@/types/knowledge'

export interface SearchRequest {
  query: string
  filter: SearchFilter
  tagId?: number
}

interface RelatedState {
  request: SearchRequest
  items: SearchResult[]
  limited: boolean
}

async function mapSources(results: KnowledgeSearchResults) {
  const pages = new Map(results.wikiPages.map(page => [page.pageId, page]))
  const items: SearchResult[] = []
  for (const source of results.sources) {
    const { filePath, markId, canvasId, nodeIds } = source.locator
    const path = filePath && isAbsoluteFsPath(filePath)
      ? await toWorkspaceRelativePath(filePath) : normalizeRelativePath(filePath || '')
    if (path && (isAbsoluteFsPath(path) || path.split('/').includes('..'))) continue
    const id = source.sourceType === 'article' ? path : source.sourceType === 'record' ? markId : canvasId
    if (!id) continue
    const key = source.sourceType === 'article' ? `article:${path}` : createKnowledgeSourceKey(source.sourceType, id)
    if (items.some(item => item.key === key)) continue
    const original = source.fragments.find(fragment => fragment.content.trim())
    const page = source.wikiPageIds?.map(pageId => pages.get(pageId)).find(Boolean)
    const text = original?.content || page?.excerpt || ''
    const body = source.sourceType === 'record' ? original?.content.split('内容：\n').at(-1) : original?.content
    // Wiki summaries are not necessarily present in the source document.
    const locate = body?.split('\n').map(line => line.trim())
      .find(line => line.length >= 8 && !line.startsWith('#'))?.slice(0, 48)
    items.push({
      key, type: source.sourceType, path, title: source.title, markId, canvasId, related: true,
      nodeIds: nodeIds?.length ? nodeIds : original?.nodeId ? [original.nodeId] : undefined,
      timestamp: source.updatedAt, snippet: snippet(text), wiki: !original && Boolean(page), locate,
    })
  }
  return items
}

export function useRelatedSearch(request: SearchRequest, revision: number) {
  const [result, setResult] = useState<RelatedState>()
  const [coverage, setCoverage] = useState<{ ready: number; total: number; paused: boolean; failed: number }>()
  const [offline, setOffline] = useState(false)
  const setting = useRagSettingsStore(state => state.globalSemanticSearchEnabled)
  const eligible = request.filter !== 'conversation' && request.query.replace(/[\p{P}\p{S}\s]/gu, '').length >= 2

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  if (useInputsChanged([eligible, request, setting, offline, revision])) {
    setResult(undefined)
    setCoverage(undefined)
  }

  useEffect(() => {
    if (!eligible) return
    const controller = new AbortController()
    let current = true
    let progressTimer: number | undefined
    async function run() {
      const wiki = await getWikiSettings()
      const settings = await getKnowledgeSettings()
      if (!current) return
      const semantic = wiki.semanticSearchEnabled && settings.globalSemanticSearchEnabled
      if (!semantic && !wiki.enabled) {
        setResult({ request, items: [], limited: false })
        return
      }
      const { filter, query, tagId } = request
      if (filter === 'conversation') return
      async function updateProgress() {
        const stats = await getKnowledgeIndexStats()
        if (!current) return
        const rows = settings.enabledSourceTypes.filter(type => filter === 'all' || type === filter).map(type => stats[type])
        const ready = rows.reduce((sum, row) => sum + row.ready, 0)
        const failed = rows.reduce((sum, row) => sum + row.failed, 0)
        const pending = rows.reduce((sum, row) => sum + row.pending + row.indexing, 0)
        setCoverage({ ready, total: ready + pending + failed, paused: settings.indexPaused, failed })
        if (pending && !settings.indexPaused) {
          progressTimer = window.setTimeout(() => void updateProgress().catch(() => {}), 4000)
        }
      }
      if (semantic) void updateProgress().catch(() => {})
      let limited = semantic && offline
      const results = await searchKnowledgeWithWiki(query, {
        limit: 20, tagId, signal: controller.signal,
        sourceTypes: filter === 'all' ? undefined : [filter],
        sourceMode: filter === 'all' ? undefined : 'only',
        mode: semantic && !offline ? 'auto' : 'keyword',
        onSemanticUnavailable: () => { limited = true },
      })
      if (!current) return
      const items = await mapSources(results)
      if (current) setResult({ request, items, limited })
    }
    const timer = window.setTimeout(() => {
      void run().catch(() => {
        if (current) setResult({ request, items: [], limited: true })
      })
    }, 700)
    return () => {
      current = false
      controller.abort()
      window.clearTimeout(timer)
      window.clearTimeout(progressTimer)
    }
  }, [eligible, request, setting, offline, revision])

  const active = result?.request === request ? result : undefined
  return { active, loading: eligible && !active, coverage, offline }
}
