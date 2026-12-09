'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getWikiFileTreeProgress } from '@/db/wiki'
import { getWikiContext, getWikiWorkspaceRevision, subscribeWikiWorkspaceChanges } from '@/lib/wiki/context'

type Entries = Awaited<ReturnType<typeof getWikiFileTreeProgress>>

const closedRevision = () => -1
const skipSubscription = () => () => {}
const loading = { entries: null, error: false }

export function useFileTreeWikiProgress(path: string, kind: 'file' | 'folder', open: boolean) {
  const revision = useSyncExternalStore(
    open ? subscribeWikiWorkspaceChanges : skipSubscription,
    open ? getWikiWorkspaceRevision : closedRevision,
    closedRevision,
  )
  const scope = useMemo(() => open ? { path, kind, revision } : null, [open, path, kind, revision])
  const [result, setResult] = useState<{
    scope: NonNullable<typeof scope>
    entries: Entries | null
    error: boolean
  } | null>(null)

  useEffect(() => {
    if (!scope) return
    let disposed = false
    let running = false
    let queued = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const current = () => !disposed && getWikiWorkspaceRevision() === scope.revision
    const refresh = async () => {
      if (running) {
        queued = true
        return
      }
      running = true
      do {
        queued = false
        try {
          const context = await getWikiContext()
          if (!current()) return
          const entries = await getWikiFileTreeProgress(context.id, scope.path, scope.kind)
          if (current()) setResult({ scope, entries, error: false })
        } catch {
          if (current()) setResult({ scope, entries: null, error: true })
        }
      } while (queued && current())
      running = false
    }
    const scheduleRefresh = () => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        void refresh()
      }, 200)
    }
    window.addEventListener('wiki-updated', scheduleRefresh)
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
      window.removeEventListener('wiki-updated', scheduleRefresh)
    }
  }, [scope])

  return result && result.scope === scope ? { entries: result.entries, error: result.error } : loading
}
