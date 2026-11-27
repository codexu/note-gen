// 研究工作稿的持久層（ALMNC-96.2）。所有操作帶 scope；更新一律以 expectedRevision 做 CAS，
// 由 native 交易的 expectedRows 判定。這裡只有資料庫：沒有任何模型、搜尋或任務佇列的接點。
import type { RecordStatement } from '@/db'
import { isExpectedRowsMismatch } from '@/db/record-errors'
import * as sql from '@/db/research-map'
import { ResearchError } from './errors'
import type { ResearchEvidence, ResearchPublication, ResearchRun, ResearchScope, ResearchWorkspace } from './types'

export interface ResearchSqlDb {
  execute(sql: string, values?: unknown[]): Promise<unknown>
  select<T>(sql: string, values?: unknown[]): Promise<T>
}

export interface ResearchDbDeps {
  getDb(): Promise<ResearchSqlDb>
  executeRecordTransaction(statements: RecordStatement[]): Promise<void>
}

export interface ResearchRepository {
  createWorkspace(value: ResearchWorkspace): Promise<void>
  getWorkspace(scope: ResearchScope, id: string): Promise<ResearchWorkspace | null>
  listWorkspaces(scope: ResearchScope): Promise<ResearchWorkspace[]>
  saveWorkspace(scope: ResearchScope, value: ResearchWorkspace, expectedRevision: number): Promise<void>
  getRun(scope: ResearchScope, id: string): Promise<ResearchRun | null>
  listRuns(scope: ResearchScope, workspaceId?: string): Promise<ResearchRun[]>
  /** expectedRevision＝null 是新增。 */
  saveRun(scope: ResearchScope, run: ResearchRun, expectedRevision: number | null): Promise<void>
  /** 只把 queued／running 改成 interrupted，回傳改到的 run id；不重新送出任何東西。接線在啟動流程（P06）。 */
  markInterrupted(scope: ResearchScope, now: number): Promise<string[]>
  /** 整批一個交易。證據不可改：同 id 同內容可重送，不同內容回 EVIDENCE_CONFLICT。 */
  saveEvidence(scope: ResearchScope, evidence: readonly ResearchEvidence[]): Promise<void>
  listEvidence(scope: ResearchScope, runId: string): Promise<ResearchEvidence[]>
  getPublication(scope: ResearchScope, id: string): Promise<ResearchPublication | null>
  listPublications(scope: ResearchScope, runId?: string): Promise<ResearchPublication[]>
  /** expectedRevision＝null 是新增。決策轉移是否合法由呼叫端（P09）判斷。 */
  savePublication(scope: ResearchScope, publication: ResearchPublication, expectedRevision: number | null): Promise<void>
  /** R2：只改一個步驟的維修標記（null＝清除），不動決策狀態；publication 版本加一。 */
  setStepRepair(scope: ResearchScope, publicationId: string, stepId: string, repair: { reason?: string } | null, expectedRevision: number): Promise<ResearchPublication>
}

function assertScope(scope: ResearchScope, owner: ResearchScope = scope): string {
  if (!scope.vaultIdentity || owner.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  return scope.vaultIdentity
}

function assertRevision(revision: number, above = -1) {
  if (!Number.isSafeInteger(revision) || revision <= above) throw new ResearchError('INVALID_VALUE')
}

/** 可寫的 journal：步驟 id 不重複，且每一步都有穩定的收集項目與提案 id（先記下才提交）。 */
function assertWritableSteps(publication: ResearchPublication) {
  const ids = new Set(publication.steps.map(step => step.id))
  if (ids.size !== publication.steps.length || publication.steps.some(step => !step.id || !step.collectItemId || !step.proposalId)) {
    throw new ResearchError('INVALID_VALUE')
  }
}

function asDbError(error: unknown): ResearchError {
  return error instanceof ResearchError ? error : new ResearchError('DB_ERROR', error)
}

function decode<T>(row: sql.PayloadRow): T {
  if (row.schemaVersion !== sql.RESEARCH_SCHEMA_VERSION) throw new ResearchError('UNSUPPORTED_SCHEMA')
  try {
    return JSON.parse(row.payload) as T
  } catch (error) {
    throw new ResearchError('DB_ERROR', error)
  }
}

export function createResearchRepository(deps: ResearchDbDeps): ResearchRepository {
  let initialized: Promise<void> | null = null

  /** 讀取：建表只做一次（失敗下次重試），任何 I/O 錯誤都是 DB_ERROR。 */
  async function read<T>(query: (db: ResearchSqlDb) => Promise<T>): Promise<T> {
    try {
      const db = await deps.getDb()
      initialized ??= sql.createResearchTables(db).catch(error => {
        initialized = null
        throw error
      })
      await initialized
      return await query(db)
    } catch (error) {
      throw asDbError(error)
    }
  }

  async function one<T>(query: (db: ResearchSqlDb) => Promise<sql.PayloadRow[]>): Promise<T | null> {
    const [row] = await read(query)
    return row ? decode<T>(row) : null
  }

  /**
   * 一個交易。只有 native 的「列數不符」代碼交給 onMismatch 分類（它自己決定要重讀什麼）；
   * 其他一律 DB_ERROR，不把 I/O 故障誤認成版本衝突。
   */
  async function transact(statements: RecordStatement[], onMismatch: () => Promise<ResearchError>): Promise<void> {
    await read(async () => {})
    try {
      await deps.executeRecordTransaction(statements)
    } catch (error) {
      throw isExpectedRowsMismatch(error) ? await onMismatch() : asDbError(error)
    }
  }

  const getWorkspace: ResearchRepository['getWorkspace'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectWorkspace(db, vault, id))
  }

  async function many<T>(query: (db: ResearchSqlDb) => Promise<sql.PayloadRow[]>): Promise<T[]> {
    return (await read(query)).map(row => decode<T>(row))
  }

  const getRun: ResearchRepository['getRun'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectRun(db, vault, id))
  }

  const getPublication: ResearchRepository['getPublication'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectPublication(db, vault, id))
  }

  /** 版本相同卻沒改到：是不可變欄位（所屬工作稿或 run）被換掉。 */
  const casFailure = (storedRevision: number | undefined, expectedRevision: number | null) =>
    new ResearchError(expectedRevision !== null && storedRevision === expectedRevision ? 'INVALID_VALUE' : 'STALE_REVISION')

  const savePublication: ResearchRepository['savePublication'] = async (scope, publication, expectedRevision) => {
    assertScope(scope, publication.scope)
    assertRevision(publication.revision, expectedRevision ?? -1)
    assertWritableSteps(publication)
    const statement = expectedRevision === null
      ? sql.insertPublicationStatement(publication) : sql.updatePublicationStatement(publication, expectedRevision)
    await transact([statement], async () => casFailure((await getPublication(scope, publication.id))?.revision, expectedRevision))
  }

  return {
    getRun,
    getPublication,
    savePublication,
    getWorkspace,

    listRuns: async (scope, workspaceId) => {
      const vault = assertScope(scope)
      return many(db => sql.selectRuns(db, vault, workspaceId))
    },

    saveRun: async (scope, run, expectedRevision) => {
      const vault = assertScope(scope, run.input.scope)
      assertRevision(run.revision, expectedRevision ?? -1)
      if (run.input.runId !== run.id) throw new ResearchError('INVALID_VALUE')
      const statement = expectedRevision === null ? sql.insertRunStatement(vault, run) : sql.updateRunStatement(vault, run, expectedRevision)
      await transact([statement], async () => casFailure((await getRun(scope, run.id))?.revision, expectedRevision))
    },

    markInterrupted: async (scope, now) => {
      const vault = assertScope(scope)
      return (await read(db => sql.interruptUnfinishedRuns(db, vault, now))).map(row => row.id)
    },

    saveEvidence: async (scope, evidence) => {
      const vault = assertScope(scope)
      if (!evidence.length) return
      await transact(evidence.flatMap(item => sql.insertEvidenceStatements(vault, item)), async () => new ResearchError('EVIDENCE_CONFLICT'))
    },

    listEvidence: async (scope, runId) => {
      const vault = assertScope(scope)
      return many(db => sql.selectEvidence(db, vault, runId))
    },

    listPublications: async (scope, runId) => {
      const vault = assertScope(scope)
      return many(db => sql.selectPublications(db, vault, runId))
    },

    setStepRepair: async (scope, publicationId, stepId, repair, expectedRevision) => {
      const stored = await getPublication(scope, publicationId)
      if (!stored || stored.revision !== expectedRevision) throw new ResearchError('STALE_REVISION')
      if (!stored.steps.some(step => step.id === stepId)) throw new ResearchError('INVALID_VALUE')
      const next: ResearchPublication = {
        ...stored,
        revision: stored.revision + 1,
        steps: stored.steps.map(step => {
          if (step.id !== stepId) return step
          const { repairState: _state, repairReason: _reason, ...decision } = step
          return repair ? { ...decision, repairState: 'needs_repair', ...(repair.reason ? { repairReason: repair.reason } : {}) } : decision
        }),
      }
      await savePublication(scope, next, expectedRevision)
      return next
    },

    listWorkspaces: async scope => {
      const vault = assertScope(scope)
      return many(db => sql.selectWorkspaces(db, vault))
    },

    createWorkspace: async value => {
      assertScope(value.scope)
      assertRevision(value.revision)
      await transact([sql.insertWorkspaceStatement(value)], async () => new ResearchError('STALE_REVISION'))
    },

    saveWorkspace: async (scope, value, expectedRevision) => {
      assertScope(scope, value.scope)
      assertRevision(value.revision, expectedRevision)
      await transact([sql.updateWorkspaceStatement(value, expectedRevision)], async () => {
        const stored = await getWorkspace(scope, value.id)
        // 版本相同卻沒改到：是不可變欄位（MOC）被換掉。
        return new ResearchError(stored?.revision === expectedRevision ? 'INVALID_VALUE' : 'STALE_REVISION')
      })
    },
  }
}
