import { getDb, initAllDatabases } from './index'
import { getAllChats } from './chats'
import { getCanvasProjectSummaries } from './canvases'
import { getAllMarks } from './marks'
import { getAllMarkdownFiles } from '@/lib/files'
import { normalizeRelativePath } from '@/lib/path'
import { shouldCreateWritingSession, truncateActivityText } from '@/lib/activity/events'

export type ActivityEventSource = 'record' | 'chat' | 'writing' | 'canvas'

export interface ActivityEvent {
  id: number
  source: ActivityEventSource
  title: string
  description?: string | null
  path?: string | null
  tagId?: number | null
  dedupeKey?: string | null
  createdAt: number
}

interface InsertActivityEventInput {
  source: ActivityEventSource
  title: string
  description?: string | null
  path?: string | null
  tagId?: number | null
  dedupeKey?: string | null
  createdAt?: number
}

type ActivityDatabase = Awaited<ReturnType<typeof getDb>>

const activitySchema = new WeakMap<ActivityDatabase, Promise<void>>()

async function getActivityDb() {
  const db = await getDb()
  let schema = activitySchema.get(db)
  if (!schema) {
    schema = createActivitySchema(db).catch(error => {
      activitySchema.delete(db)
      throw error
    })
    activitySchema.set(db, schema)
  }
  await schema
  return db
}

async function createActivitySchema(db: ActivityDatabase) {
  await db.execute(`
    create table if not exists activity_events (
      id integer primary key autoincrement,
      source text not null,
      title text not null,
      description text default null,
      path text default null,
      tagId integer default null,
      dedupeKey text default null,
      createdAt integer not null
    )
  `)

  try {
    await db.execute(`
      create unique index if not exists idx_activity_events_dedupe
      on activity_events(dedupeKey)
      where dedupeKey is not null
    `)
  } catch {
  }

  await db.execute(`
    create index if not exists idx_activity_events_created_at
    on activity_events(createdAt desc)
  `)

  await db.execute(`
    create index if not exists idx_activity_events_source_path_created_at
    on activity_events(source, path, createdAt desc)
  `)
}

export async function initActivityDb() {
  const db = await getActivityDb()
  await backfillActivityEvents(db)
}

function activityValues(event: InsertActivityEventInput) {
  return [
    event.source, event.title, event.description ?? null, event.path ?? null,
    event.tagId ?? null, event.dedupeKey ?? null, event.createdAt ?? Date.now(),
  ]
}

export async function insertActivityEvent(event: InsertActivityEventInput) {
  const db = await getActivityDb()

  return await db.execute(
    `insert or ignore into activity_events
      (source, title, description, path, tagId, dedupeKey, createdAt)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    activityValues(event)
  )
}

export async function getAllActivityEvents() {
  // Calendar reads include the initial backfill. Backfill writes only need the schema.
  await initAllDatabases().catch(error => console.error('Failed to initialize activity history:', error))
  const db = await getActivityDb()
  return await db.select<ActivityEvent[]>(`
    select id, source, title, description, path, tagId, dedupeKey, createdAt
    from activity_events
    order by createdAt desc
  `)
}

async function getLatestWritingEventTimestamp(path: string) {
  const normalizedPath = normalizeRelativePath(path)
  const db = await getActivityDb()
  const result = await db.select<{ createdAt: number }[]>(
    `select createdAt from activity_events
     where source = 'writing' and path = $1
     order by createdAt desc
     limit 1`,
    [normalizedPath]
  )

  return result[0]?.createdAt
}

async function getLatestCanvasEventTimestamp(path: string) {
  const db = await getActivityDb()
  const result = await db.select<{ createdAt: number }[]>(
    `select createdAt from activity_events
     where source = 'canvas' and path = $1
     order by createdAt desc
     limit 1`,
    [path]
  )

  return result[0]?.createdAt
}

export async function recordWritingActivity(params: {
  path: string
  title: string
  description?: string
  tagId?: number | null
  createdAt?: number
}) {
  const normalizedPath = normalizeRelativePath(params.path)
  const createdAt = params.createdAt ?? Date.now()
  const lastCreatedAt = await getLatestWritingEventTimestamp(normalizedPath)

  if (!shouldCreateWritingSession(lastCreatedAt, createdAt)) {
    return null
  }

  return await insertActivityEvent({
    source: 'writing',
    title: truncateActivityText(params.title, 64),
    description: truncateActivityText(params.description ?? normalizedPath, 140),
    path: normalizedPath,
    tagId: params.tagId ?? null,
    dedupeKey: `writing:${normalizedPath}:${createdAt}`,
    createdAt,
  })
}

export async function recordCanvasActivity(params: {
  id: string
  title: string
  createdAt?: number
}) {
  const createdAt = params.createdAt ?? Date.now()
  const lastCreatedAt = await getLatestCanvasEventTimestamp(params.id)

  if (!shouldCreateWritingSession(lastCreatedAt, createdAt)) {
    return null
  }

  return await insertActivityEvent({
    source: 'canvas',
    title: truncateActivityText(params.title, 64),
    description: truncateActivityText(params.title, 140),
    path: params.id,
    dedupeKey: `canvas:${params.id}:${createdAt}`,
    createdAt,
  })
}

async function backfillActivityEvents(db: ActivityDatabase) {
  const [marks, chats, files, canvases] = await Promise.all([
    getAllMarks(),
    getAllChats(),
    getAllMarkdownFiles(true),
    getCanvasProjectSummaries(),
  ])

  // 128 rows × 7 parameters stays below SQLite's legacy 999-variable limit.
  const rows: ReturnType<typeof activityValues>[] = []
  async function flush() {
    if (!rows.length) return
    const values = rows.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')
    await db.execute(`
      with incoming(source, title, description, path, tagId, dedupeKey, createdAt) as (values ${values})
      insert or ignore into activity_events (source, title, description, path, tagId, dedupeKey, createdAt)
      select * from incoming
      where not exists (select 1 from activity_events e where e.dedupeKey = incoming.dedupeKey)
    `, rows.flat())
    rows.length = 0
  }
  async function add(event: InsertActivityEventInput) {
    rows.push(activityValues(event))
    if (rows.length === 128) await flush()
  }

  for (const mark of marks) {
    if (mark.deleted === 1) continue

    const preview = truncateActivityText(mark.desc || mark.content || mark.url || '', 140)

    await add({
      source: 'record',
      title: preview || mark.type,
      description: preview || mark.type,
      tagId: mark.tagId,
      dedupeKey: `record:${mark.id}`,
      createdAt: mark.createdAt,
    })
  }

  for (const chat of chats) {
    if (chat.role !== 'user' || !chat.content?.trim()) continue

    const preview = truncateActivityText(chat.content, 140)

    await add({
      source: 'chat',
      title: truncateActivityText(chat.content, 64),
      description: preview,
      tagId: chat.tagId,
      dedupeKey: `chat:${chat.id}`,
      createdAt: chat.createdAt,
    })
  }

  for (const file of files) {
    const modifiedAt = file.metadata?.modifiedAt?.getTime()
    if (!modifiedAt) continue

    await add({
      source: 'writing',
      title: truncateActivityText(file.name, 64),
      description: truncateActivityText(file.relativePath, 140),
      path: file.relativePath,
      dedupeKey: `writing-backfill:${file.relativePath}:${modifiedAt}`,
      createdAt: modifiedAt,
    })
  }

  for (const canvas of canvases) {
    await add({
      source: 'canvas',
      title: truncateActivityText(canvas.title, 64),
      description: truncateActivityText(canvas.title, 140),
      path: canvas.id,
      dedupeKey: `canvas:${canvas.id}:${canvas.updatedAt}`,
      createdAt: canvas.updatedAt,
    })
  }
  await flush()
}
