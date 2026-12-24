import type { Mark } from './marks'
import type { Tag } from './tags'
import { executeRecordTransaction, type RecordStatement } from './index'
import { recordTagIds } from '@/lib/record-tags'
import { normalizeTagBoolean, normalizeTagSnapshot } from '@/lib/tag-sync'
import { uniqueSnapshotRows } from '@/lib/sync/snapshot-rows'

const recordTypes = new Set(['scan', 'text', 'image', 'link', 'file', 'recording', 'todo'])
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nullableText = (value: unknown) => value == null || typeof value === 'string'

/** Decode legacy SQLite representations on a copy. Keep the original bytes
 * for backups and version checks, and validate before accepting any rows. */
export function normalizeRemoteRecordSnapshot(value: unknown): Mark[] {
  if (!Array.isArray(value)) throw new Error('Invalid remote records')
  const rows = uniqueSnapshotRows<unknown>(value, 'id').map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    const mark = { ...row } as Record<string, unknown>
    // An empty legacy source ID is absent, not a shared identity.
    if (mark.sourceId === '') mark.sourceId = null
    if (typeof mark.tagIds === 'string') {
      const ids: unknown = JSON.parse(mark.tagIds)
      if (!Array.isArray(ids)) throw new Error('Invalid record tags')
      mark.tagIds = ids
    }
    if (mark.deleted != null) {
      const deleted = normalizeTagBoolean(mark.deleted)
      if (deleted === undefined) throw new Error('Invalid record deletion flag')
      mark.deleted = deleted ? 1 : 0
    }
    return mark
  })
  validateRecordSnapshot(rows)
  return rows
}

/** Validate the entire payload before issuing any destructive SQL. */
export function validateRecordSnapshot(value: unknown): asserts value is Mark[] {
  if (!Array.isArray(value)) throw new Error('Invalid remote records')
  const ids = new Set<number>()
  const sources = new Set<string>()
  for (const mark of value) {
    if (!mark || !positiveId(mark.id) || ids.has(mark.id) || !positiveId(mark.tagId) ||
      !recordTypes.has(mark.type) || !nullableText(mark.content) || !nullableText(mark.desc) ||
      !nullableText(mark.url) || !nullableText(mark.sourceId) ||
      (mark.deleted != null && mark.deleted !== 0 && mark.deleted !== 1) ||
      (mark.createdAt != null && !Number.isFinite(mark.createdAt)) ||
      (mark.tagIds != null && (!Array.isArray(mark.tagIds) || !mark.tagIds.every(positiveId))) ||
      (mark.tagUpdatedAt != null && !Number.isFinite(mark.tagUpdatedAt))) {
      throw new Error('Invalid remote record snapshot; local records were not replaced')
    }
    ids.add(mark.id)
    if (typeof mark.sourceId === 'string') {
      if (sources.has(mark.sourceId)) throw new Error('Duplicate remote record sourceId')
      sources.add(mark.sourceId)
    }
  }
}

export function tagSnapshotStatements(value: unknown, includeLocked = false, replaceExisting = true): RecordStatement[] {
  const tags = normalizeTagSnapshot(value)
  const statements: RecordStatement[] = [{
    sql: `update tags set
      isLocked = case when lower(trim(cast(isLocked as text))) in ('1','true') then 1 else 0 end,
      isPin = case when lower(trim(cast(isPin as text))) in ('1','true') then 1 else 0 end
      where typeof(isLocked) = 'text' or typeof(isPin) = 'text' or isLocked is null or isPin is null`, values: [],
  }]
  if (replaceExisting) statements.push({ sql: 'delete from tags where isLocked = false', values: [] })
  for (const tag of tags) {
    if (tag.isLocked && !includeLocked) continue
    statements.push({
      sql: `insert into tags (id, name, isLocked, isPin, sortOrder) values ($1, $2, $3, $4, $5)
        on conflict(id) do update set name = excluded.name, isPin = excluded.isPin, sortOrder = excluded.sortOrder
        where tags.isLocked = false`,
      values: [tag.id, tag.name, tag.isLocked ? 1 : 0, tag.isPin ? 1 : 0, tag.sortOrder ?? 0],
    })
  }
  return statements
}

export async function replaceRecordSnapshot(marks: Mark[], tags?: Tag[]) {
  validateRecordSnapshot(marks)
  const statements: RecordStatement[] = tags ? tagSnapshotStatements(tags, true) : []
  statements.push({ sql: 'delete from marks', values: [] })
  for (const mark of marks) {
    statements.push({
      sql: 'insert into marks (id, tagId, type, content, url, desc, deleted, createdAt, sourceId) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      values: [mark.id, mark.tagId, mark.type, mark.content ?? null, mark.url ?? null, mark.desc ?? null,
        mark.deleted ?? 0, mark.createdAt ?? null, mark.sourceId ?? crypto.randomUUID()],
    })
    if (Array.isArray(mark.tagIds)) statements.push({
      sql: 'insert into record_tag_metadata (markId, tagIds, updatedAt) values ($1,$2,$3)',
      values: [mark.id, JSON.stringify(recordTagIds(mark)), mark.tagUpdatedAt ?? 0],
    })
  }
  await executeRecordTransaction(statements)
  // Indexes are derived data, never a reason to report a committed import as failed.
  void import('@/lib/knowledge-index').then(({ reconcileStructuredKnowledgeSources }) =>
    reconcileStructuredKnowledgeSources()).catch(error => console.error('Record index refresh failed:', error))
}
