import { format } from 'date-fns'
import { getDb, initAllDatabases } from './index'
import type { Chat } from './chats'
import type { Mark } from './marks'
import { getWorkspacePath } from '@/lib/workspace'
import { directoryPages, MOBILE_DIRECTORY_BATCH, readWorkspaceMetadata } from '@/lib/mobile-directory'
import { normalizeRelativePath } from '@/lib/path'
import { DEFAULT_WRITING_SESSION_WINDOW_MS, shouldCreateWritingSession, truncateActivityText } from '@/lib/activity/events'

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
    create index if not exists idx_activity_events_created_source
    on activity_events(createdAt desc, source)
  `)

  await db.execute(`
    create index if not exists idx_activity_events_source_path_created_at
    on activity_events(source, path, createdAt desc)
  `)
}

export async function initActivityDb() {
  await getActivityDb()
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

// The first paint only needs the event log. Other databases and workspace
// access are dependencies of historical reconciliation, not calendar reads.
export async function getActivityDayCounts() {
  const db = await getActivityDb()
  return db.select<({ day: string } & Record<ActivityEventSource, number>)[]>(`
    select date(createdAt / 1000.0, 'unixepoch', 'localtime') as day,
      sum(source = 'record') as record, sum(source = 'chat') as chat,
      sum(source = 'writing') as writing, sum(source = 'canvas') as canvas
    from activity_events
    group by day having day is not null
    order by day desc
  `)
}

export async function getActivityEventsInRange(start: number, end: number) {
  const db = await getActivityDb()
  return db.select<ActivityEvent[]>(`
    select id, source, title, description, path, tagId, createdAt
    from activity_events
    where createdAt >= $1 and createdAt < $2
    order by createdAt desc, id desc
  `, [start, end])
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

// The native iterator excludes hidden entries. Keep paths relative so a
// custom workspace does not require a separate native path join per file.
async function* markdownBatches(
  workspace: Awaited<ReturnType<typeof getWorkspacePath>>,
  onReadError: () => void,
) {
  const directories = ['']
  let paths: string[] = []
  while (directories.length) {
    const directory = directories.pop()!
    try {
      for await (const { entries } of directoryPages(workspace, directory)) {
        for (const entry of entries) {
          if (entry.isSymlink) continue
          const path = directory ? `${directory}/${entry.name}` : entry.name
          if (entry.isDirectory) {
            directories.push(path)
          } else if (entry.isFile && entry.name.endsWith('.md')) {
            paths.push(path)
            if (paths.length === MOBILE_DIRECTORY_BATCH) {
              yield paths
              paths = []
            }
          }
        }
      }
    } catch (error) {
      onReadError()
      console.warn('Failed to read activity directory:', directory, error)
    }
  }
  if (paths.length) yield paths
}

export async function backfillActivityEvents(onChanged: () => void, force = false) {
  await initAllDatabases()
  const db = await getActivityDb()
  let changed = false
  let firstBatch = true
  const rows: ReturnType<typeof activityValues>[] = []

  // Persist progress via dedupe keys, since imports can have older IDs.
  // File mtimes can differ slightly from the editor's save timestamp. A
  // refresh should not count a live writing session a second time.
  async function flush() {
    if (!rows.length) return
    const values = rows.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')
    const result = await db.execute(`
      with incoming(source, title, description, path, tagId, dedupeKey, createdAt) as (values ${values})
      insert or ignore into activity_events (source, title, description, path, tagId, dedupeKey, createdAt)
      select * from incoming
      where not exists (select 1 from activity_events e where e.dedupeKey = incoming.dedupeKey)
        and (incoming.source != 'writing' or not exists (
          select 1 from activity_events e
          where e.source = 'writing' and e.path = incoming.path
            and e.createdAt between incoming.createdAt - ${DEFAULT_WRITING_SESSION_WINDOW_MS}
                                and incoming.createdAt + ${DEFAULT_WRITING_SESSION_WINDOW_MS}
        ))
    `, rows.flat())
    rows.length = 0
    if (!result.rowsAffected) return
    if (firstBatch) {
      firstBatch = false
      onChanged()
    } else {
      changed = true
    }
  }

  async function publish() {
    await flush()
    if (changed) onChanged()
    changed = false
  }

  try {
    let markId = 0
    while (true) {
      const marks = await db.select<Pick<Mark, 'id' | 'tagId' | 'createdAt' | 'desc' | 'content' | 'url' | 'type'>[]>(`
        select id, tagId, createdAt, desc, content, url, type from marks m
        where id > $1 and deleted is not 1 and not exists (
          select 1 from activity_events e where e.dedupeKey = 'record:' || m.id
        ) order by id limit 128
      `, [markId])
      for (const mark of marks) {
        markId = mark.id
        const preview = truncateActivityText(mark.desc || mark.content || mark.url || '', 140)
        rows.push(activityValues({
          source: 'record',
          title: preview || mark.type,
          description: preview || mark.type,
          tagId: mark.tagId,
          dedupeKey: `record:${mark.id}`,
          createdAt: mark.createdAt,
        }))
      }
      await flush()
      if (marks.length < 128) break
    }

    let chatId = 0
    while (true) {
      const chats = await db.select<Pick<Chat, 'id' | 'tagId' | 'createdAt' | 'content'>[]>(`
        select id, tagId, createdAt, content from chats c
        where id > $1 and role = 'user' and content is not null and not exists (
          select 1 from activity_events e where e.dedupeKey = 'chat:' || c.id
        ) order by id limit 128
      `, [chatId])
      for (const chat of chats) {
        chatId = chat.id
        if (!chat.content?.trim()) continue
        rows.push(activityValues({
          source: 'chat',
          title: truncateActivityText(chat.content, 64),
          description: truncateActivityText(chat.content, 140),
          tagId: chat.tagId,
          dedupeKey: `chat:${chat.id}`,
          createdAt: chat.createdAt,
        }))
      }
      await flush()
      if (chats.length < 128) break
    }

    const canvases = await db.select<{ id: string; title: string; updatedAt: number }[]>(`
      select id, title, updatedAt from canvases c
      where deletedAt is null and not exists (
        select 1 from activity_events e where e.dedupeKey = 'canvas:' || c.id || ':' || c.updatedAt
      )
    `)
    for (const canvas of canvases) {
      rows.push(activityValues({
        source: 'canvas',
        title: truncateActivityText(canvas.title, 64),
        description: truncateActivityText(canvas.title, 140),
        path: canvas.id,
        dedupeKey: `canvas:${canvas.id}:${canvas.updatedAt}`,
        createdAt: canvas.updatedAt,
      }))
      if (rows.length === 128) await flush()
    }
    await publish()

    // Editor saves already append events. Reconcile external changes at most
    // once per local day per workspace, or when the user requests a refresh.
    const workspace = await getWorkspacePath()
    const today = format(new Date(), 'yyyy-MM-dd')
    await db.execute(`
      create table if not exists activity_file_scans (
        workspace text primary key, completedDay text not null
      )
    `)
    if (!force) {
      const completed = await db.select<{ completedDay: string }[]>(
        'select completedDay from activity_file_scans where workspace = $1', [workspace.path]
      )
      if (completed[0]?.completedDay === today) return true
    }

    let incomplete = false
    const batches = markdownBatches(workspace, () => { incomplete = true })
    for await (const paths of batches) {
      const metadata = await readWorkspaceMetadata(workspace, paths)
      for (const [index, path] of paths.entries()) {
        const modifiedAt = metadata[index]?.modifiedAt
        if (modifiedAt == null) {
          incomplete = true
          continue
        }
        rows.push(activityValues({
          source: 'writing',
          title: truncateActivityText(path.slice(path.lastIndexOf('/') + 1), 64),
          description: truncateActivityText(path, 140),
          path,
          dedupeKey: `writing-backfill:${path}:${modifiedAt}`,
          createdAt: modifiedAt,
        }))
      }
      await flush()
    }
    await publish()
    if (incomplete) return false
    await db.execute(
      'insert or replace into activity_file_scans (workspace, completedDay) values ($1, $2)',
      [workspace.path, today]
    )
    return true
  } finally {
    // A later failure must not hide batches already committed.
    if (changed) onChanged()
  }
}
