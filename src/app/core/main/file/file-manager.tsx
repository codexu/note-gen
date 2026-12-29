'use client'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useSyncActivity } from '@/stores/sync-activity'
import { PluginEmbeddedViews } from '@/components/plugins/plugin-embedded-views'
import React, { useEffect, useState, useMemo, useRef } from "react"
import type { ItemInstance } from '@headless-tree/core'
import { Virtualizer, elementScroll, observeElementOffset, observeElementRect } from '@tanstack/react-virtual'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/enhanced-context-menu"
import useArticleStore, { DirTree } from "@/stores/article"
import { Store } from '@tauri-apps/plugin-store'
import { FileItem } from './file-item'
import { FileTreeExpansionMenu } from './file-tree-expansion-menu'
import { FolderItem } from "./folder-item"
import { importDroppedFiles } from './root-drop'
import { useFileDialogs } from './file-targets'
import { moveEntries } from './file-moves'
import { cn } from "@/lib/utils"
import { toast } from "@/hooks/use-toast"
import { useTranslations } from "next-intl"
import useClipboardStore from "@/stores/clipboard"
import { cloneDeep } from "lodash-es"
import { Copy, FolderInput, Trash2, Files, FilePlus, FileSymlink, FolderPlus, Search, Upload, X } from "lucide-react"
import { pasteIntoFolder } from "./folder-item/paste-into-folder"
import {
  flattenFileTree,
  getTopLevelSelectionEntries,
  indexFileSelection,
  toClipboardItems,
  getSiblingSelectionPaths,
  isInteractiveSelectionTarget,
  type SelectionBox,
} from "./file-selection"
import {
  clearFileManagerDragData,
  getFileManagerDragPaths,
  hasExternalFilesDragData,
  hasFileManagerDragData,
} from "./file-dnd"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Button } from '@/components/ui/button'
import { ButtonTooltip, TooltipButton } from '@/components/tooltip-button'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { useMarkdownImport } from './use-markdown-import'
import { useSelfHostedFileTreeStatus } from '@/hooks/use-self-hosted-file-tree-status'
import { useShallow } from 'zustand/react/shallow'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import {
  buildFileTreeSearchIndex,
  filterFileTreeByPathSet,
  filterFileTreeByVisibility,
  getFileTreeSearchMatches,
  searchFileTreeIndex,
  type FileTreeNode,
} from './file-tree-model'
import { useFileTree } from './use-file-tree'
import { useManualFileOrder } from './use-manual-file-order'
import { useSyncAvailability } from './use-sync-availability'
import useSettingStore from '@/stores/setting'
import { buildFileTreeSyncStatusMap } from './file-tree-action-policy'
import { PluginFileMenuItems } from '@/components/plugins/plugin-file-menu-items'
import { PluginFileActions } from '@/components/plugins/plugin-file-actions'
import { getWritingAssetsFolderName } from '@/lib/writing-assets-path'
import { isWikiRootFolder } from '@/lib/wiki/path'
import { computedParentPath } from '@/lib/path'
import { useFileDeletion } from './use-file-deletion'
import useFileDeletionStore, { isFileDeletionPending } from '@/stores/file-deletion'

type SearchPhase = 'idle' | 'local' | 'remote' | 'complete'

// Keep Wiki first; other search results remain local-first in their existing tree order.
function prioritizeLocalSearchResults(tree: DirTree[]): DirTree[] {
  return tree
    .map(item => ({
      ...item,
      children: item.children
        ? prioritizeLocalSearchResults(item.children)
        : undefined,
    }))
    .sort((left, right) => {
      const leftIsWiki = Boolean(left.isDirectory && isWikiRootFolder(computedParentPath(left)))
      const rightIsWiki = Boolean(right.isDirectory && isWikiRootFolder(computedParentPath(right)))
      return Number(rightIsWiki) - Number(leftIsWiki) || Number(right.isLocale) - Number(left.isLocale)
    })
}

const FILE_TREE_ROW_HEIGHT = 28
const FILE_REVEAL_TIMEOUT_MS = 2_000

// React subscribes to TanStack's memoized row list instead of reading a
// mutable virtualizer during render. Fixed heights make the total size exact.
function createTreeViewport() {
  let notify = () => {}
  let container: HTMLDivElement | null = null
  const virtualizer = new Virtualizer<HTMLDivElement, HTMLDivElement>({
    count: 0,
    getScrollElement: () => container,
    estimateSize: () => FILE_TREE_ROW_HEIGHT,
    overscan: 12,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => notify(),
  })

  return {
    subscribe(listener: () => void) {
      notify = listener
      return () => { notify = () => {} }
    },
    rows: () => virtualizer.getVirtualItems(),
    mount: () => virtualizer._didMount(),
    update(element: HTMLDivElement | null, count: number, scrollMargin: number) {
      container = element
      virtualizer.setOptions({ ...virtualizer.options, count, scrollMargin })
      virtualizer._willUpdate()
      notify()
    },
    reveal: (index: number) => virtualizer.scrollToIndex(index, { align: 'auto' }),
  }
}

function getSelectionBox(startX: number, startY: number, currentX: number, currentY: number): SelectionBox {
  const left = Math.min(startX, currentX)
  const top = Math.min(startY, currentY)

  return {
    left,
    top,
    width: Math.abs(currentX - startX),
    height: Math.abs(currentY - startY),
  }
}

export function FileManager({
  focusSidebar,
  showSearch = true,
}: {
  focusSidebar: () => void
  showSearch?: boolean
}) {
  const [isDragging, setIsDragging] = useState(false)
  const [dragItemCount, setDragItemCount] = useState(0)
  const [filterQuery, setFilterQuery] = useState('')
  const [isSearchLoading, setIsSearchLoading] = useState(false)
  const [searchPhase, setSearchPhase] = useState<SearchPhase>('idle')
  const [localSearchMatchCount, setLocalSearchMatchCount] = useState(0)
  const [remoteSearchUnavailable, setRemoteSearchUnavailable] = useState(false)
  const [remoteSearchError, setRemoteSearchError] = useState(false)
  const [searchRetryNonce, setSearchRetryNonce] = useState(0)
  const [searchProgress, setSearchProgress] = useState({ loaded: 0, total: 0 })
  const [treeScrollMargin, setTreeScrollMargin] = useState(44)
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null)
  const dragDepthRef = useRef(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const treeContainerRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectionStartRef = useRef<{ x: number; y: number } | null>(null)
  const selectingRef = useRef(false)
  const pointerIdRef = useRef<number | null>(null)
  const suppressNextClickRef = useRef(false)
  const searchLoadGenerationRef = useRef(0)
  const remoteSearchRootLoadedRef = useRef(false)
  const remoteSearchLoadedPathsRef = useRef(new Set<string>())
  const scrollSaveTimerRef = useRef<number | null>(null)
  const hasStartedRevealRef = useRef(false)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const deleteEntries = useFileDeletion()
  const pendingDeletionPaths = useFileDeletionStore(state => state.pendingPaths)
  const deletionProgress = useFileDeletionStore(state => (
    state.workspacePath === workspacePath ? state.progress : null
  ))
  const assetsPath = useSettingStore(state => state.assetsPath)
  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const assetsFolderName = getWritingAssetsFolderName(assetsPath)
  const t = useTranslations('article.file')
  const tRecordToolbar = useTranslations('record.mark.toolbar')
  const {
    configurationRevision: syncConfigurationRevision,
    refresh: refreshSyncAvailability,
  } = useSyncAvailability()

  useEffect(() => {
    if (primaryBackupMethod !== 'selfHosted') return
    void (async () => {
      const { refreshSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/lifecycle')
      await refreshSelfHostedSyncRuntime()
      await refreshSyncAvailability()
    })().catch(error => {
      console.warn('[self-hosted-sync] Unable to prepare the current workspace', error)
    })
  }, [primaryBackupMethod, refreshSyncAvailability, workspacePath])

  const {
    activeFilePath,
    pendingFileTabOpenPath,
    pendingFileRevealPath,
    setPendingFileRevealPath,
    fileTree,
    manualOrder,
    loadFileTree,
    newFolder,
    setFileTree,
    showCloudFiles,
    showAssetsFolders,
    selectedFilePaths,
    setSelectedFilePaths,
    clearSelectedFilePaths,
    cleanTabsByDeletedFile,
    cleanTabsByDeletedFolder,
    fileTreeLoading,
    fileTreeInitialized,
    collapsibleList,
    setCollapsibleList,
    loadCollapsibleFiles,
    loadFolderRemoteFiles,
  } = useArticleStore(useShallow((state) => ({
    activeFilePath: state.activeFilePath,
    pendingFileTabOpenPath: state.pendingFileTabOpenRequest?.path,
    pendingFileRevealPath: state.pendingFileRevealPath,
    setPendingFileRevealPath: state.setPendingFileRevealPath,
    fileTree: state.fileTree,
    manualOrder: state.sortType === 'manual',
    loadFileTree: state.loadFileTree,
    newFolder: state.newFolder,
    setFileTree: state.setFileTree,
    showCloudFiles: state.showCloudFiles,
    showAssetsFolders: state.showAssetsFolders,
    selectedFilePaths: state.selectedFilePaths,
    setSelectedFilePaths: state.setSelectedFilePaths,
    clearSelectedFilePaths: state.clearSelectedFilePaths,
    cleanTabsByDeletedFile: state.cleanTabsByDeletedFile,
    cleanTabsByDeletedFolder: state.cleanTabsByDeletedFolder,
    fileTreeLoading: state.fileTreeLoading,
    fileTreeInitialized: state.fileTreeInitialized,
    collapsibleList: state.collapsibleList,
    setCollapsibleList: state.setCollapsibleList,
    loadCollapsibleFiles: state.loadCollapsibleFiles,
    loadFolderRemoteFiles: state.loadFolderRemoteFiles,
  })))
  const { isImporting, importMarkdown } = useMarkdownImport()
  const { clipboardItem, clipboardItems, clipboardOperation, setClipboardItem } = useClipboardStore()

  const entryIndex = useMemo(() => indexFileSelection(fileTree), [fileTree])
  const ordering = useManualFileOrder(fileTree, entryIndex, workspacePath, manualOrder,
    () => toast({ title: t('toolbar.manualOrderError'), variant: 'destructive' }))
  const selectedEntries = useMemo(() => selectedFilePaths.flatMap(path => {
    const entry = entryIndex.get(path)
    return entry ? [entry] : []
  }), [entryIndex, selectedFilePaths])
  const topEntries = useMemo(() => getTopLevelSelectionEntries(selectedEntries), [selectedEntries])
  const busy = useFileDialogs(state => state.busy)
  const selectionBusy = busy || selectedEntries.some(entry => entry.item.loading || entry.item.isEditing
    || isFileDeletionPending(entry.path, workspacePath))
  const localSelection = !selectionBusy && selectedEntries.every(entry => entry.isLocale && !entry.item.isSymlink)
  const [dragActive, setDragActive] = useState(false)
  const edgeScroll = useRef<number | undefined>(undefined)
  const dragY = useRef(0)
  const pluginSelectionTarget = useMemo(() => ({
    kind: 'file-selection' as const,
    entries: selectedEntries.map(entry => ({
      path: entry.path,
      name: entry.name,
      kind: entry.isDirectory ? 'folder' as const : 'file' as const,
    })),
  }), [selectedEntries])
  const selectedPathSet = useMemo(
    () => new Set(selectedFilePaths),
    [selectedFilePaths]
  )

  function resetRootDropState() {
    dragDepthRef.current = 0
    setIsDragging(false)
    setDragItemCount(0)
  }

  function isRootBlankDropTarget(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest('[data-file-manager-root-blank]'))
  }

  function canDropOnRoot(dataTransfer: DataTransfer, target: EventTarget | null) {
    if (hasFileManagerDragData(dataTransfer)) {
      return isRootBlankDropTarget(target)
    }

    return hasExternalFilesDragData(dataTransfer) && isRootBlankDropTarget(target)
  }

  function createRootFile() {
    const cacheTree = cloneDeep(fileTree)
    const existing = cacheTree.find(entry => entry.name === '' && entry.isFile)
    if (existing) {
      return
    }

    const newFile: DirTree = {
      name: '',
      isFile: true,
      isSymlink: false,
      parent: undefined,
      isEditing: true,
      isDirectory: false,
      isLocale: true,
      sha: '',
      children: []
    }
    cacheTree.unshift(newFile)
    setFileTree(cacheTree)
  }

  async function pasteIntoRoot() {
    await pasteIntoFolder({
      clipboardItem,
      clipboardItems,
      clipboardOperation,
      folderPath: '',
      emptyToastTitle: t('clipboard.empty'),
      pastedToastTitle: t('clipboard.pasted'),
      pasteFailedToastTitle: t('clipboard.pasteFailed'),
      loadFileTree,
      setClipboardItem,
      cleanTabsByDeletedFile,
      cleanTabsByDeletedFolder,
    })
  }

  function updateSelectionFromPointer(currentX: number, currentY: number) {
    const start = selectionStartRef.current
    const container = containerRef.current
    if (!start || !container) {
      return
    }

    const containerRect = container.getBoundingClientRect()
    const contentBox = getSelectionBox(
      start.x,
      start.y,
      currentX - containerRect.left + container.scrollLeft,
      currentY - containerRect.top + container.scrollTop,
    )
    setSelectionBox(contentBox)

    const selectedPaths: string[] = []
    const treeContainer = treeContainerRef.current
    if (!treeContainer) return
    const treeRect = treeContainer.getBoundingClientRect()
    const treeContentTop = treeRect.top - containerRect.top + container.scrollTop
    const first = Math.max(0, Math.floor((contentBox.top - treeContentTop) / FILE_TREE_ROW_HEIGHT))
    const last = Math.min(treeItems.length - 1, Math.floor((contentBox.top + contentBox.height - treeContentTop) / FILE_TREE_ROW_HEIGHT))
    for (let index = first; index <= last; index++) {
      const node = treeItems[index].getItemData()
      if (node.item?.name) selectedPaths.push(node.path)
    }
    setSelectedFilePaths(selectedPaths)
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || isInteractiveSelectionTarget(e.target)) {
      return
    }

    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    focusSidebar()
    const containerRect = e.currentTarget.getBoundingClientRect()
    selectionStartRef.current = {
      x: e.clientX - containerRect.left + e.currentTarget.scrollLeft,
      y: e.clientY - containerRect.top + e.currentTarget.scrollTop,
    }
    selectingRef.current = false
    pointerIdRef.current = e.pointerId
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const start = selectionStartRef.current
    if (!start || pointerIdRef.current !== e.pointerId) {
      return
    }

    const bounds = e.currentTarget.getBoundingClientRect()
    const distance = Math.hypot(e.clientX - bounds.left + e.currentTarget.scrollLeft - start.x,
      e.clientY - bounds.top + e.currentTarget.scrollTop - start.y)
    if (!selectingRef.current && distance < 4) {
      return
    }

    selectingRef.current = true
    e.preventDefault()
    const containerRect = e.currentTarget.getBoundingClientRect()
    const edgeSize = 36
    if (e.clientY < containerRect.top + edgeSize) {
      e.currentTarget.scrollBy({ top: -14 })
    } else if (e.clientY > containerRect.bottom - edgeSize) {
      e.currentTarget.scrollBy({ top: 14 })
    }
    updateSelectionFromPointer(e.clientX, e.clientY)
  }

  function resetPointerSelection(e?: React.PointerEvent<HTMLDivElement>) {
    if (e && pointerIdRef.current === e.pointerId && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }

    if (selectingRef.current) {
      suppressNextClickRef.current = true
    } else if (selectionStartRef.current) {
      clearSelectedFilePaths()
    }

    selectionStartRef.current = null
    selectingRef.current = false
    pointerIdRef.current = null
    setSelectionBox(null)
  }

  function handleClickCapture(e: React.MouseEvent<HTMLDivElement, MouseEvent>) {
    if (!suppressNextClickRef.current) {
      return
    }

    suppressNextClickRef.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  function handleFileManagerKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (showSearch && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      event.stopPropagation()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
      return
    }

    if (event.key === 'Escape' && filterQuery) {
      event.preventDefault()
      event.stopPropagation()
      setFilterQuery('')
      focusSidebar()
    }
  }

  async function handleDeleteSelectedEntries() {
    await deleteEntries(selectedEntries)
  }

  function stopDragFeedback() {
    ordering.clearHint()
    setDragActive(false)
    if (edgeScroll.current !== undefined) window.cancelAnimationFrame(edgeScroll.current)
    edgeScroll.current = undefined
    resetRootDropState()
  }

  function trackDrag(event: React.DragEvent<HTMLDivElement>) {
    if (!hasFileManagerDragData(event.dataTransfer) && !hasExternalFilesDragData(event.dataTransfer)) return
    setDragActive(true)
    dragY.current = event.clientY
    if (!isRootBlankDropTarget(event.target)) resetRootDropState()
    ordering.clearHint()
    if (!filterQuery.trim() && !selectionBusy) ordering.handleDrag(event)
    if (edgeScroll.current !== undefined) return
    const scroll = () => {
      const container = containerRef.current
      if (!container) return
      const box = container.getBoundingClientRect()
      if (dragY.current < box.top + 44) container.scrollTop -= 9
      if (dragY.current > box.bottom - 40) container.scrollTop += 9
      edgeScroll.current = requestAnimationFrame(scroll)
    }
    edgeScroll.current = requestAnimationFrame(scroll)
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    if (!canDropOnRoot(e.dataTransfer, e.target)) return
    if (hasFileManagerDragData(e.dataTransfer)) {
      await moveEntries(getFileManagerDragPaths(e.dataTransfer), '')
    } else {
      await importDroppedFiles(Array.from(e.dataTransfer.files), '')
    }
  }

  function handleDragEnter(e: React.DragEvent<HTMLDivElement>) {
    if (!canDropOnRoot(e.dataTransfer, e.target)) {
      if (hasFileManagerDragData(e.dataTransfer)) {
        resetRootDropState()
      }
      return
    }

    e.preventDefault()
    dragDepthRef.current += 1
    setDragItemCount(hasExternalFilesDragData(e.dataTransfer)
      ? e.dataTransfer.items.length
      : getFileManagerDragPaths(e.dataTransfer).length)
    setIsDragging(true)
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (e.defaultPrevented) return
    if (!canDropOnRoot(e.dataTransfer, e.target)) {
      if (hasFileManagerDragData(e.dataTransfer)) {
        e.dataTransfer.dropEffect = 'none'
        resetRootDropState()
      }
      return
    }

    e.preventDefault()
    e.dataTransfer.dropEffect = hasExternalFilesDragData(e.dataTransfer) ? 'copy' : 'move'
    setDragItemCount(hasExternalFilesDragData(e.dataTransfer)
      ? e.dataTransfer.items.length
      : getFileManagerDragPaths(e.dataTransfer).length)
    setIsDragging(true)
  }

  function handleDragleave(e: React.DragEvent<HTMLDivElement>) {
    if (!canDropOnRoot(e.dataTransfer, e.target)) {
      return
    }

    e.preventDefault()
    const nextTarget = e.relatedTarget as Node | null
    if (nextTarget && e.currentTarget.contains(nextTarget)) {
      return
    }

    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setIsDragging(false)
    }
  }

  useEffect(() => {
    function handleGlobalDragFinish() {
      stopDragFeedback()
      clearFileManagerDragData()
      setIsDragging(false)
      setDragItemCount(0)
    }

    window.addEventListener('drop', handleGlobalDragFinish)
    window.addEventListener('dragend', handleGlobalDragFinish)

    return () => {
      if (edgeScroll.current !== undefined) window.cancelAnimationFrame(edgeScroll.current)
      window.removeEventListener('drop', handleGlobalDragFinish)
      window.removeEventListener('dragend', handleGlobalDragFinish)
    }
  }, [])

  useEffect(() => {
    if (!fileTreeInitialized && !fileTreeLoading) {
      void loadFileTree()
    }
  }, [fileTreeInitialized, fileTreeLoading, loadFileTree])

  useEffect(() => {
    let disposed = false
    const key = `fileTreeScrollTop:${workspacePath || '__default__'}`
    const hasPendingReveal = Boolean(useArticleStore.getState().pendingFileRevealPath)
    hasStartedRevealRef.current = false
    remoteSearchRootLoadedRef.current = false
    remoteSearchLoadedPathsRef.current.clear()

    void Store.load('store.json').then(async store => {
      const scrollTop = await store.get<number>(key) ?? 0
      if (!disposed && !hasPendingReveal && !hasStartedRevealRef.current
        && !useArticleStore.getState().pendingFileRevealPath && containerRef.current) {
        containerRef.current.scrollTop = scrollTop
      }
    })

    return () => {
      disposed = true
      if (scrollSaveTimerRef.current !== null) {
        window.clearTimeout(scrollSaveTimerRef.current)
        scrollSaveTimerRef.current = null
      }
    }
  }, [workspacePath])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) {
      setTreeScrollMargin(0)
      return
    }
    const updateMargin = () => setTreeScrollMargin(toolbar.offsetHeight)
    updateMargin()
    const observer = new ResizeObserver(updateMargin)
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [showSearch])

  useEffect(() => {
    remoteSearchRootLoadedRef.current = false
    remoteSearchLoadedPathsRef.current.clear()
  }, [syncConfigurationRevision])

  if (useInputsChanged([workspacePath])) {
    setFilterQuery('')
    setSelectionBox(null)
    setIsDragging(false)
    setDragItemCount(0)
  }
  useEffect(() => {
    dragDepthRef.current = 0
    clearSelectedFilePaths()
    clearFileManagerDragData()
  }, [workspacePath])

  function handleScroll() {
    if (scrollSaveTimerRef.current !== null) {
      window.clearTimeout(scrollSaveTimerRef.current)
    }
    scrollSaveTimerRef.current = window.setTimeout(() => {
      const scrollTop = containerRef.current?.scrollTop ?? 0
      const key = `fileTreeScrollTop:${workspacePath || '__default__'}`
      void Store.load('store.json').then(async store => {
        await store.set(key, scrollTop)
        await store.save()
      })
    }, 200)
  }

  if (pendingFileRevealPath && pendingFileRevealPath === activeFilePath && filterQuery.trim()) {
    setFilterQuery('')
  }
  if (useInputsChanged([
    assetsFolderName, filterQuery, loadFolderRemoteFiles, refreshSyncAvailability,
    searchRetryNonce, showAssetsFolders, showCloudFiles, pendingDeletionPaths, workspacePath,
  ])) {
    const searching = Boolean(filterQuery.trim())
    setIsSearchLoading(searching)
    setSearchPhase(searching ? 'local' : 'idle')
    setLocalSearchMatchCount(0)
    setRemoteSearchUnavailable(false)
    setRemoteSearchError(false)
    if (!searching) setSearchProgress({ loaded: 0, total: 0 })
  }
  useEffect(() => {
    const query = filterQuery.trim()
    const generation = ++searchLoadGenerationRef.current
    if (!query) return
    const timer = window.setTimeout(async () => {
      const locallyLoadedPaths = new Set<string>()

      // 第一阶段只读取本地目录。fileTree 会在每个批次完成后立即更新，
      // 因此用户无需等待远程请求即可看到本地匹配结果。
      while (generation === searchLoadGenerationRef.current) {
        const folderPaths = flattenFileTree(useArticleStore.getState().fileTree)
          .filter(entry => entry.isDirectory && !locallyLoadedPaths.has(entry.path)
            && !isFileDeletionPending(entry.path, workspacePath))
          .map(entry => entry.path)

        if (folderPaths.length === 0) {
          break
        }

        setSearchProgress({
          loaded: locallyLoadedPaths.size,
          total: locallyLoadedPaths.size + folderPaths.length,
        })
        for (let index = 0; index < folderPaths.length; index += 4) {
          if (generation !== searchLoadGenerationRef.current) return
          const batch = folderPaths.slice(index, index + 4)
          batch.forEach(path => locallyLoadedPaths.add(path))
          await Promise.all(batch.map(path => (
            useArticleStore.getState().loadCollapsibleFiles(path, { skipRemoteSync: true })
          )))
          setSearchProgress(current => ({ ...current, loaded: locallyLoadedPaths.size }))
        }
      }

      if (generation !== searchLoadGenerationRef.current) return

      const localTree = filterFileTreeByVisibility(useArticleStore.getState().fileTree, {
        showCloudFiles: false,
        showAssetsFolders,
        assetsFolderName,
        isPathHidden: path => isFileDeletionPending(path, workspacePath),
      })
      const localIndex = buildFileTreeSearchIndex(localTree)
      const localMatchCount = getFileTreeSearchMatches(localIndex, query).size
      setLocalSearchMatchCount(localMatchCount)

      let canSearchRemote = false
      if (showCloudFiles) {
        try {
          canSearchRemote = (await refreshSyncAvailability()).configured
        } catch {
          canSearchRemote = false
        }
      }

      if (generation !== searchLoadGenerationRef.current) return

      setRemoteSearchUnavailable(showCloudFiles && !canSearchRemote)

      if (canSearchRemote) {
        setSearchPhase('remote')
        try {

        // 先更新远程根目录，保证此前尚未出现在本地树中的远程文件夹
        // 也能进入后续搜索。
        if (!remoteSearchRootLoadedRef.current) {
          await useArticleStore.getState().loadRemoteSyncFiles()
          remoteSearchRootLoadedRef.current = true
        }

        // 第二阶段再逐层加载远程目录。每批远程结果合并进 fileTree 后会
        // 自动参与当前搜索，新发现的远程文件夹也会在下一轮继续加载。
        const remotelyLoadedPaths = remoteSearchLoadedPathsRef.current
        while (generation === searchLoadGenerationRef.current) {
          const folderPaths = flattenFileTree(useArticleStore.getState().fileTree)
            .filter(entry => entry.isDirectory && !remotelyLoadedPaths.has(entry.path)
              && !isFileDeletionPending(entry.path, workspacePath))
            .map(entry => entry.path)

          if (folderPaths.length === 0) {
            break
          }

          setSearchProgress({
            loaded: remotelyLoadedPaths.size,
            total: remotelyLoadedPaths.size + folderPaths.length,
          })
          for (let index = 0; index < folderPaths.length; index += 4) {
            if (generation !== searchLoadGenerationRef.current) return
            const batch = folderPaths.slice(index, index + 4)
            batch.forEach(path => remotelyLoadedPaths.add(path))
            await Promise.all(batch.map(path => loadFolderRemoteFiles(path)))
            setSearchProgress(current => ({ ...current, loaded: remotelyLoadedPaths.size }))
          }
        }
        } catch {
          if (generation === searchLoadGenerationRef.current) {
            setRemoteSearchError(true)
          }
        }
      }

      if (generation === searchLoadGenerationRef.current) {
        setSearchPhase('complete')
        setIsSearchLoading(false)
      }
    }, 180)

    return () => {
      window.clearTimeout(timer)
      if (searchLoadGenerationRef.current === generation) {
        searchLoadGenerationRef.current += 1
      }
    }
  }, [assetsFolderName, filterQuery, loadFolderRemoteFiles, refreshSyncAvailability, searchRetryNonce, showAssetsFolders, showCloudFiles, pendingDeletionPaths, workspacePath])

  useEffect(() => {
    function handleDeleteSelection() {
      void handleDeleteSelectedEntries()
    }

    window.addEventListener('filemanager-delete-selection', handleDeleteSelection)
    return () => {
      window.removeEventListener('filemanager-delete-selection', handleDeleteSelection)
    }
  }, [handleDeleteSelectedEntries])

  // 根据开关状态过滤文件树 - 使用 useMemo 缓存结果
  const filteredFileTree = useMemo(
    () => filterFileTreeByVisibility(ordering.items, {
      showCloudFiles,
      showAssetsFolders,
      assetsFolderName,
      isPathHidden: pendingDeletionPaths.length > 0
        ? path => isFileDeletionPending(path, workspacePath) : undefined,
    }),
    [assetsFolderName, ordering.items, showAssetsFolders, showCloudFiles, pendingDeletionPaths, workspacePath]
  )
  const officialFileStatus = useSelfHostedFileTreeStatus()
  const transfers = useSyncActivity(state => state.files)
  const syncStatusByPath = useMemo(
    () => buildFileTreeSyncStatusMap(fileTree, officialFileStatus, transfers),
    [fileTree, officialFileStatus, transfers]
  )
  const searchIndex = useMemo(
    () => buildFileTreeSearchIndex(showSearch ? filteredFileTree : []),
    [filteredFileTree, showSearch]
  )
  const visibleFileTree = useMemo(
    () => filterQuery.trim()
      ? prioritizeLocalSearchResults(
          filterFileTreeByPathSet(filteredFileTree, searchFileTreeIndex(searchIndex, filterQuery))
        )
      : filteredFileTree,
    [filteredFileTree, filterQuery, searchIndex]
  )
  const showEmptyState = fileTreeInitialized && filteredFileTree.length === 0
  const { model: treeModel, tree } = useFileTree({
    items: visibleFileTree,
    expandedPaths: collapsibleList,
    selectedPaths: selectedFilePaths,
    filterActive: Boolean(filterQuery.trim()),
    setExpandedPath: setCollapsibleList,
    loadExpandedFolder: loadCollapsibleFiles,
    setSelectedPaths: setSelectedFilePaths,
  })
  const showNoResults = Boolean(filterQuery.trim())
    && !isSearchLoading
    && treeModel.rootChildren.length === 0
  const treeItems = tree.getItems()

  // Use the flattened tree so selection groups continue past the virtual viewport.
  function isRowSelected(index: number) {
    const row = treeItems[index]
    return !!row && selectedPathSet.has(row.getItemData().path)
  }

  useEffect(() => {
    function handleSelectAll(event: Event) {
      const { anchorPath } = (event as CustomEvent<{ anchorPath?: string }>).detail
      setSelectedFilePaths(getSiblingSelectionPaths(filteredFileTree, anchorPath ?? ''))
    }

    window.addEventListener('filemanager-select-all', handleSelectAll)
    return () => {
      window.removeEventListener('filemanager-select-all', handleSelectAll)
    }
  }, [filteredFileTree, setSelectedFilePaths])

  const [viewport] = useState(createTreeViewport)
  const scrollMargin = treeScrollMargin + (dragActive ? 36 : 0)
  const rowCount = treeItems.length
  const rows = React.useSyncExternalStore(viewport.subscribe, viewport.rows, viewport.rows)
  React.useLayoutEffect(viewport.mount, [viewport])
  React.useLayoutEffect(() => {
    viewport.update(containerRef.current, rowCount, scrollMargin)
  }, [viewport, rowCount, scrollMargin])
  const revealRowIndex = pendingFileRevealPath ? treeItems.findIndex(item => item.getItemData().path === pendingFileRevealPath) : -1
  useEffect(() => {
    if (!pendingFileRevealPath || pendingFileRevealPath !== activeFilePath) return
    if (filterQuery.trim()) return
    if (revealRowIndex === -1 || pendingFileTabOpenPath === pendingFileRevealPath) return

    hasStartedRevealRef.current = true
    const startedAt = performance.now()
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    let requestedOffset: number | undefined
    let frame: number
    const reveal = () => {
      const state = useArticleStore.getState()
      if (state.pendingFileRevealPath !== pendingFileRevealPath || state.activeFilePath !== pendingFileRevealPath) return
      const expired = performance.now() - startedAt >= FILE_REVEAL_TIMEOUT_MS
      const container = containerRef.current
      const list = treeContainerRef.current
      if (container?.clientHeight && list) {
        const viewportTop = container.getBoundingClientRect().top + container.clientTop
        const viewportBottom = viewportTop + container.clientHeight
        const stickyBottom = toolbarRef.current?.getBoundingClientRect().bottom ?? viewportTop
        const visibleTop = Math.min(viewportBottom, Math.max(viewportTop, stickyBottom))
        // Panels above the tree can shift its origin beyond the toolbar height.
        const listTop = Math.round(list.getBoundingClientRect().top - viewportTop + container.scrollTop)
        setTreeScrollMargin(listTop)
        const rowCenter = listTop + (revealRowIndex + 0.5) * FILE_TREE_ROW_HEIGHT
        const visibleCenter = (visibleTop + viewportBottom) / 2 - viewportTop
        const maxOffset = container.scrollHeight - container.clientHeight
        const offset = Math.max(0, Math.min(rowCenter - visibleCenter, maxOffset))

        if (requestedOffset === undefined || Math.abs(offset - requestedOffset) > 1) {
          requestedOffset = offset
          container.scrollTo({ top: offset, behavior })
        }
        const row = list.querySelector(`[data-file-tree-row="${revealRowIndex}"]`)?.getBoundingClientRect()
        const visible = row && row.top >= visibleTop - 1 && row.bottom <= viewportBottom + 1
        if (visible && (expired || Math.abs(container.scrollTop - offset) <= 1)) {
          setSelectedFilePaths([pendingFileRevealPath])
          setPendingFileRevealPath(null)
          return
        }
      }
      if (expired) setPendingFileRevealPath(null)
      else frame = requestAnimationFrame(reveal)
    }
    frame = requestAnimationFrame(reveal)
    return () => cancelAnimationFrame(frame)
  }, [activeFilePath, filterQuery, pendingFileRevealPath, pendingFileTabOpenPath, revealRowIndex, setPendingFileRevealPath, setSelectedFilePaths, workspacePath])
  const visibleResultCount = useMemo(
    () => filterQuery.trim()
      ? getFileTreeSearchMatches(searchIndex, filterQuery).size
      : searchIndex.entries.size,
    [filterQuery, searchIndex]
  )
  const searchStatusLabel = searchPhase === 'local'
    ? t('search.searchingLocal')
    : searchPhase === 'remote'
      ? localSearchMatchCount === 0
        ? t('search.localNotFoundSearchingRemote')
        : t('search.localFoundSearchingRemote', { count: localSearchMatchCount })
      : ''

  useEffect(() => {
    if (!selectedFilePaths.length || busy) return
    const nextSelectedPaths = selectedFilePaths.filter(path => treeModel.idByPath.has(path))
    if (nextSelectedPaths.length !== selectedFilePaths.length) {
      setSelectedFilePaths(nextSelectedPaths)
    }
  }, [treeModel, selectedFilePaths, setSelectedFilePaths, busy])

  useEffect(() => {
    const draft = treeItems.findIndex(item => item.getItemData().item?.name === '')
    if (draft >= 0) viewport.reveal(draft)
  }, [treeModel, viewport])

  return (
    <>
    <div
      ref={containerRef}
      className={cn(
        "app-panel-scrollbar relative min-h-0 min-w-0 flex-1 select-none overflow-x-hidden overflow-y-auto bg-background transition-colors",
        isDragging && "ring-1 ring-inset ring-sidebar-primary/50"
      )}
      onDragOverCapture={trackDrag}
      onDragLeaveCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) stopDragFeedback()
      }}
      onDropCapture={event => {
        stopDragFeedback()
        if (!filterQuery.trim() && !selectionBusy) ordering.handleDrag(event)
      }}
      onDrop={(e) => handleDrop(e)}
      onDragEnter={(e) => handleDragEnter(e)}
      onDragOver={e => handleDragOver(e)}
      onDragLeave={(e) => handleDragleave(e)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={resetPointerSelection}
      onPointerCancel={resetPointerSelection}
      onClickCapture={handleClickCapture}
      onKeyDown={handleFileManagerKeyDown}
      onScroll={handleScroll}
    >
      <div className="flex min-h-full min-w-0 flex-col p-0">
        {dragActive && (
          <div className="sticky top-0 z-20 h-9 shrink-0 bg-background">
            <div data-file-manager-root-blank className={cn('h-full truncate border px-3 py-2 text-xs shadow-sm',
              isDragging ? 'border-sidebar-primary/50 bg-sidebar-primary/12' : 'border-dashed')}>
              {t('operations.root')}
            </div>
          </div>
        )}
        <PluginEmbeddedViews location="file-panel" />
        {deletionProgress?.hasRemote ? (
          <div role="status" aria-live="polite" className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
            <Spinner aria-hidden="true" className="size-3.5 shrink-0 motion-reduce:animate-none" />
            <span>{t('context.deleting')}</span>
            <span className="ml-auto tabular-nums">{deletionProgress.completed}/{deletionProgress.total}</span>
          </div>
        ) : null}
        <PluginEmbeddedViews location="file-selection-panel" active={selectedEntries.length > 0} contextKey={selectedFilePaths.join('\u0000')} target={pluginSelectionTarget} />
        {isDragging && dragItemCount > 0 ? (
          <Badge variant="outline" className="pointer-events-none absolute right-2 top-12">
            {t('context.dropTarget', { name: t('mobile.root'), count: dragItemCount })}
          </Badge>
        ) : null}
        {showSearch ? <div ref={toolbarRef} className="sticky top-0 z-10 select-none bg-background/95 px-2 py-2 backdrop-blur-sm">
          <PluginFileActions />
          <div className="flex min-w-0 items-center gap-1.5">
              <InputGroup
                focusRing="subtle"
                className="h-7 min-w-0 flex-1 rounded-md border-sidebar-border/80 bg-background/55 shadow-none transition-colors focus-within:bg-background"
              >
                <InputGroupAddon className="text-muted-foreground/80">
                  {isSearchLoading
                    ? <Spinner className="size-3.5" />
                    : <Search className="size-3.5" />}
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchInputRef}
                  className={cn('text-xs', filterQuery ? 'select-text' : 'select-none')}
                  value={filterQuery}
                  onChange={event => setFilterQuery(event.target.value)}
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.label')}
                  onKeyDown={event => {
                    if (event.key === 'Escape' && filterQuery) {
                      event.preventDefault()
                      event.stopPropagation()
                      setFilterQuery('')
                    }
                  }}
                />
                {filterQuery && (
                  <InputGroupAddon align="inline-end">
                    <ButtonTooltip label={t('search.clear')}>
                      <InputGroupButton size="icon-xs" onClick={() => setFilterQuery('')}>
                        <X className="size-3" />
                      </InputGroupButton>
                    </ButtonTooltip>
                  </InputGroupAddon>
                )}
              </InputGroup>
              {isSearchLoading && searchProgress.total > 0 && (
                <Badge variant="outline" className="pointer-events-none shrink-0 tabular-nums">
                  {t('search.folderProgress', {
                    loaded: Math.min(searchProgress.loaded, searchProgress.total),
                    total: searchProgress.total,
                  })}
                </Badge>
              )}
              {!isSearchLoading && filterQuery.trim() && (
                <Badge variant="outline" className="pointer-events-none shrink-0 tabular-nums">
                  {t('search.resultCount', { count: visibleResultCount })}
                </Badge>
              )}
          </div>
          {searchStatusLabel && (
              <Badge
                variant="secondary"
                className="pointer-events-none mt-1.5 max-w-full justify-start"
                role="status"
                aria-live="polite"
              >
                <span className="truncate">{searchStatusLabel}</span>
              </Badge>
          )}
          {remoteSearchError && (
              <div className="mt-1.5 flex items-center gap-1.5">
                <Badge variant="destructive" role="status">
                  {t('search.remoteError')}
                </Badge>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    remoteSearchRootLoadedRef.current = false
                    remoteSearchLoadedPathsRef.current.clear()
                    setSearchRetryNonce(value => value + 1)
                  }}
                >
                  {t('search.retry')}
                </Button>
              </div>
          )}
        </div> : null}
        <div
          {...tree.getContainerProps(t('treeLabel'))}
          ref={treeContainerRef}
          className="relative min-w-0 shrink-0 px-1.5 outline-none"
          style={{ height: `${rowCount * FILE_TREE_ROW_HEIGHT}px` }}
        >
          {rows.map((virtualRow) => {
            if (virtualRow.index >= rowCount) return null
            const treeItem = treeItems[virtualRow.index] as ItemInstance<FileTreeNode>
            const node = treeItem.getItemData()
            if (!node.item) return null

            const props = treeItem.getProps() as React.HTMLAttributes<HTMLDivElement> & React.RefAttributes<HTMLDivElement>
            const selected = selectedPathSet.has(node.path)
            const treeItemProps = {
              ...props,
              className: cn(
                props.className,
                ordering.hint === 'before:' + node.path && 'shadow-[inset_0_2px_0_hsl(var(--sidebar-primary))]',
                ordering.hint === 'after:' + node.path && 'shadow-[inset_0_-2px_0_hsl(var(--sidebar-primary))]',
                selected && isRowSelected(virtualRow.index - 1) && 'file-selection-continues-above',
                selected && isRowSelected(virtualRow.index + 1) && 'file-selection-continues-below',
              ),
            }
            const level = Math.max(0, treeItem.getItemMeta().level)

            return node.isFolder ? (
              <div
                key={node.id}
                data-file-tree-row={virtualRow.index}
                className="absolute left-0 top-0 w-full"
                style={{ transform: `translateY(${virtualRow.index * FILE_TREE_ROW_HEIGHT}px)` }}
              >
                <FolderItem
                  item={node.item}
                  focusSidebar={focusSidebar}
                  selectedPathSet={selectedPathSet}
                  selectionEntries={selectedEntries}
                  treeItemProps={treeItemProps}
                  level={level}
                  expanded={treeItem.isExpanded()}
                  expandable={!node.childrenLoaded || node.children.length > 0 || !node.item.isLocale}
                  expansionLocked={Boolean(filterQuery.trim())}
                  syncStatus={syncStatusByPath.get(node.path)}
                />
              </div>
            ) : (
              <div
                key={node.id}
                data-file-tree-row={virtualRow.index}
                className="absolute left-0 top-0 w-full"
                style={{ transform: `translateY(${virtualRow.index * FILE_TREE_ROW_HEIGHT}px)` }}
              >
                <FileItem
                  item={node.item}
                  focusSidebar={focusSidebar}
                  selectedPathSet={selectedPathSet}
                  selectionEntries={selectedEntries}
                  treeItemProps={treeItemProps}
                  level={level}
                  syncStatus={syncStatusByPath.get(node.path)}
                />
              </div>
            )
          })}
        </div>
        {showNoResults && (
          <Empty className="min-h-44 justify-start pt-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Search />
              </EmptyMedia>
              <EmptyTitle>{t('search.emptyTitle')}</EmptyTitle>
              <EmptyDescription className="text-xs">
                {t(remoteSearchUnavailable
                  ? 'search.localNotFoundRemoteUnavailable'
                  : 'search.emptyDescription')}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              aria-label={t('mobile.root')}
              data-file-manager-root-blank
              className={cn(
                "min-h-24 flex-1 transition-colors",
                showEmptyState && "flex",
                isDragging && "bg-sidebar-primary/12"
              )}
              onClick={clearSelectedFilePaths}
              onContextMenu={(e) => {
                e.stopPropagation()
                clearSelectedFilePaths()
              }}
            >
              {showEmptyState ? (
                <Empty className="min-h-48 justify-start pt-10">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Files />
                    </EmptyMedia>
                    <EmptyTitle>{t('empty.title')}</EmptyTitle>
                    <EmptyDescription className="whitespace-pre-line text-xs">
                      {t('empty.description')}
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent className="flex-row justify-center">
                    <Button size="sm" onClick={createRootFile}>
                      <FilePlus data-icon="inline-start" />
                      {t('toolbar.newArticle')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isImporting}
                      onClick={() => void importMarkdown()}
                    >
                      {isImporting ? <Spinner data-icon="inline-start" /> : <Upload data-icon="inline-start" />}
                      {isImporting ? t('toolbar.importing') : t('toolbar.importMarkdown')}
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : null}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem inset onClick={createRootFile} menuType="file">
              <FilePlus className="mr-2 h-4 w-4" />
              {t('context.newFile')}
            </ContextMenuItem>
            <ContextMenuItem inset onClick={newFolder} menuType="file">
              <FolderPlus className="mr-2 h-4 w-4" />
              {t('context.newFolder')}
            </ContextMenuItem>
            <FileTreeExpansionMenu disabled={Boolean(filterQuery.trim())} />
            <PluginFileMenuItems context={{ kind: 'root', selectedPaths: [] }} />
            <ContextMenuSeparator />
            <ContextMenuItem
              inset
              disabled={!clipboardItem && clipboardItems.length === 0}
              onClick={pasteIntoRoot}
              menuType="file"
            >
              <FileSymlink className="mr-2 h-4 w-4" />
              {t('context.paste')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      {selectionBox && (
        <div
          className="pointer-events-none absolute rounded-sm border border-primary/70 bg-primary/10"
          style={{
            left: selectionBox.left,
            top: selectionBox.top,
            width: selectionBox.width,
            height: selectionBox.height,
          }}
        />
      )}
    </div>
    {busy && (
      <div role="status" className="absolute inset-x-0 bottom-0 z-20 flex h-9 items-center gap-2 border-t bg-background px-3 text-xs text-muted-foreground">
        <Spinner />{t('operations.working')}
      </div>
    )}
    {!busy && selectedEntries.length > 1 && (
      <div className="absolute inset-x-0 bottom-0 z-20 flex h-9 items-center gap-0.5 border-t bg-background px-2 text-xs">
        <span className="mr-auto truncate tabular-nums" aria-live="polite">{tRecordToolbar('selectedCount', { count: topEntries.length })}</span>
        <TooltipButton
          size="icon-sm"
          icon={<FolderInput />}
          tooltipText={t('operations.moveTo')}
          disabled={!localSelection}
          onClick={() => useFileDialogs.setState({ move: topEntries.map(entry => entry.path) })}
        />
        <TooltipButton
          size="icon-sm"
          icon={<Copy />}
          tooltipText={t('context.copy')}
          disabled={!localSelection}
          onClick={() => {
            useClipboardStore.getState().setClipboardItems(toClipboardItems(topEntries), 'copy')
            toast({ title: t('clipboard.copied') })
            focusSidebar()
          }}
        />
        <TooltipButton
          size="icon-sm"
          icon={<Trash2 />}
          tooltipText={t('context.delete')}
          disabled={selectionBusy}
          onClick={handleDeleteSelectedEntries}
        />
        <TooltipButton
          size="icon-sm"
          icon={<X />}
          tooltipText={t('operations.clear')}
          onClick={() => {
            clearSelectedFilePaths()
            focusSidebar()
          }}
        />
      </div>
    )}
    </>
  )
}
