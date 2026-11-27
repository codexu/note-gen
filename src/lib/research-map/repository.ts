// 研究工作稿的持久層（ALMNC-96.2）。所有操作帶 scope；更新一律以 expectedRevision 做 CAS，
// 由 native 交易的 expectedRows 判定。這裡只有資料庫：沒有任何模型、搜尋或任務佇列的接點。
import type { RecordStatement } from '@/db'
import { isExpectedRowsMismatch } from '@/db/record-errors'
import * as sql from '@/db/research-map'
import { ResearchError } from './errors'
import type { ResearchScope, ResearchWorkspace } from './types'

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
}

function assertScope(scope: ResearchScope, owner: ResearchScope = scope): string {
  if (!scope.vaultIdentity || owner.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  return scope.vaultIdentity
}

function assertRevision(revision: number, above = -1) {
  if (!Number.isSafeInteger(revision) || revision <= above) throw new ResearchError('INVALID_VALUE')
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

  return {
    getWorkspace,

    listWorkspaces: async scope => {
      const vault = assertScope(scope)
      return (await read(db => sql.selectWorkspaces(db, vault))).map(row => decode<ResearchWorkspace>(row))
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
