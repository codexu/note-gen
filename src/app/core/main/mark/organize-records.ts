import { recordQuery } from '@/db/mobile-records'
import dayjs from 'dayjs'
import { BaseDirectory, exists } from '@tauri-apps/plugin-fs'
import { getActiveMarksByIds, getAllMarks, getMarkLocalAssetPath, type Mark } from '@/db/marks'
import { getTags, type Tag } from '@/db/tags'
import emitter from '@/lib/emitter'
import { matchesTagRules, normalizeTagRules, recordTagIds, type TagRules } from '@/lib/record-tags'
import { downloadRecordAssets } from '@/lib/sync/record-assets'
import { getRecordImageThumbnailPath } from '@/lib/record-image-thumbnail'
import useMarkStore from '@/stores/mark'
import useSettingStore, { GenTemplateRange } from '@/stores/setting'
import { filterMarks, sortMarks } from './mark-filters'

export function captureScope(global: boolean, mobile: boolean, practiceId?: number) {
  const { visibleMarkIds, visibleFilters, selectedMarkIds, isMultiSelectMode, recordFilters, trashState, marks, allMarks } = useMarkStore.getState()
  const filters = { ...(visibleFilters ?? recordFilters), now: new Date() }
  const selecting = isMultiSelectMode || selectedMarkIds.size > 0
  const paged = mobile && !global && practiceId === undefined && !trashState && !!visibleFilters
  const ids = practiceId !== undefined ? [practiceId] : global || trashState ? []
    : paged && selecting ? [...selectedMarkIds] : visibleMarkIds.filter(id => !selecting || selectedMarkIds.has(id))
  const list = practiceId === undefined && !global
  const identities = new Map((mobile ? marks : allMarks).map(mark => [mark.id, mark.sourceId]))
  return {
    paged, ids, global, list, filters, identities, selecting, acrossTags: false,
    sort: mobile ? 'newest' as const : useSettingStore.getState().recordSortMode,
    hidden: list && selecting ? Math.max(0, selectedMarkIds.size - ids.length) : 0,
  }
}

export type OrganizeScope = ReturnType<typeof captureScope>

export async function loadPagedScope(scope: OrganizeScope) {
  if (!scope.paged) return
  const selected = new Set(scope.ids)
  const rows = await recordQuery(scope.filters, false, scope.filters.now).identities(scope.selecting ? selected : undefined)
  scope.ids = rows.map(row => row.id)
  scope.identities = new Map(rows.map(row => [row.id, row.sourceId]))
  scope.hidden = scope.selecting ? selected.size - rows.length : 0
}

// Only an explicit tag change may replace the list's tag boundary. Keep a new
// ID/source snapshot so later batches cannot pick up newly added records.
export async function expandTagScope(scope: OrganizeScope, tags: Tag[]) {
  if (!scope.list || scope.selecting || scope.acrossTags) throw new Error('INVALID_SCOPE')
  const filters = { ...scope.filters, tagId: 'all' as const, tagRules: normalizeTagRules() }
  const active = (await getAllMarks()).filter(record => !record.deleted)
  const records = sortMarks(filterMarks(active, filters, tags), scope.sort)
  const expanded: OrganizeScope = {
    ...scope, filters, acrossTags: true,
    ids: records.map(record => record.id),
    identities: new Map(records.map(record => [record.id, record.sourceId])),
  }
  return { scope: expanded, records }
}

export async function readScope(scope: OrganizeScope, ids?: number[], tagRules?: TagRules, detached = false) {
  const allowed = new Set(scope.ids)
  const requested = ids ? ids.filter(id => scope.global || allowed.has(id)) : scope.ids
  const saves: Promise<boolean>[] = []
  emitter.emit('record-prepare-organize', { ids: new Set(requested), saves })
  if ((await Promise.all(saves)).includes(false)) throw new Error('UNSAVED_RECORD')
  const records = scope.global && !ids
    ? (await getAllMarks()).filter(record => !record.deleted)
    : await getActiveMarksByIds(requested)
  if (!scope.list && !tagRules) return records
  const tags = await getTags()
  const narrowed = tagRules ? records.filter(record => matchesTagRules(record, tagRules, tags)) : records
  if (!scope.list) return narrowed
  const current = useMarkStore.getState()
  if (current.trashState) return []
  // The mobile list clears its UI state when navigation opens the new file.
  // Keep checking the original IDs, content, filters and tags on every request.
  const visible = scope.acrossTags || detached ? allowed
    : scope.paged && current.visibleFilters
      ? new Set(filterMarks(narrowed, current.visibleFilters, tags).map(record => record.id))
      : new Set(current.visibleMarkIds)
  const selecting = scope.selecting || current.isMultiSelectMode || current.selectedMarkIds.size > 0
  return filterMarks(narrowed, scope.filters, tags).filter(record =>
    visible.has(record.id) && scope.identities.has(record.id) && scope.identities.get(record.id) === record.sourceId
    && (detached || !selecting || current.selectedMarkIds.has(record.id)))
}

export function sameRecord(a: Mark, b?: Mark) {
  return b && a.id === b.id && a.sourceId === b.sourceId && a.type === b.type
    && a.content === b.content && a.desc === b.desc && a.url === b.url
    && a.createdAt === b.createdAt && recordTagIds(a).join() === recordTagIds(b).join()
}

export function inRange(record: Mark, range: GenTemplateRange, now: Date) {
  const end = dayjs(now)
  switch (range) {
    case GenTemplateRange.Today: return dayjs(record.createdAt).isSame(end, 'day')
    case GenTemplateRange.Week: return record.createdAt >= end.subtract(7, 'day').valueOf() && record.createdAt <= +now
    case GenTemplateRange.Month: return record.createdAt >= end.subtract(1, 'month').valueOf() && record.createdAt <= +now
    case GenTemplateRange.ThreeMonth: return record.createdAt >= end.subtract(3, 'month').valueOf() && record.createdAt <= +now
    case GenTemplateRange.Year: return record.createdAt >= end.subtract(1, 'year').valueOf() && record.createdAt <= +now
    default: return true
  }
}

export function hasMaterial(record: Mark) {
  if (record.type === 'link' && record.url) return true
  if (record.type === 'file' || record.type === 'recording') return Boolean(record.content?.trim())
  return Boolean(record.content?.trim() || record.desc?.trim())
}

export async function resolveImage(record: Mark) {
  const path = getMarkLocalAssetPath(record)
  if (!path) return /^https?:\/\//i.test(record.url) ? record.url : ''
  const options = { baseDir: BaseDirectory.AppData }
  try {
    if (await exists(path, options)) return path
    await downloadRecordAssets([record]).catch(() => undefined)
    if (await exists(path, options)) return path
    const thumbnail = (await getRecordImageThumbnailPath(path))?.replace(/^\/+/, '')
    if (thumbnail && await exists(thumbnail, options)) return thumbnail
  } catch {
    // The description can still be used without a local image.
  }
  return ''
}
