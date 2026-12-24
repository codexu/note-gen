import emitter from '@/lib/emitter'
import { executeRecordTransaction, getDb } from "./index"
import { nextConversationSyncTimestamp } from './conversation-sync-state'
import { Store } from '@tauri-apps/plugin-store';
import { enqueueAutoDataSync } from '@/lib/sync/auto-data-sync-queue'
import { isProtectedTag, isUntaggedTag, tagPathMatches, tagPaths, UNTAGGED_NAME } from '@/lib/record-tags'
import { normalizeTagBoolean, invalidateLocalTagSyncIdentity } from '@/lib/tag-sync'

export interface Tag {
  id: number
  name: string
  isLocked?: boolean
  isPin?: boolean
  sortOrder?: number
  total?: number
}

function enqueueRecordsAutoSync(reason: string) {
  enqueueAutoDataSync('records', reason)
  emitter.emit('plugin-records-changed')
}

type TagDatabase = Awaited<ReturnType<typeof getDb>>
const tagSchemas = new WeakMap<TagDatabase, Promise<void>>()

export async function initTagsDb() {
  const db = await getDb()
  let ready = tagSchemas.get(db)
  if (!ready) {
    ready = initializeTagSchema(db).catch(error => {
      tagSchemas.delete(db)
      throw error
    })
    tagSchemas.set(db, ready)
  }
  return ready
}

async function initializeTagSchema(db: TagDatabase) {
  await db.execute(`
    create table if not exists tags (
      id integer primary key autoincrement,
      name text not null,
      isLocked boolean DEFAULT false,
      isPin boolean DEFAULT false,
      sortOrder integer DEFAULT 0
    )
  `)
  
  // 检查 sortOrder 列是否存在，如果不存在则添加
  try {
    await db.execute("select sortOrder from tags limit 1")
  } catch {
    // sortOrder 列不存在，添加该列
    await db.execute("alter table tags add column sortOrder integer DEFAULT 0")
    
    // 为现有标签设置初始排序值
    const existingTags = await db.select<Tag[]>("select id from tags order by id asc")
    for (let i = 0; i < existingTags.length; i++) {
      await db.execute("update tags set sortOrder = $1 where id = $2", [i, existingTags[i].id])
    }
  }
  
  // A system destination keeps old tagId references and snapshot formats valid.
  // Leave legacy Idea rows and their records untouched until explicitly removed.
  await db.execute(
    `insert into tags (name, isLocked, isPin)
      select $1, 1, 0 where not exists (select 1 from tags where name = $1 and isLocked = 1)`,
    [UNTAGGED_NAME],
  )
  const store = await Store.load('store.json')
  const current = await store.get<number>('currentTagId')
  const [destination] = await db.select<{ id: number }[]>(
    'select id from tags where name = $1 and isLocked = 1 and not exists (select 1 from tags where id = $2) limit 1',
    [UNTAGGED_NAME, current ?? null],
  )
  if (destination) {
    await store.set('currentTagId', destination.id)
    await store.save()
  }

  await db.execute(`
    create trigger if not exists tags_trash_records_before_delete
    before delete on tags
    when coalesce(old.isLocked, 0) = 0
    begin
      update marks set
        tagId = case when tagId = old.id then coalesce((
          select cast(related.value as integer)
          from record_tag_metadata metadata, json_each(metadata.tagIds) related
          join tags available on available.id = related.value
          where metadata.markId = marks.id and related.value != old.id
          order by available.id limit 1
        ), (
          select id from tags where id != old.id order by isLocked desc, id limit 1
        )) else tagId end,
        deleted = 1,
        createdAt = case when deleted = 0
          then cast((julianday('now') - 2440587.5) * 86400000 as integer)
          else createdAt end
      where tagId = old.id or exists (
        select 1 from record_tag_metadata metadata, json_each(metadata.tagIds) related
        where metadata.markId = marks.id and related.value = old.id
      );

      update record_tag_metadata set
        tagIds = (select json_group_array(value) from json_each(tagIds) where value != old.id),
        updatedAt = cast((julianday('now') - 2440587.5) * 86400000 as integer)
      where exists (select 1 from json_each(tagIds) where value = old.id);
    end
  `)

}

const ACTIVE_TAG_MEMBERSHIP = `
  select id as markId, tagId from marks where deleted = 0
  union
  select marks.id, related.value from marks
  join record_tag_metadata metadata on metadata.markId = marks.id
  join json_each(metadata.tagIds) related
  where marks.deleted = 0
`

export async function getTags(includeTotals = true) {
  const db = await getDb();
  const tags = await db.select<Tag[]>(includeTotals ? `
    with membership as (${ACTIVE_TAG_MEMBERSHIP}), totals as (
      select parent.id, count(distinct membership.markId) as total from tags parent
      join tags child on child.id = parent.id or substr(child.name, 1, length(parent.name) + 1) = parent.name || '/'
      join membership on membership.tagId = child.id
      group by parent.id
    )
    select tags.*, coalesce(totals.total, 0) as total from tags
    left join totals on totals.id = tags.id order by tags.sortOrder, tags.id
  ` : 'select * from tags order by sortOrder, id')
  return tags.map(tag => ({
    ...tag,
    isLocked: normalizeTagBoolean(tag.isLocked) ?? false,
    isPin: normalizeTagBoolean(tag.isPin) ?? false,
  }))
}

export async function getTagPickerData() {
  const db = await getDb()
  const tags = (await getTags(false)).filter(tag => !isUntaggedTag(tag))
  const paths = tagPaths(tags)
  // A path can be a shared parent without its own tag row. Count records
  // directly for each path so siblings never double-count a shared record.
  const rows = await db.select<Array<{ path: string; count: number }>>(`
    with membership as (${ACTIVE_TAG_MEMBERSHIP})
    select parent.value as path, count(distinct membership.markId) as count
    from json_each($1) parent
    join tags child on child.name = parent.value
      or substr(child.name, 1, length(parent.value) + 1) = parent.value || '/'
    join membership on membership.tagId = child.id
    group by parent.value
    union all
    select '', count(*) from marks where deleted = 0
  `, [JSON.stringify(paths)])
  const counts = new Map(rows.map(row => [row.path, row.count]))
  const options = paths.flatMap(path => {
    const count = counts.get(path)
    return path && count ? [{ path, count }] : []
  })
  return { tags, options, total: counts.get('') ?? 0 }
}

export async function insertTag(tag: Partial<Tag>) {
  const db = await getDb();
  const name = normalizeTagName(tag.name)
  const existing = await db.select<Tag[]>(
    'select id from tags where name = $1 and not (isLocked = 1 and name = $2)', [name, UNTAGGED_NAME],
  )
  if (existing[0]) return { rowsAffected: 0, lastInsertId: existing[0].id }
  const result = await db.execute('insert into tags (name) values ($1)', [name])
  enqueueRecordsAutoSync('tag:insert')
  return result
}

export async function updateTag(tag: Tag) {
  const db = await getDb();
  const allTags = await db.select<Tag[]>('select * from tags')
  const previous = allTags.find(item => item.id === tag.id)
  if (!previous) throw new Error('Tag not found')
  const name = tag.name === previous.name ? previous.name : normalizeTagName(tag.name)
  const affected = allTags.filter(item => tagPathMatches(item.name, previous.name))
  if (name !== previous.name) {
    if (isProtectedTag(previous)) throw new Error('Cannot rename the default tag')
    const affectedIds = new Set(affected.map(item => item.id))
    const remainingNames = new Set(allTags.filter(item => !isUntaggedTag(item) && !affectedIds.has(item.id)).map(item => item.name))
    if (affected.some(item => remainingNames.has(name + item.name.slice(previous.name.length)))) {
      throw new Error('A tag with this path already exists')
    }
  }
  const result = await db.execute(
    `update tags set
      name = case when id = $5 then $1 else $1 || substr(name, length($6) + 1) end,
      isLocked = case when id = $5 then $2 else isLocked end,
      isPin = case when id = $5 then $3 else isPin end,
      sortOrder = case when id = $5 then $4 else sortOrder end
      where id = $5 or ($1 != $6 and substr(name, 1, length($6) + 1) = $6 || '/')`,
    [name, name === previous.name ? previous.isLocked ?? false : false, tag.isPin ?? previous.isPin ?? false, tag.sortOrder ?? previous.sortOrder ?? 0, tag.id, previous.name]
  )
  enqueueRecordsAutoSync('tag:update')
  void import('@/lib/knowledge-index').then(({ enqueueKnowledgeSourceIndex }) => {
    void getDb().then(async database => {
      const marks = await database.select<Array<{ id: number }>>(`select id from marks where deleted = 0 and (
        tagId in (select value from json_each($1)) or exists (
          select 1 from record_tag_metadata metadata, json_each(metadata.tagIds) related
          where metadata.markId = marks.id and related.value in (select value from json_each($1))
        ))`, [JSON.stringify(affected.map(item => item.id))])
      for (const mark of marks) {
        await database.execute(
          "update knowledge_sources set status = 'pending', indexed_hash = null, error = null where source_key = $1",
          [`record:${mark.id}`]
        )
      }
      marks.forEach(mark => enqueueKnowledgeSourceIndex(`record:${mark.id}`))
    })
  })
  return result
}

/** Tag management removes labels only. Other workflows deliberately trash records via delTag. */
export async function deleteTagsKeepingRecords(targets: Tag[], fallback: Tag, options: { sync?: boolean } = {}) {
  await initTagsDb()
  const ids = targets.map(tag => tag.id)
  if (!isUntaggedTag(fallback) || !ids.length || ids.includes(fallback.id) || targets.some(isProtectedTag)) {
    throw new Error('Invalid tag selection')
  }
  const removed = JSON.stringify(ids)
  const db = await getDb()
  const [chat] = await db.select<{ id: number }[]>(
    'select id from chats where tagId in (select value from json_each($1)) limit 1', [removed]
  )
  const version = chat ? await nextConversationSyncTimestamp() : Date.now()
  // Detach all references before the legacy trash trigger runs. The primary
  // tag move trigger updates metadata, including records without a metadata row.
  await executeRecordTransaction([
    {
      sql: `update record_tag_metadata set
        tagIds = (select json_group_array(value) from json_each(tagIds)
          where cast(value as integer) not in (select value from json_each($1))),
        updatedAt = $2
        where exists (select 1 from json_each(tagIds) where cast(value as integer) in (select value from json_each($1)))`,
      values: [removed, Date.now()],
    },
    {
      sql: `update marks set tagId = coalesce((
        select min(available.id) from record_tag_metadata metadata, json_each(metadata.tagIds) related
        join tags available on available.id = related.value where metadata.markId = marks.id
      ), $2) where tagId in (select value from json_each($1))`,
      values: [removed, fallback.id],
    },
    {
      sql: 'update notes set tagId = $2 where tagId in (select value from json_each($1))',
      values: [removed, fallback.id],
    },
    {
      sql: `update chats set tagId = $2, syncUpdatedAt = max(coalesce(syncUpdatedAt, 0) + 1, $3)
        where tagId in (select value from json_each($1))`,
      values: [removed, fallback.id, version],
    },
    {
      // Only remove the exact IDs and paths shown at confirmation. A concurrent
      // rename, lock or missing fallback rolls back the whole operation.
      sql: `delete from tags where (coalesce(isLocked, 0) = 0 or name = 'Idea')
        and (id, name) in (select json_extract(value, '$.id'), json_extract(value, '$.name') from json_each($1))
        and exists (select 1 from tags where id = $2 and name = $3 and isLocked = 1)`,
      values: [JSON.stringify(targets.map(({ id, name }) => ({ id, name }))), fallback.id, fallback.name],
      expectedRows: ids.length,
    },
  ])
  // A failure clearing cached aliases cannot undo the committed deletion.
  await invalidateLocalTagSyncIdentity(ids).catch(error => console.warn('Tag sync alias cleanup failed:', error))
  if (options.sync !== false) {
    enqueueRecordsAutoSync('tag:delete')
    if (chat) enqueueAutoDataSync('conversations', 'chat-tag-reassigned')
  }
  void import('@/lib/knowledge-index').then(({ reconcileStructuredKnowledgeSources }) => reconcileStructuredKnowledgeSources())
}

export async function delTag(id: number, options: { sync?: boolean } = {}) {
  await initTagsDb()
  const db = await getDb();
  const tags = await db.select<Tag[]>('select * from tags order by isLocked desc, id')
  const target = tags.find(tag => tag.id === id)
  if (!target) return { rowsAffected: 0 }
  if (isUntaggedTag(target) && options.sync === false) return { rowsAffected: 0 }
  if (isProtectedTag(target) || tags.length < 2) throw new Error('Cannot delete the default or last tag')
  if (options.sync !== false && tags.some(tag => tag.name.startsWith(target.name + '/'))) {
    throw new Error('Cannot delete a tag that has child tags')
  }
  const fallback = tags.find(isUntaggedTag)
  if (!fallback) throw new Error('Missing record destination')
  if (target.isLocked || options.sync === false) {
    await deleteTagsKeepingRecords([target], fallback, options)
    return { rowsAffected: 1 }
  }
  await invalidateLocalTagSyncIdentity([id])
  const result = await db.execute(
    'delete from tags where id = $1 and isLocked = false and exists (select 1 from tags where id = $2)',
    [id, fallback.id]
  )
  if (result.rowsAffected !== 1) throw new Error('Tag could not be deleted; refresh and try again')
  const store = await Store.load('store.json')
  if (await store.get<number>('currentTagId') === id) {
    await store.set('currentTagId', fallback.id)
    await store.save()
  }
  enqueueRecordsAutoSync('tag:delete')
  void import('@/lib/knowledge-index').then(({ reconcileStructuredKnowledgeSources }) => reconcileStructuredKnowledgeSources())
  return { rowsAffected: 1 }
}

export function normalizeTagName(value?: string): string {
  const name = (value || '').trim().replace(/^#/, '').split('/').map(part => part.trim()).join('/')
  if (!name || name.split('/').some(part => !part)) throw new Error('Tag paths must have non-empty segments')
  return name
}

export async function deleteAllTags() {
  const db = await getDb();
  const tags = await getTags()
  await invalidateLocalTagSyncIdentity(tags.filter(tag => !tag.isLocked).map(tag => tag.id))
  return await db.execute("delete from tags where isLocked = false")
}

export async function insertTags(tags: Tag[]) {
  const db = await getDb();
  for (const tag of tags) {
    if (tag.isLocked) continue;
    const exists = await db.select<Tag[]>("select * from tags where id = $1", [tag.id])
    if (exists.length > 0) {
      await db.execute(
        "update tags set name = $1, isLocked = $2, isPin = $3, sortOrder = $4 where id = $5",
        [tag.name, tag.isLocked, tag.isPin, tag.sortOrder, tag.id]
      )
    } else {
      await db.execute(
        "insert into tags (id, name, isLocked, isPin, sortOrder) values ($1, $2, $3, $4, $5)",
        [tag.id, tag.name, tag.isLocked, tag.isPin, tag.sortOrder]
      )
    }
  }
  enqueueRecordsAutoSync('tag:bulk-insert')
  return true;
}

export async function updateTagsOrder(tags: { id: number; sortOrder: number }[]) {
  const db = await getDb();
  for (const tag of tags) {
    await db.execute(
      "update tags set sortOrder = $1 where id = $2",
      [tag.sortOrder, tag.id]
    )
  }
  enqueueRecordsAutoSync('tag:reorder')
  return true;
}
