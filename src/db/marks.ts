import emitter from '@/lib/emitter'
import { getDb, executeRecordTransaction, type RecordStatement } from "./index"
import { normalizeTagName } from './tags'
import { BaseDirectory, exists, mkdir, remove } from "@tauri-apps/plugin-fs"
import { insertActivityEvent } from './activity'
import { truncateActivityText } from '@/lib/activity/events'
import { enqueueAutoDataSync } from '@/lib/sync/auto-data-sync-queue'
import {
  getMarkLocalAssetPath,
  getMarkLocalAssetPaths,
  queueRecordAssetRemoteDeletions,
} from '@/lib/sync/record-assets'
import { getRecordImageThumbnailPath } from '@/lib/record-image-thumbnail'
import { getRecordInlineImagePath, getRecordInlineImagePaths, RECORD_INLINE_IMAGE_DIRECTORY } from '@/lib/record-inline-images'
import { recordTagIds, UNTAGGED_NAME } from '@/lib/record-tags'

export { getMarkLocalAssetPath }

export interface Mark {
  id: number
  tagId: number
  /** The primary tag remains tagId for compatibility with chats and save targets. */
  tagIds?: number[]
  tagUpdatedAt?: number
  type: 'scan' | 'text' | 'image' | 'link' | 'file' | 'recording' | 'todo'
  content?: string
  desc?: string
  url: string
  deleted: 0 | 1
  createdAt: number
  sourceId?: string | null
}

export type MarkUpdateSnapshot = Pick<Mark, 'type' | 'url' | 'tagId' | 'content' | 'desc' | 'createdAt'>

export interface MarkUpdateOptions {
  retainPreviousAssets?: boolean
}

const MARK_COLUMNS = 'id, tagId, type, content, url, desc, deleted, createdAt, sourceId'
const UPDATE_MARK_SQL = 'update marks set tagId = $1, url = $2, desc = $3, content = $4, createdAt = $5 where id = $6'
// Truncate display text inside todo JSON so completion and priority remain readable.
export const MARK_PREVIEW_CONTENT_SQL = `case when type = 'todo' and json_valid(content) then json_set(
  content,
  '$.title', case when json_type(content, '$.title') = 'text' then substr(json_extract(content, '$.title'), 1, 500) end,
  '$.description', case when json_type(content, '$.description') = 'text' then substr(json_extract(content, '$.description'), 1, 500) end
) else substr(content, 1, 500) end`

// Match the exact tag or its descendants; substr avoids LIKE wildcard surprises.
export function recordTagMatchSql(index: number) {
  const parameter = '$' + index
  const membership = `select member.value from record_tag_metadata meta,
    json_each(case when json_valid(meta.tagIds) then meta.tagIds else '[]' end) member
    where meta.markId = marks.id`
  const family = `select ${parameter} union select child.id from tags child join tags parent on parent.id = ${parameter}
    where substr(child.name, 1, length(parent.name) + 1) = parent.name || '/'`
  return `case when exists (select 1 from tags where id = ${parameter} and isLocked = 1 and name = '${UNTAGGED_NAME}')
    then not exists (select 1 from tags where id = marks.tagId and id != ${parameter})
      and not exists (select 1 from tags where id in (${membership}) and id != ${parameter})
    else marks.tagId in (${family}) or exists (select 1 from (${membership}) where value in (${family}))
    end`
}

export const RECORD_TAG_MATCH_SQL = recordTagMatchSql(1)

export async function attachMarkTagIds(marks: Mark[]): Promise<Mark[]> {
  if (marks.length === 0) return marks
  const db = await getDb()
  const tagIdsByMark = new Map<number, number[]>()
  const tagUpdatedAtByMark = new Map<number, number>()
  // Stay below SQLite's bind parameter limit for large collections.
  for (let offset = 0; offset < marks.length; offset += 400) {
    const batch = marks.slice(offset, offset + 400)
    const rows = await db.select<Array<{ markId: number; tagIds: string; updatedAt: number }>>(
      `select markId, tagIds, updatedAt from record_tag_metadata where markId in (${batch.map((_, index) => `$${index + 1}`).join(',')})`,
      batch.map(mark => mark.id),
    )
    for (const row of rows) {
      tagUpdatedAtByMark.set(row.markId, row.updatedAt)
      try { tagIdsByMark.set(row.markId, JSON.parse(row.tagIds)) } catch { /* Legacy primary tag remains usable. */ }
    }
  }
  return marks.map(mark => ({ ...mark, tagIds: recordTagIds({ tagId: mark.tagId, tagIds: tagIdsByMark.get(mark.id) }), tagUpdatedAt: tagUpdatedAtByMark.get(mark.id) ?? 0 }))
}

/** Omitted metadata means preserve existing tags, not clear them. One statement is atomic. */
export async function saveMarkTagIds(markId: number, tagId: number, tagIds?: number[], updatedAt = 0) {
  if (!Array.isArray(tagIds)) return
  const db = await getDb()
  await db.execute(`
    insert into record_tag_metadata (markId, tagIds, updatedAt)
    select id, $2, $3 from marks where id = $1
    on conflict(markId) do update set tagIds = excluded.tagIds, updatedAt = excluded.updatedAt
  `, [markId, JSON.stringify(recordTagIds({ tagId, tagIds })), Number.isFinite(updatedAt) ? updatedAt : 0])
}

/** Tag-only edits never write a stale copy of the record's content. */
export async function updateRecordTags(id: number, tagIds: number[], expectedTagIds?: number[], newNames: string[] = [], expectedPrimary?: number) {
  const mark = await getMarkById(id)
  if (!mark || mark.deleted) throw new Error('Record not found')
  const db = await getDb()
  const [untagged] = await db.select<Array<{ id: number }>>(
    'select id from tags where isLocked = 1 and name = $1 order by id limit 1', [UNTAGGED_NAME],
  )
  if (!untagged) throw new Error('Missing record destination')
  const next = [...new Set(tagIds.filter(tagId => tagId !== untagged.id))]
  const expected = expectedTagIds || recordTagIds(mark)
  const names = [...new Set(newNames.map(normalizeTagName))]
  const statements: RecordStatement[] = [{
    sql: `update marks set sourceId = sourceId where id = $1 and deleted = 0 and tagId = $3 and
      coalesce((select tagIds from record_tag_metadata where markId = marks.id), json_array(tagId)) = $2`,
    values: [id, JSON.stringify([...expected].sort((a, b) => a - b)), expectedPrimary ?? mark.tagId],
    expectedRows: 1,
  }]
  for (const name of names) statements.push({
    sql: 'insert into tags (name) select $1 where not exists (select 1 from tags where name = $1 and id != $2)', values: [name, untagged.id],
  })
  // Keep the old primary when still selected. Clearing every visible label
  // moves the record to the compatibility destination in the same transaction.
  statements.push({
    sql: `update marks set tagId = coalesce((
        select id from tags where id != $4 and
          (id in (select value from json_each($2)) or name in (select value from json_each($3)))
        order by (id = $5) desc, id limit 1
      ), $4) where id = $1
      and (select count(*) from tags where id in (select value from json_each($2))) = json_array_length($2)
      and exists (select 1 from tags where id = $4 and isLocked = 1 and name = $6)`,
    values: [id, JSON.stringify(next), JSON.stringify(names), untagged.id, mark.tagId, UNTAGGED_NAME],
    expectedRows: 1,
  })
  statements.push({
    sql: `insert into record_tag_metadata (markId, tagIds, updatedAt)
      select id, (select json_group_array(value) from (
        select tags.id as value from tags where tags.id in (select value from json_each($2))
          or (tags.name in (select value from json_each($3)) and tags.id != $5)
        union select marks.tagId order by value
      )), $4 from marks where id = $1
      on conflict(markId) do update set tagIds = excluded.tagIds, updatedAt = excluded.updatedAt`,
    values: [id, JSON.stringify(next), JSON.stringify(names), Date.now(), untagged.id], expectedRows: 1,
  })
  await executeRecordTransaction(statements)
  enqueueRecordsAutoSync('mark:update-tags')
  await invalidateMarkKnowledgeIndex(id).catch(error => console.error('Record index invalidation failed:', error))
  enqueueMarkKnowledgeIndex(id)
}

async function deleteMarkLocalAsset(assetPath: string) {
  const fileExists = await exists(assetPath, { baseDir: BaseDirectory.AppData })
  if (!fileExists) {
    return
  }

  await remove(assetPath, { baseDir: BaseDirectory.AppData })
}

async function deleteMarkLocalAssets(assetPaths: string[]) {
  for (const assetPath of new Set(assetPaths)) {
    try {
      await deleteMarkLocalAsset(assetPath)
    } catch (error) {
      console.error('Error deleting mark local asset:', assetPath, error)
    }
  }
}

async function deleteUnusedRecordInlineImages(marks: Pick<Mark, 'type' | 'content'>[]) {
  const paths = new Set(marks.flatMap(mark => getRecordInlineImagePaths(mark.type, mark.content)))
  if (!paths.size) return

  try {
    const db = await getDb()
    const remaining = await db.select<Array<Pick<Mark, 'type' | 'content'>>>(
      'select type, content from marks where instr(content, $1) > 0',
      [`${RECORD_INLINE_IMAGE_DIRECTORY}/`],
    )
    for (const mark of remaining) {
      for (const path of getRecordInlineImagePaths(mark.type, mark.content)) paths.delete(path)
      if (!paths.size) return
    }
    await deleteMarkLocalAssets([...paths])
  } catch (error) {
    console.error('Failed to check remaining record image references:', error)
  }
}

function enqueueRecordsAutoSync(reason: string, removed?: Mark[]) {
  const sources = removed?.flatMap(mark => mark.sourceId ? [mark.sourceId] : [])
  enqueueAutoDataSync('records', reason, 'auto', sources)
  emitter.emit('plugin-records-changed')
}

function enqueueMarkKnowledgeIndex(id?: number | null) {
  if (!id) return
  void import('@/lib/knowledge-index').then(({ enqueueKnowledgeSourceIndex }) => {
    enqueueKnowledgeSourceIndex(`record:${id}`)
  })
}

async function invalidateMarkKnowledgeIndex(id: number) {
  const db = await getDb()
  try {
    await db.execute(
      "update knowledge_sources set status = 'pending', indexed_hash = null, error = null where source_key = $1",
      [`record:${id}`]
    )
  } catch {
    // 数据库首次初始化时来源注册表可能尚未创建。
  }
}

async function removeMarkKnowledgeIndex(id: number, sourceId?: string | null) {
  const { removeKnowledgeSourceIndex } = await import('@/lib/knowledge-index')
  await removeKnowledgeSourceIndex(`record:${id}`, sourceId ? `record:${sourceId}` : sourceId)
}

function reconcileRecordKnowledgeIndex() {
  void import('@/lib/knowledge-index').then(({ reconcileStructuredKnowledgeSources }) => {
    void reconcileStructuredKnowledgeSources()
  })
}


// 创建 marks 表
export async function initMarksDb() {
  const isExist = await exists('screenshot', { baseDir: BaseDirectory.AppData})
  if (!isExist) {
    await mkdir('screenshot', { baseDir: BaseDirectory.AppData})
  }
  const isImageDirExist = await exists('image', { baseDir: BaseDirectory.AppData })
  if (!isImageDirExist) {
    await mkdir('image', { baseDir: BaseDirectory.AppData })
  }
  const isRecordingDirExist = await exists('recordings', { baseDir: BaseDirectory.AppData })
  if (!isRecordingDirExist) {
    await mkdir('recordings', { baseDir: BaseDirectory.AppData })
  }
}

export async function getMarks(id: number) {
  const db = await getDb();
  const marks = await db.select<Mark[]>(`
    select ${MARK_COLUMNS} from marks
    where ${RECORD_TAG_MATCH_SQL}
    order by createdAt desc
  `, [id])
  return attachMarkTagIds(marks)
}

export async function getMarkPreviews(id?: number) {
  const db = await getDb()
  const marks = await db.select<Mark[]>(`
    select
      id,
      tagId,
      type,
      ${MARK_PREVIEW_CONTENT_SQL} as content,
      sourceId,
      url,
      substr(desc, 1, 500) as desc,
      deleted,
      createdAt
    from marks
    where ($1 is null or ${RECORD_TAG_MATCH_SQL}) and deleted = 0
    order by createdAt desc
  `, [id ?? null])
  return attachMarkTagIds(marks)
}

export async function getTrashMarkPreviews() {
  const db = await getDb()
  const marks = await db.select<Mark[]>(`
    select
      id,
      tagId,
      type,
      ${MARK_PREVIEW_CONTENT_SQL} as content,
      url,
      substr(desc, 1, 500) as desc,
      deleted,
      createdAt
    from marks
    where deleted = 1
    order by createdAt desc
  `)
  return attachMarkTagIds(marks)
}

async function getActiveMarksBy(column: 'id' | 'sourceId', ids: readonly (string | number)[]): Promise<Mark[]> {
  const db = await getDb()
  const found = new Map<number | string, Mark>()
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400)
    const rows = await db.select<Mark[]>(
      `select ${MARK_COLUMNS} from marks where deleted = 0 and ${column} in (${batch.map((_, i) => `$${i + 1}`).join(',')})`, batch,
    )
    for (const row of rows) {
      const key = row[column]
      if (key != null) found.set(key, row)
    }
  }
  return attachMarkTagIds(ids.flatMap(id => found.get(id) ?? []))
}

export const getActiveMarksByIds = (ids: readonly number[]) => getActiveMarksBy('id', ids)
export const getMarksBySourceIds = (keys: readonly string[]) => getActiveMarksBy('sourceId', keys)

export async function getMarkById(id: number) {
  const db = await getDb()
  const marks = await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks where id = $1`, [id])
  return (await attachMarkTagIds(marks))[0]
}

export async function getRecordLocatorBySourceId(sourceId: string) {
  const db = await getDb()
  const rows = await db.select<Array<Pick<Mark, 'id' | 'deleted'>>>(
    'select id, deleted from marks where sourceId = $1 limit 1', [sourceId],
  )
  return rows[0]
}

export async function updateMarkTag(id: number, tagId: number) {
  const db = await getDb()
  const result = await db.execute("update marks set tagId = $1 where id = $2", [tagId, id])
  enqueueRecordsAutoSync('mark:update-tag')
  await invalidateMarkKnowledgeIndex(id)
  enqueueMarkKnowledgeIndex(id)
  return result
}

export async function insertMark(mark: Partial<Mark>, beforeWrite?: () => Promise<void>) {
  const db = await getDb();
  await beforeWrite?.()
  const createdAt = Date.now();
  const sourceId = mark.sourceId ?? crypto.randomUUID()
  const result = await db.execute(
    "insert into marks (tagId, type, content, url, desc, createdAt, deleted, sourceId) values ($1, $2, $3, $4, $5, $6, $7, $8)",
    [mark.tagId, mark.type, mark.content, mark.url, mark.desc, createdAt, 0, sourceId]
  )
  if (result.lastInsertId) await saveMarkTagIds(result.lastInsertId, mark.tagId!, mark.tagIds, Date.now())

  const localImagePath = mark.type && mark.url
    ? getMarkLocalAssetPath({ type: mark.type, url: mark.url })
    : null
  if (localImagePath) {
    await getRecordImageThumbnailPath(localImagePath, 96)
  }

  const preview = truncateActivityText(mark.desc || mark.content || mark.url || '', 140)

  await insertActivityEvent({
    source: 'record',
    title: preview || mark.type || 'record',
    description: preview || mark.type || '',
    tagId: mark.tagId ?? null,
    dedupeKey: result.lastInsertId ? `record:${result.lastInsertId}` : `record:${createdAt}:${mark.type || 'record'}`,
    createdAt,
  })

  enqueueRecordsAutoSync('mark:insert')
  enqueueMarkKnowledgeIndex(result.lastInsertId)

  return result
}

export async function insertExternalMark(mark: Partial<Mark> & { sourceId: string }) {
  const db = await getDb()
  const existing = await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks where sourceId = $1 limit 1`, [mark.sourceId])
  if (existing[0]) {
    return { mark: existing[0], duplicate: true }
  }

  try {
    const result = await insertMark(mark)
    const inserted = result.lastInsertId ? await getMarkById(result.lastInsertId) : undefined
    if (!inserted) {
      throw new Error('Failed to load the saved external record')
    }
    return { mark: inserted, duplicate: false }
  } catch (error) {
    const duplicate = await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks where sourceId = $1 limit 1`, [mark.sourceId])
    if (duplicate[0]) {
      return { mark: duplicate[0], duplicate: true }
    }
    throw error
  }
}

export async function insertAndroidMarkdownMark(
  mark: Partial<Mark> & { sourceId: string },
  retain?: () => Promise<string>,
) {
  let url = mark.url
  const db = await getDb()
  const prefix = `${mark.sourceId}:reimport:`
  while (true) {
    const [previous] = await db.select<Mark[]>(
      `select ${MARK_COLUMNS} from marks
        where sourceId = $1 or sourceId glob $2
        order by deleted, length(sourceId) desc, sourceId desc limit 1`,
      [mark.sourceId, `${prefix}[0-9]*`],
    )
    if (previous && !previous.deleted) return { mark: previous, duplicate: true }

    // Derive the next identity from the shared history so simultaneous shares
    // de-duplicate without changing the existing recycle-bin record.
    const generation = previous?.sourceId?.startsWith(prefix)
      ? Number(previous.sourceId.slice(prefix.length)) : 0
    const sourceId = previous ? `${prefix}${generation + 1}` : mark.sourceId
    // Repeated SEND intents should not create another private file copy.
    if (!url && retain) url = await retain()
    const saved = await insertExternalMark({ ...mark, url, sourceId })
    if (!saved.mark.deleted) return saved
  }
}

export async function getAllMarks() {
  const db = await getDb();
  return attachMarkTagIds(await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks order by createdAt desc`))
}

export async function updateMark(mark: Mark) {
  const db = await getDb();
  const previousMarks = await db.select<Array<Pick<Mark, 'type' | 'url' | 'content'>>>("select type, url, content from marks where id = $1", [mark.id])
  const res = await db.execute(
    UPDATE_MARK_SQL,
    [mark.tagId, mark.url, mark.desc, mark.content, mark.createdAt, mark.id]
  )
  await finishMarkUpdate(mark, previousMarks[0])
  return res
}

export async function updateMarkIfCurrent(
  mark: Mark,
  expected: MarkUpdateSnapshot,
  { retainPreviousAssets }: MarkUpdateOptions = {},
): Promise<boolean> {
  const db = await getDb()
  const result = await db.execute(
    `${UPDATE_MARK_SQL} and deleted = 0
     and type = $7 and url is $8 and tagId = $9 and content is $10 and desc is $11 and createdAt is $12`,
    [mark.tagId, mark.url ?? null, mark.desc ?? null, mark.content ?? null, mark.createdAt ?? null, mark.id,
      expected.type, expected.url ?? null, expected.tagId, expected.content ?? null, expected.desc ?? null, expected.createdAt ?? null],
  )
  if (result.rowsAffected !== 1) return false

  // A follow-up failure does not undo the committed write.
  await finishMarkUpdate(mark, retainPreviousAssets ? undefined : expected)
    .catch(error => console.error('Record update follow-up failed:', error))
  return true
}

async function finishMarkUpdate(mark: Mark, previousMark?: Pick<Mark, 'type' | 'url' | 'content'>) {
  try {
    if (
      previousMark &&
      JSON.stringify(getMarkLocalAssetPaths(previousMark).sort())
        !== JSON.stringify(getMarkLocalAssetPaths(mark).sort())
    ) {
      await queueRecordAssetRemoteDeletions([previousMark])
    }
  } finally {
    enqueueRecordsAutoSync('mark:update')
    await invalidateMarkKnowledgeIndex(mark.id)
    enqueueMarkKnowledgeIndex(mark.id)
  }
}

export async function restoreMark(id: number) {
  const db = await getDb();
  const createdAt = Date.now();
  const result = await db.execute(
    "update marks set deleted = $1, createdAt = max(coalesce(createdAt, 0) + 1, $2) where id = $3",
    [0, createdAt, id]
  )
  enqueueRecordsAutoSync('mark:restore')
  enqueueMarkKnowledgeIndex(id)
  return result
}

export async function delMark(id: number) {
  const db = await getDb();
  // 判断有没有 deleted 列，没有就添加
  const res = await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks where id = $1`, [id])
  if (res[0].deleted === undefined) {
    await db.execute("alter table marks add column deleted integer default 0")
  }
  const createdAt = Date.now();
  const result = await db.execute(
    "update marks set deleted = $1, createdAt = max(coalesce(createdAt, 0) + 1, $2) where id = $3",
    [1, createdAt, id]
  )
  enqueueRecordsAutoSync('mark:delete')
  await removeMarkKnowledgeIndex(id)
  return result
}

export async function deleteAllMarks() {
  const db = await getDb();
  const marks = await getAllMarks()
  const result = await db.execute("delete from marks")
  enqueueRecordsAutoSync('mark:delete-all')
  await Promise.all(marks.map(mark => removeMarkKnowledgeIndex(mark.id, mark.sourceId ?? null)))
  return result
}

export async function insertMarks(marks: Partial<Mark>[]) {
  const db = await getDb();
  try {
    for (const mark of marks) {
      if (mark.id) {
        const exists = await db.select<Mark[]>(`select ${MARK_COLUMNS} from marks where id = $1`, [mark.id])
        if (exists.length > 0) {
          const sourceId = mark.sourceId ?? exists[0]!.sourceId ?? crypto.randomUUID()
          await db.execute(
            "update marks set tagId = $1, type = $2, content = $3, url = $4, desc = $5, createdAt = $6, deleted = $7, sourceId = $8 where id = $9",
            [mark.tagId, mark.type, mark.content, mark.url, mark.desc, mark.createdAt, mark.deleted, sourceId, mark.id]
          );
          await saveMarkTagIds(mark.id, mark.tagId!, mark.tagIds, mark.tagUpdatedAt)
          continue
        }

        const sourceId = mark.sourceId ?? crypto.randomUUID()
        await db.execute(
          "insert into marks (id, tagId, type, content, url, desc, createdAt, deleted, sourceId) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [mark.id, mark.tagId, mark.type, mark.content, mark.url, mark.desc, mark.createdAt, mark.deleted, sourceId]
        );
        await saveMarkTagIds(mark.id, mark.tagId!, mark.tagIds, mark.tagUpdatedAt)
        continue
      }

      const sourceId = mark.sourceId ?? crypto.randomUUID()
      const result = await db.execute(
        "insert into marks (tagId, type, content, url, desc, createdAt, deleted, sourceId) values ($1, $2, $3, $4, $5, $6, $7, $8)",
        [mark.tagId, mark.type, mark.content, mark.url, mark.desc, mark.createdAt, mark.deleted, sourceId]
      );
      if (result.lastInsertId) await saveMarkTagIds(result.lastInsertId, mark.tagId!, mark.tagIds, mark.tagUpdatedAt)
    }
    enqueueRecordsAutoSync('mark:bulk-insert')
    reconcileRecordKnowledgeIndex()
  } catch (error) {
    console.error('Error inserting marks:', error);
    throw error;
  }
}

export async function delMarkForever(id: number) {
  const db = await getDb();
  const marks = await db.select<Mark[]>("select type, url, content, sourceId from marks where id = $1", [id])
  await queueRecordAssetRemoteDeletions(marks)
  await deleteMarkLocalAssets(marks.flatMap(getMarkLocalAssetPaths).filter(path => !getRecordInlineImagePath(path)))
  const result = await db.execute("delete from marks where id = $1", [id])
  enqueueRecordsAutoSync('mark:delete-forever', result.rowsAffected === 1 ? marks : undefined)
  await deleteUnusedRecordInlineImages(marks)
  await removeMarkKnowledgeIndex(id, marks[0]?.sourceId ?? null)
  return result
}

export async function clearTrash() {
  const db = await getDb();
  const marks = await db.select<Mark[]>("select id, type, url, content, sourceId from marks where deleted = $1", [1])
  await queueRecordAssetRemoteDeletions(marks)
  await deleteMarkLocalAssets(marks.flatMap(getMarkLocalAssetPaths).filter(path => !getRecordInlineImagePath(path)))
  const result = await db.execute("delete from marks where deleted = $1", [1])
  enqueueRecordsAutoSync('mark:clear-trash', result.rowsAffected === marks.length ? marks : undefined)
  await deleteUnusedRecordInlineImages(marks)
  await Promise.all(marks.map(mark => removeMarkKnowledgeIndex(mark.id, mark.sourceId ?? null)))
  return result
}

export async function updateMarks(marks: Mark[]) {
  const db = await getDb();
  try {
    for (const mark of marks) {
      await db.execute(
        "update marks set tagId = $1, url = $2, desc = $3, content = $4, createdAt = $5 where id = $6",
        [mark.tagId, mark.url, mark.desc, mark.content, mark.createdAt, mark.id]
      );
    }
    enqueueRecordsAutoSync('mark:bulk-update')
    for (const mark of marks) await invalidateMarkKnowledgeIndex(mark.id)
    reconcileRecordKnowledgeIndex()
  } catch (error) {
    console.error('Error updating marks:', error);
    throw error;
  }
}

// Undo only the exact deletion. If sync or another action changed even one
// target, the transaction rolls back instead of restoring a partial selection.
export async function trashMarksWithUndo(ids: number[]) {
  const targets = [...new Set(ids)]
  const selection = JSON.stringify(targets)
  const db = await getDb()
  const [latest] = await db.select<Array<{ stamp: number | null }>>(
    'select max(createdAt) as stamp from marks where id in (select value from json_each($1))', [selection],
  )
  const deletedAt = Math.max(Date.now(), (latest?.stamp ?? 0) + 1)
  await executeRecordTransaction([{
    sql: 'update marks set deleted = 1, createdAt = $1 where deleted = 0 and coalesce(createdAt, 0) < $1 and id in (select value from json_each($2))',
    values: [deletedAt, selection],
    expectedRows: targets.length,
  }])
  enqueueRecordsAutoSync('mark:bulk-delete')
  await Promise.all(targets.map(id => removeMarkKnowledgeIndex(id))).catch(reconcileRecordKnowledgeIndex)

  return async () => {
    await executeRecordTransaction([{
      sql: `update marks set deleted = 0, createdAt = $1
        where deleted = 1 and createdAt = $2 and id in (select value from json_each($3))`,
      values: [Math.max(Date.now(), deletedAt + 1), deletedAt, selection],
      expectedRows: targets.length,
    }])
    enqueueRecordsAutoSync('mark:bulk-restore')
    targets.forEach(enqueueMarkKnowledgeIndex)
  }
}

export async function deleteMarks(ids: number[]) {
  const db = await getDb();
  const createdAt = Date.now();
  try {
    for (const id of ids) {
      await db.execute(
        "update marks set deleted = $1, createdAt = max(coalesce(createdAt, 0) + 1, $2) where id = $3",
        [1, createdAt, id]
      );
    }
    enqueueRecordsAutoSync('mark:bulk-delete')
    await Promise.all(ids.map(id => removeMarkKnowledgeIndex(id)))
  } catch (error) {
    console.error('Error deleting marks:', error);
    throw error;
  }
}

export async function restoreMarks(ids: number[]) {
  const db = await getDb();
  const createdAt = Date.now();
  try {
    for (const id of ids) {
      await db.execute(
        "update marks set deleted = $1, createdAt = max(coalesce(createdAt, 0) + 1, $2) where id = $3",
        [0, createdAt, id]
      );
    }
    enqueueRecordsAutoSync('mark:bulk-restore')
    ids.forEach(enqueueMarkKnowledgeIndex)
  } catch (error) {
    console.error('Error restoring marks:', error);
    throw error;
  }
}

/** Compare the complete old row in SQL so a plugin cannot overwrite concurrent edits. */
export async function updatePluginTextRecord(previous: Mark, next: Mark, beforeWrite: () => Promise<void>) {
  const db = await getDb()
  await beforeWrite()
  const result = await db.execute(
    `update marks set tagId = $1, content = $2, desc = $3
     where id = $4 and deleted = 0 and type = $5 and tagId = $6
     and content is $7 and desc is $8 and url is $9 and createdAt = $10 and sourceId is $11
     and coalesce((select tagIds from record_tag_metadata where markId = marks.id), json_array(tagId)) = $12
     and exists (select 1 from tags where id = $1)`,
    [next.tagId, next.content, next.desc, previous.id, previous.type, previous.tagId,
      previous.content ?? null, previous.desc ?? null, previous.url, previous.createdAt, previous.sourceId ?? null, JSON.stringify(recordTagIds(previous))],
  )
  if (result.rowsAffected) {
    enqueueRecordsAutoSync('mark:plugin-update')
    await invalidateMarkKnowledgeIndex(previous.id)
    enqueueMarkKnowledgeIndex(previous.id)
  }
  return result.rowsAffected > 0
}
