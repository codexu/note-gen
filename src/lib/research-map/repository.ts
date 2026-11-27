// 研究工作稿的持久層（ALMNC-96.2）。所有操作帶 scope；更新一律以 expectedRevision 做 CAS，
// 由 native 交易的 expectedRows 判定。這裡只有資料庫：沒有任何模型、搜尋或任務佇列的接點。
import type { RecordStatement } from '@/db'
import { isExpectedRowsMismatch } from '@/db/record-errors'
import * as sql from '@/db/research-map'
import { ResearchError } from './errors'
import { isResearchSubjectCurrent } from './freeze'
import { validateImportedBundle } from './portable'
import type {
  BudgetReservation, ResearchBaseline, ResearchBudgetRequest, ResearchBundle, ResearchDiagnostic, ResearchEvidence, ResearchPublication,
  ResearchRun, ResearchScope, ResearchWorkspace, ResearchWorkspaceConflict,
} from './types'
import { without } from './without'

export interface ResearchSqlDb {
  execute(sql: string, values?: unknown[]): Promise<unknown>
  select<T>(sql: string, values?: unknown[]): Promise<T>
}

export interface ResearchDbDeps {
  getDb(): Promise<ResearchSqlDb>
  executeRecordTransaction(statements: RecordStatement[]): Promise<void>
}

/** 日期（Asia/Taipei 的 YYYY-MM-DD）與每日上限由呼叫端決定（P05）。 */
export interface ResearchBudgetPolicy { day: string; limit: number; now: number }

export interface ResearchRepository {
  /** 組出可攜備份；baseline 是呼叫端讀目前筆記庫算出的版本（portable.researchBaseline）。 */
  exportBundle(scope: ResearchScope, workspaceId: string, baseline: ResearchBaseline): Promise<ResearchBundle>
  /** 套用 importResearchWorkspace 的結果：單一交易，只收唯讀歷史，不覆蓋任何既有列。 */
  importBundle(scope: ResearchScope, bundle: ResearchBundle): Promise<void>
  /** 啟動時重驗版本失配用（P06 接線）。凍結沒有解除操作。 */
  freezeWorkspace(scope: ResearchScope, id: string, conflict: ResearchWorkspaceConflict, expectedRevision: number): Promise<ResearchWorkspace>
  /** 同 requestId 回原預留；當日已滿回 BUDGET_EXHAUSTED。取消、失敗不退次數。 */
  reserveBudget(scope: ResearchScope, request: ResearchBudgetRequest, policy: ResearchBudgetPolicy): Promise<BudgetReservation>
  createWorkspace(value: ResearchWorkspace): Promise<void>
  getWorkspace(scope: ResearchScope, id: string): Promise<ResearchWorkspace | null>
  listWorkspaces(scope: ResearchScope): Promise<ResearchWorkspace[]>
  saveWorkspace(scope: ResearchScope, value: ResearchWorkspace, expectedRevision: number): Promise<void>
  getRun(scope: ResearchScope, id: string): Promise<ResearchRun | null>
  listRuns(scope: ResearchScope, workspaceId?: string): Promise<ResearchRun[]>
  /** expectedRevision＝null 是新增。 */
  saveRun(scope: ResearchScope, run: ResearchRun, expectedRevision: number | null): Promise<void>
  /**
   * P06：新增一個全新的 queued run，同時佔住工作稿唯一的活躍名額。同一個交易裡擋：問題或材料已變（STALE_INPUT）、
   * 已有活躍 run（ACTIVE_RUN）、requestId 用過（DUPLICATE_REQUEST）、同 id（ID_CONFLICT）、凍結（WORKSPACE_FROZEN）。
   */
  claimRun(scope: ResearchScope, run: ResearchRun): Promise<void>
  /**
   * P06：寫入執行中 run 的進度或結果，和證據同一個交易。除了 CAS，run 還要是 running、凍結輸入沒變、
   * 問題與材料沒變；取消先落地回 STALE_REVISION，問題或材料改過回 STALE_INPUT（只改版面照常寫入）。
   * saveEvidence 不看這些，研究執行一律走這裡。
   */
  commitRun(scope: ResearchScope, run: ResearchRun, expectedRevision: number, evidence: readonly ResearchEvidence[]): Promise<void>
  /** P06：有匯入來、沒凍結、還沒驗過的工作稿的筆記庫（啟動時要重驗基準版本）。研究表不存在時回空，不建表。 */
  listImportedScopes(): Promise<ResearchScope[]>
  /**
   * P06：記下匯入稿的基準版本在目標庫驗過一次了，之後的啟動不再比對。不升版本。
   * 已經凍結或已經驗過就什麼都不做。
   */
  markImportVerified(scope: ResearchScope, id: string, verifiedAt: number): Promise<void>
  /** P06：還有 queued／running run 的筆記庫（啟動對帳要逐一處理）。研究表不存在時回空，不建表。 */
  listUnfinishedScopes(): Promise<ResearchScope[]>
  /** 只把 queued／running 改成 interrupted，回傳改到的 run id；不重新送出任何東西。接線在啟動流程（P06）。 */
  markInterrupted(scope: ResearchScope, now: number): Promise<string[]>
  /** 整批一個交易。證據不可改：同 id 同內容可重送，不同內容回 EVIDENCE_CONFLICT。 */
  saveEvidence(scope: ResearchScope, evidence: readonly ResearchEvidence[]): Promise<void>
  listEvidence(scope: ResearchScope, runId: string): Promise<ResearchEvidence[]>
  /** P07：不合格的模型回覆原文，只供本機診斷；超過上限只留開頭並註明。同 id 覆蓋。 */
  saveDiagnostic(scope: ResearchScope, diagnostic: ResearchDiagnostic): Promise<void>
  getDiagnostic(scope: ResearchScope, id: string): Promise<ResearchDiagnostic | null>
  getPublication(scope: ResearchScope, id: string): Promise<ResearchPublication | null>
  listPublications(scope: ResearchScope, runId?: string): Promise<ResearchPublication[]>
  /**
   * P08：新增一份指揮官提案的 journal。同一個交易裡擋：run 沒完成（含中斷、失敗、取消、過期）或匯入的（RUN_CLOSED／READONLY_HISTORY）、
   * 問題或材料在研究之後改過（STALE_INPUT）、凍結（WORKSPACE_FROZEN）、同 id（STALE_REVISION）。步驟一定是還沒送出的 pending。
   * savePublication 不比對研究對象，新提案一律走這裡。
   */
  commitPublication(scope: ResearchScope, publication: ResearchPublication): Promise<void>
  /** 這一庫的出版 journal；研究表還沒建立時回空，不建表（啟動對帳用）。 */
  listExistingPublications(scope: ResearchScope): Promise<ResearchPublication[]>
  /** 這個 requestId 有沒有扣過次數：同一個 requestId 只能對應一次實際執行。 */
  hasReservation(scope: ResearchScope, requestId: string): Promise<boolean>
  /** expectedRevision＝null 是新增。決策轉移是否合法由呼叫端（P09）判斷。 */
  savePublication(scope: ResearchScope, publication: ResearchPublication, expectedRevision: number | null): Promise<void>
  /** R2：只改一個步驟的維修標記（null＝清除），不動決策狀態；publication 版本加一。 */
  setStepRepair(scope: ResearchScope, publicationId: string, stepId: string, repair: { reason?: string } | null, expectedRevision: number): Promise<ResearchPublication>
}

function assertScope(scope: ResearchScope): string {
  if (!scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  return scope.vaultIdentity
}

/** 要寫入的資料自己帶的 scope 必須就是這一庫；沒帶也不放行。 */
function assertOwned(scope: ResearchScope, owner: ResearchScope | undefined): string {
  const vault = assertScope(scope)
  if (owner?.vaultIdentity !== vault) throw new ResearchError('SCOPE_MISMATCH')
  return vault
}

function assertRevision(revision: number, above = -1) {
  if (!Number.isSafeInteger(revision) || revision <= above) throw new ResearchError('INVALID_VALUE')
}

/** 可寫的 journal：指揮官寫的、步驟 id 不重複，且每一步都有穩定的收集項目與提案 id（先記下才提交）。 */
function assertWritableSteps(publication: ResearchPublication) {
  if (publication.authorRole !== 'commander' || !publication.authorAgentId) throw new ResearchError('INVALID_VALUE')
  const ids = new Set(publication.steps.map(step => step.id))
  if (ids.size !== publication.steps.length || publication.steps.some(step => !step.id || !step.collectItemId || !step.proposalId)) {
    throw new ResearchError('INVALID_VALUE')
  }
}

/** 凍結稿再匯出時，失配的項目沿用原本的基準版本：不能靠匯出一次把基準換成目前版本。 */
function keepConflictBaseline(baseline: ResearchBaseline, conflict: ResearchWorkspaceConflict | undefined): ResearchBaseline {
  if (!conflict) return baseline
  const expected = new Map(conflict.mismatches.map(item => [item.id, item.expected]))
  const keep = (note: ResearchBaseline['moc']) => expected.has(note.id) ? { id: note.id, contentHash: expected.get(note.id)! } : note
  const given = new Set([baseline.moc.id, ...baseline.notes.map(note => note.id)])
  const omitted = [...expected].filter(([id]) => !given.has(id)).map(([id, contentHash]) => ({ id, contentHash }))
  return { moc: keep(baseline.moc), notes: [...baseline.notes.map(keep), ...omitted] }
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

const DIAGNOSTIC_RAW_LIMIT = 100_000

/** 寫入途中工作稿一直在變時最多重試幾次；每次都是使用者的一個編輯落在讀和寫之間，實際上遠低於這個數。 */
const SUBJECT_ATTEMPTS = 20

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
   * 一個交易。只有 native 的「列數不符」代碼交給 onMismatch 分類（它自己決定要重讀什麼；回 null 表示不算失敗）；
   * 其他一律 DB_ERROR，不把 I/O 故障誤認成版本衝突或額度用完。
   */
  async function transact(statements: RecordStatement[], onMismatch: (cause: unknown) => Promise<ResearchError | null>): Promise<void> {
    await read(async () => {})
    try {
      await deps.executeRecordTransaction(statements)
    } catch (error) {
      if (!isExpectedRowsMismatch(error)) throw asDbError(error)
      const failure = await onMismatch(error)
      if (failure) throw failure
    }
  }

  const getWorkspace: ResearchRepository['getWorkspace'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectWorkspace(db, vault, id))
  }

  /**
   * 研究 run 的寫入（P06）：先確認工作稿仍是這份輸入研究的對象，再用「剛驗過的那一版」做 CAS。
   * SQL 比不了問題與材料，所以由版本守住「驗完到寫入之間沒人改過」；中間只改了版面就重讀、重驗、再寫一次。
   */
  async function transactOnSubject(
    scope: ResearchScope, input: ResearchRun['input'], statements: (workspaceRevision: number) => RecordStatement[],
    failure: () => Promise<ResearchError>,
  ): Promise<void> {
    for (let attempt = 0; attempt < SUBJECT_ATTEMPTS; attempt++) {
      const workspace = await getWorkspace(scope, input.workspaceId)
      if (!workspace) throw new ResearchError('NOT_FOUND')
      if (workspace.conflict) throw new ResearchError('WORKSPACE_FROZEN')
      if (!isResearchSubjectCurrent(workspace, input)) throw new ResearchError('STALE_INPUT')
      let moved = false
      await transact(statements(workspace.revision), async () => {
        moved = (await getWorkspace(scope, input.workspaceId))?.revision !== workspace.revision
        return moved ? null : failure()
      })
      if (!moved) return
    }
    throw new ResearchError('DB_ERROR', 'research workspace kept changing during the write')
  }

  async function many<T>(query: (db: ResearchSqlDb) => Promise<sql.PayloadRow[]>): Promise<T[]> {
    return (await read(query)).map(row => decode<T>(row))
  }

  /** 啟動時的盤點不走 read()：那會順手建表。 */
  async function scopesWithoutCreatingTables(query: (db: ResearchSqlDb) => Promise<string[]>): Promise<ResearchScope[]> {
    try {
      return (await query(await deps.getDb())).map(vaultIdentity => ({ vaultIdentity }))
    } catch (error) {
      throw asDbError(error)
    }
  }

  const getRun: ResearchRepository['getRun'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectRun(db, vault, id))
  }

  const getPublication: ResearchRepository['getPublication'] = async (scope, id) => {
    const vault = assertScope(scope)
    return one(db => sql.selectPublication(db, vault, id))
  }

  async function runState(vault: string, runId: string) {
    return (await read(db => sql.selectRunState(db, vault, runId)))[0]
  }

  /** 新增被擋：已經有這一列，或所屬的 run／工作稿不開放寫入。 */
  async function closedFor(scope: ResearchScope, runId: string | null, workspaceId?: string): Promise<ResearchError> {
    const state = runId === null ? undefined : await runState(scope.vaultIdentity, runId)
    if (state?.imported) return new ResearchError('READONLY_HISTORY')
    const owner = workspaceId ?? state?.workspaceId
    const workspace = owner === undefined ? null : await getWorkspace(scope, owner)
    if (workspace?.conflict) return new ResearchError('WORKSPACE_FROZEN')
    const run = runId === null ? null : await getRun(scope, runId)
    // runId 有值只有新增提案：run 存在但沒完成就是不開放。
    return new ResearchError(run && run.status !== 'ready' && run.status !== 'insufficient' ? 'RUN_CLOSED' : 'STALE_REVISION')
  }

  /** 版本相同卻沒改到：是不可變欄位（所屬工作稿或 run）被換掉。 */
  const casFailure = (storedRevision: number | undefined, expectedRevision: number | null) =>
    new ResearchError(expectedRevision !== null && storedRevision === expectedRevision ? 'INVALID_VALUE' : 'STALE_REVISION')

  const savePublication: ResearchRepository['savePublication'] = async (scope, publication, expectedRevision) => {
    assertOwned(scope, publication.scope)
    if (publication.historical) throw new ResearchError('READONLY_HISTORY')
    assertRevision(publication.revision, expectedRevision ?? -1)
    assertWritableSteps(publication)
    const statements = expectedRevision === null
      ? [sql.insertPublicationStatement(publication), sql.assertPublicationRunOpenStatement(publication)]
      : [sql.updatePublicationStatement(publication, expectedRevision)]
    await transact(statements, async () => {
      const stored = await getPublication(scope, publication.id)
      if (expectedRevision === null) return stored ? new ResearchError('STALE_REVISION') : closedFor(scope, publication.runId)
      return stored?.historical ? new ResearchError('READONLY_HISTORY') : casFailure(stored?.revision, expectedRevision)
    })
  }

  const listRuns: ResearchRepository['listRuns'] = async (scope, workspaceId) => {
    const vault = assertScope(scope)
    return many(db => sql.selectRuns(db, vault, workspaceId))
  }

  const listEvidence: ResearchRepository['listEvidence'] = async (scope, runId) => {
    const vault = assertScope(scope)
    return many(db => sql.selectEvidence(db, vault, runId))
  }

  const listPublications: ResearchRepository['listPublications'] = async (scope, runId) => {
    const vault = assertScope(scope)
    return many(db => sql.selectPublications(db, vault, runId))
  }

  return {
    listRuns,
    listEvidence,
    listPublications,

    saveDiagnostic: async (scope, diagnostic) => {
      const vault = assertScope(scope)
      const { raw } = diagnostic
      const kept = raw.length <= DIAGNOSTIC_RAW_LIMIT ? raw
        : `${raw.slice(0, DIAGNOSTIC_RAW_LIMIT)}\n〔本機診斷只保存前 ${DIAGNOSTIC_RAW_LIMIT} 字，原文共 ${raw.length} 字〕`
      await read(db => sql.upsertDiagnostic(db, vault, diagnostic.id, JSON.stringify({ ...diagnostic, raw: kept }), diagnostic.createdAt))
    },

    getDiagnostic: async (scope, id) => {
      const vault = assertScope(scope)
      return one(db => sql.selectDiagnostic(db, vault, id))
    },

    exportBundle: async (scope, workspaceId, baseline) => {
      const workspace = await getWorkspace(scope, workspaceId)
      if (!workspace) throw new ResearchError('NOT_FOUND')
      const runs = await listRuns(scope, workspaceId)
      const runIds = new Set(runs.map(run => run.id))
      const evidence = (await Promise.all(runs.map(run => listEvidence(scope, run.id)))).flat()
      const publications = (await listPublications(scope)).filter(publication => runIds.has(publication.runId))
      return {
        format: 'almanac-research', version: 1, workspace, runs, evidence, publications,
        baseline: keepConflictBaseline(baseline, workspace.conflict),
      }
    },

    importBundle: async (scope, bundle) => {
      const vault = assertOwned(scope, bundle.workspace?.scope)
      const checked = validateImportedBundle(bundle)
      // 「驗過」是匯入這一步在本庫算出來的結果，不在備份格式裡（守門時會被丟掉），在這裡接回去。凍結的稿不能同時算驗過。
      const verifiedAt = bundle.workspace.importOrigin?.verifiedAt
      if (verifiedAt !== undefined && (!Number.isSafeInteger(verifiedAt) || checked.workspace.conflict)) {
        throw new ResearchError('INVALID_IMPORT')
      }
      const workspace: ResearchWorkspace = verifiedAt === undefined ? checked.workspace
        : { ...checked.workspace, importOrigin: { ...checked.workspace.importOrigin!, verifiedAt } }
      await transact([
        sql.insertWorkspaceStatement(workspace),
        ...checked.runs.map(run => sql.insertRunStatement(vault, run, true)),
        ...checked.evidence.map(item => sql.insertImportedEvidenceStatement(vault, item)),
        ...checked.publications.map(publication => sql.insertPublicationStatement(publication)),
      ], async () => new ResearchError('ID_CONFLICT'))
    },

    freezeWorkspace: async (scope, id, conflict, expectedRevision) => {
      const stored = await getWorkspace(scope, id)
      if (!stored || stored.revision !== expectedRevision) throw new ResearchError('STALE_REVISION')
      if (stored.conflict) throw new ResearchError('WORKSPACE_FROZEN')
      if (!conflict.mismatches.length) throw new ResearchError('INVALID_VALUE')
      const frozen: ResearchWorkspace = { ...stored, conflict, revision: stored.revision + 1, updatedAt: conflict.detectedAt }
      await transact([sql.freezeWorkspaceStatement(frozen, expectedRevision)], async () => new ResearchError('STALE_REVISION'))
      return frozen
    },

    reserveBudget: async (scope, request, { day, limit, now }) => {
      const vault = assertScope(scope)
      if (!request.requestId || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(now)) {
        throw new ResearchError('INVALID_VALUE')
      }
      let reservation: BudgetReservation = { requestId: request.requestId, scope: { ...scope }, day, operation: request.operation, reservedAt: now }
      await transact([sql.reserveBudgetStatement(reservation, limit)], async cause => {
        const [existing] = await read(db => sql.selectReservation(db, vault, request.requestId))
        if (existing) {
          const { schemaVersion, ...stored } = existing
          if (schemaVersion !== sql.RESEARCH_SCHEMA_VERSION) return new ResearchError('UNSUPPORTED_SCHEMA')
          reservation = { ...stored, scope: { ...scope } }
          return null
        }
        const [used] = await read(db => sql.countReservations(db, vault, day))
        return used.count >= limit ? new ResearchError('BUDGET_EXHAUSTED') : new ResearchError('DB_ERROR', cause)
      })
      return reservation
    },
    getRun,
    getPublication,
    savePublication,
    getWorkspace,

    listExistingPublications: async scope => {
      const vault = assertScope(scope)
      try {
        return (await sql.selectPublicationsWithoutCreatingTables(await deps.getDb(), vault)).map(row => decode<ResearchPublication>(row))
      } catch (error) {
        throw asDbError(error)
      }
    },

    hasReservation: async (scope, requestId) => {
      const vault = assertScope(scope)
      return (await read(db => sql.selectReservation(db, vault, requestId))).length > 0
    },

    commitPublication: async (scope, publication) => {
      const vault = assertOwned(scope, publication.scope)
      if (publication.historical) throw new ResearchError('READONLY_HISTORY')
      assertRevision(publication.revision)
      assertWritableSteps(publication)
      if (!publication.steps.length || publication.steps.some(step => step.status !== 'pending' || step.outboxState !== 'pending' || step.submitReceipt)) {
        throw new ResearchError('INVALID_VALUE')
      }
      if ((await runState(vault, publication.runId))?.imported) throw new ResearchError('READONLY_HISTORY')
      const run = await getRun(scope, publication.runId)
      if (!run) throw new ResearchError('NOT_FOUND')
      if (run.status !== 'ready' && run.status !== 'insufficient') throw new ResearchError('RUN_CLOSED')
      // 研究對象以資料庫裡那份凍結輸入為準。
      await transactOnSubject(scope, run.input,
        revision => [sql.insertPublicationStatement(publication), sql.assertPublicationRunOpenStatement(publication, revision)],
        async () => await getPublication(scope, publication.id) ? new ResearchError('STALE_REVISION') : closedFor(scope, publication.runId))
    },

    saveRun: async (scope, run, expectedRevision) => {
      const vault = assertOwned(scope, run.input?.scope)
      assertRevision(run.revision, expectedRevision ?? -1)
      if (run.input.runId !== run.id) throw new ResearchError('INVALID_VALUE')
      const statements = expectedRevision === null
        ? [sql.insertRunStatement(vault, run), sql.assertRunWorkspaceOpenStatement(vault, run)]
        : [sql.updateRunStatement(vault, run, expectedRevision)]
      await transact(statements, async () => {
        const stored = await getRun(scope, run.id)
        if (expectedRevision === null) return stored ? new ResearchError('STALE_REVISION') : closedFor(scope, null, run.input.workspaceId)
        return (await runState(vault, run.id))?.imported ? new ResearchError('READONLY_HISTORY') : casFailure(stored?.revision, expectedRevision)
      })
    },

    claimRun: async (scope, run) => {
      const vault = assertOwned(scope, run.input?.scope)
      if (run.input.runId !== run.id || !run.input.requestId || run.status !== 'queued' || run.revision !== 0
        || run.evidenceIds.length || run.answer) throw new ResearchError('INVALID_VALUE')
      await transactOnSubject(scope, run.input,
        revision => [sql.insertRunStatement(vault, run), sql.assertRunClaimableStatement(vault, run, revision)],
        async () => {
          if (await getRun(scope, run.id)) return new ResearchError('ID_CONFLICT')
          return new ResearchError(await read(db => sql.hasActiveRun(db, vault, run.input.workspaceId)) ? 'ACTIVE_RUN' : 'DUPLICATE_REQUEST')
        })
    },

    commitRun: async (scope, run, expectedRevision, evidence) => {
      const vault = assertOwned(scope, run.input?.scope)
      assertRevision(run.revision, expectedRevision)
      if (run.input.runId !== run.id || evidence.some(item => item.runId !== run.id)) throw new ResearchError('INVALID_VALUE')
      if ((await runState(vault, run.id))?.imported) throw new ResearchError('READONLY_HISTORY')
      const stored = await getRun(scope, run.id)
      if (!stored) throw new ResearchError('STALE_REVISION')
      if (stored.input.inputHash !== run.input.inputHash) throw new ResearchError('STALE_INPUT')
      // 研究對象以資料庫裡那份凍結輸入為準，不看呼叫端傳進來的。
      await transactOnSubject(scope, stored.input,
        revision => [
          sql.commitRunStatement(vault, run, expectedRevision, revision),
          ...evidence.flatMap(item => sql.insertEvidenceStatements(vault, item)),
        ],
        async () => {
          const latest = await getRun(scope, run.id)
          return new ResearchError(latest?.revision !== expectedRevision || latest.status !== 'running' ? 'STALE_REVISION' : 'EVIDENCE_CONFLICT')
        })
    },

    listUnfinishedScopes: () => scopesWithoutCreatingTables(sql.selectUnfinishedRunVaults),

    listImportedScopes: () => scopesWithoutCreatingTables(sql.selectOpenImportVaults),

    markImportVerified: async (scope, id, verifiedAt) => {
      const vault = assertScope(scope)
      if (!Number.isSafeInteger(verifiedAt)) throw new ResearchError('INVALID_VALUE')
      await transact([sql.markImportVerifiedStatement(vault, id, verifiedAt)], async () => {
        const stored = await getWorkspace(scope, id)
        if (!stored) return new ResearchError('NOT_FOUND')
        if (stored.conflict || stored.importOrigin?.verifiedAt !== undefined) return null
        return new ResearchError('INVALID_VALUE')
      })
    },

    markInterrupted: async (scope, now) => {
      const vault = assertScope(scope)
      return (await read(db => sql.interruptUnfinishedRuns(db, vault, now))).map(row => row.id)
    },

    saveEvidence: async (scope, evidence) => {
      const vault = assertScope(scope)
      if (!evidence.length) return
      await transact(evidence.flatMap(item => sql.insertEvidenceStatements(vault, item)), async () => {
        for (const runId of new Set(evidence.map(item => item.runId))) {
          if ((await runState(vault, runId))?.imported) return new ResearchError('READONLY_HISTORY')
        }
        return new ResearchError('EVIDENCE_CONFLICT')
      })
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
          const decision = without(step, 'repairState', 'repairReason')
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
      if (!value.scope) throw new ResearchError('SCOPE_MISMATCH')
      assertScope(value.scope)
      assertRevision(value.revision)
      // 匯入資訊與凍結只能由 importBundle／freezeWorkspace 寫入。
      if (value.conflict || value.importOrigin) throw new ResearchError('INVALID_VALUE')
      await transact([sql.insertWorkspaceStatement(value)], async () => new ResearchError('STALE_REVISION'))
    },

    saveWorkspace: async (scope, value, expectedRevision) => {
      assertOwned(scope, value.scope)
      assertRevision(value.revision, expectedRevision)
      await transact([sql.updateWorkspaceStatement(value, expectedRevision)], async () => {
        const stored = await getWorkspace(scope, value.id)
        if (stored?.conflict && stored.revision === expectedRevision) return new ResearchError('WORKSPACE_FROZEN')
        return casFailure(stored?.revision, expectedRevision)
      })
    },
  }
}
