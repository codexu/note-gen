'use client'

import { useEffect, useState } from 'react'
import { getWikiPage } from '@/db/wiki'
import { markdownPreviewText } from '@/lib/markdown-to-plain-text'
import { captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import { getWikiPageForFilePath } from '@/lib/wiki/files'
import type { WikiGraphNode } from './wiki-graph-model'

type Summary = { status: 'loading' | 'ready' | 'empty' | 'error'; text: string }
const topicSummaryHeadings = new Set(['摘要', '概述', '概要', '概览', '总结', '內容摘要', '内容摘要',
  '概覽', '總結', 'summary', 'overview', 'abstract', 'executive summary', 'tl;dr'])

export function useWikiGraphSummary(node: WikiGraphNode, contextId: string) {
  const { pageId, filePath, kind, summaryVersion } = node
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<Summary & { key: string }>()
  const key = JSON.stringify([contextId, pageId, filePath, kind, summaryVersion, attempt])

  useEffect(() => {
    if (!pageId) return
    let active = true
    const isCurrent = captureWikiWorkspaceGuard()
    // Current workspaces keep their authoritative body in Markdown. Older
    // workspaces may still have a cached page with no backing file path.
    const request = filePath ? getWikiPageForFilePath(filePath) : getWikiPage(contextId, pageId)
    void request.then(page => {
      if (!active || !isCurrent()) return
      if (!page || page.contextId !== contextId || page.id !== pageId || page.kind !== kind) {
        setLoaded({ key, status: 'error', text: '' })
        return
      }
      const text = page.status === 'archived' ? ''
        : markdownPreviewText(page.body, kind === 'topic' ? topicSummaryHeadings : undefined)
      setLoaded({ key, status: text ? 'ready' : 'empty', text })
    }).catch(() => {
      if (active && isCurrent()) setLoaded({ key, status: 'error', text: '' })
    })
    return () => { active = false }
  }, [contextId, key, pageId, filePath, kind])

  const summary: Summary = loaded?.key === key ? loaded : { status: pageId ? 'loading' : 'empty', text: '' }
  return { status: summary.status, text: summary.text, retry: () => setAttempt(value => value + 1) }
}
