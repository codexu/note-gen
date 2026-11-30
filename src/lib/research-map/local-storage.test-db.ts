// ALMNC-102：測試用的「本機私有表」。研究資料存在 note.db，其餘在 store.json；
// 只 mock 了 store.json 的測試用這個頂替 @/db 的 getDb（真的 SQLite，記憶體裡）。
import { createRequire } from 'node:module'

interface TestSqlite {
  exec(sql: string): void
  prepare(sql: string): { get(...values: string[]): unknown, all(...values: string[]): unknown[], run(...values: string[]): unknown }
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => TestSqlite }

export function createDeviceLocalTestDb() {
  const sqlite = new DatabaseSync(':memory:')
  const hasTable = () => Boolean(sqlite.prepare("select 1 from sqlite_master where name = 'device_local_research'").get())
  const bind = (sql: string) => sql.replace(/\$\d+/g, '?')
  const control = {
    /** 設成 true：寫入一律失敗（模擬磁碟寫不進去）。 */
    failWrites: () => false as boolean,
    db: {
      select: async (sql: string, values: string[] = []) => sqlite.prepare(bind(sql)).all(...values),
      execute: async (sql: string, values: string[] = []) => {
        if (!sql.startsWith('create') && control.failWrites()) throw new Error('disk full')
        return sqlite.prepare(bind(sql)).run(...values)
      },
    },
    /** 本機私有表裡這個 key 的值；沒有就是 undefined。 */
    stored<T = unknown>(key: string): T | undefined {
      if (!hasTable()) return undefined
      const row = sqlite.prepare('select value from device_local_research where key = ?').get(key) as { value: string } | undefined
      return row ? JSON.parse(row.value) as T : undefined
    },
    remove(key: string) {
      if (hasTable()) sqlite.prepare('delete from device_local_research where key = ?').run(key)
    },
    clear() {
      if (hasTable()) sqlite.exec('delete from device_local_research')
      control.failWrites = () => false
    },
  }
  return control
}
