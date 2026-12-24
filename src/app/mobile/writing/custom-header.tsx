'use client'

import { captureBackPreview } from '../components/back-preview'
import { onForegroundIdle } from '../foreground'
import { scrollListToTop, useMobileNavigation, useTabReselect } from '../components/mobile-navigation'
import { getCurrentFolder } from '@/lib/path'
import { useEventCallback } from 'usehooks-ts'
import type { MobileActionDrawerItem } from '../components/mobile-action-drawer'
import { useShallow } from 'zustand/react/shallow'

import { createPortal } from 'react-dom'
import { MobileVirtualList, type ListPosition, type MobileListHandle } from '../components/mobile-virtual-list'
import { MobileListGestures } from '../components/mobile-list-gestures'
import { useFileDrag } from './use-file-drag'
import { createFileMatcher, WorkspaceResults } from './workspace-results'
import { useMobileBack } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { trackLibraryTransfer, useSyncActivity } from '@/stores/sync-activity'
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { exists, mkdir, writeTextFile } from '@tauri-apps/plugin-fs'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import { isSyncStaleError, readSyncStaleDetails } from '@/lib/sync/sync-stale-error'
import { isRemoteConnectionError } from '@/lib/sync/remote-mutation-recovery'
import { classifySyncFailure } from '@/lib/sync/sync-recovery'
import { syncQuotaDelay } from '@/lib/sync/sync-http-error'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { Check, CheckSquare, ChevronRight, ListChecks, X, ClipboardPaste, Copy, EllipsisVertical, FileInput, FilePlus, FileUp, FolderDown, FolderInput, FolderOpen, FolderPlus, FolderUp, Pencil, Scissors, Trash2 } from 'lucide-react'
import { MobileMeSheet } from '@/app/mobile/components/mobile-me-sheet'
import { MobileBackButton } from '@/components/mobile-back-button'
import { SwipeBack, type SwipeBackHandle } from '@/components/ui/swipe-back'
import { WorkspaceSwitcher } from '@/app/core/setting/file/setting-workspace'
import { Button } from '@/components/ui/button'
import { MobileLoading, MobileNotice, MobileState } from '../components/mobile-feedback'
import { MobileSearchField } from '@/app/mobile/components/mobile-search-field'
import emitter from '@/lib/emitter'
import { toast } from '@/hooks/use-toast'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { appDataDir, join } from '@tauri-apps/api/path'
import { MOBILE_DIRECTORY_BATCH, readMobileMetadata } from '@/lib/mobile-directory'
import { getFilePathOptions, getWorkspacePath } from '@/lib/workspace'
import { imageFile, previewMedia } from '@/stores/mobile-preview'
import { getWritingAssetsFolderName } from '@/lib/writing-assets-path'
import { createDirectorySelector } from './directory-entries'
import type { FileTreeVisibilityOptions } from '@/app/core/main/file/file-tree-model'
import { EntryListItem } from './entry-list-item'
import { NameInputDialog } from './name-input-dialog'
import { BrowserEntry } from './types'
import { getChildrenByPath, getNodeByPath, normalizePath, parentPath } from './browser-utils'
import { isInvalidFolderMoveTarget } from '@/app/core/main/file/file-dnd'
import { renameEntry } from '@/app/core/main/file/file-moves'
import { checkDirectory, pathExists, useFileDialogs, workspaceGuard } from '@/app/core/main/file/file-targets'
import { FileOperationDialogs } from '@/app/core/main/file/file-operation-dialogs'
import { pasteIntoFolder } from '@/app/core/main/file/folder-item/paste-into-folder'
import { getFileSelectionEntries, toClipboardItems } from '@/app/core/main/file/file-selection'
import { useFileDeletion } from '@/app/core/main/file/use-file-deletion'
import useFileDeletionStore, { isFileDeletionPending } from '@/stores/file-deletion'
import { cn } from '@/lib/utils'
import { CloudLibraryMenu } from '@/app/core/main/file/cloud-library-menu'
import { isBM25CacheFile } from '@/config/sync-exclusions'
import { useManualFileUpload, useManualFolderUpload } from '@/app/core/main/file/use-manual-file-upload'
import { pullRemoteLibraryFolder } from '@/lib/sync/remote-library'
import useClipboardStore from '@/stores/clipboard'
import { type FileTreeSyncStatus, resolveBranchSyncStatus, getSyncConfiguration } from '@/app/core/main/file/file-tree-action-policy'
import { useSelfHostedFileTreeStatus } from '@/hooks/use-self-hosted-file-tree-status'
import { prepareActiveEditorDeactivationDurably, prepareActiveEditorPathMutationDurably } from '@/lib/editor-deactivation'

function getVisibleDirectoryPath(path: string, assetsFolderName: string) {
  const normalizedPath = normalizePath(path)
  const segments = normalizedPath.split('/').filter(Boolean)
  const assetsIndex = segments.indexOf(assetsFolderName)

  return assetsIndex === -1
    ? normalizedPath
    : segments.slice(0, assetsIndex).join('/')
}

function fileKey(entry: BrowserEntry) { return entry.relativePath }
function estimateFile() { return 60 }
type EntryMeta = { modifiedAt?: string; size?: number }
type FolderPreview = {
  folder: ReturnType<typeof captureBackPreview>
  beforeSearch: ReturnType<typeof captureBackPreview>
}
type FolderPosition = { position: ListPosition; query: string; beforeSearch: ListPosition }

interface MobileFileBrowserProps {
  active: boolean
  detailVisible: boolean
  preview: boolean
  onSelectFile: (path: string) => Promise<void>
}

export function MobileFileBrowser({ active, detailVisible, preview: previewFiles, onSelectFile }: MobileFileBrowserProps) {
  const router = useRouter()
  const { setSettingsPreview } = useMobileNavigation()
  const browserRef = useRef<HTMLDivElement>(null)
  const rememberBrowser = useCallback(() => {
    setSettingsPreview(captureBackPreview(browserRef.current))
  }, [setSettingsPreview])
  const t = useTranslations('record.chat.input.fileLink')
  const tCommon = useTranslations('common')
  const tFile = useTranslations('article.file')
  const tContext = useTranslations('article.file.context')
  const uploadFile = useManualFileUpload()
  const uploadFolder = useManualFolderUpload()
  const tMobile = useTranslations('article.file.mobile')
  const tSyncStatus = useTranslations('article.file.syncStatus')
  const tTransfer = useTranslations('mobileTransfer')
  const tToolbar = useTranslations('article.file.toolbar')
  const tSync = useTranslations('settings.sync')
  const {
    loadFileTree,
    loadRemoteSyncFiles,
    loadNextMobilePage,
    closeMobileDirectory,
    loadFolderRemoteFiles,
    markFileRemote,
    setEntryLoading,
    setSortDirection,
    setSortType,
  } = useArticleStore.getState()
  const {
    activeFilePath,
    fileTree,
    fileTreeLoading,
    mobilePage,
    syncStaticAssets,
    showCloudFiles,
    showAssetsFolders,
    sortDirection,
    sortType,
  } = useArticleStore(useShallow(state => ({
    activeFilePath: state.activeFilePath,
    fileTree: state.fileTree,
    fileTreeLoading: state.fileTreeLoading,
    mobilePage: state.mobilePage,
    syncStaticAssets: state.syncStaticAssets,
    showCloudFiles: state.showCloudFiles,
    showAssetsFolders: state.showAssetsFolders,
    sortDirection: state.sortDirection,
    sortType: state.sortType,
  })))
  const assetsPath = useSettingStore(state => state.assetsPath)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const officialFileStatus = useSelfHostedFileTreeStatus()
  const pendingDeletionPaths = useFileDeletionStore(state => state.pendingPaths)
  const deleteEntries = useFileDeletion()
  const assetsFolderName = getWritingAssetsFolderName(assetsPath)

  const ensureSyncConfigured = useCallback(async () => {
    const sync = await getSyncConfiguration()
    if (sync.configured) return true

    toast({
      description: sync.reason === 'missing-repository'
        ? tSync('repositoryRequired')
        : tSync('status.unconfigured'),
      variant: 'destructive',
    })
    rememberBrowser()
    router.replace('/mobile/setting/pages/sync')
    return false
  }, [rememberBrowser, router, tSync])
  const { clipboardItems, clipboardOperation, setClipboardItem, setClipboardItems } = useClipboardStore()
  const [pasting, setPasting] = useState(false)
  const moving = useFileDialogs(state => state.busy)
  const [selection, setSelection] = useState<Set<string> | null>(null)
  const [selectingAll, setSelectingAll] = useState(false)
  const [workspaceSearch, setWorkspaceSearch] = useState(false)
  const [searchRevision, setSearchRevision] = useState(0)
  const [nameError, setNameError] = useState<'' | 'exists' | 'failed'>('')
  const [revealPath, setRevealPath] = useState('')
  const navigating = useRef(0)
  const feedback = useTranslations('mobileFeedback')
  const tSearch = useTranslations('search')
  const tSelection = useTranslations('record.mark.toolbar')
  const breadcrumb = useRef<HTMLDivElement>(null)
  const searchStart = useRef<ListPosition>({ top: 0 })
  const mutating = useRef(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [currentDir, setCurrentDir] = useState('')
  const offline = useSyncActivity(state => state.offline)
  const [folderLoading, setFolderLoading] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [initialRead, setInitialRead] = useState(true)
  const [readFailure, setReadFailure] = useState<{ dir: string; folder?: string; remote?: boolean }>()
  const refreshId = useRef(0)
  const [entryMetaMap, setEntryMetaMap] = useState(() => new Map<BrowserEntry, EntryMeta>())
  const metaCache = useRef(new Map<BrowserEntry, EntryMeta>())
  const wasActiveRef = useRef(false)
  const initializedRef = useRef(false)
  const swipe = useRef<SwipeBackHandle>(null)
  const [parents, setParents] = useState(() => new Map<string, FolderPreview>())
  const [beforeSelection, setBeforeSelection] = useState<ReturnType<typeof captureBackPreview>>(null)
  const [beforeSearch, setBeforeSearch] = useState<ReturnType<typeof captureBackPreview>>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const folderPositions = useRef(new Map<string, FolderPosition>())
  const listApi = useRef<MobileListHandle>(null)
  const remoteRefreshInFlightRef = useRef(false)

  useEffect(() => useSettingStore.subscribe((next, prev) => {
    if (next.workspacePath !== prev.workspacePath) {
      navigating.current++
      folderPositions.current.clear()
      setParents(new Map())
      setBeforeSearch(null)
      setClipboardItem(null, 'none')
      setCurrentDir('')
      setSelection(null)
      setSearchQuery('')
      setWorkspaceSearch(false)
    }
  }), [setClipboardItem])

  const [createType, setCreateType] = useState<'file' | 'folder' | null>(null)
  const [createName, setCreateName] = useState('')
  const [createTargetDir, setCreateTargetDir] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const [renameTarget, setRenameTarget] = useState<BrowserEntry | null>(null)
  const [renameName, setRenameName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const globalResults = workspaceSearch && !!searchQuery.trim()
  const { source: dragEntry, target: dragTargetPath, preview } = useFileDrag(
    listRef, active && !selection && !globalResults && !pasting && !moving && !folderLoading, currentDir,
  )

  const normalizedActivePath = normalizePath(activeFilePath)

  const currentDirLabel = useMemo(() => {
    if (!currentDir) return tMobile('root')
    return currentDir.split('/').pop() || currentDir
  }, [currentDir, tMobile])

  const visibility = useMemo<FileTreeVisibilityOptions>(() => ({
    showCloudFiles, showAssetsFolders, assetsFolderName,
    isPathHidden: pendingDeletionPaths.length ? path => isFileDeletionPending(path, workspacePath) : undefined,
  }), [showCloudFiles, showAssetsFolders, assetsFolderName, pendingDeletionPaths, workspacePath])
  const currentFolderNode = useMemo(() => getNodeByPath(fileTree, currentDir, visibility),
    [fileTree, currentDir, visibility])

  useEffect(() => {
    if (!currentDir || !visibility.isPathHidden?.(currentDir)) return
    let nextDir = parentPath(currentDir)
    while (nextDir && !getNodeByPath(fileTree, nextDir, visibility)) nextDir = parentPath(nextDir)
    setCurrentDir(nextDir)
    setSelection(null)
    setSearchQuery('')
    setWorkspaceSearch(false)
  }, [currentDir, fileTree, visibility])

  // A refresh starts a new metadata lifetime. Appending a page reuses it.
  const selectDirectory = useMemo(() => createDirectorySelector(
    currentDir, sortType, sortDirection, syncStaticAssets, visibility,
  ), [currentDir, sortType, sortDirection, syncStaticAssets, visibility, mobilePage?.generation])
  const { entries, nodes, displayEntry } = useMemo(() => {
    return selectDirectory(currentDir ? currentFolderNode?.children ?? [] : fileTree)
  }, [selectDirectory, currentDir, currentFolderNode, fileTree])

  const transfers = useSyncActivity(state => state.files)
  const syncStatus = useMemo(() => {
    const cache = new Map<string, FileTreeSyncStatus>()
    return (entry: BrowserEntry) => {
      const cached = cache.get(entry.name)
      if (cached) return cached
      const node = nodes.get(entry.name)
      if (!node) return 'local-only'
      const status = resolveBranchSyncStatus(node, entry.relativePath, officialFileStatus, transfers)
      cache.set(entry.name, status)
      return status
    }
  }, [nodes, officialFileStatus, transfers])

  const matchesEntry = useMemo(() => {
    if (!searchQuery.trim() || globalResults) return
    const matches = createFileMatcher(searchQuery)
    const known = new WeakMap<BrowserEntry, boolean>()
    return (entry: BrowserEntry) => {
      const cached = known.get(entry)
      if (cached !== undefined) return cached
      const matched = matches(entry.name)
      known.set(entry, matched)
      return matched
    }
  }, [globalResults, searchQuery])
  const visibleEntries = useMemo(() => matchesEntry ? entries.filter(matchesEntry) : entries, [entries, matchesEntry])

  // Read optional metadata only after the window settles. Entry objects
  // belong to a single directory snapshot, so a refresh invalidates old stats.
  const loadWindowMeta = useCallback((start: number, end: number) => {
    const windowEntries = visibleEntries.slice(start, end)
    const cache = metaCache.current
    let cancelled = false
    const load = async () => {
      const missing = windowEntries.filter(entry =>
        entry.isLocale && !cache.has(entry)
        && (!entry.modifiedAt || (entry.type === 'file' && typeof entry.size !== 'number')))
      if (missing.length) {
        const root = await getWorkspacePath()
        for (let offset = 0; offset < missing.length; offset += MOBILE_DIRECTORY_BATCH) {
          if (cancelled) return
          const batch = missing.slice(offset, offset + MOBILE_DIRECTORY_BATCH)
          const metadata = await readMobileMetadata(root, batch.map(entry => entry.relativePath))
          if (cancelled) return
          metadata.forEach((info, index) => {
            if (info) cache.set(batch[index], info)
          })
          while (cache.size > 256) {
            const oldest = cache.keys().next().value
            if (!oldest) break
            cache.delete(oldest)
          }
        }
      }
      if (cancelled || !cache.size) return
      const snapshot = new Map(cache)
      startTransition(() => setEntryMetaMap(previous =>
        windowEntries.some(entry => previous.get(entry) !== snapshot.get(entry)) ? snapshot : previous))
    }
    const timer = window.setTimeout(() => {
      void load().catch(error => console.warn('Unable to resolve file metadata:', error))
    }, 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [visibleEntries])

  const dateFormat = useMemo(() => new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }), [])
  const formatDateTime = useCallback((value?: string) => {
    if (!value) return ''
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date)
  }, [dateFormat])

  const formatSize = useCallback((bytes?: number) => {
    if (typeof bytes !== 'number' || Number.isNaN(bytes) || bytes < 0) return ''
    if (bytes < 1024) return `${bytes} B`
    const units = ['KB', 'MB', 'GB', 'TB']
    let value = bytes / 1024
    let index = 0
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024
      index += 1
    }
    return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`
  }, [])

  const selfHosted = !!officialFileStatus
  const getEntrySubtitle = useCallback((
    entry: BrowserEntry, syncStatus: FileTreeSyncStatus, meta?: EntryMeta,
  ) => {
    const modifiedAt = entry.modifiedAt || meta?.modifiedAt
    const size = typeof entry.size === 'number' ? entry.size : meta?.size

    if (!entry.isLocale) {
      if (entry.type === 'file') {
        const metaParts = [formatDateTime(modifiedAt), formatSize(size)].filter(Boolean)
        return metaParts.length > 0
          ? `${tMobile('remoteFileNotPulled')} · ${metaParts.join(' · ')}`
          : tMobile('remoteFileNotPulled')
      }

      const remoteFolderSummary = (
        typeof entry.fileCount === 'number' &&
        typeof entry.folderCount === 'number'
      )
        ? tMobile('folderChildren', { files: entry.fileCount, folders: entry.folderCount })
        : tMobile('remoteFolderOnly')
      const modifiedLabel = formatDateTime(modifiedAt)
      return modifiedLabel ? `${remoteFolderSummary} · ${modifiedLabel}` : remoteFolderSummary
    }

    if (entry.type === 'file') {
      const parts = [formatDateTime(modifiedAt), formatSize(size)].filter(Boolean)
      if (selfHosted || syncStatus === 'local-only') {
        return [tSyncStatus(syncStatus), ...parts].join(' · ')
      }
      return parts.length > 0 ? parts.join(' · ') : tMobile('file')
    }

    const folderSummary = (
      typeof entry.fileCount === 'number' &&
      typeof entry.folderCount === 'number'
    )
      ? tMobile('folderChildren', { files: entry.fileCount, folders: entry.folderCount })
      : tMobile('folder')

    const parts = [folderSummary, formatDateTime(modifiedAt)].filter(Boolean)
    if (selfHosted || syncStatus === 'local-only') {
      parts.unshift(tSyncStatus(syncStatus))
    }
    return parts.join(' · ')
  }, [formatDateTime, formatSize, selfHosted, tMobile, tSyncStatus])

  const isBrowserRefreshing = fileTreeLoading || folderLoading || isRefreshing || !!currentFolderNode?.loading
  const failure = readFailure?.dir === currentDir ? readFailure : undefined
  const failureTitle = failure?.remote
    ? offline ? feedback('offline') : tMobile('refreshFailed')
    : feedback(failure?.folder ? 'folder' : 'files')
  const hasMore = mobilePage?.directory === currentDir && mobilePage.more
  const showBrowserLoading = (initialRead || isBrowserRefreshing || hasMore) && visibleEntries.length === 0

  const refreshTree = useCallback(async (
    dir: string,
    options: { includeRemote?: boolean } = {}
  ) => {
    const { includeRemote = true } = options
    const request = ++refreshId.current
    const method = useSettingStore.getState().primaryBackupMethod
    const current = () => request === refreshId.current && workspacePath === useSettingStore.getState().workspacePath
      && method === useSettingStore.getState().primaryBackupMethod
    setIsRefreshing(true)
    try {
      if (includeRemote && method === 'selfHosted') {
        try {
          const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
          if (current()) await getSelfHostedSyncRuntime().wake('manual-refresh')
        } finally {
          if (current()) await loadFileTree({ skipRemoteSync: true, mobileDirectory: dir })
        }
        return
      }
      await loadFileTree({ skipRemoteSync: true, mobileDirectory: dir })
      if (includeRemote && current() && method !== 'local') await getSyncPushQueue().refreshFiles(dir)
    } finally {
      if (request === refreshId.current) setIsRefreshing(false)
    }
  }, [loadFileTree, workspacePath])

  const refreshRemoteInBackground = useCallback(async () => {
    if (document.visibilityState !== 'visible' || remoteRefreshInFlightRef.current) return
    if (syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)) return
    remoteRefreshInFlightRef.current = true
    try {
      await loadRemoteSyncFiles()
    } catch (error) {
      console.error('Background remote file tree refresh failed:', error)
    } finally {
      remoteRefreshInFlightRef.current = false
    }
  }, [loadRemoteSyncFiles])

  const readDirectory = useCallback(async (dir: string) => {
    const request = navigating.current
    setReadFailure(undefined)
    try {
      await refreshTree(dir, { includeRemote: false })
      if (request === navigating.current) void refreshRemoteInBackground()
    } catch (error) {
      if (request !== navigating.current) return
      console.error('File browser refresh failed:', error)
      setReadFailure({ dir })
    } finally {
      setInitialRead(false)
    }
  }, [refreshRemoteInBackground, refreshTree])

  useEffect(() => () => {
    wasActiveRef.current = false
    navigating.current++
    closeMobileDirectory()
  }, [closeMobileDirectory])

  // A restored document can open before the browser has ever been visible.
  // Prepare one local page after first paint; remote sync waits for activation.
  useEffect(() => {
    if (!previewFiles || initializedRef.current) return
    return onForegroundIdle(() => {
      if (initializedRef.current) return
      initializedRef.current = true
      const parent = parentPath(normalizedActivePath)
      const dir = showAssetsFolders ? parent : getVisibleDirectoryPath(parent, assetsFolderName)
      setCurrentDir(dir)
      void refreshTree(dir, { includeRemote: false })
        .catch(() => setReadFailure({ dir }))
        .finally(() => setInitialRead(false))
    })
  }, [previewFiles, normalizedActivePath, showAssetsFolders, assetsFolderName, refreshTree])

  // The browser stays mounted behind the editor. Reuse the list when
  // coming back, even after the article store has cleared activeFilePath.
  useEffect(() => {
    if (!active) {
      wasActiveRef.current = false
      navigating.current++
      setFolderLoading(false)
      return
    }
    if (globalResults) return
    if (wasActiveRef.current) {
      if (mobilePage && mobilePage.directory !== currentDir && !initialRead
        && !fileTreeLoading && !folderLoading && !isRefreshing && !failure) {
        void readDirectory(currentDir)
      }
      return
    }
    wasActiveRef.current = true
    const dir = initializedRef.current ? currentDir : parentPath(normalizedActivePath)
    initializedRef.current = true
    const initialDir = showAssetsFolders ? dir : getVisibleDirectoryPath(dir, assetsFolderName)
    setCurrentDir(initialDir)
    void readDirectory(initialDir)
  }, [active, assetsFolderName, currentDir, normalizedActivePath, readDirectory, showAssetsFolders,
    mobilePage, globalResults, initialRead, fileTreeLoading, folderLoading, isRefreshing, failure])

  useLayoutEffect(() => {
    if (breadcrumb.current) breadcrumb.current.scrollLeft = breadcrumb.current.scrollWidth
  }, [currentDir, globalResults, selection === null])

  function capturePosition(): ListPosition {
    return listApi.current?.capture() ?? { top: listRef.current?.scrollTop ?? 0 }
  }

  function updateQuery(value: string) {
    navigating.current++
    setFolderLoading(false)
    if (!searchQuery && value) {
      searchStart.current = capturePosition()
      setBeforeSearch(captureBackPreview(browserRef.current, true))
    }
    if (!value) setBeforeSearch(null)
    if (!value.trim()) setWorkspaceSearch(false)
    if (!value && searchQuery) {
      folderPositions.current.set(currentDir, {
        position: searchStart.current, query: '', beforeSearch: { top: 0 },
      })
    }
    setSearchQuery(value)
  }

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [currentDir, searchQuery])

  useLayoutEffect(() => {
    const saved = folderPositions.current.get(currentDir)
    if (!saved || saved.query !== searchQuery || !listApi.current || globalResults) return
    listApi.current.restore(saved.position)
    folderPositions.current.delete(currentDir)
  }, [currentDir, searchQuery, globalResults, visibleEntries.length])

  function goToAncestor(path: string) {
    if (dragEntry) return
    navigating.current++
    setFolderLoading(false)
    setWorkspaceSearch(false)
    setBeforeSearch(parents.get(path)?.beforeSearch ?? null)
    setParents(previous => {
      const next = new Map(previous)
      for (const key of next.keys()) {
        if (!path || (key && !path.startsWith(key + '/'))) next.delete(key)
      }
      return next
    })
    const position = folderPositions.current.get(path)
    searchStart.current = position?.beforeSearch ?? { top: 0 }
    setSearchQuery(position?.query ?? '')
    setCurrentDir(path)
  }

  const startSelection = useCallback((path?: string) => {
    setBeforeSelection(captureBackPreview(browserRef.current))
    setSelection(new Set(path ? [path] : []))
  }, [])

  useEffect(() => {
    if (!selection) setBeforeSelection(null)
  }, [selection])

  function handleBrowserBack() {
    if (selection) setSelection(null)
    else if (searchQuery) updateQuery('')
    else if (currentDir) goToAncestor(parentPath(currentDir))
  }
  useTabReselect('writing', active && !dragEntry, () => {
    if (selection || searchQuery) handleBrowserBack()
    else if (currentDir && !detailVisible) goToAncestor('')
    else scrollListToTop(listRef.current)
  })
  useMobileBack(active && detailVisible && (!!selection || !!searchQuery) && !dragEntry, handleBrowserBack)

  useEffect(() => {
    if (!active || showAssetsFolders) return

    const nextDir = getVisibleDirectoryPath(currentDir, assetsFolderName)
    if (nextDir === currentDir) return

    setCurrentDir(nextDir)
    setSearchQuery('')
    setSelection(null)
    setWorkspaceSearch(false)
  }, [active, assetsFolderName, currentDir, showAssetsFolders])

  const ensureLocalFolder = useCallback(async (dir: string) => {
    if (!dir) return
    const parentPathOptions = await getFilePathOptions(dir)
    const parentExists = parentPathOptions.baseDir
      ? await exists(parentPathOptions.path, { baseDir: parentPathOptions.baseDir })
      : await exists(parentPathOptions.path)

    if (!parentExists) {
      if (parentPathOptions.baseDir) {
        await mkdir(parentPathOptions.path, { baseDir: parentPathOptions.baseDir, recursive: true })
      } else {
        await mkdir(parentPathOptions.path, { recursive: true })
      }
    }
  }, [])

  function retryRead() {
    if (failure?.remote) void refreshFromMenu()
    else if (failure?.folder) void enterFolder(failure.folder)
    else void readDirectory(currentDir)
  }

  const enterFolder = async (path: string) => {
    const remoteOnly = getNodeByPath(fileTree, path, visibility)?.isLocale === false
    const parent = captureBackPreview(browserRef.current)
    const request = ++navigating.current
    setReadFailure(undefined)
    setFolderLoading(true)
    try {
      await refreshTree(path, { includeRemote: false })
      if (request !== navigating.current) return
      setSelection(null)
      setParents(previous => {
        // Keep only the nearest ancestors. Never retain sibling folders.
        const next = new Map(previous)
        for (const key of next.keys()) {
          if (key && !currentDir.startsWith(key + '/')) next.delete(key)
        }
        next.set(currentDir, { folder: parent, beforeSearch: searchQuery ? beforeSearch : null })
        if (next.size > 4) next.delete(next.keys().next().value ?? '')
        return next
      })
      folderPositions.current.set(currentDir, {
        position: capturePosition(), query: searchQuery, beforeSearch: searchStart.current,
      })
      setCurrentDir(path)
      setBeforeSearch(null)
      setSearchQuery('')
      const remote = loadFolderRemoteFiles(path).catch(error => {
        if (remoteOnly && request === navigating.current) setReadFailure({ dir: path, remote: true })
        console.debug('Remote folder refresh unavailable', error)
      })
      // Local content stays usable while cloud metadata catches up.
      if (remoteOnly) await remote
    } catch (error) {
      if (request !== navigating.current) return
      console.error('Could not open folder', error)
      setReadFailure({ dir: currentDir, folder: path })
    } finally {
      if (request === navigating.current) setFolderLoading(false)
    }
  }

  async function revealFile(path: string) {
    const request = ++navigating.current
    try {
      const directory = parentPath(path)
      await refreshTree(directory, { includeRemote: false })
      while (request === navigating.current) {
        const { fileTree, mobilePage, fileTreeLoading } = useArticleStore.getState()
        if (fileTreeLoading || getCurrentFolder(path, fileTree)?.isLocale || mobilePage?.directory !== directory || !mobilePage.more) break
        await loadNextMobilePage(directory)
      }
      if (request !== navigating.current) return
      if (!getCurrentFolder(path, useArticleStore.getState().fileTree)?.isLocale) {
        setSearchRevision(value => value + 1)
        toast({ title: tMobile('refreshFailed'), variant: 'destructive' })
        return
      }
      setCurrentDir(parentPath(path))
      setWorkspaceSearch(false)
      setSearchQuery('')
      setRevealPath(path)
    } catch {
      toast({ title: tMobile('refreshFailed'), variant: 'destructive' })
    }
  }

  useEffect(() => {
    if (!revealPath || globalResults) return
    const index = visibleEntries.findIndex(item => item.relativePath === revealPath)
    if (index >= 0) listApi.current?.reveal(index)
    const timer = window.setTimeout(() => setRevealPath(''), 1800)
    return () => window.clearTimeout(timer)
  }, [revealPath, globalResults, visibleEntries])

  const openEntry = async (entry: BrowserEntry) => {
    if (entry.isLoading || isFileDeletionPending(entry.relativePath, workspacePath)) return
    if (selection) {
      if (moving || pasting) return
      const next = new Set(selection)
      if (next.has(entry.relativePath)) next.delete(entry.relativePath)
      else next.add(entry.relativePath)
      setSelection(next)
      mobileHaptic('selection')
      return
    }
    navigating.current++
    setFolderLoading(false)
    if (entry.type === 'folder') {
      await enterFolder(entry.relativePath)
      return
    }

    if (!entry.name.toLowerCase().endsWith('.md')) {
      if (!entry.isLocale || entry.isSymlink) {
        toast({ title: tTransfer('localOnly'), mobile: true })
        return
      }
      const request = navigating.current
      try {
        const options = await getFilePathOptions(entry.relativePath)
        const path = options.baseDir === undefined ? options.path : await join(await appDataDir(), options.path)
        if (request !== navigating.current || useSettingStore.getState().workspacePath !== workspacePath) return
        if (!imageFile.test(entry.name)) {
          previewMedia([{ path, name: entry.name }])
          return
        }
        const folder = path.slice(0, path.lastIndexOf('/') + 1)
        const images = visibleEntries.filter(file => file.type === 'file' && file.isLocale && !file.isLoading
          && !file.isSymlink && imageFile.test(file.name) && !isFileDeletionPending(file.relativePath, workspacePath))
        previewMedia(images.map(file => ({ name: file.name, path: folder + file.name })),
          images.findIndex(file => file.relativePath === entry.relativePath))
      } catch {
        toast({ title: tTransfer('pickError'), variant: 'destructive' })
      }
      return
    }

    await onSelectFile(entry.relativePath)
  }

  async function importFiles() {
    try {
      const { pickMobileFiles } = await import('@/app/mobile/transfer/import-items')
      await pickMobileFiles(currentDir)
    } catch {
      toast({ title: tTransfer('pickError'), variant: 'destructive' })
    }
  }

  // Keep refresh errors separate from completed uploads and downloads.
  async function refreshFromMenu() {
    const request = navigating.current
    setReadFailure(undefined)
    try {
      await refreshTree(currentDir)
    } catch (error) {
      console.error('Unable to refresh file list', error)
      if (request === navigating.current) setReadFailure({ dir: currentDir, remote: true })
    }
  }

  function transferHint(error: unknown) {
    if (isSyncStaleError(error)) {
      const detail = readSyncStaleDetails(error)
      if (detail?.source === 'remote' && detail.check === 'version' && detail.path) {
        return feedback('remoteVersion', { path: detail.path })
      }
      return feedback('transferChanged')
    }
    const message = error instanceof Error ? error.message : String(error)
    if (message.startsWith('Attachment unavailable')) return feedback('attachmentUnavailable')
    if (classifySyncFailure(error) === 'rate-limit') return feedback('transferLimited')
    const status = /\bHTTP (\d{3})\b/.exec(message)?.[1]
    if (status === '401' || status === '403') return feedback('transferAccess')
    if (status) return feedback('transferHttp', { status })
    if (navigator.onLine === false) return feedback('offlineTransfer')
    if (message.startsWith('SYNC_GITEE_CONNECTION_FAILED:') || isRemoteConnectionError(error)) {
      return feedback('transferConnection')
    }
    return feedback('transferHint')
  }

  const handleUploadEntry = async (entry: BrowserEntry) => {
    if (!entry.isLocale || entry.isLoading) return
    if (!await ensureSyncConfigured()) return

    setEntryLoading(entry.relativePath, true)
    const isFolder = entry.type === 'folder'
    const progressToast = toast({
      mobile: true,
      title: tContext(isFolder ? 'uploadFolderProgress' : 'uploadFileProgress'),
      description: entry.name,
      duration: Infinity,
    })

    try {
      if (isFolder) {
        const result = await uploadFolder(entry.relativePath, progress => {
          if (progress.phase === 'uploaded' && progress.path && progress.sha) {
            markFileRemote(progress.path, progress.sha)
          }
          if (progress.path) {
            progressToast.update({
              title: tContext('uploadFolderProgress'),
              description: `${progress.completed ?? progress.current}/${progress.total} · ${progress.path}`,
              duration: Infinity,
            })
          }
        })
        progressToast.update({
          title: tContext('uploadFolderSuccess'),
          description: tContext('uploadFolderResult', {
            uploaded: result.uploaded,
            skipped: result.skipped,
            failed: result.failed.length,
          }),
          variant: result.failed.length > 0 ? 'destructive' : 'default',
          duration: 5000,
        })
      } else {
        const sha = await uploadFile(entry.relativePath)
        if (sha === null) {
          progressToast.dismiss()
          return
        }
        markFileRemote(entry.relativePath, sha)
        progressToast.update({
          title: tContext('uploadFileSuccess'),
          description: entry.name,
          duration: 3000,
        })
      }
      await refreshFromMenu()
    } catch (error) {
      console.error('File transfer failed', error)
      progressToast.update({
        title: tContext(isFolder ? 'uploadFolderError' : 'uploadFileError'),
        description: transferHint(error),
        variant: 'destructive',
        duration: 5000,
      })
    } finally {
      setEntryLoading(entry.relativePath, false)
    }
  }

  const handleSyncFolder = async (entry: BrowserEntry) => {
    if (entry.type !== 'folder' || entry.isLoading) return
    if (!await ensureSyncConfigured()) return

    setEntryLoading(entry.relativePath, true)
    const progressToast = toast({
      mobile: true,
      title: tContext('syncFolderProgress'),
      description: entry.name,
      duration: Infinity,
    })
    try {
      const pull = pullRemoteLibraryFolder.bind(null, entry.relativePath)
      const result = await trackLibraryTransfer('pull-files', entry.relativePath, pull, progress => {
        if (!progress.path) return
        progressToast.update({
          title: tContext('syncFolderProgress'),
          description: `${progress.completed ?? progress.current}/${progress.total} · ${progress.path}`,
          duration: Infinity,
        })
      })
      progressToast.update({
        title: tContext('syncFolderSuccess'),
        description: tFile('cloudLibrary.pullResult', {
          downloaded: result.downloaded,
          skipped: result.skipped,
          failed: result.failed.length,
        }),
        variant: result.failed.length > 0 ? 'destructive' : 'default',
        duration: 5000,
      })
      await refreshFromMenu()
    } catch (error) {
      console.error('File transfer failed', error)
      progressToast.update({
        title: tContext('syncFolderError'),
        description: transferHint(error),
        variant: 'destructive',
        duration: 5000,
      })
    } finally {
      setEntryLoading(entry.relativePath, false)
    }
  }

  const selectable = useMemo(() => visibleEntries.filter(item => !item.isLoading && !!item.name), [visibleEntries])
  const selected = selection ? selectable.filter(item => selection.has(item.relativePath)) : []
  const anchor = useRef<{ dir: string; query: string; position: ListPosition } | null>(null)
  const loadMore = useEventCallback(async () => {
    if (!active || globalResults || !hasMore || fileTreeLoading || folderLoading || isRefreshing || failure || dragEntry) return
    const request = navigating.current
    try {
      await loadNextMobilePage(currentDir, () => {
        if (request === navigating.current && listApi.current) {
          anchor.current = { dir: currentDir, query: searchQuery, position: listApi.current.capture() }
        }
      })
    } catch {
      if (request === navigating.current) setReadFailure({ dir: currentDir })
    }
  })

  // A new batch can sort above the viewport. Keep the same row under the finger.
  useLayoutEffect(() => {
    const saved = anchor.current
    anchor.current = null
    if (saved?.dir === currentDir && saved.query === searchQuery && saved.position.top > 0) {
      listApi.current?.restore(saved.position)
    }
  }, [currentDir, searchQuery, visibleEntries, mobilePage])

  // Debounce typing once, not once per directory page with no matches.
  const [settledQuery, setSettledQuery] = useState('')
  useEffect(() => {
    if (!matchesEntry) return
    const timer = window.setTimeout(() => setSettledQuery(searchQuery), 140)
    return () => window.clearTimeout(timer)
  }, [matchesEntry, searchQuery])
  const waitingForInput = !!matchesEntry && searchQuery !== settledQuery && !selectingAll
  const preloadFiles = useCallback(() => {
    if (mobilePage?.more && !fileTreeLoading && !folderLoading && !isRefreshing && !dragEntry && !failure) {
      void loadMore()
    }
  }, [mobilePage, fileTreeLoading, folderLoading, isRefreshing, dragEntry, failure, loadMore])

  // Continue across batches containing only hidden or non-matching files.
  useEffect(() => {
    if (!selection || failure) setSelectingAll(false)
    else if (selectingAll && !hasMore && !isBrowserRefreshing) {
      setSelection(new Set(selectable.map(entry => entry.relativePath)))
      setSelectingAll(false)
    }
    if (!active || globalResults || !hasMore || fileTreeLoading || folderLoading || isRefreshing || failure || dragEntry) return
    if (waitingForInput || (visibleEntries.length && !selectingAll)) return
    const timer = window.setTimeout(() => void loadMore(), 0)
    return () => window.clearTimeout(timer)
  }, [active, globalResults, hasMore, mobilePage, failure, dragEntry, fileTreeLoading, folderLoading, isRefreshing, isBrowserRefreshing, loadMore,
    waitingForInput, selectable, selectingAll, selection, visibleEntries.length])

  const allSelected = !hasMore && selected.length > 0 && selected.length === selectable.length
  const canTransfer = selected.length > 0 && selected.every(item => item.isLocale && !item.isSymlink)
  const busy = moving || pasting || selectingAll
  const canPaste = clipboardItems.length > 0 && !busy && (!currentDir || !!currentFolderNode?.isLocale)
    && clipboardItems.every(item => !isInvalidFolderMoveTarget(item.path, currentDir))
    && (clipboardOperation !== 'cut' || clipboardItems.some(item => parentPath(item.path) !== currentDir))

  function selectEntries(entries: BrowserEntry[]) {
    const items = getFileSelectionEntries(useArticleStore.getState().fileTree, entries.map(entry => entry.relativePath))
    if (!items.length || items.length !== entries.length || items.some(item => item.item.loading || item.item.isEditing
      || isFileDeletionPending(item.path, workspacePath))) {
      toast({ title: tFile('operations.busy'), variant: 'destructive' })
      return []
    }
    return items
  }

  function putOnClipboard(entries: BrowserEntry[], operation: 'copy' | 'cut') {
    const items = selectEntries(entries)
    if (!items.length || items.some(item => !item.isLocale || item.item.isSymlink)) return
    setClipboardItems(toClipboardItems(items), operation)
    setSelection(null)
    mobileHaptic('selection')
  }

  const handlePaste = async (folderPath: string, duplicate?: BrowserEntry) => {
    if (busy || mutating.current) return
    const items = duplicate ? toClipboardItems(selectEntries([duplicate])) : clipboardItems
    if (!items.length || items.some(item => isInvalidFolderMoveTarget(item.path, folderPath))) {
      toast({ title: tMobile('moveInvalidTarget'), variant: 'destructive' })
      return
    }
    const assertCurrent = workspaceGuard()
    mutating.current = true
    setPasting(true)
    try {
      if ((duplicate || clipboardOperation === 'copy') && !await prepareActiveEditorPathMutationDurably(
        useArticleStore.getState().activeFilePath, items.map(item => item.path),
      )) return
      assertCurrent()
      const ok = await pasteIntoFolder({
        clipboardItem: items[0],
        clipboardItems: items,
        clipboardOperation: duplicate ? 'copy' : clipboardOperation,
        folderPath,
        emptyToastTitle: tFile('clipboard.empty'),
        pastedToastTitle: tFile('clipboard.pasted'),
        pasteFailedToastTitle: tFile('clipboard.pasteFailed'),
        loadFileTree: () => refreshTree(folderPath, { includeRemote: false }).catch(() => {
          toast({ title: tMobile('refreshFailed'), variant: 'destructive' })
        }),
        setClipboardItem: () => {
          // A conflict choice can leave some cut items at their source.
          if (useClipboardStore.getState().clipboardItems !== items) return
          const remaining = getFileSelectionEntries(useArticleStore.getState().fileTree, items.map(item => item.path))
          setClipboardItems(toClipboardItems(remaining), 'cut')
        },
      })
      if (ok) mobileHaptic('success')
    } catch (error) {
      toast({ title: tFile('clipboard.pasteFailed'), variant: 'destructive', description: String(error) })
    } finally {
      mutating.current = false
      setPasting(false)
    }
  }

  function startMove(entries: BrowserEntry[]) {
    const items = selectEntries(entries)
    if (items.length) useFileDialogs.setState({ move: items.map(item => item.path) })
  }

  async function handleDelete(entries: BrowserEntry[]) {
    const items = selectEntries(entries)
    if (!items.length) return
    await deleteEntries(items, failed => {
      if (selection) setSelection(failed.length ? new Set(failed) : null)
      if (!failed.length) mobileHaptic('success')
    })
  }

  function startCreate(kind: 'file' | 'folder', target: string) {
    setNameError('')
    setCreateType(kind)
    setCreateName('')
    setCreateTargetDir(target)
  }

  const targetDir = createTargetDir ?? currentDir
  const newName = createName.trim()
  const createFilename = createType === 'file' && !/\.md$/i.test(newName) ? newName + '.md' : newName
  const renameExtension = renameTarget?.type === 'file' && /\.md$/i.test(renameTarget.name)
    ? renameTarget.name.slice(-3) : ''
  const renameFilename = renameExtension && !/\.md$/i.test(renameName.trim())
    ? renameName.trim() + renameExtension : renameName.trim()

  function nameTaken(dir: string, name: string, except?: string) {
    const key = name.normalize('NFC').toLowerCase()
    return getChildrenByPath(fileTree, dir).some(node => node.name !== except && node.name.normalize('NFC').toLowerCase() === key)
  }

  async function handleCreateConfirm() {
    if (!createType || !newName || mutating.current) return
    const assertCurrent = workspaceGuard()
    const isFile = createType === 'file'
    const path = targetDir ? targetDir + '/' + createFilename : createFilename
    mutating.current = true
    setNameError('')
    setCreating(true)
    try {
      assertCurrent()
      await ensureLocalFolder(targetDir)
      assertCurrent()
      await checkDirectory(targetDir)
      if (await pathExists(path) || nameTaken(targetDir, createFilename)) {
        setNameError('exists')
        return
      }
      if (isFile && !await prepareActiveEditorDeactivationDurably(normalizedActivePath)) return
      const options = await getFilePathOptions(path)
      assertCurrent()
      if (isFile) await writeTextFile(options.path, '', { baseDir: options.baseDir, createNew: true })
      else await mkdir(options.path, { baseDir: options.baseDir })
      assertCurrent()
      setCreateType(null)
      setCreateName('')
      setCreateTargetDir(null)
      useArticleStore.getState().insertLocalEntry(path, !isFile)
      mobileHaptic('success')
      if (isFile) emitter.emit('article-saved', { path, content: '' })
      else if (targetDir === currentDir) {
        updateQuery('')
        setRevealPath(path)
      }
      await refreshTree(targetDir, { includeRemote: false }).catch(() => {
        toast({ title: tMobile('refreshFailed'), variant: 'destructive' })
      })
      if (isFile && useSettingStore.getState().workspacePath === workspacePath
        && useArticleStore.getState().activeFilePath === activeFilePath) await onSelectFile(path)
    } catch (error) {
      console.error('File operation failed', error)
      setNameError('failed')
    } finally {
      mutating.current = false
      setCreating(false)
    }
  }

  function startRename(entry: BrowserEntry) {
    if (!entry.isLocale || entry.isLoading || entry.isSymlink || isFileDeletionPending(entry.relativePath, workspacePath)) return
    setNameError('')
    setRenameTarget(entry)
    setRenameName(entry.type === 'file' ? entry.name.replace(/\.md$/i, '') : entry.name)
  }

  async function handleRenameConfirm() {
    if (!renameTarget || !renameName.trim() || mutating.current) return
    const assertCurrent = workspaceGuard()
    const dir = parentPath(renameTarget.relativePath)
    const path = dir ? dir + '/' + renameFilename : renameFilename
    if (path === renameTarget.relativePath) return
    mutating.current = true
    setNameError('')
    setRenaming(true)
    try {
      if (await pathExists(path) || nameTaken(dir, renameFilename, renameTarget.name)) {
        setNameError('exists')
        return
      }
      assertCurrent()
      await renameEntry(renameTarget.relativePath, path)
      setRenameTarget(null)
      setRenameName('')
      if (!createFileMatcher(searchQuery)(renameFilename)) updateQuery('')
      setRevealPath(path)
      mobileHaptic('success')
    } catch (error) {
      console.error('File operation failed', error)
      setNameError('failed')
    } finally {
      mutating.current = false
      setRenaming(false)
    }
  }

  // Keep row props stable while handlers see the latest selection and workspace.
  const onOpenEntry = useEventCallback(openEntry)
  const onMove = useEventCallback(startMove)
  const onRename = useEventCallback(startRename)
  const onCreate = useEventCallback(startCreate)
  const onUpload = useEventCallback(handleUploadEntry)
  const onSyncFolder = useEventCallback(handleSyncFolder)
  const onClipboard = useEventCallback(putOnClipboard)
  const onPaste = useEventCallback(handlePaste)
  const onDelete = useEventCallback(handleDelete)
  const hasClipboard = clipboardItems.length > 0
  const getEntryActions = useCallback((entry: BrowserEntry): MobileActionDrawerItem[] => [
    {
      key: 'select',
      disabled: false,
      label: tSelection('multiSelect'),
      icon: <CheckSquare />,
      afterClose: () => startSelection(entry.relativePath),
    },
    {
      key: 'move',
      label: tFile('operations.moveTo'),
      icon: <FolderInput />,
      afterClose: () => onMove([entry]),
      disabled: !entry.isLocale || entry.isSymlink,
    },
    {
      key: 'rename',
      label: tContext('rename'),
      icon: <Pencil />,
      afterClose: () => onRename(entry),
      disabled: !entry.isLocale || entry.isSymlink,
    },
    ...(entry.type === 'folder' ? [{
      key: 'new-file',
      label: tContext('newFile'),
      icon: <FilePlus className="size-4" />,
      afterClose: () => onCreate('file', entry.relativePath),
      disabled: !entry.isLocale || entry.isSymlink,
    }, {
      key: 'new-folder',
      label: tContext('newFolder'),
      icon: <FolderPlus className="size-4" />,
      afterClose: () => onCreate('folder', entry.relativePath),
      disabled: !entry.isLocale || entry.isSymlink,
    }] : []),
    ...(selfHosted || (entry.type === 'file' && isBM25CacheFile(entry.name)) ? [] : entry.type === 'file' ? [{
      key: 'upload',
      label: tContext('uploadFile'),
      icon: <FileUp className="size-4" />,
      afterClose: () => onUpload(entry),
      disabled: !entry.isLocale || entry.isLoading,
    }] : [{
      key: 'upload-folder',
      label: tContext('uploadFolder'),
      icon: <FolderUp className="size-4" />,
      afterClose: () => onUpload(entry),
      disabled: !entry.isLocale || entry.isLoading,
      separatorBefore: true,
    }, {
      key: 'sync-folder',
      label: tContext('syncFolder'),
      icon: <FolderDown className="size-4" />,
      afterClose: () => onSyncFolder(entry),
      disabled: entry.isLoading,
    }]),
    {
      key: 'cut',
      label: tContext('cut'),
      icon: <Scissors className="size-4" />,
      afterClose: () => onClipboard([entry], 'cut'),
      disabled: !entry.isLocale || entry.isSymlink,
      separatorBefore: true,
    },
    {
      key: 'copy',
      label: tContext('copy'),
      icon: <Copy className="size-4" />,
      afterClose: () => onClipboard([entry], 'copy'),
      disabled: !entry.isLocale || entry.isSymlink,
    },
    ...(entry.type === 'folder' ? [{
      key: 'duplicate',
      label: tContext('duplicate'),
      icon: <Copy className="size-4" />,
      afterClose: () => onPaste(parentPath(entry.relativePath), entry),
      disabled: !entry.isLocale || entry.isSymlink,
    }] : []),
    {
      key: 'paste',
      label: tContext('paste'),
      icon: <ClipboardPaste className="size-4" />,
      afterClose: () => onPaste(entry.type === 'folder' ? entry.relativePath : currentDir),
      disabled: !hasClipboard || !entry.isLocale || entry.isSymlink,
    },
    {
      key: 'delete',
      label: tContext('delete'),
      icon: <Trash2 className="size-4" />,
      afterClose: () => onDelete([entry]),
      disabled: !entry.name || entry.isLoading || renaming,
      destructive: true,
      separatorBefore: true,
    },
  ].map(action => ({
    ...action,
    disabled: busy || action.disabled || entry.isLoading || isFileDeletionPending(entry.relativePath, workspacePath),
  })), [
    busy, currentDir, hasClipboard, renaming, selfHosted, workspacePath, tSelection, tFile, tContext,
    startSelection, onMove, onRename, onCreate, onUpload, onSyncFolder, onClipboard, onPaste, onDelete,
  ])

  // A restored file or a deep ancestor can lack a captured viewport. Reuse
  // only the cached parent entries around this folder, without another reader.
  const parentPreview = useMemo(() => {
    if (!active || detailVisible || selection || searchQuery || !currentDir) return null
    const parent = parentPath(currentDir)
    const captured = parents.get(parent)?.folder
    if (captured) return captured
    const siblings = parent ? getNodeByPath(fileTree, parent, visibility)?.children : fileTree
    if (!siblings?.length) return null
    const index = siblings.findIndex(node => node.name === currentDirLabel)
    const start = Math.max(0, index - MOBILE_DIRECTORY_BATCH / 2)
    const select = createDirectorySelector(parent, sortType, sortDirection, syncStaticAssets, visibility)
    const { entries, nodes } = select(siblings.slice(start, start + MOBILE_DIRECTORY_BATCH))
    const selected = entries.findIndex(entry => entry.relativePath === currentDir)
    const first = Math.max(0, selected - 5)
    return (
      <div className="flex h-full flex-col overflow-hidden bg-background">
        <header className="mobile-page-header flex shrink-0 items-center gap-2 border-b px-2">
          <ChevronRight className="mx-3 size-5 rotate-180" />
          <span className="mobile-page-title min-w-0 flex-1 truncate">{parent.split('/').pop() || tMobile('root')}</span>
          <div className="flex shrink-0 items-center">
            <FilePlus className="mx-3 size-5 shrink-0" /><FolderPlus className="mx-3 size-5 shrink-0" />
            <CheckSquare className="mx-3 size-5" />
            <EllipsisVertical className="mx-3 size-5" />
          </div>
        </header>
        <div className="mx-auto w-full max-w-3xl px-3 pt-2">
          <div className="mb-2 flex items-center gap-1">
            <MobileSearchField value="" onChange={() => {}} placeholder={tMobile('searchFiles')} />
          </div>
          {entries.slice(first, first + 24).map(entry => {
            const node = nodes.get(entry.name)
            return <EntryListItem key={entry.relativePath} entry={entry} isActive={false}
              getSubtitle={getEntrySubtitle} isDragging={false} isDropTarget={false}
              syncStatus={node ? resolveBranchSyncStatus(node, entry.relativePath, officialFileStatus, transfers) : 'local-only'}
              onOpen={onOpenEntry} getActions={getEntryActions} />
          })}
        </div>
      </div>
    )
  }, [active, detailVisible, selection, searchQuery, currentDir, currentDirLabel, parents, fileTree,
    visibility, sortType, sortDirection, syncStaticAssets, tMobile, getEntrySubtitle, officialFileStatus,
    transfers, onOpenEntry, getEntryActions])

  return (
    <SwipeBack
      ref={swipe}
      enabled={active && !dragEntry && !detailVisible && Boolean(selection || searchQuery || currentDir)}
      backIdentity={JSON.stringify([currentDir, !!selection, !!searchQuery])}
      inPlace
      backdrop={selection ? beforeSelection : searchQuery ? beforeSearch : parentPreview}
      onBack={handleBrowserBack}
    >
      <div ref={browserRef} data-file-browser className="flex h-full min-h-0 w-full flex-col bg-background">
        {selection ? (
          <header className="mobile-page-header flex shrink-0 items-center gap-1 border-b px-2">
            <Button size="icon" variant="ghost" aria-label={tCommon('cancel')} onClick={() => setSelection(null)}><X /></Button>
            <span role="status" className="min-w-0 flex-1 truncate text-center font-medium tabular-nums">
              {tSelection('selectedCount', { count: selected.length })}
            </span>
            <Button size="icon" variant="ghost" aria-label={tSelection(allSelected ? 'deselectAll' : 'selectAll')} aria-pressed={allSelected}
              disabled={selectingAll || isBrowserRefreshing || !!failure}
              onClick={() => {
                if (hasMore) setSelectingAll(true)
                else setSelection(new Set(allSelected ? [] : selectable.map(item => item.relativePath)))
              }}>
              <ListChecks />
            </Button>
          </header>
        ) : (
          <header className="mobile-page-header flex w-full [.mobile-keyboard-compact_&]:hidden items-center gap-2 border-b bg-background px-2 text-sm">
            <div className="flex shrink-0 items-center">
              {currentDir || searchQuery ? (
                <MobileBackButton label={tCommon('back')} onClick={() => swipe.current?.back()} />
              ) : (
                <MobileMeSheet active={active} edgeEnabled={!searchQuery} />
              )}
            </div>
            <div className="mobile-page-title min-w-0 flex-1 truncate text-left" title={currentDirLabel}>
              {currentDirLabel}
            </div>
            <div className="flex shrink-0 items-center">
              {!searchQuery && !dragEntry && <>
                <Button variant="ghost" size="icon" disabled={busy} onClick={() => startCreate('file', currentDir)}
                  aria-label={tToolbar('newArticle')}><FilePlus /></Button>
                <Button variant="ghost" size="icon" disabled={busy} onClick={() => startCreate('folder', currentDir)}
                  aria-label={tToolbar('newFolder')}><FolderPlus /></Button>
              </>}
              {!globalResults && <Button variant="ghost" size="icon" aria-label={tSelection('multiSelect')}
                disabled={!selectable.length || busy} onClick={() => { mobileHaptic('selection'); startSelection() }}><CheckSquare /></Button>}
              <WorkspaceSwitcher renderTrigger={workspace => (
                <CloudLibraryMenu
                  onOpenSyncSettings={rememberBrowser}
                  className="size-9 shrink-0"
                  actions={[
                    {
                      key: 'import-files',
                      label: tTransfer('importFile'),
                      icon: <FileInput />,
                      disabled: busy || !!searchQuery || (!!currentDir && !currentFolderNode?.isLocale),
                      deferUntilClose: true,
                      onSelect: importFiles,
                    },
                    {
                      key: 'select-workspace',
                      icon: <FolderOpen />,
                      deferUntilClose: true,
                      ...workspace,
                    },
                  ]}
                  onRefresh={() => {
                    if (globalResults) setSearchRevision(value => value + 1)
                    else void refreshFromMenu()
                  }}
                  refreshing={isBrowserRefreshing}
                  sortOptions={{
                    type: sortType,
                    direction: sortDirection,
                    setType: setSortType,
                    setDirection: setSortDirection,
                  }}
                />
              )} />
            </div>
          </header>
        )}

        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-hidden px-3 pt-2">
          {currentDir && !selection && !globalResults && (
            <nav ref={breadcrumb} aria-label={tMobile('location')} data-swipe-back-ignore
              className="scrollbar-hide mb-1 flex [.mobile-keyboard-open_&]:hidden shrink-0 items-center overflow-x-auto overscroll-x-contain text-sm text-muted-foreground">
              {['', ...currentDir.split('/')].map((part, index, parts) => {
                const path = parts.slice(1, index + 1).join('/')
                const current = path === currentDir
                return (
                  <div key={path} className="flex shrink-0 items-center">
                    {!!index && <ChevronRight aria-hidden className="size-3.5" />}
                    <button className="max-w-44 truncate rounded-lg px-2 active:bg-muted aria-[current]:text-foreground"
                      disabled={current || !!dragEntry} aria-current={current ? 'location' : undefined}
                      onClick={() => goToAncestor(path)}>{part || tMobile('root')}</button>
                  </div>
                )
              })}
            </nav>
          )}
          {selection ? (
            <div role="toolbar" aria-label={tSelection('multiSelect')} className="mb-2 flex shrink-0 justify-around rounded-xl bg-muted/60">
              <Button variant="ghost" size="icon" aria-label={tContext('copy')} disabled={!canTransfer || busy}
                onClick={() => putOnClipboard(selected, 'copy')}><Copy /></Button>
              <Button variant="ghost" size="icon" aria-label={tContext('cut')} disabled={!canTransfer || busy}
                onClick={() => putOnClipboard(selected, 'cut')}><Scissors /></Button>
              <Button variant="ghost" size="icon" aria-label={tFile('operations.moveTo')} disabled={!canTransfer || busy}
                onClick={() => startMove(selected)}><FolderInput /></Button>
              <Button variant="ghost" size="icon" className="text-destructive" aria-label={tContext('delete')}
                disabled={!selected.length || busy} onClick={() => void handleDelete(selected)}><Trash2 /></Button>
            </div>
          ) : (
            <div className={cn('mb-2 shrink-0', currentDir && dragEntry && 'hidden')}>
              <MobileSearchField value={searchQuery} onChange={updateQuery} placeholder={tMobile('searchFiles')} />
            </div>
          )}
          {searchQuery.trim() && !selection && (
            <div role="group" aria-label={tMobile('scope')} className="mb-2 flex shrink-0 gap-1 rounded-xl bg-muted p-1">
              {[false, true].map(all => (
                <button key={String(all)} type="button" aria-pressed={all === globalResults}
                  className="min-w-0 flex-1 truncate rounded-lg px-2 text-sm aria-pressed:bg-background aria-pressed:font-medium aria-pressed:shadow-sm"
                  onClick={() => {
                    if (listRef.current) listRef.current.scrollTop = 0
                    navigating.current++
                    setFolderLoading(false)
                    setWorkspaceSearch(all)
                  }}>{all ? tMobile('allNotes') : tMobile('thisFolder')}</button>
              ))}
            </div>
          )}
          {!selection && !globalResults && clipboardItems.length > 0 && (
            <div className="mb-2 flex shrink-0 items-center gap-1 rounded-xl bg-muted/60 pl-1 [.mobile-keyboard-open_&]:hidden">
              <Button className="min-w-0 flex-1 justify-start" variant="ghost" disabled={!canPaste} onClick={() => void handlePaste(currentDir)}>
                <ClipboardPaste />
                <span className="truncate">{pasting ? tCommon('loading') : tMobile(clipboardOperation === 'cut' ? 'moveHere' : 'pasteHere', { count: clipboardItems.length })}</span>
              </Button>
              <Button variant="ghost" size="icon" aria-label={tCommon('cancel')} disabled={pasting}
                onClick={() => setClipboardItem(null, 'none')}><X /></Button>
            </div>
          )}
          {currentDir && dragEntry ? (
            <div
              data-file-drop={parentPath(currentDir)}
              className={cn(
                'mb-2 flex h-11 shrink-0 items-center gap-2 rounded-xl border border-dashed px-3 text-sm',
                dragTargetPath === parentPath(currentDir) && 'border-primary bg-primary/5 text-primary',
              )}
            >
              <FolderInput className="size-4 shrink-0" />
              {tMobile(dragTargetPath === parentPath(currentDir) ? 'dragReleaseToMove' : 'dragToParent')}
            </div>
          ) : null}

          <div
            ref={listRef}
            data-mobile-scroll-root={active ? '' : undefined}
            className="mobile-under-dock-scroll relative min-h-0 flex-1 overscroll-y-contain overflow-y-auto overflow-x-hidden"
            data-vaul-no-drag
          >
            <div className="flow-root">
              <MobileListGestures kind="files" list={listRef} identity={JSON.stringify([currentDir, searchQuery])}
                enabled={active && !selection && !globalResults && !busy && !dragEntry && !folderLoading}
                busy={isBrowserRefreshing || initialRead} refresh={async () => { await refreshTree(currentDir); setReadFailure(undefined) }}
                select={startSelection} />
              {!globalResults && failure && visibleEntries.length > 0 && (
                <MobileNotice title={failureTitle} onRetry={retryRead}
                  onDismiss={() => setReadFailure(undefined)} busy={isBrowserRefreshing} />
              )}
              {!globalResults && !!visibleEntries.length && searchQuery.trim() && !selection && (
                <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{tSearch('results', { count: visibleEntries.length })}{hasMore && '+'}</p>
              )}
            </div>
            {globalResults ? (
              <WorkspaceResults key={searchRevision} active={active} query={searchQuery} hiddenFolder={showAssetsFolders ? undefined : assetsFolderName}
                onOpen={path => {
                  navigating.current++
                  return onSelectFile(path)
                }} onReveal={revealFile} onClear={() => updateQuery('')} />
            ) : failure && !visibleEntries.length ? (
              <MobileState kind="error" title={failureTitle}
                hint={failure.remote ? undefined : feedback('filesHint')} onAction={retryRead} />
            ) : showBrowserLoading ? (
              <MobileLoading layout="files" />
            ) : visibleEntries.length === 0 ? (
              searchQuery.trim() ? <MobileState kind="search" title={t('noFiles')} hint={tSearch('tryDifferentKeywords')}
                action={tSearch('clear')} onAction={() => updateQuery('')} />
                : <MobileState kind="files" title={tFile('mobile.emptyDir')}
                  action={tToolbar('newArticle')} onAction={busy || selection ? undefined : () => startCreate('file', currentDir)} />
            ) : (
              <MobileVirtualList
                key={currentDir}
                api={listApi}
                items={visibleEntries}
                itemKey={fileKey}
                estimate={estimateFile}
                pinnedKey={dragEntry}
                inactive={!active}
                onWindowChange={loadWindowMeta}
                onNearEnd={hasMore && !selectingAll && !waitingForInput ? preloadFiles : undefined}
                renderItem={entry => (
                  <div className="pb-0.5">
                    <EntryListItem
                      entry={displayEntry(entry)}
                      isActive={entry.relativePath === revealPath || (entry.type === 'file' && normalizedActivePath === entry.relativePath)}
                      onOpen={onOpenEntry}
                      getSubtitle={getEntrySubtitle}
                      syncStatus={syncStatus(entry)}
                      meta={entryMetaMap.get(entry)}
                      selected={selection?.has(entry.relativePath)}
                      isDragging={dragEntry === entry.relativePath}
                      isDropTarget={dragTargetPath === entry.relativePath}
                      getActions={getEntryActions}
                    />
                  </div>
                )}
              />
            )}
          </div>
        </div>

        {dragEntry && createPortal(
          <div ref={preview} aria-hidden className="pointer-events-none fixed top-0 left-0 z-50 flex max-w-[70vw] items-center gap-2 rounded-xl border bg-popover px-3 py-2 text-sm shadow-lg"
            style={{ transform: 'translateY(-200%)' }}>
            {dragTargetPath !== null ? <Check className="size-4 shrink-0 text-primary" /> : <FolderInput className="size-4 shrink-0" />}
            <span className="truncate">{dragTargetPath === null ? dragEntry.split('/').pop() : dragTargetPath || tMobile('root')}</span>
          </div>, document.body
        )}
        <FileOperationDialogs onMoved={paths => {
          mobileHaptic('success')
          const remaining = getFileSelectionEntries(useArticleStore.getState().fileTree, paths)
          setSelection(current => current && remaining.length ? new Set(remaining.map(item => item.path)) : null)
        }} />
        <NameInputDialog
          location={targetDir || tMobile('root')}
          failed={nameError === 'failed'}
          errorMessage={nameError === 'exists' || (newName && nameTaken(targetDir, createFilename)) ? tFile('error.fileExists') : ''}
          open={createType !== null}
          title={createType === 'file' ? tToolbar('newArticle') : tToolbar('newFolder')}
          placeholder={createType === 'file' ? tMobile('filePlaceholder') : tMobile('folderPlaceholder')}
          confirmText={tFile('mobile.create')}
          cancelText={tFile('mobile.cancel')}
          value={createName}
          loading={creating}
          onChange={value => { setNameError(''); setCreateName(value) }}
          onConfirm={handleCreateConfirm}
          onOpenChange={(open) => {
            if (!open) {
              setCreateType(null)
              setCreateName('')
              setCreateTargetDir(null)
            }
          }}
        />

        <NameInputDialog
          location={parentPath(renameTarget?.relativePath ?? '') || tMobile('root')}
          original={renameTarget?.name}
          isAttachment={renameTarget?.type === 'file' && !renameExtension}
          unchanged={renameFilename === renameTarget?.name}
          failed={nameError === 'failed'}
          errorMessage={nameError === 'exists' || (renameTarget && renameName.trim() && nameTaken(parentPath(renameTarget.relativePath), renameFilename, renameTarget.name)) ? tFile('error.fileExists') : ''}
          open={renameTarget !== null}
          title={tContext('rename')}
          confirmText={tFile('mobile.save')}
          cancelText={tFile('mobile.cancel')}
          value={renameName}
          loading={renaming}
          onChange={value => { setNameError(''); setRenameName(value) }}
          onConfirm={handleRenameConfirm}
          onOpenChange={(open) => {
            if (!open) {
              setRenameTarget(null)
              setRenameName('')
            }
          }}
        />
      </div>
    </SwipeBack>
  )
}
