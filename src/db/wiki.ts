import { db, executeRecordTransaction, type RecordStatement } from './index'
import { wikiJobNeedsBackup, WIKI_MANUAL_RECOVERY_ERRORS, WIKI_ROOT_FOLDER } from '@/types/wiki'
import type {
  WikiJob, WikiPage, WikiSegmentCache, WikiSourceReference, WikiSourceRevision,
  WikiSourceState, WikiUsage,
} from '@/types/wiki'

let initialization: Promise<void> | null = null

export function emitWikiUpdated() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('wiki-updated'))
}

export function initWikiDb(): Promise<void> {
  if (!initialization) initialization = (async () => {
    for (const sql of [
      `create table if not exists wiki_sources (context_id text not null, stable_id text not null,
        source_key text not null, content_hash text not null, status text not null, revision_id text,
        version integer not null, payload text not null, primary key(context_id, stable_id))`,
      `create table if not exists wiki_revisions (context_id text not null, id text not null,
        source_id text not null, input_hash text not null, output_hash text not null,
        payload text not null, primary key(context_id, id))`,
      `create index if not exists wiki_revisions_input on wiki_revisions(context_id, input_hash, output_hash)`,
      `create table if not exists wiki_pages (context_id text not null, id text not null,
        kind text not null, status text not null, payload text not null, primary key(context_id, id))`,
      `create index if not exists wiki_pages_file_path on wiki_pages(context_id,json_extract(payload,'$.filePath'))
        where json_valid(payload)`,
      `create table if not exists wiki_jobs (context_id text not null, id text not null,
        status text not null, ready_at integer not null, payload text not null, primary key(context_id, id))`,
      `create table if not exists wiki_segments (context_id text not null, cache_key text not null,
        payload text not null, primary key(context_id, cache_key))`,
      `create table if not exists wiki_meta (context_id text not null, key text not null,
        value text not null, primary key(context_id, key))`,
    ]) await db.execute(sql)
    await requeueLegacyEmptyWikiSources()
  })().catch(error => { initialization = null; throw error })
  return initialization
}

/** Let the normal worker re-read notes that older versions treated as failures. */
async function requeueLegacyEmptyWikiSources() {
  const emptyFailure = `status='failed' and json_valid(payload) and json_extract(payload,'$.error')='WIKI_EMPTY_SOURCE'`
  const otherFailure = `status='failed' and
    (case when json_valid(payload) then json_extract(payload,'$.error') end) is not 'WIKI_EMPTY_SOURCE'`
  // Older workers can have written just the job or just the source. A different
  // failure on the other row, particularly a Markdown conflict, takes precedence.
  const sourceJobs = `select j.context_id, j.id from wiki_jobs j
    where ${emptyFailure} and j.id glob 'source:article:*' and json_extract(j.payload,'$.kind')='source'
      and json_extract(j.payload,'$.sourceKey') glob 'article:*'
      and not exists (select 1 from wiki_sources where context_id=j.context_id
        and stable_id=substr(j.id,8) and ${otherFailure})`
  const sources = `select s.context_id, s.stable_id from wiki_sources s
    where ${emptyFailure} and s.stable_id glob 'article:*' and s.source_key glob 'article:*'
      and json_extract(s.payload,'$.sourceType')='article'
      and not exists (select 1 from wiki_jobs where context_id=s.context_id
        and id='source:' || s.stable_id and ${otherFailure})`
  const pendingJob = `status='pending', ready_at=$1,
    payload=json_set(json_remove(payload,'$.waitingSourceId'),'$.status','pending','$.stage',json_extract(payload,'$.kind'),
      '$.attempts',0,'$.error',null,'$.readyAt',$1,'$.updatedAt',$1)`
  const values = [Date.now()]
  await executeRecordTransaction([
    // Collect dependents while their source's original error is still available.
    { sql: `update wiki_jobs set ${pendingJob}
        where status='paused' and json_valid(payload) and json_extract(payload,'$.kind')='topic'
          and json_extract(payload,'$.stage')='waiting-source'
          and (context_id,json_extract(payload,'$.waitingSourceId')) in (
            select context_id,substr(id,8) from (${sourceJobs}) union ${sources})`, values },
    { sql: `update wiki_jobs set ${pendingJob} where (context_id,id) in (${sourceJobs})`, values },
    { sql: `update wiki_sources set status='pending',version=version+1,
        payload=json_set(payload,'$.status','pending','$.version',version+1,'$.error',null,'$.updatedAt',$1)
      where (context_id,stable_id) in (${sources})`, values },
  ])
}

async function readPayloads<T>(sql: string, values: string[]): Promise<T[]> {
  await initWikiDb()
  const rows = await db.select<Array<{ payload: string }>>(sql, values)
  return rows.flatMap(row => {
    try { return [JSON.parse(row.payload) as T] } catch { return [] }
  })
}

export async function getWikiMeta<T>(contextId: string, key: string): Promise<T | null> {
  await initWikiDb()
  const rows = await db.select<Array<{ value: string }>>(
    'select value from wiki_meta where context_id = $1 and key = $2', [contextId, key])
  try { return rows[0] ? JSON.parse(rows[0].value) as T : null } catch { return null }
}

export async function isWikiPageDeletionCurrent(contextId: string, pageId: string, inputHash: string, source?: WikiSourceReference) {
  const [deletedPages, deletedSourceHash] = await Promise.all([
    getWikiMeta<Record<string, string>>(contextId, 'markdown-deleted'),
    source ? getWikiMeta<string>(contextId, `markdown-deleted-source:${source.stableId}`) : null,
  ])
  return deletedPages?.[pageId] === inputHash || (source !== undefined && deletedSourceHash === source.contentHash)
}

export async function setWikiMeta<T>(contextId: string, key: string, value: T) {
  await initWikiDb()
  if (key === 'dirty' && value === true) {
    const statement = dirtyStatement(contextId)
    await db.execute(statement.sql, statement.values)
    return
  }
  await db.execute(`insert into wiki_meta(context_id,key,value) values($1,$2,$3)
    on conflict(context_id,key) do update set value=excluded.value`, [contextId, key, JSON.stringify(value)])
}

function dirtyStatement(contextId: string): RecordStatement {
  return { sql: `insert into wiki_meta(context_id,key,value)
    values($1,'dirty','true'),($1,'dirty-version','1')
    on conflict(context_id,key) do update set value=case
      when excluded.key='dirty-version' then cast(cast(wiki_meta.value as integer)+1 as text)
      else excluded.value end`, values: [contextId] }
}

function sourceStatement(state: WikiSourceState): RecordStatement {
  return {
    sql: `insert into wiki_sources(context_id,stable_id,source_key,content_hash,status,revision_id,version,payload)
      values($1,$2,$3,$4,$5,$6,$7,$8) on conflict(context_id,stable_id) do update set
      source_key=excluded.source_key,content_hash=excluded.content_hash,status=excluded.status,
      revision_id=excluded.revision_id,version=excluded.version,payload=excluded.payload`,
    values: [state.contextId, state.stableId, state.sourceKey, state.contentHash, state.status,
      state.revisionId, state.version, JSON.stringify(state)],
  }
}

function revisionStatement(revision: WikiSourceRevision): RecordStatement {
  return { sql: `insert into wiki_revisions(context_id,id,source_id,input_hash,output_hash,payload)
    values($1,$2,$3,$4,$5,$6) on conflict(context_id,id) do nothing`,
  values: [revision.contextId, revision.id, revision.source.stableId, revision.inputHash,
    revision.outputHash, JSON.stringify(revision)] }
}

function pageStatement(page: WikiPage): RecordStatement {
  return { sql: `insert into wiki_pages(context_id,id,kind,status,payload) values($1,$2,$3,$4,$5)
    on conflict(context_id,id) do update set kind=excluded.kind,status=excluded.status,payload=excluded.payload`,
  values: [page.contextId, page.id, page.kind, page.status, JSON.stringify(page)] }
}

export async function getWikiSourceState(contextId: string, stableId: string) {
  return (await readPayloads<WikiSourceState>(
    'select payload from wiki_sources where context_id=$1 and stable_id=$2', [contextId, stableId]))[0] ?? null
}

export function listWikiSourceStates(contextId: string) {
  return readPayloads<WikiSourceState>('select payload from wiki_sources where context_id=$1', [contextId])
}

export type WikiTreeProgressStatus = 'ready' | 'stale' | 'pending' | 'failed' | 'updateFailed' | 'unavailable' | 'archived'

/** File-tree details use persisted statuses without transferring page bodies or source revisions. */
export async function getWikiFileTreeProgress(contextId: string, path: string, kind: 'file' | 'folder') {
  const relative = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
  if (relative.startsWith('/')) return []
  const normalized = relative.replace(/\/+$/, '')
  if (!normalized && kind === 'file') return []
  const file = kind === 'file'
  // With binary collation, [folder/, folder0) is precisely the descendants
  // of folder. Names containing %, _ or brackets stay literal and case-sensitive.
  const lower = !file && normalized ? normalized + '/' : normalized
  const upper = normalized + '0'
  const pagePath = "json_extract(payload,'$.filePath')"
  const pageMatch = file ? `${pagePath}=$2` : normalized ? `${pagePath}>=$2 and ${pagePath}<$3` : `${pagePath}>''`
  const sourceMatch = file ? "s.stable_id='article:' || $2"
    : normalized ? "s.stable_id>=('article:' || $2) and s.stable_id<('article:' || $3)"
      : "s.stable_id>='article:' and s.stable_id<'article;'"
  const bounds = file ? [contextId, lower] : normalized ? [contextId, lower, upper] : [contextId]
  await initWikiDb()
  return db.select<Array<{ status: WikiTreeProgressStatus; count: number }>>(`
    with pages as (
      select ${pagePath} as path, status from wiki_pages
      where context_id=$1 and json_valid(payload) and ${pageMatch}
    ), progress as (
      select status from pages ${file ? '' : "where status<>'archived'"}
      union all
      select case
        when s.status='failed' then case when r.id is null then 'failed' else 'updateFailed' end
        when s.status='unavailable' then 'unavailable'
        when s.status in ('pending','processing') then case when r.id is null then 'pending' else 'stale' end
        when r.id is null then 'unavailable'
        when json_valid(r.payload) and json_extract(r.payload,'$.source.contentHash')=s.content_hash then 'ready'
        else 'stale'
      end
      from wiki_sources s left join wiki_revisions r
        on r.context_id=s.context_id and r.id=s.revision_id and r.source_id=s.stable_id
      where s.context_id=$1 and ${sourceMatch}
        and s.status in ('ready','pending','processing','failed','unavailable')
        and instr(s.stable_id,'article:${WIKI_ROOT_FOLDER}/')<>1
        and substr(s.stable_id,9) not in (select path from pages)
    )
    select status, count(*) as count from progress group by status`, bounds)
}

/** Resolve selected records against this device without loading their text or attachments. */
export async function listWikiOriginalSearchSources(contextId: string) {
  const states = await listWikiSourceStates(contextId)
  const localRecords = new Map<string, { sourceKey: string; tagKeys: string[] }>()
  if (states.some(state => state.sourceType === 'record')) {
    const rows = await db.select<Array<{ stableId: string; markId: number; tag: string | null }>>(`
      select s.stable_id as stableId, m.id as markId, t.name as tag
      from wiki_sources s join marks m on m.sourceId = substr(s.stable_id, 8) and m.deleted = 0
      left join record_tag_metadata meta on meta.markId = m.id
      left join tags t on t.id = m.tagId or t.id in (
        select value from json_each(case when json_valid(meta.tagIds) then meta.tagIds else '[]' end))
      where s.context_id = $1 and s.stable_id like 'record:%'`, [contextId])
    for (const row of rows) {
      const local = localRecords.get(row.stableId) ?? { sourceKey: `record:${row.markId}`, tagKeys: [] }
      if (row.tag) local.tagKeys.push(row.tag.normalize('NFKC'))
      localRecords.set(row.stableId, local)
    }
  }
  const sources = new Map<string, WikiSourceState['source']>()
  for (const state of states) {
    if (['deleted', 'excluded', 'unavailable'].includes(state.status)) continue
    if (state.sourceType !== 'record') sources.set(state.sourceKey, state.source)
    else {
      const local = localRecords.get(state.stableId)
      if (local) sources.set(local.sourceKey, { ...state.source, ...local })
    }
  }
  return sources
}

export async function upsertWikiSourceState(state: WikiSourceState, revision?: WikiSourceRevision) {
  await initWikiDb()
  const statements = [sourceStatement(state), dirtyStatement(state.contextId)]
  if (revision) statements.push(revisionStatement(revision))
  await executeRecordTransaction(statements)
  emitWikiUpdated()
}

export async function getWikiRevision(contextId: string, id: string) {
  return (await readPayloads<WikiSourceRevision>(
    'select payload from wiki_revisions where context_id=$1 and id=$2', [contextId, id]))[0] ?? null
}

export async function getWikiRevisionInput(contextId: string, revisionId: string | null | undefined) {
  if (!revisionId) return null
  await initWikiDb()
  const rows = await db.select<Array<{ generation: number | null; inputHash: string | null }>>(
    `select json_extract(payload,'$.generation') as generation, json_extract(payload,'$.inputHash') as inputHash
     from wiki_revisions where context_id=$1 and id=$2 and json_valid(payload)`, [contextId, revisionId])
  return rows[0] ?? null
}

export async function hasReadyWikiSourcePage(contextId: string, pageId: string, stableId: string, inputHash: string) {
  await initWikiDb()
  const rows = await db.select<Array<{ ready: number }>>(`select 1 as ready from wiki_pages
    where context_id=$1 and id=$2 and json_valid(payload)
      and json_extract(payload,'$.kind')='source' and json_extract(payload,'$.status')='ready'
      and json_extract(payload,'$.inputHash')=$3 and json_array_length(payload,'$.sourceRefs')=1
      and json_extract(payload,'$.sourceRefs[0].stableId')=$4`, [contextId, pageId, inputHash, stableId])
  return rows.length > 0
}

export async function findWikiRevision(contextId: string, inputHash: string) {
  return (await readPayloads<WikiSourceRevision>(`select payload from wiki_revisions
    where context_id=$1 and input_hash=$2 order by output_hash asc limit 1`, [contextId, inputHash]))[0] ?? null
}

export async function getActiveWikiRevisions(contextId: string) {
  const revisions = await readPayloads<WikiSourceRevision>(`select r.payload from wiki_revisions r join wiki_sources s
    on r.context_id=s.context_id and r.id=s.revision_id
    where s.context_id=$1 and s.status='ready'`, [contextId])
  const sources = new Map((await listWikiSourceStates(contextId)).map(source => [source.stableId, source]))
  return revisions.flatMap(revision => {
    const state = sources.get(revision.source.stableId)
    return state?.status === 'ready' && state.revisionId === revision.id && state.contentHash === revision.source.contentHash
      ? [{ ...revision, source: state.source }] : []
  })
}

/** Persist Markdown first; SQLite stores the disposable projection and job guard. */
export async function commitWikiSourceRevision(
  revision: WikiSourceRevision, pages: WikiPage[], expectedVersion?: number, isCurrent?: () => boolean,
): Promise<boolean> {
  await initWikiDb()
  const current = await getWikiSourceState(revision.contextId, revision.source.stableId)
  if (!current || current.contentHash !== revision.source.contentHash
    || ['deleted', 'excluded', 'unavailable'].includes(current.status)
    || (expectedVersion !== undefined && current.version !== expectedVersion)) return false
  const { writeWikiPageFile } = await import('@/lib/wiki/files')
  const persistedPages: WikiPage[] = []
  for (const page of pages) persistedPages.push(await writeWikiPageFile(page, revision, isCurrent))
  const next: WikiSourceState = { ...current, source: revision.source, status: 'ready',
    revisionId: revision.id, version: current.version + 1, updatedAt: Date.now(), error: null }
  try {
    await executeRecordTransaction([
      { sql: `update wiki_sources set revision_id=$1,status='ready',version=$2,payload=$3
          where context_id=$4 and stable_id=$5 and version=$6 and content_hash=$7`,
        values: [revision.id, next.version, JSON.stringify(next), revision.contextId,
          revision.source.stableId, current.version, revision.source.contentHash], expectedRows: 1 },
      revisionStatement(revision), ...persistedPages.map(pageStatement), dirtyStatement(revision.contextId),
    ])
    emitWikiUpdated()
    return true
  } catch (error) {
    // The existing native transaction command reports optimistic conflicts with this legacy text.
    if (error instanceof Error ? /changed|expected.*rows/i.test(error.message) : /changed|expected.*rows/i.test(String(error))) return false
    throw error
  }
}

export async function getWikiPage(contextId: string, id: string) {
  return (await readPayloads<WikiPage>('select payload from wiki_pages where context_id=$1 and id=$2', [contextId, id]))[0] ?? null
}

export function listWikiPages(contextId: string) {
  return readPayloads<WikiPage>('select payload from wiki_pages where context_id=$1', [contextId])
}

export type WikiPageListEntry = Pick<WikiPage, 'id' | 'kind' | 'title' | 'filePath' | 'status' | 'updatedAt' | 'outputHash' | 'sourceRefs'>

/** Lists and progress controls have no use for the generated Markdown body. */
const pageListQuery = `select json_remove(payload,'$.body','$.aliases','$.relatedPageIds','$.inputHash') as payload
  from wiki_pages where context_id=$1 and json_valid(payload)`

export function listWikiPageEntries(contextId: string) {
  return readPayloads<WikiPageListEntry>(pageListQuery, [contextId])
}

type WikiFilePageEntry = Pick<WikiPage, 'id' | 'kind' | 'title' | 'filePath' | 'status' | 'sourceRefs' | 'inputHash' | 'outputHash'> & { hasBody: boolean }

export function listWikiFilePageEntries(contextId: string) {
  return readPayloads<WikiFilePageEntry>(`select json_set(
    json_remove(payload,'$.body','$.aliases','$.relatedPageIds','$.contextId','$.updatedAt','$.topicKey','$.generation'),
    '$.hasBody',json(case when json_extract(payload,'$.body')<>'' then 'true' else 'false' end)) as payload
    from wiki_pages where context_id=$1 and json_valid(payload)`, [contextId])
}

export async function upsertWikiPage(page: WikiPage, isCurrent?: () => boolean) {
  await initWikiDb()
  const { writeWikiPageFile } = await import('@/lib/wiki/files')
  page = await writeWikiPageFile(page, undefined, isCurrent)
  await executeRecordTransaction([pageStatement(page), dirtyStatement(page.contextId)])
  emitWikiUpdated()
}

export function listWikiJobs(contextId: string) {
  return readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 order by ready_at', [contextId])
}

export async function getWikiJob(contextId: string, id: string) {
  return (await readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 and id=$2', [contextId, id]))[0] ?? null
}

// Match canRunWikiJob before paging the settings list or retrying failed jobs.
const visibleWikiJobsQuery = `select j.id, j.status, j.ready_at, json_extract(j.payload,'$.updatedAt') as updated_at,
      json_extract(j.payload,'$.kind') as kind, json_extract(j.payload,'$.error') as error
    from wiki_jobs j left join wiki_pages p on p.context_id=j.context_id and p.id=j.id and json_valid(p.payload)
    where j.context_id=$1 and json_valid(j.payload) and json_extract(j.payload,'$.id')=j.id and (
      case when json_extract(j.payload,'$.kind')='source'
        then substr(json_extract(j.payload,'$.sourceKey'),1,8)='article:'
        when json_extract(j.payload,'$.kind') is not 'topic' then 0
        when p.id is null then 1
        when p.kind='source' then json_extract(p.payload,'$.sourceRefs[0].sourceType')='article'
        else json_array_length(p.payload,'$.sourceRefs')=0 or exists (
          select 1 from json_each(p.payload,'$.sourceRefs') ref
          where case when ref.type='object' then json_extract(ref.value,'$.sourceType') end='article')
      end)`

const retryableWikiFailure = `status='failed' and coalesce(error,'') not in (select value from json_each($2))`

export async function getWikiSettingsProgress(contextId: string, failureLimit: number) {
  await initWikiDb()
  const rows = await db.select<Array<{ payload: string; groupSize: number; retryableFailedCount: number }>>(`with
    visible as (${visibleWikiJobsQuery}), ranked as (
    select id, status, count(*) over (partition by status='failed') as groupSize,
      sum(case when ${retryableWikiFailure} then 1 else 0 end) over (partition by status='failed') as retryableFailedCount,
      row_number() over (partition by status='failed' order by
        case status when 'running' then 0 when 'pending' then 1 when 'paused' then 2 else 3 end,
        updated_at desc, ready_at, id) as position
    from visible
  )
  select j.payload, ranked.groupSize, ranked.retryableFailedCount from ranked join wiki_jobs j on j.context_id=$1 and j.id=ranked.id
  where position <= case when ranked.status='failed' then $3 else 10 end
  order by ranked.position`, [contextId, JSON.stringify(WIKI_MANUAL_RECOVERY_ERRORS), failureLimit])
  const jobs: WikiJob[] = []
  let failedCount = 0
  let retryableFailedCount = 0
  const sourceIds = new Set<string>()
  const topicIds: string[] = []
  const conflictedSources: string[] = []
  for (const row of rows) {
    const job: WikiJob = JSON.parse(row.payload)
    jobs.push(job)
    if (job.status === 'failed') {
      failedCount = row.groupSize
      retryableFailedCount = row.retryableFailedCount
    }
    if (job.waitingSourceId) sourceIds.add(job.waitingSourceId)
    if (job.kind === 'topic') topicIds.push(job.id)
    else {
      const sourceId = job.id.slice('source:'.length)
      sourceIds.add(sourceId)
      if (wikiJobNeedsBackup(job)) conflictedSources.push(sourceId)
    }
  }
  const [sources, pages] = await Promise.all([
    sourceIds.size ? readPayloads<WikiSourceState>(`select payload from wiki_sources where context_id=$1
      and stable_id in (select value from json_each($2))`, [contextId, JSON.stringify([...sourceIds])]) : [],
    topicIds.length || conflictedSources.length ? readPayloads<WikiPageListEntry>(`${pageListQuery} and id in (
      select value from json_each($2)
      union all
      select p.id from wiki_pages p where json_array_length($3)>0 and p.context_id=$1 and p.kind='source'
        and json_valid(p.payload) and exists (select 1 from json_each(p.payload,'$.sourceRefs') ref
          where case when ref.type='object' then json_extract(ref.value,'$.stableId') end
            in (select value from json_each($3))))`,
    [contextId, JSON.stringify(topicIds), JSON.stringify(conflictedSources)]) : [],
  ])
  return { jobs, failedCount, retryableFailedCount, sources, pages }
}

export async function requeueFailedWikiJobs(contextId: string, jobId?: string): Promise<boolean> {
  await initWikiDb()
  const retryableJobs = `with visible as (${visibleWikiJobsQuery}), retryable as (
    select id, kind from visible where ${retryableWikiFailure} and ($3 is null or id=$3)
  )`
  const selection = [contextId, JSON.stringify(WIKI_MANUAL_RECOVERY_ERRORS), jobId ?? null]
  const matches = await db.select<Array<{ id: string }>>(`${retryableJobs} select id from retryable limit 1`, selection)
  if (!matches.length) return false

  const values = [...selection, Date.now()]
  await executeRecordTransaction([
    { sql: `${retryableJobs} update wiki_sources set status='pending', version=version+1,
        payload=json_set(payload,'$.status','pending','$.version',version+1,'$.error',null,'$.updatedAt',$4)
      where context_id=$1 and status='failed' and json_valid(payload)
        and stable_id in (select substr(id,8) from retryable where kind='source')`, values },
    { sql: `${retryableJobs} update wiki_jobs set status='pending', ready_at=$4,
        payload=json_set(json_remove(payload,'$.waitingSourceId'),'$.status','pending','$.stage',json_extract(payload,'$.kind'),
          '$.attempts',0,'$.error',null,'$.readyAt',$4,'$.updatedAt',$4)
      where context_id=$1 and status='failed' and id in (select id from retryable)`, values },
  ])
  emitWikiUpdated()
  return true
}

function updateWikiJobStatement(job: WikiJob, previous: WikiJob): RecordStatement {
  return { sql: 'update wiki_jobs set status=$3,ready_at=$4,payload=$5 where context_id=$1 and id=$2 and payload=$6',
    values: [job.contextId, job.id, job.status, job.readyAt, JSON.stringify(job), JSON.stringify(previous)] }
}

export async function failWikiJob(claimed: WikiJob, message: string, source?: WikiSourceState): Promise<boolean> {
  const now = Date.now()
  const failedJob: WikiJob = { ...claimed, status: 'failed', attempts: claimed.attempts + 1, updatedAt: now, error: message }
  if (!source) return upsertWikiJob(failedJob, claimed)
  await initWikiDb()
  const failedSource: WikiSourceState = { ...source, status: 'failed', version: source.version + 1, updatedAt: now, error: message }
  try {
    await executeRecordTransaction([
      { ...updateWikiJobStatement(failedJob, claimed), expectedRows: 1 },
      { sql: `update wiki_sources set status='failed',version=$3,payload=$4
          where context_id=$1 and stable_id=$2 and payload=$5 and status not in ('deleted','excluded','unavailable')`,
        values: [claimed.contextId, claimed.id.slice('source:'.length), failedSource.version, JSON.stringify(failedSource),
          JSON.stringify(source)], expectedRows: 1 },
      dirtyStatement(claimed.contextId),
    ])
  } catch (error) {
    if (!String(error).includes('Record tags changed.')) throw error
    // A newer source is authoritative. If the worker still owns the job, record its failure alone.
    return upsertWikiJob(failedJob, claimed)
  }
  emitWikiUpdated()
  return true
}

export async function upsertWikiJob(job: WikiJob, previous?: WikiJob): Promise<boolean> {
  await initWikiDb()
  const statement = previous ? updateWikiJobStatement(job, previous)
    : { sql: `insert into wiki_jobs(context_id,id,status,ready_at,payload) values($1,$2,$3,$4,$5)
      on conflict(context_id,id) do update set status=excluded.status,ready_at=excluded.ready_at,payload=excluded.payload`,
    values: [job.contextId, job.id, job.status, job.readyAt, JSON.stringify(job)] }
  const result = await db.execute(statement.sql, statement.values)
  if (!result.rowsAffected) return false
  emitWikiUpdated()
  return true
}

export async function removeWikiJob(contextId: string, id: string, expected?: string | WikiJob) {
  await initWikiDb()
  if (expected !== undefined) {
    const job = typeof expected === 'string' ? await getWikiJob(contextId, id) : expected
    if (!job || (typeof expected === 'string' && job.inputHash !== expected)) return
    await db.execute('delete from wiki_jobs where context_id=$1 and id=$2 and payload=$3', [contextId, id, JSON.stringify(job)])
  } else await db.execute('delete from wiki_jobs where context_id=$1 and id=$2', [contextId, id])
  emitWikiUpdated()
}

export async function getWikiSegmentCache(contextId: string, key: string) {
  return (await readPayloads<WikiSegmentCache>(
    'select payload from wiki_segments where context_id=$1 and cache_key=$2', [contextId, key]))[0] ?? null
}

export async function saveWikiSegmentCache(contextId: string, key: string, value: WikiSegmentCache) {
  await initWikiDb()
  await db.execute(`insert into wiki_segments(context_id,cache_key,payload) values($1,$2,$3)
    on conflict(context_id,cache_key) do update set payload=excluded.payload`, [contextId, key, JSON.stringify(value)])
}

let usageQueue: Promise<void> = Promise.resolve()
export function recordWikiUsage(contextId: string, usage: WikiUsage): Promise<void> {
  const update = async () => {
    const current = await getWikiUsage(contextId)
    const total = {
      inputTokens: current.inputTokens + usage.inputTokens,
      outputTokens: current.outputTokens + usage.outputTokens,
      estimated: current.estimated || usage.estimated,
    }
    await setWikiMeta(contextId, 'usage', total)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wiki-usage-updated', { detail: { contextId, usage: total } }))
    }
  }
  usageQueue = usageQueue.then(update, update)
  return usageQueue
}

export async function getWikiUsage(contextId: string): Promise<WikiUsage> {
  return await getWikiMeta<WikiUsage>(contextId, 'usage')
    ?? { inputTokens: 0, outputTokens: 0, estimated: false }
}

export async function getWikiSyncDirty(contextId: string) {
  return await getWikiMeta<boolean>(contextId, 'dirty') ?? false
}

export async function markWikiSynced(contextId: string, expectedVersion?: number) {
  const version = expectedVersion ?? await getWikiMeta<number>(contextId, 'dirty-version') ?? 0
  await db.execute(`update wiki_meta set value='false' where context_id=$1 and key='dirty'
    and coalesce((select cast(value as integer) from wiki_meta where context_id=$1 and key='dirty-version'),0)=$2`,
  [contextId, version])
}

/** Cache a parsed Markdown document. This must never write back to the file. */
export async function cacheWikiMarkdownDocument(
  page: WikiPage, revision?: WikiSourceRevision, originalAvailable = true,
) {
  await initWikiDb()
  const previous = await getWikiPage(page.contextId, page.id)
  const pageChanged = JSON.stringify(previous) !== JSON.stringify(page)
  const statements: RecordStatement[] = []
  let sourceState: WikiSourceState | null = null
  if (pageChanged) statements.push(pageStatement(page))
  if (revision) {
    if (!await getWikiRevision(page.contextId, revision.id)) statements.push(revisionStatement(revision))
    const current = await getWikiSourceState(page.contextId, revision.source.stableId)
    sourceState = current
    // A newer local source save takes precedence over an older synchronized Wiki.
    const hasNewerSource = current && current.contentHash !== revision.source.contentHash
      && ['pending', 'processing', 'failed'].includes(current.status)
    let localJob = current && ['pending', 'processing', 'failed'].includes(current.status)
      ? (await readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 and id=$2',
        [page.contextId, `source:${revision.source.stableId}`]))[0] : null
    // An older client may have queued this same original using device defaults
    // before the shared index (language and generation) arrived.
    if (localJob && localJob.status !== 'running' && localJob.inputHash !== revision.inputHash && current
      && !hasNewerSource && originalAvailable && page.status === 'ready'
      && !await getWikiMeta(page.contextId, `markdown-overwrite:${page.id}`)) {
      const { getWikiSettings } = await import('@/lib/wiki/settings')
      const { getWikiSourceGeneration, buildWikiSourceInputHash } = await import('@/lib/wiki/compiler')
      const settings = await getWikiSettings(page.contextId)
      const generation = await getWikiSourceGeneration(page.contextId, revision.source.stableId, settings, revision.generation)
      if (buildWikiSourceInputHash(revision, settings, generation) === revision.inputHash) {
        await removeWikiJob(page.contextId, localJob.id, localJob)
        localJob = await getWikiJob(page.contextId, localJob.id)
      }
    }
    const guarded = (current?.status === 'processing' && (!localJob || localJob.status === 'running')) || current?.status === 'deleted'
      || ((current?.status === 'pending' || current?.status === 'failed') && page.status !== 'ready')
      || (localJob && localJob.inputHash !== revision.inputHash)
    if (!hasNewerSource && !guarded) {
      const next: WikiSourceState = {
        contextId: page.contextId, stableId: revision.source.stableId,
        sourceKey: revision.source.sourceKey, sourceType: revision.source.sourceType,
        source: revision.source, contentHash: revision.source.contentHash,
        status: page.status === 'archived' ? 'excluded' : page.status === 'ready' && originalAvailable ? 'ready' : 'unavailable',
        revisionId: revision.id, version: current?.version ?? 0,
        updatedAt: page.updatedAt, error: null,
      }
      const changed = !current || JSON.stringify({ ...current, version: 0 }) !== JSON.stringify({ ...next, version: 0 })
      if (changed) {
        const statement = sourceStatement({ ...next, version: (current?.version ?? 0) + 1 })
        // Cache parsing runs beside the source queue. Never overwrite a source
        // that became pending/processing while the Markdown was being read.
        statement.sql += ' where wiki_sources.version=$9'
        statement.values.push(current?.version ?? -1)
        statements.push(statement)
      }
    }
  }
  if (statements.length) await executeRecordTransaction(statements)
  if (revision) sourceState = await getWikiSourceState(page.contextId, revision.source.stableId)
  const completedJob = page.kind === 'topic' ? page.id
    : sourceState?.status === 'ready' && sourceState.revisionId === revision?.id ? `source:${sourceState.stableId}` : null
  if (page.status === 'ready' && completedJob) {
    const job = await getWikiJob(page.contextId, completedJob)
    if (job && job.status !== 'running' && job.inputHash === page.inputHash && !await getWikiMeta(page.contextId, `markdown-overwrite:${page.id}`)) {
      await removeWikiJob(page.contextId, completedJob, job)
    }
  }
  if (pageChanged) emitWikiUpdated()
  return { sourceState, pageChanged }
}

export const WIKI_METADATA_CONFLICT = 'WIKI_INVALID_MARKDOWN_METADATA'

function markdownJobId(page: WikiPage) {
  if (page.kind === 'topic') return page.id
  const source = page.sourceRefs[0]
  return source ? `source:${source.stableId}` : null
}

/** Keep the verified locator for recovery while withdrawing unparseable prose and its revision from search. */
export async function cacheWikiMarkdownConflict(page: WikiPage, missingProjection = false) {
  const contextId = page.contextId
  const statements: RecordStatement[] = []
  if (missingProjection) {
    statements.push({ sql: 'insert or ignore into wiki_pages(context_id,id,kind,status,payload) values($1,$2,$3,$4,$5)',
      values: [contextId, page.id, page.kind, page.status, JSON.stringify(page)] })
  } else if (page.status !== 'archived' || page.body !== '') {
    const archived: WikiPage = { ...page, status: 'archived', body: '' }
    statements.push({ sql: 'update wiki_pages set status=$3,payload=$4 where context_id=$1 and id=$2 and payload=$5',
      values: [contextId, page.id, archived.status, JSON.stringify(archived), JSON.stringify(page)] })
  }
  const id = markdownJobId(page)
  const overwriteKey = `markdown-overwrite:${page.id}`
  const current = id ? (await readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 and id=$2', [contextId, id]))[0] : undefined
  const rebuilding = current && current.error !== WIKI_METADATA_CONFLICT && await getWikiMeta<boolean>(contextId, overwriteKey)
  if (id && !rebuilding) {
    const now = Date.now()
    const reference = page.kind === 'source' ? page.sourceRefs[0] : undefined
    const source = reference ? await getWikiSourceState(contextId, reference.stableId) : null
    if (current?.status !== 'failed' || current.error !== WIKI_METADATA_CONFLICT) {
      const job: WikiJob = { ...current, id, contextId, kind: page.kind,
        sourceKey: current?.sourceKey ?? source?.sourceKey ?? reference?.sourceKey ?? page.topicKey ?? id.slice('topic:'.length),
        inputHash: current?.inputHash ?? page.inputHash, status: 'failed', stage: page.kind, attempts: current?.attempts ?? 0,
        readyAt: current?.readyAt ?? now, updatedAt: now, error: WIKI_METADATA_CONFLICT }
      // A simultaneous explicit rebuild owns its pending/running task. A newer job must also survive this scan.
      statements.push({ sql: `insert into wiki_jobs(context_id,id,status,ready_at,payload)
        select $1,$2,'failed',$3,$4 where ($5 is null or not exists
          (select 1 from wiki_meta where context_id=$1 and key=$6 and value='true'))
        and ($5 is null or exists(select 1 from wiki_jobs where context_id=$1 and id=$2 and payload=$5))
        on conflict(context_id,id) do update set status='failed',ready_at=excluded.ready_at,payload=excluded.payload
        where wiki_jobs.payload=$5`,
      values: [contextId, id, job.readyAt, JSON.stringify(job), current ? JSON.stringify(current) : null, overwriteKey] })
    }
    if (reference && !source) {
      // Older imports may have a page and source reference without a local revision.
      const failed: WikiSourceState = { contextId, stableId: reference.stableId, sourceKey: reference.sourceKey,
        sourceType: reference.sourceType, source: reference, contentHash: reference.contentHash,
        status: 'failed', revisionId: null, version: 1, updatedAt: now, error: WIKI_METADATA_CONFLICT }
      statements.push({ sql: `insert into wiki_sources(context_id,stable_id,source_key,content_hash,status,revision_id,version,payload)
        select $1,$2,$3,$4,'failed',null,1,$5 where exists(select 1 from wiki_jobs where context_id=$1 and id=$6
          and status='failed' and json_extract(payload,'$.error')=$7) on conflict(context_id,stable_id) do nothing`,
      values: [contextId, failed.stableId, failed.sourceKey, failed.contentHash, JSON.stringify(failed), id, WIKI_METADATA_CONFLICT] })
    } else if (source && !['deleted', 'excluded', 'unavailable'].includes(source.status)
      && (source.status !== 'failed' || source.error !== WIKI_METADATA_CONFLICT)) {
      const failed: WikiSourceState = { ...source, status: 'failed', error: WIKI_METADATA_CONFLICT, updatedAt: now, version: source.version + 1 }
      statements.push({ sql: `update wiki_sources set status='failed',version=$3,payload=$4
        where context_id=$1 and stable_id=$2 and version=$5 and (status='ready' or not exists
          (select 1 from wiki_meta where context_id=$1 and key=$7 and value='true'))
        and exists(select 1 from wiki_jobs where context_id=$1 and id=$6 and status='failed'
          and json_extract(payload,'$.error')=$8)`,
      values: [contextId, source.stableId, failed.version, JSON.stringify(failed), source.version, id, overwriteKey, WIKI_METADATA_CONFLICT] })
    }
  }
  if (!statements.length) return false
  await executeRecordTransaction(statements)
  emitWikiUpdated()
  return true
}

/** A manual repair resolves the file conflict, but a newer source update still needs to run. */
export async function recoverWikiMarkdownJob(page: WikiPage, previousInputHash: string) {
  const id = markdownJobId(page)
  if (!id) return false
  const job = (await readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 and id=$2', [page.contextId, id]))[0]
  if (job?.status !== 'failed' || job.error !== WIKI_METADATA_CONFLICT) return false
  const reference = page.kind === 'source' ? page.sourceRefs[0] : undefined
  const state = reference && await getWikiSourceState(page.contextId, reference.stableId)
  const newerSource = state?.status === 'failed' && state.contentHash !== reference?.contentHash
  if (!newerSource && (job.inputHash === page.inputHash || job.inputHash === previousInputHash)) {
    await removeWikiJob(page.contextId, id, job)
  } else {
    await upsertWikiJob({ ...job, status: 'pending', error: null, readyAt: Date.now(), updatedAt: Date.now() }, job)
  }
  return true
}

/** Removing a Markdown document also removes its searchable cached body. */
export async function removeWikiMarkdownCache(contextId: string, pageId: string, expectedInputHash?: string) {
  const page = await getWikiPage(contextId, pageId)
  if (!page || (expectedInputHash !== undefined && page.inputHash !== expectedInputHash)) return
  const statements: RecordStatement[] = [{ sql: 'delete from wiki_pages where context_id=$1 and id=$2 and payload=$3',
    values: [contextId, pageId, JSON.stringify(page)] }]
  if (page.kind === 'source') for (const source of page.sourceRefs) {
    const state = await getWikiSourceState(contextId, source.stableId)
    const job = (await readPayloads<WikiJob>('select payload from wiki_jobs where context_id=$1 and id=$2',
      [contextId, `source:${source.stableId}`]))[0]
    const newerWork = state && ['pending', 'processing', 'failed'].includes(state.status)
      && (!job || job.inputHash !== page.inputHash)
    if (state && state.contentHash === source.contentHash && !newerWork) {
      const statement = sourceStatement({ ...state, status: 'unavailable', revisionId: null,
        version: state.version + 1, updatedAt: Date.now(), error: null })
      statement.sql += ' where wiki_sources.version=$9'
      statement.values.push(state.version)
      statements.push(statement)
    }
    // Keep a newer worker's revision (and any revision it still references).
    statements.push({ sql: `delete from wiki_revisions where context_id=$1 and source_id=$2 and input_hash=$3
      and not exists(select 1 from wiki_sources s where s.context_id=wiki_revisions.context_id
        and s.revision_id=wiki_revisions.id and s.status in ('ready','pending','processing','failed'))`,
    values: [contextId, source.stableId, page.inputHash] })
  }
  await executeRecordTransaction(statements)
  emitWikiUpdated()
}
