// ALMNC-96.2（P02）測試用：真的 node:sqlite（foreign_keys 開著，同 App 的 sqlx 連線），透過 ResearchDbDeps 注入。
// executeRecordTransaction 照 src-tauri/src/record_transaction.rs：同一個交易、列數不符整批還原，
// 而且和 Tauri 一樣用「字串」拒絕。
import { createRequire } from 'node:module'
import type { RecordStatement } from '@/db'
import type { ResearchDbDeps } from '@/lib/research-map/repository'

type Value = string | number | null
export interface TestSqlite {
  exec(sql: string): void
  prepare(sql: string): { all(bindings: Record<string, Value>): unknown[], run(bindings: Record<string, Value>): { changes: number | bigint } }
  close(): void
}

/** 逐字抄自 native command；record-errors.test.ts 另外守住它和 Rust 原始碼一致。 */
export const NATIVE_MISMATCH = 'RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => TestSqlite }
const bind = (values: unknown[]) => Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value as Value]))
const asText = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface TestResearchDb {
  sqlite: TestSqlite
  deps: ResearchDbDeps
  rows<T = Record<string, unknown>>(sql: string, values?: Value[]): T[]
  /** 注入 I/O 故障：回傳字串就在那一步丟出（和 Tauri 一樣是字串）。 */
  fail: { select?: (sql: string) => string | undefined, statement?: (sql: string, index: number) => string | undefined }
}

export function createTestResearchDb(): TestResearchDb {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('pragma foreign_keys = on')
  const fail: TestResearchDb['fail'] = {}
  const rows = <T = Record<string, unknown>>(sql: string, values: Value[] = []) => sqlite.prepare(sql).all(bind(values)) as T[]
  const deps: ResearchDbDeps = {
    getDb: async () => ({
      execute: async (sql: string, values: unknown[] = []) => {
        sqlite.prepare(sql).run(bind(values))
      },
      select: async <T>(sql: string, values: unknown[] = []) => {
        const failure = fail.select?.(sql)
        if (failure) throw failure
        try {
          return sqlite.prepare(sql).all(bind(values)) as T
        } catch (error) {
          throw asText(error)
        }
      },
    }),
    executeRecordTransaction: async (statements: RecordStatement[]) => {
      sqlite.exec('begin')
      try {
        for (const [index, statement] of statements.entries()) {
          const failure = fail.statement?.(statement.sql, index)
          if (failure) throw failure
          const { changes } = sqlite.prepare(statement.sql).run(bind(statement.values))
          if (statement.expectedRows !== undefined && statement.expectedRows !== Number(changes)) throw NATIVE_MISMATCH
        }
        sqlite.exec('commit')
      } catch (error) {
        sqlite.exec('rollback')
        throw asText(error)
      }
    },
  }
  return { sqlite, deps, rows, fail }
}
