// Fork（almanac ALMNC-96）：研究 journal 只在這台裝置的 SQLite（research_* 表），第一版明訂不納入同步。
// 研究提案和它在 store.json 的紀錄（提案紀錄、先放著）也只能留在本機：任何同步路徑傳出時排除、收到時忽略，
// 也不因為遠端沒有就刪掉本機的。隔離區（researchQuarantineV1）整個 key 排除，見 config/sync-exclusions。
// V3 同步（lib/almanac-sync/tables/proposals）、收集 store 的同步入口、舊的設定同步共用這份判斷。
import { isResearchId, isResearchProposal, RESEARCH_ID_PREFIX } from './proposal-adapter'

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 工作台項目 key（collect:research:…）：提案紀錄、先放著用它當鍵。 */
export const isResearchCardKey = (key: unknown): boolean => typeof key === 'string' && key.startsWith(`collect:${RESEARCH_ID_PREFIX}`)

/** 研究收集項目：命名空間 id，或任何一則提案帶研究記號。 */
export function isResearchCollectItem(item: unknown): boolean {
  if (!isFields(item)) return false
  return isResearchId(item.id)
    || (Array.isArray(item.proposals) && item.proposals.some(proposal => isFields(proposal) && isResearchProposal(proposal)))
}

/** 研究卡自己的提案紀錄，或指向研究卡的取代紀錄（另一台沒有那張卡，收到只會讓舊提案消失）。 */
export function isResearchTrailEntry(key: string, entry: unknown): boolean {
  return isResearchCardKey(key) || (isFields(entry) && isResearchCardKey(entry.supersededBy))
}

// ---------- 舊的設定同步：整個 key 一起傳、但裡面混著研究資料的 store.json 值 ----------

interface MixedKey {
  /** 值的形狀是不是認得（清單或對照表）。 */
  readable(value: unknown): boolean
  /** 切成「只留本機的研究部分」和「可以同步的其他部分」。 */
  split(value: unknown): { research: unknown, shared: unknown, hasResearch: boolean }
  join(research: unknown, shared: unknown): unknown
  empty(): unknown
}

const createdAtOf = (item: unknown) => isFields(item) && typeof item.createdAt === 'number' ? item.createdAt : 0

const list: MixedKey = {
  readable: Array.isArray,
  split(value) {
    const items = value as unknown[]
    const research = items.filter(isResearchCollectItem)
    return { research, shared: items.filter(item => !isResearchCollectItem(item)), hasResearch: research.length > 0 }
  },
  // 和收集 store 一樣：新的在前。
  join: (research, shared) => [...research as unknown[], ...shared as unknown[]].sort((left, right) => createdAtOf(right) - createdAtOf(left)),
  empty: () => [],
}

function map(isResearch: (key: string, entry: unknown) => boolean): MixedKey {
  return {
    readable: isFields,
    split(value) {
      const entries = Object.entries(value as Fields)
      const research = entries.filter(([key, entry]) => isResearch(key, entry))
      return {
        research: Object.fromEntries(research),
        shared: Object.fromEntries(entries.filter(([key, entry]) => !isResearch(key, entry))),
        hasResearch: research.length > 0,
      }
    },
    join: (research, shared) => ({ ...shared as Fields, ...research as Fields }),
    empty: () => ({}),
  }
}

const MIXED_KEYS: Record<string, MixedKey | undefined> = {
  collectItems: list,
  proposalTrail: map(isResearchTrailEntry),
  workbenchAside: map(isResearchCardKey),
}

export const holdsDeviceLocalResearch = (key: string): boolean => Object.hasOwn(MIXED_KEYS, key)

/** 可以離開這台裝置的部分。 */
export function withoutDeviceLocalResearch(key: string, value: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  return mixed?.readable(value) ? mixed.split(value).shared : value
}

/** 過濾後什麼都不剩（比對快照時，空的和沒有這個 key 視為一樣）。 */
export function isEmptySharedValue(key: string, value: unknown): boolean {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  return Boolean(mixed?.readable(value)) && Object.keys(value as object).length === 0
}

/** 把同步來的值套到本機：研究部分一律用本機的，同步來的研究資料丟掉。 */
export function keepDeviceLocalResearch(key: string, incoming: unknown, local: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  if (!mixed) return incoming
  const mine = mixed.readable(local) ? mixed.split(local) : null
  // 同步來的值讀不懂：本機有研究資料就整個不動。
  if (!mixed.readable(incoming)) return mine?.hasResearch ? local : incoming
  const { shared } = mixed.split(incoming)
  return mine?.hasResearch ? mixed.join(mine.research, shared) : shared
}

/** 同步要刪掉這個 key 時還得留下的值；本機沒有研究資料就回 undefined（照刪）。 */
export function deviceLocalRemainder(key: string, local: unknown): unknown {
  const mixed = holdsDeviceLocalResearch(key) ? MIXED_KEYS[key] : undefined
  if (!mixed?.readable(local) || !mixed.split(local).hasResearch) return undefined
  return keepDeviceLocalResearch(key, mixed.empty(), local)
}
