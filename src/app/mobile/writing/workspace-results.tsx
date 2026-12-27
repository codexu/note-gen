'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { MobileVirtualList } from '../components/mobile-virtual-list'
import { MobileLoading, MobileNotice, MobileState } from '../components/mobile-feedback'
import { directoryPages } from '@/lib/mobile-directory'
import { getWorkspacePath } from '@/lib/workspace'
import { isFileDeletionPending } from '@/stores/file-deletion'
import { parentPath } from './browser-utils'

export function createFileMatcher(query: string) {
  const words = query.normalize('NFC').trim().toLowerCase().split(/\s+/)
  return (value: string) => {
    const text = value.normalize('NFC').toLowerCase()
    return words.every(word => text.includes(word))
  }
}

type ResultFile = { name: string; relativePath: string }

async function* searchPages(
  query: string,
  hiddenFolder: string | undefined,
  signal: AbortSignal,
  waitForBrowser: () => Promise<void> | undefined,
) {
  const workspace = await getWorkspacePath()
  const matches = createFileMatcher(query)
  const directories = ['']
  const order = new Intl.Collator(undefined, { numeric: true })
  const byPath = (a: ResultFile, b: ResultFile) => order.compare(a.relativePath, b.relativePath)
  const named: ResultFile[] = []
  const inPath: ResultFile[] = []
  const take = () => [...named.splice(0).sort(byPath), ...inPath.splice(0).sort(byPath)]
  let incomplete = false
  let started = performance.now()
  while (directories.length && !signal.aborted) {
    await waitForBrowser()
    if (signal.aborted) return
    const directory = directories.pop()!
    try {
      for await (const { entries } of directoryPages(workspace, directory)) {
        if (signal.aborted) return
        for (const entry of entries) {
          if (entry.isSymlink) continue
          const name = entry.name
          const relativePath = directory ? directory + '/' + name : name
          if (entry.isDirectory) {
            if (name !== hiddenFolder) directories.push(relativePath)
          } else if (name.toLowerCase().endsWith('.md') && !isFileDeletionPending(relativePath)) {
            if (matches(name)) named.push({ name, relativePath })
            else if (matches(relativePath)) inPath.push({ name, relativePath })
          }
        }
        const count = named.length + inPath.length
        if (count >= 40 || (count && performance.now() - started >= 100)) {
          yield { files: take(), incomplete, more: true }
          started = performance.now()
        }
        await waitForBrowser()
        if (signal.aborted) return
      }
    } catch {
      incomplete = true
    }
  }
  if (!signal.aborted) yield { files: take(), incomplete, more: false }
}

function resultKey(file: ResultFile) { return file.relativePath }
function estimateResult() { return 56 }

// Keep the suspended iterator and scroll offset while the editor covers the list.
export function WorkspaceResults({ active, query, hiddenFolder, onOpen, onReveal, onClear }: {
  active: boolean
  query: string
  hiddenFolder?: string
  onOpen: (path: string) => Promise<void>
  onReveal: (path: string) => void
  onClear: () => void
}) {
  const search = useTranslations('search')
  const [files, setFiles] = useState<ResultFile[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [revision, setRevision] = useState(0)
  const next = useRef<() => void>(() => {})
  const retry = () => setRevision(value => value + 1)
  const hidden = useRef(!active)
  const resume = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    hidden.current = !active
    if (active) resume.current?.()
  }, [active])

  if (useInputsChanged([query, hiddenFolder, revision])) {
    setFiles(null)
    setFailed(false)
    setHasMore(false)
  }

  useEffect(() => {
    const controller = new AbortController()
    // Suspend between native batches. A new query must also wake a hidden
    // iterator so cancellation can release its current directory handle.
    const pages = searchPages(query, hiddenFolder, controller.signal, () => {
      if (!hidden.current || controller.signal.aborted) return
      return new Promise<void>(resolve => {
        resume.current = () => {
          resume.current = undefined
          resolve()
        }
      })
    })
    let busy = false
    const load = async () => {
      if (busy || controller.signal.aborted) return
      busy = true
      try {
        const page = await pages.next()
        if (controller.signal.aborted || page.done) return
        const { files, incomplete, more } = page.value
        setFiles(previous => previous ? previous.concat(files) : files)
        setFailed(incomplete)
        setHasMore(more)
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true)
          setHasMore(false)
        }
      } finally {
        busy = false
      }
    }
    next.current = load
    const timer = window.setTimeout(load, 160)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      resume.current?.()
      void pages.return(undefined).catch(console.error)
    }
  }, [query, hiddenFolder, revision])

  const results = files ?? []
  const loadMore = useCallback(() => next.current(), [])
  const more = useTranslations('article.file.operations')
  if (!files) return failed ? <MobileState kind="error" title={more('readFailed')} onAction={retry} />
    : <MobileLoading layout="files" />
  return (
    <>
      <div className="flow-root">
        {failed && <MobileNotice title={more('readFailed')} onRetry={retry} />}
        {results.length ? <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{search('results', { count: results.length })}{hasMore && '+'}</p>
          : !failed && <MobileState kind="search" title={search('noResults')} hint={search('tryDifferentKeywords')}
            action={search('clear')} onAction={onClear} />}
      </div>
      {results.length > 0 && (
        <MobileVirtualList
          items={results}
          inactive={!active}
          onNearEnd={hasMore ? loadMore : undefined}
          itemKey={resultKey}
          estimate={estimateResult}
          renderItem={file => <ResultRow file={file} onOpen={onOpen} onReveal={onReveal} />}
        />
      )}
    </>
  )
}

const ResultRow = memo(function ResultRow({ file, onOpen, onReveal }: {
  file: ResultFile
  onOpen: (path: string) => Promise<void>
  onReveal: (path: string) => void
}) {
  const t = useTranslations('article.file.mobile')
  return (
    <div className="flex items-center gap-1 rounded-xl py-1 pl-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left active:bg-accent"
        onClick={() => void onOpen(file.relativePath)}>
        <FileText className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block truncate mobile-file-name font-medium">{file.name}</span>
          <span className="block truncate mobile-caption text-muted-foreground" dir="rtl"><bdi>{parentPath(file.relativePath) || t('root')}</bdi></span>
        </span>
      </button>
      <Button size="icon" variant="ghost" aria-label={t('reveal', { name: file.name })}
        onClick={() => onReveal(file.relativePath)}><FolderOpen /></Button>
    </div>
  )
})
