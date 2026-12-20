'use client'

import { useEffect, useMemo, useState } from 'react'
import { stat } from '@tauri-apps/plugin-fs'
import type { SearchOrder, SearchResult } from '@/lib/search-utils'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'

async function lastModified(path: string) {
  const file = await getFilePathOptions(path)
  const info = await stat(file.path, { baseDir: file.baseDir })
  return info.mtime?.getTime() ?? 0
}

export function useSearchOrder(items: SearchResult[], order: SearchOrder) {
  const articles = useArticleStore(state => state.allArticle)
  // Read filesystem metadata only for matches when time ordering is requested.
  const cache = useMemo(() => new Map<string, Promise<number>>(), [articles])
  const [times, setTimes] = useState<Map<string, number>>()
  const [loaded, setLoaded] = useState<{ items: SearchResult[]; cache: typeof cache }>()
  const loading = order === 'updated' && (loaded?.items !== items || loaded.cache !== cache)
    && items.some(item => item.path && !item.remote && !item.timestamp)
  useEffect(() => {
    if (order !== 'updated') return
    let cancelled = false
    async function collect() {
      const paths = items.flatMap(item => item.path && !item.remote && !item.timestamp ? [item.path] : [])
      const values = new Map<string, number>()
      for (let i = 0; i < paths.length && !cancelled; i += 12) {
        await Promise.all(paths.slice(i, i + 12).map(async path => {
          const pending = cache.get(path) ?? lastModified(path).catch(() => 0)
          cache.set(path, pending)
          values.set(path, await pending)
        }))
      }
      if (!cancelled) {
        setTimes(values)
        setLoaded({ items, cache })
      }
    }
    void collect()
    return () => { cancelled = true }
  }, [items, order, cache])

  const results = useMemo(() => {
    if (order === 'relevance') return items
    const group = (item: SearchResult) => item.related ? 2 : item.initials ? 1 : 0
    const date = (item: SearchResult) => item.timestamp || (item.path && times?.get(item.path)) || 0
    return [...items].sort((a, b) => group(a) - group(b)
      || (order === 'updated' ? date(b) - date(a) : 0)
      || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
  }, [items, order, times])
  return { results, loading }
}
