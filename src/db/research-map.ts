// 研究工作稿的五張表（ALMNC-96.2）、P07 的本機診斷表與 SQL。邏輯在 src/lib/research-map/repository.ts。
// 延遲初始化（同 ops.ts）：第一次用到才建表，不掛進 initializeAllDatabases；
// 全部是新表、create … if not exists，可重跑、不碰既有資料。
// 每張表的鍵都以 vault（ResearchScope.vaultIdentity）開頭：同 UUID 在不同筆記庫是不同列。
import { executeRecordTransaction, getDb, type RecordStatement } from './index'
import type { ResearchDbDeps, ResearchSqlDb } from '@/lib/research-map/repository'
import type { BudgetReservation, ResearchEvidence, ResearchPublication, ResearchRun, ResearchWorkspace } from '@/lib/research-map/types'

export const researchDbDeps: ResearchDbDeps = { getDb, executeRecordTransaction }

export const RESEARCH_SCHEMA_VERSION = 1

const SCHEMA = [
  `create table if not exists research_workspaces (
    vault text not null, id text not null, schema_version integer not null, revision integer not null,
    moc_id text not null, payload text not null, updated_at integer not null,
    primary key (vault, id)
  )`,
  // imported＝1 是匯入的歷史紀錄：只讀。
  `create table if not exists research_runs (
    vault text not null, id text not null, workspace_id text not null, imported integer not null default 0,
    schema_version integer not null, revision integer not null, status text not null, payload text not null,
    created_at integer not null, updated_at integer not null,
    primary key (vault, id),
    foreign key (vault, workspace_id) references research_workspaces (vault, id)
  )`,
  `create table if not exists research_evidence (
    vault text not null, id text not null, run_id text not null, schema_version integer not null, payload text not null,
    primary key (vault, id),
    foreign key (vault, run_id) references research_runs (vault, id)
  )`,
  `create table if not exists research_publications (
    vault text not null, id text not null, run_id text not null, schema_version integer not null,
    revision integer not null, payload text not null, created_at integer not null,
    primary key (vault, id),
    foreign key (vault, run_id) references research_runs (vault, id)
  )`,
  // 額度帳本獨立於 run：展開、指揮官、再討論沒有 run 也要計次，所以沒有任何外鍵。
  `create table if not exists research_budget (
    vault text not null, request_id text not null, day text not null,
    operation text not null check (operation in ('research', 'expand', 'propose', 'revise')),
    reserved_at integer not null, schema_version integer not null,
    primary key (vault, request_id)
  )`,
  // 不合格的模型回覆原文（P07）：只供本機診斷，匯出入完全不讀這張表。展開沒有 run，所以沒有外鍵。
  `create table if not exists research_diagnostics (
    vault text not null, id text not null, schema_version integer not null, payload text not null, created_at integer not null,
    primary key (vault, id)
  )`,
  'create index if not exists idx_research_runs_workspace on research_runs (vault, workspace_id, created_at)',
  'create index if not exists idx_research_runs_status on research_runs (vault, status)',
  'create index if not exists idx_research_evidence_run on research_evidence (vault, run_id)',
  'create index if not exists idx_research_publications_run on research_publications (vault, run_id)',
  'create index if not exists idx_research_budget_day on research_budget (vault, day)',
]

export async function createResearchTables(db: ResearchSqlDb): Promise<void> {
  for (const sql of SCHEMA) await db.execute(sql)
}

export interface PayloadRow { schemaVersion: number; payload: string }
const PAYLOAD = 'schema_version as schemaVersion, payload'

export const selectWorkspace = (db: ResearchSqlDb, vault: string, id: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_workspaces where vault = $1 and id = $2`, [vault, id])

export const selectWorkspaces = (db: ResearchSqlDb, vault: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_workspaces where vault = $1 order by updated_at desc, id`, [vault])

/** 已存在同鍵時 0 列（由 expectedRows 擋下整筆交易），絕不覆蓋。 */
export const insertWorkspaceStatement = (value: ResearchWorkspace): RecordStatement => ({
  sql: `insert into research_workspaces (vault, id, schema_version, revision, moc_id, payload, updated_at)
    values ($1, $2, $3, $4, $5, $6, $7) on conflict (vault, id) do nothing`,
  values: [value.scope.vaultIdentity, value.id, RESEARCH_SCHEMA_VERSION, value.revision, value.mocId, JSON.stringify(value), value.updatedAt],
  expectedRows: 1,
})

export const updateWorkspaceStatement = (value: ResearchWorkspace, expectedRevision: number): RecordStatement => ({
  // 一般儲存：凍結的不能改，也不能藉此加上凍結或改掉匯入資訊。
  // importOrigin.verifiedAt 由資料庫保管（markImportVerifiedStatement，不升版本）：手上的副本沒有它照常能存、
  // 存完沿用資料庫的值；想自己寫或改掉它的儲存改到 0 列。
  sql: `update research_workspaces set revision = $1,
      payload = case when json_extract(payload, '$.importOrigin.verifiedAt') is null then $2
        else json_set($2, '$.importOrigin.verifiedAt', json_extract(payload, '$.importOrigin.verifiedAt')) end,
      updated_at = $3
    where vault = $4 and id = $5 and revision = $6 and moc_id = $7 and schema_version = $8
      and json_extract(payload, '$.conflict') is null and json_extract($2, '$.conflict') is null
      and (json_extract($2, '$.importOrigin.verifiedAt') is null
        or json_extract($2, '$.importOrigin.verifiedAt') is json_extract(payload, '$.importOrigin.verifiedAt'))
      and json_remove(json_extract(payload, '$.importOrigin'), '$.verifiedAt')
        is json_remove(json_extract($2, '$.importOrigin'), '$.verifiedAt')`,
  values: [value.revision, JSON.stringify(value), value.updatedAt, value.scope.vaultIdentity, value.id, expectedRevision,
    value.mocId, RESEARCH_SCHEMA_VERSION],
  expectedRows: 1,
})

/**
 * 匯入稿的基準版本驗過了（P06）。直接改資料庫現有的 payload、不升版本：開著這份稿的畫面照常能存，
 * 同時發生的編輯也不會被蓋掉。只對匯入來、沒凍結、還沒驗過的稿生效。
 */
export const markImportVerifiedStatement = (vault: string, id: string, verifiedAt: number): RecordStatement => ({
  sql: `update research_workspaces set payload = json_set(payload, '$.importOrigin.verifiedAt', $1)
    where vault = $2 and id = $3 and schema_version = $4 and json_extract(payload, '$.importOrigin') is not null
      and json_extract(payload, '$.importOrigin.verifiedAt') is null and json_extract(payload, '$.conflict') is null`,
  values: [verifiedAt, vault, id, RESEARCH_SCHEMA_VERSION],
  expectedRows: 1,
})

export const freezeWorkspaceStatement = (value: ResearchWorkspace, expectedRevision: number): RecordStatement => ({
  sql: `update research_workspaces set revision = $1, payload = $2, updated_at = $3
    where vault = $4 and id = $5 and revision = $6 and schema_version = $7 and json_extract(payload, '$.conflict') is null`,
  values: [value.revision, JSON.stringify(value), value.updatedAt, value.scope.vaultIdentity, value.id, expectedRevision, RESEARCH_SCHEMA_VERSION],
  expectedRows: 1,
})

export const upsertDiagnostic = (db: ResearchSqlDb, vault: string, id: string, payload: string, createdAt: number) => db.execute(
  `insert or replace into research_diagnostics (vault, id, schema_version, payload, created_at) values ($1, $2, $3, $4, $5)`,
  [vault, id, RESEARCH_SCHEMA_VERSION, payload, createdAt])

export const selectDiagnostic = (db: ResearchSqlDb, vault: string, id: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_diagnostics where vault = $1 and id = $2`, [vault, id])

export const selectRun = (db: ResearchSqlDb, vault: string, id: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_runs where vault = $1 and id = $2`, [vault, id])

export const selectRuns = (db: ResearchSqlDb, vault: string, workspaceId?: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_runs where vault = $1${workspaceId === undefined ? '' : ' and workspace_id = $2'} order by created_at, id`,
  workspaceId === undefined ? [vault] : [vault, workspaceId])

export const insertRunStatement = (vault: string, run: ResearchRun, imported = false): RecordStatement => ({
  sql: `insert into research_runs (vault, id, workspace_id, imported, schema_version, revision, status, payload, created_at, updated_at)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (vault, id) do nothing`,
  values: [vault, run.id, run.input.workspaceId, imported ? 1 : 0, RESEARCH_SCHEMA_VERSION, run.revision, run.status, JSON.stringify(run),
    run.createdAt, run.updatedAt],
  expectedRows: 1,
})

/** 放在 insert 之後：所屬工作稿已凍結就整筆還原（工作稿不存在由外鍵擋下）。 */
export const assertRunWorkspaceOpenStatement = (vault: string, run: ResearchRun): RecordStatement => ({
  sql: `update research_runs set revision = revision where vault = $1 and id = $2 and not exists (
    select 1 from research_workspaces w where w.vault = $1 and w.id = $3 and json_extract(w.payload, '$.conflict') is not null)`,
  values: [vault, run.id, run.input.workspaceId],
  expectedRows: 1,
})

/**
 * 放在 insert 之後（P06）：工作稿還是呼叫端剛驗過內容的那一版（workspaceRevision）且沒凍結、
 * 這份工作稿沒有別的活躍 run、requestId 沒被任何 run 用過也沒扣過次數。任何一項不成立就整筆還原。
 * 額度帳本對同一個 requestId 重送會回原本的預留、看不出是重送，所以重放要在這裡擋。
 */
export const assertRunClaimableStatement = (vault: string, run: ResearchRun, workspaceRevision: number): RecordStatement => ({
  sql: `update research_runs set revision = revision where vault = $1 and id = $2
    and exists (select 1 from research_workspaces w where w.vault = $1 and w.id = $3 and w.revision = $4
      and json_extract(w.payload, '$.conflict') is null)
    and not exists (select 1 from research_runs o where o.vault = $1 and o.id <> $2 and o.workspace_id = $3
      and o.imported = 0 and o.status in ('queued', 'running'))
    and not exists (select 1 from research_runs o where o.vault = $1 and o.id <> $2 and json_extract(o.payload, '$.input.requestId') = $5)
    and not exists (select 1 from research_budget b where b.vault = $1 and b.request_id = $5)`,
  values: [vault, run.id, run.input.workspaceId, workspaceRevision, run.input.requestId],
  expectedRows: 1,
})

export const hasActiveRun = async (db: ResearchSqlDb, vault: string, workspaceId: string) => (await db.select<Array<{ id: string }>>(
  `select id from research_runs where vault = $1 and workspace_id = $2 and imported = 0 and status in ('queued', 'running') limit 1`,
  [vault, workspaceId])).length > 0

/**
 * 寫結果（P06）：CAS 之外，run 必須還在 running、凍結輸入沒被換掉、工作稿還是呼叫端剛驗過內容的那一版且沒凍結。
 * 檢查和寫入是同一句，取消或工作稿修改只要先落地，這句就改到 0 列（工作稿的修改由呼叫端重讀重驗）。
 */
export const commitRunStatement = (vault: string, run: ResearchRun, expectedRevision: number, workspaceRevision: number): RecordStatement => ({
  sql: `update research_runs set revision = $1, status = $2, payload = $3, updated_at = $4
    where vault = $5 and id = $6 and revision = $7 and workspace_id = $8 and schema_version = $9 and imported = 0
      and status = 'running' and json_extract(payload, '$.input.inputHash') = $10
      and exists (select 1 from research_workspaces w where w.vault = $5 and w.id = $8 and w.revision = $11
        and json_extract(w.payload, '$.conflict') is null)`,
  values: [run.revision, run.status, JSON.stringify(run), run.updatedAt, vault, run.id, expectedRevision, run.input.workspaceId,
    RESEARCH_SCHEMA_VERSION, run.input.inputHash, workspaceRevision],
  expectedRows: 1,
})

export const selectRunState = (db: ResearchSqlDb, vault: string, id: string) => db.select<Array<{ imported: number; workspaceId: string }>>(
  'select imported, workspace_id as workspaceId from research_runs where vault = $1 and id = $2', [vault, id])

export const updateRunStatement = (vault: string, run: ResearchRun, expectedRevision: number): RecordStatement => ({
  sql: `update research_runs set revision = $1, status = $2, payload = $3, updated_at = $4
    where vault = $5 and id = $6 and revision = $7 and workspace_id = $8 and schema_version = $9 and imported = 0`,
  values: [run.revision, run.status, JSON.stringify(run), run.updatedAt, vault, run.id, expectedRevision, run.input.workspaceId,
    RESEARCH_SCHEMA_VERSION],
  expectedRows: 1,
})

/** 單一陳述式：欄位與 payload 一起改，不會留下一半；版本加一，舊程序晚到的寫入會 STALE_REVISION。 */
export const interruptUnfinishedRuns = (db: ResearchSqlDb, vault: string, now: number) => db.select<Array<{ id: string }>>(
  `update research_runs set status = 'interrupted', revision = revision + 1, updated_at = $1,
      payload = json_set(payload, '$.status', 'interrupted', '$.revision', revision + 1, '$.updatedAt', $1)
    where vault = $2 and status in ('queued', 'running') and schema_version = $3 returning id`,
  [now, vault, RESEARCH_SCHEMA_VERSION])

/** 啟動對帳用（P06）。研究表是延遲建立的：還沒用過研究的 App 不能因為對帳就建表。 */
async function hasResearchTable(db: ResearchSqlDb, name: 'research_runs' | 'research_workspaces' | 'research_publications'): Promise<boolean> {
  const tables = await db.select<unknown[]>(`select name from sqlite_master where type = 'table' and name = $1`, [name])
  return tables.length > 0
}

/** 有「匯入來的、沒凍結、也還沒驗過」工作稿的筆記庫。 */
export async function selectOpenImportVaults(db: ResearchSqlDb): Promise<string[]> {
  if (!await hasResearchTable(db, 'research_workspaces')) return []
  const rows = await db.select<Array<{ vault: string }>>(
    `select distinct vault from research_workspaces
      where json_extract(payload, '$.importOrigin') is not null and json_extract(payload, '$.importOrigin.verifiedAt') is null
        and json_extract(payload, '$.conflict') is null order by vault`)
  return rows.map(row => row.vault)
}

export async function selectUnfinishedRunVaults(db: ResearchSqlDb): Promise<string[]> {
  if (!await hasResearchTable(db, 'research_runs')) return []
  const rows = await db.select<Array<{ vault: string }>>(
    `select distinct vault from research_runs where imported = 0 and status in ('queued', 'running') order by vault`)
  return rows.map(row => row.vault)
}

export const selectEvidence = (db: ResearchSqlDb, vault: string, runId: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_evidence where vault = $1 and run_id = $2 order by rowid`, [vault, runId])

/**
 * 證據不可改：同 id 同內容可重送；同 id 不同內容、或所屬 run 是匯入的歷史時，第二句改到 0 列，整批還原。
 */
export function insertEvidenceStatements(vault: string, evidence: ResearchEvidence): RecordStatement[] {
  const payload = JSON.stringify(evidence)
  return [{
    sql: `insert into research_evidence (vault, id, run_id, schema_version, payload)
      values ($1, $2, $3, $4, $5) on conflict (vault, id) do nothing`,
    values: [vault, evidence.id, evidence.runId, RESEARCH_SCHEMA_VERSION, payload],
  }, {
    sql: `update research_evidence set payload = payload where vault = $1 and id = $2 and payload = $3 and exists (
      select 1 from research_runs r where r.vault = $1 and r.id = research_evidence.run_id and r.imported = 0)`,
    values: [vault, evidence.id, payload],
    expectedRows: 1,
  }]
}

export const insertImportedEvidenceStatement = (vault: string, evidence: ResearchEvidence): RecordStatement => ({
  sql: `insert into research_evidence (vault, id, run_id, schema_version, payload)
    values ($1, $2, $3, $4, $5) on conflict (vault, id) do nothing`,
  values: [vault, evidence.id, evidence.runId, RESEARCH_SCHEMA_VERSION, JSON.stringify(evidence)],
  expectedRows: 1,
})

export const selectPublication = (db: ResearchSqlDb, vault: string, id: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_publications where vault = $1 and id = $2`, [vault, id])

export const selectPublications = (db: ResearchSqlDb, vault: string, runId?: string) => db.select<PayloadRow[]>(
  `select ${PAYLOAD} from research_publications where vault = $1${runId === undefined ? '' : ' and run_id = $2'} order by created_at, id`,
  runId === undefined ? [vault] : [vault, runId])

export const insertPublicationStatement = (value: ResearchPublication): RecordStatement => ({
  sql: `insert into research_publications (vault, id, run_id, schema_version, revision, payload, created_at)
    values ($1, $2, $3, $4, $5, $6, $7) on conflict (vault, id) do nothing`,
  values: [value.scope.vaultIdentity, value.id, value.runId, RESEARCH_SCHEMA_VERSION, value.revision, JSON.stringify(value), value.createdAt],
  expectedRows: 1,
})

/**
 * 放在 insert 之後：只有完成的研究（ready／insufficient，P08）能產生提案；run 是匯入的歷史、沒完成、中斷、失敗、
 * 取消或過期，或工作稿已凍結，就整筆還原。給 workspaceRevision 時另外要求工作稿還是呼叫端剛驗過問題與材料的那一版。
 * 只管新增，既有提案照常更新。
 */
export const assertPublicationRunOpenStatement = (value: ResearchPublication, workspaceRevision?: number): RecordStatement => ({
  sql: `update research_publications set revision = revision where vault = $1 and id = $2 and exists (
    select 1 from research_runs r join research_workspaces w on w.vault = r.vault and w.id = r.workspace_id
    where r.vault = $1 and r.id = $3 and r.imported = 0 and r.status in ('ready', 'insufficient')
      and json_extract(w.payload, '$.conflict') is null${workspaceRevision === undefined ? '' : ' and w.revision = $4'})`,
  values: [value.scope.vaultIdentity, value.id, value.runId, ...(workspaceRevision === undefined ? [] : [workspaceRevision])],
  expectedRows: 1,
})

/** 研究表還沒建立（沒用過研究）時回空，不因為啟動對帳而建表。 */
export async function selectPublicationsWithoutCreatingTables(db: ResearchSqlDb, vault: string): Promise<PayloadRow[]> {
  if (!await hasResearchTable(db, 'research_publications')) return []
  return selectPublications(db, vault)
}

export const updatePublicationStatement = (value: ResearchPublication, expectedRevision: number): RecordStatement => ({
  sql: `update research_publications set revision = $1, payload = $2
    where vault = $3 and id = $4 and revision = $5 and run_id = $6 and schema_version = $7
      and json_extract(payload, '$.historical') is null`,
  values: [value.revision, JSON.stringify(value), value.scope.vaultIdentity, value.id, expectedRevision, value.runId, RESEARCH_SCHEMA_VERSION],
  expectedRows: 1,
})

/**
 * 計次檢查和寫入是同一句：當日未滿才插入。同 requestId 已存在或已滿都改到 0 列（expectedRows 擋下），
 * 由呼叫端重讀分辨。
 */
export const reserveBudgetStatement = (reservation: BudgetReservation, limit: number): RecordStatement => ({
  sql: `insert into research_budget (vault, request_id, day, operation, reserved_at, schema_version)
    select $1, $2, $3, $4, $5, $6 where (select count(*) from research_budget where vault = $1 and day = $3) < $7
    on conflict (vault, request_id) do nothing`,
  values: [reservation.scope.vaultIdentity, reservation.requestId, reservation.day, reservation.operation, reservation.reservedAt,
    RESEARCH_SCHEMA_VERSION, limit],
  expectedRows: 1,
})

export type ReservationRow = Omit<BudgetReservation, 'scope'> & { schemaVersion: number }

export const selectReservation = (db: ResearchSqlDb, vault: string, requestId: string) => db.select<ReservationRow[]>(
  `select request_id as requestId, day, operation, reserved_at as reservedAt, schema_version as schemaVersion
    from research_budget where vault = $1 and request_id = $2`, [vault, requestId])

export const countReservations = (db: ResearchSqlDb, vault: string, day: string) => db.select<Array<{ count: number }>>(
  'select count(*) as count from research_budget where vault = $1 and day = $2', [vault, day])
