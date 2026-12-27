'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { captureBackPreview } from '../components/back-preview'
import { scrollListToTop, useTabReselect } from '../components/mobile-navigation'
import { useEventCallback } from 'usehooks-ts'
import { useShallow } from 'zustand/react/shallow'

import { previewMedia } from '@/stores/mobile-preview'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { useRecordPages } from './use-record-pages'
import { MobileVirtualList, type MobileListHandle } from '../components/mobile-virtual-list'
import { MobileLoading, MobileNotice, MobileState } from '../components/mobile-feedback'
import { MobileListGestures } from '../components/mobile-list-gestures'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import dayjs from 'dayjs'
import { useTranslations } from 'next-intl'
import { confirm } from '@tauri-apps/plugin-dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { SwipeBack } from '@/components/ui/swipe-back'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { LocalImage } from '@/components/local-image'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer'
import { MobileActionDrawer } from '@/app/mobile/components/mobile-action-drawer'
import { MobileSearchField } from '@/app/mobile/components/mobile-search-field'
import { MobileMeSheet } from '@/app/mobile/components/mobile-me-sheet'
import { MobileRecordMoveSheet, MobileRecordTagTree, resolveRecordTag } from './mobile-record-tag-tree'
import { Trash2, MoveRight, Check, CheckSquare, Filter, Plus, ListChecks, RotateCcw, ChevronDown, XCircle, ImageIcon, Pencil, Sparkles } from 'lucide-react'
import { useTrashRecords } from '@/app/core/main/mark/use-trash-records'
import { getTrashRecordFilters } from '@/app/core/main/mark/mark-filters'
import { canEditRecordDescription } from '@/app/core/main/mark/mark-list-item-content'
import { getMarkTypeChipClasses, getMarkTypeListBadgeClasses, MARK_TYPE_OPTIONS } from '@/app/core/main/mark/mark-type-meta'
import { RecordDescriptionDialog } from '@/app/core/main/mark/record-description-dialog'
import { getRecordImageSrc, isEditedRecordImage } from '@/app/core/main/mark/record-image-asset'
import { TodoItemContent } from '@/app/core/main/mark/todo-item-content'
import useMarkStore, { RecordTimePreset } from '@/stores/mark'
import useTagStore from '@/stores/tag'
import { clearTrash, delMarkForever, Mark, restoreMark, restoreMarks, updateMarkTag } from '@/db/marks'
import { isUntaggedTag } from '@/lib/record-tags'
import { deleteTagsKeepingRecords, insertTag, normalizeTagName } from '@/db/tags'
import { tagDeletionPlan, type RecordTagNode } from '@/lib/record-tag-tree'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/ui/spinner'
import { getAutoDataSyncState, refreshRemoteRecordsNow } from '@/lib/sync/auto-data-sync-queue'
import { toast } from '@/hooks/use-toast'
import emitter from '@/lib/emitter'

const TIME_OPTIONS: RecordTimePreset[] = ['all', 'today', 'last7Days', 'last30Days']
const recordTextClassName = 'mobile-record-text wrap-anywhere'
const recordPreviewClassName = cn(recordTextClassName, 'text-muted-foreground')
type StreamRow =
  | { key: string; section: number; day: string }
  | { key: number; section: number; mark: Mark; last: boolean }

function streamKey(row: StreamRow) { return row.key }
function sectionStart(row: StreamRow) { return row.section }
function estimateRecord(row: StreamRow) {
  if ('day' in row) return 36
  return row.mark.type === 'image' || row.mark.type === 'scan' ? 132 : 108
}

function getMarkPreview(mark: Mark): string {
  if (mark.type === 'text') return mark.content?.trim() || mark.desc?.trim() || ''
  if (mark.type === 'image' || mark.type === 'scan') return mark.desc?.trim() || mark.content?.trim() || ''
  if (mark.type === 'link') return mark.url || mark.desc || ''
  return mark.desc?.trim() || mark.content?.trim() || mark.url || ''
}

interface MobileRecordStreamProps {
  preview: boolean
  selectedId: number | null
  takePendingSelection: () => number | null
  onOpenRecord: (id: number) => void
}

export function MobileRecordStream({ preview, selectedId, takePendingSelection, onOpenRecord }: MobileRecordStreamProps) {
  const t = useTranslations()
  const trashRecords = useTrashRecords()
  const browsingDetail = selectedId != null
  const {
    setTrashState,
    fetchMarkPreviews,
    fetchTrashMarkPreviews,
    setRecordSearch,
    toggleRecordType,
    setRecordTimePreset,
    resetRecordFilters,
    setSelectedMarkIds: setSelectedIds,
    setMultiSelectMode: setMultiMode,
    clearSelection,
    initRecordFilters,
    setPendingScrollMarkId,
  } = useMarkStore.getState()
  const {
    trashState,
    queues,
    recordFilters,
    selectedMarkIds: selectedIds,
    isMultiSelectMode,
    pendingScrollMarkId,
    highlightedMarkId,
  } = useMarkStore(useShallow(state => ({
    trashState: state.trashState,
    queues: state.queues,
    recordFilters: state.recordFilters,
    selectedMarkIds: state.selectedMarkIds,
    isMultiSelectMode: state.isMultiSelectMode,
    pendingScrollMarkId: state.pendingScrollMarkId,
    highlightedMarkId: state.highlightedMarkId,
  })))
  const multiMode = !browsingDetail && isMultiSelectMode
  const { fetchTags, setCurrentTagId, initTags } = useTagStore.getState()
  const tags = useTagStore(state => state.tags)
  const currentTagId = useTagStore(state => state.currentTagId)

  const [tagDrawerOpen, setTagDrawerOpen] = useState(false)
  const [createTagOpen, setCreateTagOpen] = useState(false)
  const [typeFilterOpen, setTypeFilterOpen] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const [newTagParent, setNewTagParent] = useState('')
  const [moveTargetMark, setMoveTargetMark] = useState<Mark | null>(null)
  const [moveSelectedOpen, setMoveSelectedOpen] = useState(false)
  const [descriptionDialog, setDescriptionDialog] = useState<{ id: number; open: boolean } | null>(null)
  const [beforeSelection, setBeforeSelection] = useState<ReturnType<typeof captureBackPreview>>(null)
  const [beforeTrash, setBeforeTrash] = useState<ReturnType<typeof captureBackPreview>>(null)
  const [beforeSearch, setBeforeSearch] = useState<ReturnType<typeof captureBackPreview>>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const menuRowRef = useRef<HTMLElement | null>(null)
  const listApi = useRef<MobileListHandle>(null)
  const [prepared, setPrepared] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [preparationFailed, setPreparationFailed] = useState(false)
  function retryList() {
    setPreparationFailed(false)
    setAttempt(value => value + 1)
  }

  useEffect(() => {
    if (preview || prepared) return
    let cancelled = false
    async function prepareRecordData() {
      try {
        await Promise.all([initRecordFilters(), initTags()])
        if (cancelled) return
        await fetchTags()
        if (!cancelled) setPrepared(true)
      } catch (error) {
        if (cancelled) return
        console.error('Unable to prepare record list', error)
        setPreparationFailed(true)
      }
    }
    void prepareRecordData()
    return () => { cancelled = true }
  }, [attempt, fetchTags, initRecordFilters, initTags, prepared, preview])

  useEffect(() => {
    if (!preview && isMultiSelectMode && (browsingDetail || trashState || pendingScrollMarkId)) clearSelection()
  }, [preview, browsingDetail, trashState, pendingScrollMarkId, isMultiSelectMode, clearSelection])

  const hasSearch = !!recordFilters.search && !trashState
  function updateSearch(value: string) {
    if (!hasSearch && value) setBeforeSearch(captureBackPreview(scrollContainerRef.current?.parentElement ?? null, true))
    if (!value) setBeforeSearch(null)
    setRecordSearch(value)
  }

  function closeListLayer() {
    if (multiMode) setMultiMode(false)
    else if (trashState) void setTrashState(false, { deferFetch: true })
    else if (hasSearch) updateSearch('')
  }
  const untagged = tags.find(isUntaggedTag)
  const viewingAll = currentTagId === untagged?.id && recordFilters.tagId === 'all'
  const tagMap = useMemo(() => new Map(tags.map(tag => [tag.id, isUntaggedTag(tag) ? t('record.tagging.untagged') : tag.name])), [tags, t])
  const mobileRecordFilters = useMemo(() => {
    if (trashState) {
      return getTrashRecordFilters()
    }

    return {
      ...recordFilters,
      tagId: viewingAll ? 'all' as const : currentTagId,
      tagRules: { include: [], exclude: [], match: 'all' as const },
    }
  }, [trashState, recordFilters, currentTagId, viewingAll])

  const isFilterActive = !trashState && Boolean(
    recordFilters.search.trim() ||
    recordFilters.selectedTypes.length > 0 ||
    recordFilters.timePreset !== 'all'
  )
  const pages = useRecordPages(mobileRecordFilters, trashState, prepared && !preview, attempt,
    listApi, pendingScrollMarkId, preview)
  const { rows: filteredRecords, current, key: filterKey, extend, query } = pages
  const loadFailed = !preview && (preparationFailed || current?.failed)
  const isRecordDataReady = !!current && !current.failed
  useTabReselect('record', !preview && !browsingDetail, () => {
    if (multiMode || trashState || hasSearch) closeListLayer()
    else if (current?.newer) void pages.reload(true).catch(console.error)
    else scrollListToTop(scrollContainerRef.current)
  })

  // Entering multi-select only needs a count. Fetch identities on explicit
  // select-all, or validate a small existing selection after filters change.
  const [resultTotal, setResultTotal] = useState<number>()
  if (useInputsChanged([multiMode, isFilterActive, preview, isRecordDataReady, current?.exactCount, query])) {
    setResultTotal(undefined)
  }
  useEffect(() => {
    if ((!multiMode && !isFilterActive) || preview || !isRecordDataReady) return
    let cancelled = false
    const selected = useMarkStore.getState().selectedMarkIds
    void Promise.all([
      current?.exactCount ?? query.count(),
      multiMode && selected.size ? query.identities(selected) : undefined,
    ]).then(([count, matches]) => {
      if (cancelled) return
      setResultTotal(count)
      if (matches && matches.length !== selected.size && useMarkStore.getState().selectedMarkIds === selected) {
        setSelectedIds(new Set(matches.map(row => row.id)))
      }
    }).catch(() => {
      if (!cancelled) toast({ mobile: true, title: t('common.error'), variant: 'destructive' })
    })
    return () => { cancelled = true }
  }, [multiMode, isFilterActive, preview, isRecordDataReady, current?.exactCount, query, setSelectedIds, t])

  async function previewRecord(id: number) {
    const images = (await query.images()).flatMap(mark => {
      const src = getRecordImageSrc(mark)
      return src ? [{ src, id: mark.id }] : []
    })
    previewMedia(images, images.findIndex(item => item.id === id))
  }

  const { streamRows, dayCursors } = useMemo(() => {
    const streamRows: StreamRow[] = []
    const dayCursors = new Map<string, number>()
    let section = 0
    let lastDate = -1
    for (const mark of filteredRecords) {
      const date = new Date(mark.createdAt)
      const key = date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate()
      if (key !== lastDate) {
        const previous = streamRows[streamRows.length - 1]
        if (previous && 'mark' in previous) previous.last = true
        section = streamRows.length
        const day = dayjs(date).format('YYYY-MM-DD')
        dayCursors.set(day, mark.id)
        streamRows.push({ key: day, day, section })
        lastDate = key
      }
      streamRows.push({ key: mark.id, mark, section, last: false })
    }
    const last = streamRows[streamRows.length - 1]
    if (last && 'mark' in last) last.last = true
    return { streamRows, dayCursors }
  }, [filteredRecords])

  const loadNewer = useCallback(() => void extend(true), [extend])
  const loadOlder = useCallback(() => void extend(false), [extend])
  const canExtend = !pendingScrollMarkId && !current?.failed

  useEffect(() => {
    if (!pendingScrollMarkId || current?.target !== pendingScrollMarkId || preview || !isRecordDataReady) return
    const index = streamRows.findIndex(row => row.key === pendingScrollMarkId)
    if (index >= 0 && listApi.current) {
      listApi.current.reveal(index)
      setPendingScrollMarkId(null)
    } else if (index < 0) {
      setPendingScrollMarkId(null)
      toast({
        mobile: true,
        title: t('record.capture.hiddenByFilters'),
        action: { label: t('record.mark.toolbar.filter.clear'), onClick: resetRecordFilters },
      })
    }
  }, [streamRows, isRecordDataReady, pendingScrollMarkId, preview, current, resetRecordFilters, setPendingScrollMarkId, t])

  const now = dayjs()
  const today = now.format('YYYY-MM-DD')
  const yesterday = now.subtract(1, 'day').format('YYYY-MM-DD')
  function getDayLabel(day: string) {
    if (day === today) return t('common.today')
    if (day === yesterday) return t('common.yesterday')
    return day
  }

  async function refreshRecords() {
    if (trashState) {
      await fetchTrashMarkPreviews()
    } else {
      await fetchMarkPreviews(true)
    }
  }

  if (!multiMode && beforeSelection) setBeforeSelection(null)

  function selectRecord(id?: number) {
    if (!multiMode) setBeforeSelection(captureBackPreview(scrollContainerRef.current?.parentElement ?? null))
    setMultiMode(true)
    if (id !== undefined) setSelectedIds(new Set([id]))
  }

  async function pullRemoteRecords() {
    // A failed remote pull must not hide records already saved on the device.
    try {
      const refreshed = await refreshRemoteRecordsNow()
      if (!refreshed && getAutoDataSyncState().phase !== 'waiting_provider') {
        throw new Error('Remote record refresh did not complete')
      }
    } finally {
      if (useMarkStore.getState().trashState === trashState) {
        await Promise.all([fetchTags(), refreshRecords()])
      }
    }
  }

  function restoreMenuFocus(event: Event) {
    const button = menuRowRef.current?.querySelector<HTMLButtonElement>('[data-row-actions]')
    if (!button?.isConnected || button.disabled) return
    event.preventDefault()
    button.focus({ preventScroll: true })
  }

  async function handleDelete(mark: Mark) {
    if (trashState) {
      const accepted = await confirm(`${t('record.mark.toolbar.deleteForever')}?\n${t('record.trash.syncWarning')}`, {
        title: t('record.trash.title'),
        kind: 'warning',
      })
      if (!accepted) return
      await delMarkForever(mark.id)
    } else {
      if (!await trashRecords([mark.id])) return
    }
    await refreshRecords()
  }

  async function handleRestore(mark: Mark) {
    await restoreMark(mark.id)
    await refreshRecords()
  }

  const [batchBusy, setBatchBusy] = useState(false)
  const batchLock = useRef(false)
  async function runBatch(action: () => Promise<void>) {
    if (batchLock.current) return
    batchLock.current = true
    setBatchBusy(true)
    try {
      await action()
    } catch (error) {
      console.error('Record operation failed', error)
      toast({ title: t('mobileFeedback.operation'), variant: 'destructive' })
    } finally {
      batchLock.current = false
      setBatchBusy(false)
    }
  }

  async function handleClearTrash() {
    const accepted = await confirm(`${t('record.trash.confirm')}\n${t('record.trash.syncWarning')}`, {
      title: t('record.trash.title'),
      kind: 'warning',
    })
    if (!accepted) return
    await clearTrash()
    await fetchTrashMarkPreviews()
  }

  async function handleRestoreAll() {
    if (filteredRecords.length === 0) return
    await restoreMarks((await query.identities()).map((item) => item.id))
    await fetchTrashMarkPreviews()
  }

  async function handleDeleteSelected() {
    const targets = await query.identities(selectedIds)
    if (trashState && targets.length > 0) {
      const accepted = await confirm(`${t('record.mark.toolbar.deleteSelectedForever', { count: targets.length })}\n${t('record.trash.syncWarning')}`, {
        title: t('record.trash.title'),
        kind: 'warning',
      })
      if (!accepted) return
    }
    if (trashState) {
      for (const item of targets) {
        await delMarkForever(item.id)
      }
    } else {
      if (!await trashRecords(targets.map(item => item.id))) return
    }
    clearSelection()
    await refreshRecords()
  }

  async function handleMoveSelected(targetTagId: number) {
    const targets = await query.identities(selectedIds)
    for (const item of targets) {
      await updateMarkTag(item.id, targetTagId)
    }
    clearSelection()
    setMoveSelectedOpen(false)
    await refreshRecords()
  }

  const selectedCount = selectedIds.size
  const emptySelection = multiMode && !selectedCount
  const isAllSelected = selectedCount > 0 && selectedCount === resultTotal

  async function toggleSelectAll() {
    const rows = isAllSelected ? [] : await query.identities()
    const state = useMarkStore.getState()
    if (!state.isMultiSelectMode || state.visibleFilters !== mobileRecordFilters || state.selectedMarkIds !== selectedIds) return
    if (!isAllSelected) setResultTotal(rows.length)
    setSelectedIds(new Set(rows.map(row => row.id)))
  }

  const canMoveBetweenTags = tags.length >= 2
  const currentTagLabel = viewingAll ? t('record.tagging.allRecords') : tagMap.get(currentTagId) || t('record.mark.list.title')

  async function selectTag(node: RecordTagNode | 'all') {
    try {
      const id = node === 'all' ? untagged?.id : await resolveRecordTag(node)
      if (!id) return
      useMarkStore.getState().setRecordTagRules({ include: [], exclude: [], match: 'all' })
      useMarkStore.getState().setRecordTagId(node === 'all' ? 'all' : id)
      await setCurrentTagId(id)
      setTagDrawerOpen(false)
    } catch (error) {
      console.error('Record tag operation failed', error)
      toast({ title: t('mobileFeedback.operation'), variant: 'destructive' })
    }
  }

  async function deleteTagBranch(node: RecordTagNode) {
    const plan = tagDeletionPlan(node, tags)
    if (!plan) return
    const question = plan.childCount
      ? t('record.tagging.deleteTagWithChildren', { name: plan.path, count: plan.childCount })
      : t('record.tagging.deleteTagHelp', { name: plan.path })
    try {
      const accepted = await confirm([question, t('record.tagging.deleteTagContents')].join('\n'), {
        title: t('record.mark.tag.delete'), kind: 'warning',
        okLabel: t(plan.childCount ? 'record.tagging.deleteTogether' : 'record.mark.tag.delete'),
        cancelLabel: t('common.cancel'),
      })
      if (!accepted) return
      await deleteTagsKeepingRecords(plan.targets, plan.fallback)
    } catch (error) {
      console.error('Unable to delete tags:', error)
      toast({ title: t('record.tagging.deleteTagFailed'), variant: 'destructive' })
      return
    }
    try {
      await fetchTags()
      await refreshRecords()
    } catch (error) {
      console.error('Unable to refresh tags:', error)
      toast({ title: t('record.tagging.savedRefreshFailed'), variant: 'destructive' })
    }
  }

  async function moveSelectedToTag(node: RecordTagNode) {
    try {
      await handleMoveSelected(await resolveRecordTag(node))
    } catch (error) {
      console.error('Record tag operation failed', error)
      toast({ title: t('mobileFeedback.operation'), variant: 'destructive' })
    }
  }

  function beginCreateTag(parent = '') {
    setNewTagParent(parent)
    setNewTagName('')
    setCreateTagOpen(true)
  }

  function toggleTypeFilter(type: Mark['type']) {
    toggleRecordType(type)
  }

  async function handleCreateTag() {
    if (!newTagName.trim()) return
    try {
      const value = normalizeTagName(newTagParent ? `${newTagParent}/${newTagName}` : newTagName)
      if (tags.some(tag => !isUntaggedTag(tag) && tag.name === value)) {
        toast({ title: t('record.tagging.nameExists'), variant: 'destructive' })
        return
      }
      const res = await insertTag({ name: value })
      const newTagId = Number(res.lastInsertId)
      await fetchTags()
      await setCurrentTagId(newTagId)
      useMarkStore.getState().setRecordTagId(newTagId)
      setNewTagName('')
      setNewTagParent('')
      setTagDrawerOpen(false)
      setCreateTagOpen(false)
    } catch (error) {
      console.error('Record tag operation failed', error)
      toast({ title: t('mobileFeedback.operation'), variant: 'destructive' })
    }
  }

  function handleResetFilters() {
    resetRecordFilters()
    setTypeFilterOpen(false)
  }

  const onOpen = useEventCallback(onOpenRecord)
  const onPreview = useEventCallback((id: number) => {
    void previewRecord(id).catch(() => toast({ mobile: true, title: t('common.error'), variant: 'destructive' }))
  })
  const onRestore = useEventCallback(handleRestore)
  const onDelete = useEventCallback(handleDelete)
  const onSelect = useEventCallback(selectRecord)
  const onEdit = useEventCallback((id: number) => setDescriptionDialog({ id, open: true }))

  useLayoutEffect(() => {
    if (preview || browsingDetail) return
    const id = takePendingSelection()
    if (id !== null) onSelect(id)
  }, [preview, browsingDetail, takePendingSelection, onSelect])

  const content = (
    <div className={cn('flex h-full min-h-0 flex-col', browsingDetail && 'mobile-record-browser')}>
      <header className="@container/record-list mobile-page-header sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-background px-2">
        <div className="flex min-w-0 items-center">
          {!multiMode && !browsingDetail && <MobileMeSheet active={!preview} edgeEnabled={!trashState && !hasSearch} />}
          {trashState ? (
            <div className="mobile-page-title truncate px-2">{t('record.trash.title')}</div>
          ) : multiMode ? (
            <div className="mobile-page-title truncate px-2 tabular-nums" role="status">
              <span className="hidden @min-[365px]/record-list:inline">{t('record.mark.toolbar.selectedCount', { count: selectedCount })}</span>
              <span className="@min-[365px]/record-list:hidden" aria-hidden>{selectedCount}</span>
              <span className="sr-only @min-[365px]/record-list:hidden">{t('record.mark.toolbar.selectedCount', { count: selectedCount })}</span>
            </div>
          ) : (
            <Drawer open={tagDrawerOpen} onOpenChange={open => {
              setTagDrawerOpen(open)
              if (!open) setCreateTagOpen(false)
            }}>
              <DrawerTrigger asChild>
                <Button variant="ghost" className="mobile-page-title h-11 min-w-0 shrink gap-1 px-1 @min-[365px]/record-list:px-2">
                  <span className="truncate">{currentTagLabel}</span>
                  <ChevronDown className="ml-1 size-4 shrink-0 text-muted-foreground" />
                </Button>
              </DrawerTrigger>
              <DrawerContent className="max-h-[80vh] rounded-t-[24px]">
                {createTagOpen ? <>
                  <DrawerHeader>
                    <DrawerTitle>{newTagParent ? t('record.mark.tag.newChildTag') : t('record.mark.tag.newTag')}</DrawerTitle>
                  </DrawerHeader>
                  <FieldGroup className="mobile-panel-end px-4 pb-4">
                    <Field>
                      <FieldLabel htmlFor="mobile-record-new-tag">{t('record.tagging.tagName')}</FieldLabel>
                      {newTagParent ? <div className="text-sm text-muted-foreground">{newTagParent}/</div> : null}
                      <Input
                        id="mobile-record-new-tag"
                        value={newTagName}
                        onChange={event => setNewTagName(event.target.value)}
                        placeholder={newTagParent ? t('record.mark.tag.newChildTagPlaceholder', { name: newTagParent }) : t('record.mark.tag.newTagPlaceholder')}
                        className="h-10"
                      />
                    </Field>
                    <div className="flex gap-2">
                      <Button variant="outline" className="h-10 flex-1" onClick={() => setCreateTagOpen(false)}>{t('common.cancel')}</Button>
                      <Button className="h-10 flex-1" onClick={handleCreateTag}>{t('record.mark.tag.add')}</Button>
                    </div>
                  </FieldGroup>
                </> : <>
                  <DrawerHeader>
                    <DrawerTitle>{t('record.mark.toolbar.filter.tag')}</DrawerTitle>
                  </DrawerHeader>
                  <Button variant="ghost" className="mx-2 h-11 justify-start px-4" aria-pressed={viewingAll}
                    disabled={!untagged} onClick={() => void selectTag('all')}>{t('record.tagging.allRecords')}</Button>
                  <MobileRecordTagTree tags={tags} selectedId={viewingAll ? undefined : currentTagId} onSelect={selectTag} onCreateChild={beginCreateTag} onDelete={deleteTagBranch} />
                  <div className="mobile-panel-end px-4 pb-4">
                    <Button variant="outline" className="h-10 w-full justify-start gap-2" onClick={() => beginCreateTag()}>
                      <Plus className="size-4" />
                      {t('record.mark.tag.newTag')}
                    </Button>
                  </div>
                </>}
              </DrawerContent>
            </Drawer>
          )}
        </div>

        <div className="flex shrink-0 items-center">
          {!trashState && !browsingDetail && (
            <Button variant="ghost" size="icon" disabled={emptySelection}
              aria-label={t('record.mark.toolbar.organizeNotes')}
              onClick={() => emitter.emit('toolbar-organize', undefined)}>
              <Sparkles />
            </Button>
          )}
          {trashState ? !browsingDetail && (
            <>
              <Button variant="ghost" size="icon" onClick={() => void runBatch(handleRestoreAll)} disabled={batchBusy || !isRecordDataReady || filteredRecords.length === 0} title={t('record.trash.restoreAll')}>
                <RotateCcw />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => void runBatch(handleClearTrash)} disabled={batchBusy || !isRecordDataReady || filteredRecords.length === 0} title={t('record.trash.empty')}>
                <Trash2 />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => void setTrashState(false, { deferFetch: true })} title={t('common.close')}>
                <XCircle />
              </Button>
            </>
          ) : multiMode ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                disabled={batchBusy || !isRecordDataReady}
                onClick={() => void runBatch(toggleSelectAll)}
                aria-pressed={isAllSelected}
                title={t('record.mark.toolbar.selectAll')}
              >
                <ListChecks />
              </Button>
              <Button variant="ghost" size="icon" disabled={selectedCount === 0 || !canMoveBetweenTags}
                title={t('record.mark.toolbar.moveTag')} onClick={() => setMoveSelectedOpen(true)}><MoveRight /></Button>
              <Button variant="ghost" size="icon" className="text-destructive" disabled={batchBusy || selectedCount === 0} onClick={() => void runBatch(handleDeleteSelected)} title={t('record.mark.toolbar.delete')}>
                <Trash2 />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => setMultiMode(false)} title={t('record.mark.toolbar.exitMultiSelect')}>
                <XCircle />
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="icon" className="relative" title={t('record.mark.toolbar.filter.title')} onClick={() => setTypeFilterOpen(true)}>
                <Filter />
                {isFilterActive ? (
                  <span className="absolute right-3 top-3 h-2 w-2 rounded-full bg-primary ring-2 ring-background" />
                ) : null}
              </Button>
              {!browsingDetail && (
                <>
                  <Button variant="ghost" size="icon" onClick={() => selectRecord()} title={t('record.mark.toolbar.multiSelect')}>
                    <CheckSquare />
                  </Button>
                  <Button variant="ghost" size="icon" onClick={() => {
                    setBeforeTrash(captureBackPreview(scrollContainerRef.current?.parentElement ?? null))
                    void setTrashState(true, { deferFetch: true })
                  }} title={t('record.mark.toolbar.trash')}>
                    <Trash2 />
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </header>

      {!trashState && (
        <div inert={multiMode} className={cn("mx-auto w-full max-w-3xl shrink-0 px-3 py-2", multiMode && "opacity-50")}>
          <MobileSearchField
            value={recordFilters.search}
            onChange={updateSearch}
            placeholder={t('record.mark.toolbar.filter.searchPlaceholder')}
          />
          {isFilterActive && isRecordDataReady && resultTotal !== undefined && filteredRecords.length > 0 && (
            <div className="flex items-center justify-between pl-2 text-xs text-muted-foreground">
              <span role="status">{t('search.results', { count: resultTotal ?? filteredRecords.length })}</span>
              <Button variant="ghost" size="sm" onClick={handleResetFilters}>{t('record.mark.toolbar.filter.clear')}</Button>
            </div>
          )}
        </div>
      )}

      <div
        ref={scrollContainerRef}
        data-mobile-scroll-root=""
        className="mobile-under-dock-scroll relative mx-auto min-h-0 w-full max-w-3xl flex-1 overscroll-y-contain overflow-y-auto px-3"
        onScroll={() => pages.remember(dayCursors)}
      >
        <div className="flow-root">
          <MobileListGestures kind="records" list={scrollContainerRef} identity={JSON.stringify([currentTagId, filterKey])}
            enabled={isRecordDataReady && !preview && !multiMode && !browsingDetail}
            refresh={trashState ? refreshRecords : pullRemoteRecords}
            select={trashState ? undefined : key => selectRecord(Number(key))} />
          {!trashState && queues.length > 0 && (
            <div className="mb-3 space-y-2" role="status">
              {queues.map((queue) => (
                <div key={queue.queueId} className="rounded-xl border border-dashed bg-muted/40 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className={cn(getMarkTypeListBadgeClasses(queue.type), 'shrink-0 mobile-record-badge')}>
                      {t(`record.mark.type.${queue.type}`)}
                    </span>
                    <Spinner aria-hidden className="size-3.5 shrink-0" />
                    <span className="ml-auto mobile-caption tabular-nums text-muted-foreground">{queue.progress}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {tagMap.get(queue.tagId) ? `${t('record.capture.saveTarget')}: ${tagMap.get(queue.tagId)} · ` : ''}{t('record.capture.processingInBackground')}
                  </p>
                </div>
              ))}
            </div>
          )}

          {loadFailed && streamRows.length > 0 && (
            <MobileNotice title={t('mobileFeedback.records')} onRetry={retryList} />
          )}
        </div>
        {streamRows.length === 0 ? (
          loadFailed ? <MobileState kind="error" title={t('mobileFeedback.records')} onAction={retryList} />
            : !isRecordDataReady ? <MobileLoading layout="records" />
            : isFilterActive ? <MobileState kind="search" title={t('record.mark.list.emptyFiltered')}
              action={t('record.mark.toolbar.filter.clear')} onAction={handleResetFilters} />
            : trashState ? <MobileState kind="trash" title={t('mobileFeedback.trash')} />
            : !queues.length && <MobileState kind="records" title={t('record.mark.empty')} hint={t('mobileFeedback.recordsHint')} />
        ) : (
          <MobileVirtualList
            api={listApi}
            items={streamRows}
            inactive={preview}
            onWindowChange={pages.compact}
            onNearStart={canExtend && current?.newer ? loadNewer : undefined}
            onNearEnd={canExtend && current?.older ? loadOlder : undefined}
            itemKey={streamKey}
            estimate={estimateRecord}
            sectionStart={sectionStart}
            renderItem={row => {
              if ('day' in row) return (
                <div className="mobile-day-label bg-background px-1 py-2 font-semibold text-muted-foreground">
                  {getDayLabel(row.day)}
                </div>
              )
              const { mark } = row
              return (
                <div className={row.last ? 'pb-4' : 'pb-2'}>
                  <RecordRow
                    mark={mark}
                    current={selectedId === mark.id}
                    highlighted={highlightedMarkId === mark.id}
                    selected={multiMode && selectedIds.has(mark.id)}
                    multiMode={multiMode}
                    browsingDetail={browsingDetail}
                    trashState={trashState}
                    canMoveBetweenTags={canMoveBetweenTags}
                    menuRowRef={menuRowRef}
                    onOpen={onOpen}
                    onPreview={onPreview}
                    onRestore={onRestore}
                    onDelete={onDelete}
                    onSelect={onSelect}
                    onMove={setMoveTargetMark}
                    onEdit={onEdit}
                  />
                </div>
              )
            }}
          />
        )}
      </div>

      <Drawer open={typeFilterOpen} onOpenChange={setTypeFilterOpen}>
        <DrawerContent className="max-h-[80vh] rounded-t-[24px]">
          <DrawerHeader>
            <DrawerTitle>{t('record.mark.toolbar.filter.title')}</DrawerTitle>
          </DrawerHeader>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-4">
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('record.mark.toolbar.filter.search')}</div>
                <MobileSearchField
                  value={recordFilters.search}
                  onChange={updateSearch}
                  placeholder={t('record.mark.toolbar.filter.searchPlaceholder')}
                />
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('record.mark.toolbar.filter.time')}</div>
                <div className="grid grid-cols-2 gap-1 rounded-xl border bg-muted/35 p-1">
                  {TIME_OPTIONS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-pressed={recordFilters.timePreset === preset}
                      onClick={() => setRecordTimePreset(preset)}
                      className={cn(
                        'h-9 justify-center rounded-lg px-2 text-xs font-medium',
                        recordFilters.timePreset === preset
                          ? 'bg-background shadow-sm text-foreground hover:bg-background'
                          : 'text-muted-foreground hover:bg-background/70 hover:text-foreground'
                      )}
                    >
                      {t(`record.mark.toolbar.filter.timeOptions.${preset}`)}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('record.mark.toolbar.filter.type')}</div>
                <div className="grid grid-cols-2 gap-2">
                  {MARK_TYPE_OPTIONS.map((type) => (
                    <Button
                      key={type}
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-pressed={recordFilters.selectedTypes.includes(type)}
                      onClick={() => toggleTypeFilter(type)}
                      className={cn(
                        'h-9 justify-start rounded-lg px-3 text-sm',
                        getMarkTypeChipClasses(type, recordFilters.selectedTypes.includes(type))
                      )}
                    >
                      {t(`record.mark.type.${type}`)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex gap-2 pb-[var(--mobile-safe-bottom)]">
              <Button variant="outline" className="flex-1 gap-2" onClick={handleResetFilters} disabled={!isFilterActive}>
                <RotateCcw className="h-3.5 w-3.5" />
                {t('record.mark.toolbar.filter.clear')}
              </Button>
              <Button className="flex-1" onClick={() => setTypeFilterOpen(false)}>
                {t('common.confirm')}
              </Button>
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      <MobileRecordMoveSheet mark={moveTargetMark} tags={tags} onClose={() => setMoveTargetMark(null)}
        onCloseAutoFocus={restoreMenuFocus} />

      <Sheet open={moveSelectedOpen} onOpenChange={setMoveSelectedOpen}>
        <SheetContent side="bottom" className="max-h-[80vh] rounded-t-2xl">
          <SheetHeader><SheetTitle>{t('record.mark.toolbar.moveTag')}</SheetTitle></SheetHeader>
          <MobileRecordTagTree tags={tags} onSelect={moveSelectedToTag} />
        </SheetContent>
      </Sheet>
      {descriptionDialog ? (
        <RecordDescriptionDialog
          mark={descriptionDialog}
          open={descriptionDialog.open}
          onOpenChange={(open) => setDescriptionDialog({ id: descriptionDialog.id, open })}
          onSaved={() => void refreshRecords().catch(error => console.error('Failed to refresh record previews:', error))}
          onCloseAutoFocus={restoreMenuFocus}
        />
      ) : null}
    </div>
  )
  return (
    <SwipeBack inPlace enabled={!preview && !browsingDetail && (multiMode || trashState || hasSearch)}
      backdrop={multiMode ? beforeSelection : trashState ? beforeTrash : hasSearch ? beforeSearch : null}
      backIdentity={multiMode ? 'selection' : trashState ? 'trash' : 'search'} onBack={closeListLayer}>
      {content}
    </SwipeBack>
  )
}

interface RecordRowProps {
  mark: Mark
  current: boolean
  highlighted: boolean
  selected: boolean
  multiMode: boolean
  browsingDetail: boolean
  trashState: boolean
  canMoveBetweenTags: boolean
  menuRowRef: RefObject<HTMLElement | null>
  onOpen: (id: number) => void
  onPreview: (id: number) => void
  onRestore: (mark: Mark) => Promise<void>
  onDelete: (mark: Mark) => Promise<void>
  onSelect: (id: number) => void
  onMove: (mark: Mark) => void
  onEdit: (id: number) => void
}

const RecordRow = memo(function RecordRow({
  mark, current, highlighted, selected, multiMode, browsingDetail, trashState,
  canMoveBetweenTags, menuRowRef, onOpen, onPreview, onRestore, onDelete, onSelect, onMove, onEdit,
}: RecordRowProps) {
  const t = useTranslations()
  const imageSrc = getRecordImageSrc(mark)
  const label = getMarkPreview(mark) || t(`record.mark.type.${mark.type}`)

  return (
    <div
      data-mobile-mark-id={mark.id}
      data-gesture-row={!multiMode && !browsingDetail ? mark.id : undefined}
      aria-current={current ? 'page' : undefined}
      className={cn(
        "rounded-xl bg-background transition-colors",
        !highlighted && !current && "mobile-record-row",
        highlighted && "record-search-highlight"
      )}
    >
      <div
        data-gesture-surface=""
        data-selected={current || selected || highlighted || undefined}
        className={cn(
          "mobile-record-card relative rounded-xl border bg-card p-3 text-card-foreground active:bg-muted",
          current && "border-primary/40 bg-primary/5",
          selected && "border-primary bg-muted",
          highlighted && "border-primary/30 shadow-sm"
        )}
      >
        <div className="flex items-start gap-2">
          {multiMode ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={selected}
              aria-label={label}
              data-slot="record-select"
              className="group flex h-11 w-6 shrink-0 items-center justify-center after:absolute after:inset-0 after:z-10 after:rounded-xl"
              onClick={() => {
                mobileHaptic('selection')
                useMarkStore.getState().toggleMarkSelection(mark.id)
              }}
            >
              <span className="grid size-5 place-items-center rounded-full border border-muted-foreground group-aria-checked:border-primary group-aria-checked:bg-primary group-aria-checked:text-primary-foreground">
                {selected && <Check className="size-3.5" />}
              </span>
            </button>
          ) : null}

          {mark.type === 'todo' ? (
            <TodoItemContent
              mark={mark}
              variant="mobile"
              titleClassName={recordTextClassName}
              previewClassName={recordPreviewClassName}
              interactive={!trashState && !browsingDetail}
              selectionMode={multiMode}
              onOpen={() => onOpen(mark.id)}
              timeLabel={dayjs(mark.createdAt).format('HH:mm')}
            />
          ) : (
            <div className="min-w-0 flex-1 text-left">
              <div className="flex items-center gap-2">
                <span className={cn(getMarkTypeListBadgeClasses(mark.type), 'shrink-0 mobile-record-badge')}>
                  {t(`record.mark.type.${mark.type}`)}
                </span>
                <span className="ml-auto mobile-caption tabular-nums text-muted-foreground">{dayjs(mark.createdAt).format('HH:mm')}</span>
              </div>
              {imageSrc ? (
                <div className="mt-2 flex items-center gap-2">
                  <div className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground/60">
                    <ImageIcon className="size-4" />
                    {!multiMode && (
                      <button type="button" data-swipe-back-ignore className="absolute inset-0 z-10 rounded-md"
                        aria-label={t('record.mark.detail.previewImage')}
                        onClick={() => onPreview(mark.id)} />
                    )}
                    <LocalImage
                      src={imageSrc}
                      alt=""
                      useThumbnail
                      recycleOffscreen
                      thumbnailMaxSize={128}
                      generateThumbnail={isEditedRecordImage(mark)}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  </div>
                  <p className={cn('line-clamp-2', recordPreviewClassName)}>{label}</p>
                </div>
              ) : (
                <p className={cn('mt-2 line-clamp-2', recordTextClassName)}>{label}</p>
              )}
              {!multiMode && (
                <button
                  type="button"
                  aria-label={label}
                  className="absolute inset-0 rounded-xl"
                  onClick={() => onOpen(mark.id)}
                />
              )}
            </div>
          )}
          {browsingDetail ? (
            <span aria-hidden className="pointer-events-none grid size-11 shrink-0 place-items-center text-primary">
              {current && <Check className="size-4" />}
            </span>
          ) : !multiMode ? (
            <MobileActionDrawer deferMount
              title={label}
              trigger={
                <button
                  type="button"
                  className="sr-only"
                  data-slot="record-actions"
                  onClick={event => {
                    menuRowRef.current = event.currentTarget.closest<HTMLElement>('[data-gesture-row]')
                  }}
                  data-row-actions
                  data-vaul-no-drag
                >
                  {t('record.mark.toolbar.more')}
                </button>
              }
              items={() => trashState ? [
                {
                  key: 'restore',
                  label: t('record.mark.toolbar.restore'),
                  icon: <RotateCcw data-icon="inline-start" />,
                  onSelect: () => onRestore(mark),
                },
                {
                  key: 'delete-forever',
                  label: t('record.mark.toolbar.deleteForever'),
                  icon: <Trash2 data-icon="inline-start" />,
                  afterClose: () => onDelete(mark),
                  destructive: true,
                  separatorBefore: true,
                },
              ] : [
                {
                  key: 'select',
                  label: t('record.mark.toolbar.multiSelect'),
                  icon: <CheckSquare />,
                  afterClose: () => onSelect(mark.id),
                },
                {
                  key: 'move-tag',
                  label: t('record.mark.toolbar.moveTag'),
                  icon: <MoveRight data-icon="inline-start" />,
                  afterClose: () => onMove(mark),
                  disabled: !canMoveBetweenTags,
                },
                ...(canEditRecordDescription(mark) ? [{
                  key: 'edit-description',
                  label: t('record.mark.detail.editDescription'),
                  icon: <Pencil aria-hidden="true" />,
                  afterClose: () => onEdit(mark.id),
                }] : []),
                {
                  key: 'delete',
                  label: t('record.mark.toolbar.delete'),
                  icon: <Trash2 data-icon="inline-start" />,
                  onSelect: () => onDelete(mark),
                  destructive: true,
                  separatorBefore: true,
                },
              ]}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
})
