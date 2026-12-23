'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useMemo, useState } from 'react'
import { debounce } from 'lodash-es'
import { flattenFileTree } from '@/app/core/main/file/file-selection'
import { getSyncConfiguration } from '@/app/core/main/file/file-tree-action-policy'
import emitter from '@/lib/emitter'
import { recordMetadata } from '@/lib/search-utils'
import { searchWorkspaceKey } from '@/lib/search-recent'
import useArticleStore from '@/stores/article'
import useCanvasStore from '@/stores/canvas'
import useMarkStore from '@/stores/mark'
import useTagStore from '@/stores/tag'
import { useCanvasSearchProjects } from './use-canvas-search-projects'

type Status = 'loading' | 'ready' | 'failed'

async function scanFolders(remote: boolean, current: () => boolean) {
  const loaded = new Set<string>()
  while (current()) {
    const state = useArticleStore.getState()
    const folders = flattenFileTree(state.fileTree)
      .filter(entry => entry.isDirectory && !loaded.has(entry.path) && (remote || entry.isLocale))
    if (!folders.length) return
    for (let index = 0; index < folders.length; index += 4) {
      if (!current()) return
      await Promise.all(folders.slice(index, index + 4).map(({ path }) => {
        loaded.add(path)
        return remote ? state.loadFolderRemoteFiles(path) : state.loadCollapsibleFiles(path, { skipRemoteSync: true })
      }))
    }
  }
}

export function useSearchSources(enabled: boolean, revision: number, offline: boolean) {
  const articles = useArticleStore(state => state.allArticle)
  const tree = useArticleStore(state => state.fileTree)
  const treeKey = useArticleStore(state => state.fileTreeWorkspaceKey)
  const showCloud = useArticleStore(state => state.showCloudFiles)
  const marks = useMarkStore(state => state.allMarks)
  const tags = useTagStore(state => state.tags)
  const { projects, status: canvasStatus } = useCanvasSearchProjects(enabled)
  const [workspace, setWorkspace] = useState<string>()
  const [articleStatus, setArticleStatus] = useState<Status>('loading')
  const [folderStatus, setFolderStatus] = useState<Status>('loading')
  const [cloudFailed, setCloudFailed] = useState(false)
  const [recordStatus, setRecordStatus] = useState<Status>('loading')
  const [hasRead, setHasRead] = useState(false)

  if (useInputsChanged([enabled, revision])) {
    setRecordStatus('loading')
  }

  useEffect(() => {
    if (!enabled) return
    let current = true
    const scan = new AbortController()
    let request = 0
    const refresh = async () => {
      const id = ++request
      setArticleStatus('loading')
      const complete = await useArticleStore.getState().loadAllArticle(scan.signal).catch(() => null)
      if (current && id === request) {
        setArticleStatus(complete ? 'ready' : 'failed')
        if (complete !== null) setHasRead(true)
      }
    }
    const schedule = debounce(refresh, 250, { maxWait: 1500 })
    emitter.on('workspace-file-changed', schedule)
    emitter.on('editor-navigation-path-moved', schedule)
    emitter.on('editor-navigation-path-deleted', schedule)
    emitter.on('article-saved', schedule)
    emitter.on('sync-content-updated', schedule)
    void refresh()
    void Promise.allSettled([
      useMarkStore.getState().fetchAllMarks(),
      useTagStore.getState().fetchTags(),
      useCanvasStore.getState().loadProjects(),
    ]).then(results => {
      if (current) setRecordStatus(results.some(result => result.status === 'rejected') ? 'failed' : 'ready')
    })
    return () => {
      current = false
      scan.abort()
      schedule.cancel()
      emitter.off('workspace-file-changed', schedule)
      emitter.off('editor-navigation-path-moved', schedule)
      emitter.off('editor-navigation-path-deleted', schedule)
      emitter.off('article-saved', schedule)
      emitter.off('sync-content-updated', schedule)
    }
  }, [enabled, revision])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    async function scan() {
      setFolderStatus('loading')
      setCloudFailed(false)
      const key = await searchWorkspaceKey()
      if (cancelled) return
      setWorkspace(key)
      const article = useArticleStore.getState()
      if (!article.fileTreeInitialized || article.fileTreeWorkspaceKey !== key) {
        // Full-text search explicitly scans every folder and needs a complete root.
        await article.loadFileTree({ skipRemoteSync: true, completeRoot: true })
      }
      const current = () => !cancelled && useArticleStore.getState().fileTreeWorkspaceKey === key
      await scanFolders(false, current)
      if (current() && showCloud && !offline && navigator.onLine) {
        try {
          const config = await getSyncConfiguration()
          if (config.configured && current()) {
            await article.loadRemoteSyncFiles(undefined, '')
            await scanFolders(true, current)
          }
        } catch {
          if (!cancelled) setCloudFailed(true)
        }
      }
      if (!cancelled) setFolderStatus('ready')
    }
    void scan().catch(() => { if (!cancelled) setFolderStatus('failed') })
    return () => { cancelled = true }
  }, [enabled, showCloud, revision, offline])

  const records = useMemo(() => recordMetadata(enabled ? marks : [], tags), [enabled, marks, tags])
  const files = useMemo(() => enabled && workspace === treeKey
    ? flattenFileTree(tree).filter(entry => entry.isFile && (entry.isLocale || (showCloud && !offline)))
    : [], [enabled, workspace, treeKey, tree, showCloud, offline])
  const data = useMemo(() => ({
    articles: hasRead ? articles : [], records, canvases: projects,
  }), [articles, records, projects, hasRead])
  const statuses = [articleStatus, folderStatus, recordStatus, canvasStatus]
  return { data, files, tags, cloudFailed, loading: enabled && statuses.includes('loading'), failed: enabled && statuses.includes('failed') }
}
