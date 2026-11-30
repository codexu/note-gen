// Fork（almanac ALMNC-102）：研究收集項目、研究卡的提案紀錄與「先放著」、隔離區，改存本機 note.db。
// 原因：沒有研究排除規則的舊版會把 store.json 裡的這些資料傳出去（舊設定同步整份列舉 store.json，
// V3 同步讀 collectItems／proposalTrail／workbenchAside），上傳前也不看任何本機版本標記。舊版程式改不了，
// 只能讓資料不在它讀得到的地方：舊版讀 note.db 只讀寫死名單裡的表，不認得這張新表。
// store.json 只留一般資料。呼叫端（收集、提案紀錄、先放著）看到的仍是兩邊合起來的同一份值。
import { deviceLocalRemainder, keepDeviceLocalResearch, withoutDeviceLocalResearch } from '@/config/sync-exclusions'

/** 整個值都是研究資料。 */
const WHOLLY_RESEARCH_KEY = 'researchQuarantineV1'
/** 研究和一般資料混在一起的值，切分規則和同步排除是同一份（config/sync-exclusions）。 */
const MIXED_RESEARCH_KEYS = ['collectItems', 'proposalTrail', 'workbenchAside']
const RESEARCH_STORE_KEYS = [...MIXED_RESEARCH_KEYS, WHOLLY_RESEARCH_KEY]
const TABLE = 'device_local_research'

export interface SettingsStore {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: unknown) => Promise<unknown>
  delete: (key: string) => Promise<unknown>
  save: () => Promise<unknown>
}

interface SqlDb {
  select: <T>(sql: string, values?: unknown[]) => Promise<T>
  execute: (sql: string, values?: unknown[]) => Promise<unknown>
}

const schemaReady = new WeakMap<object, Promise<unknown>>()
// 只 import 一次：啟動時好幾條路徑同時第一次載入，vitest 對被 mock 的模組會偶爾給到真的那一份。
let dbModule: Promise<typeof import('@/db')> | undefined

async function privateDb(): Promise<SqlDb> {
  const { getDb } = await (dbModule ??= import('@/db'))
  const db = await getDb() as unknown as SqlDb
  let ready = schemaReady.get(db)
  if (!ready) {
    ready = db.execute(`create table if not exists ${TABLE} (key text primary key, value text not null)`)
    schemaReady.set(db, ready)
    ready.catch(() => schemaReady.delete(db))
  }
  await ready
  return db
}

async function readPrivate(db: SqlDb, key: string): Promise<unknown> {
  const rows = await db.select<Array<{ value: string }>>(`select value from ${TABLE} where key = $1`, [key])
  return rows.length ? JSON.parse(rows[0].value) : undefined
}

async function writePrivate(db: SqlDb, key: string, value: unknown): Promise<void> {
  if (value === undefined) await db.execute(`delete from ${TABLE} where key = $1`, [key])
  else {
    await db.execute(`insert into ${TABLE} (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`,
      [key, JSON.stringify(value)])
  }
}

/** 切成「只能留本機的研究部分」和「照舊放 store.json 的部分」；undefined＝那一邊沒有東西。 */
function split(key: string, value: unknown): { research: unknown, shared: unknown } {
  if (key === WHOLLY_RESEARCH_KEY) return { research: value ?? undefined, shared: undefined }
  const research = deviceLocalRemainder(key, value)
  return research === undefined ? { research, shared: value } : { research, shared: withoutDeviceLocalResearch(key, value) }
}

function join(key: string, research: unknown, shared: unknown): unknown {
  if (research === undefined) return shared
  return key === WHOLLY_RESEARCH_KEY ? research : keepDeviceLocalResearch(key, shared, research)
}

type Entry = Record<string, unknown>
const asList = (value: unknown) => Array.isArray(value) ? value as Entry[] : [value as Entry]

/**
 * 搬移時 store.json 又出現研究資料（上次清理沒存成功、還原舊備份、舊版寫進來的）：併進本機表。
 * 同一筆以本機表為準——store.json 裡的只可能一樣舊或更舊。
 */
function absorb(key: string, mine: unknown, legacy: unknown): unknown {
  if (mine === undefined) return legacy
  if (key === 'collectItems') {
    const ids = new Set(asList(mine).map(item => item.id))
    return [...asList(mine), ...asList(legacy).filter(item => !ids.has(item.id))]
  }
  if (key === WHOLLY_RESEARCH_KEY) {
    const identity = (entry: Entry) => typeof entry?.hash === 'string' ? entry.hash : JSON.stringify(entry)
    const seen = new Set(asList(mine).map(identity))
    return [...asList(mine), ...asList(legacy).filter(entry => !seen.has(identity(entry)))]
  }
  return { ...legacy as Entry, ...mine as Entry }
}

async function writeShared(store: SettingsStore, key: string, value: unknown): Promise<void> {
  if (value === undefined) await store.delete(key)
  else await store.set(key, value)
}

/** store.json 已清掉研究資料、但還沒確定寫到磁碟的 key。 */
const unsavedCleanups = new Set<string>()

async function read(store: SettingsStore, key: string): Promise<unknown> {
  const db = await privateDb()
  let mine = await readPrivate(db, key)
  const { research } = split(key, await store.get(key))
  if (research !== undefined) {
    // 順序不能反：本機表寫成功了，才從 store.json 拿掉。
    mine = absorb(key, mine, research)
    await writePrivate(db, key, mine)
    // 清掉之前重讀一次：中間可能有同步下載改過一般資料。
    await writeShared(store, key, split(key, await store.get(key)).shared)
    unsavedCleanups.add(key)
  }
  if (unsavedCleanups.has(key)) {
    // 本機表已經有完整一份，清理沒存成功不擋讀取（隔離流程自己的存檔失敗照樣 fail closed）；下次讀取再存一次。
    try {
      await store.save()
      unsavedCleanups.delete(key)
    } catch (error) {
      console.error(`[research-map] could not save store.json after moving ${key}:`, error)
    }
  }
  return join(key, mine, await store.get(key))
}

async function write(store: SettingsStore, key: string, value: unknown): Promise<void> {
  const { research, shared } = split(key, value)
  await writePrivate(await privateDb(), key, research)
  await writeShared(store, key, shared)
}

const queues = new Map<string, Promise<unknown>>()

/** 同一個 key 的讀（含搬移）和寫排隊做，不互相蓋掉。 */
function inTurn<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(operation, operation)
  queues.set(key, result.catch(() => undefined))
  return result
}

/** 包住 store.json：研究資料讀寫自動改走本機表，其他 key 原樣通過。 */
export function withDeviceLocalResearchStorage(store: SettingsStore) {
  return {
    get: (key: string): Promise<unknown> => RESEARCH_STORE_KEYS.includes(key)
      ? inTurn(key, () => read(store, key))
      : store.get(key),
    set: async (key: string, value: unknown): Promise<void> => {
      if (RESEARCH_STORE_KEYS.includes(key)) await inTurn(key, () => write(store, key, value))
      else await store.set(key, value)
    },
    save: async (): Promise<void> => { await store.save() },
  }
}

let pluginStore: Promise<typeof import('@tauri-apps/plugin-store')> | undefined

export async function loadResearchSafeStorage() {
  const { Store } = await (pluginStore ??= import('@tauri-apps/plugin-store'))
  return withDeviceLocalResearchStorage(await Store.load('store.json'))
}

/**
 * App 啟動就把留在 store.json 的研究資料搬走，不等使用者打開工作台：
 * 沒搬走之前退回舊版，舊版照樣讀得到。
 */
export async function migrateDeviceLocalResearch(): Promise<void> {
  const storage = await loadResearchSafeStorage()
  const results = await Promise.allSettled(RESEARCH_STORE_KEYS.map(key => storage.get(key)))
  const failed = results.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
}
