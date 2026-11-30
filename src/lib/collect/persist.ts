// Fork（almanac ALMNC-10）：收集項目與提案的保存。
// 保存的是「收集」這個來源自己的狀態（還沒收下的提案關頁、重開後還在），等你定只讀它、不複製。
// 放在 store.json 的 collectItems：資料小、和其他 fork 設定（新介面開關、首頁卡片）同一處、Tauri 已有權限。
// 例外（ALMNC-102）：研究卡和隔離區改存本機 note.db，經 lib/research-map/local-storage 讀寫，不落在 store.json。
import { isId } from '@/lib/v3-model/identity'
import { isoWeekKey } from '@/lib/review/settings'
import { toDateKey } from '@/lib/daily/format'
import { isSlotTarget } from '@/lib/timeslots/model'
import { NOTE_TYPES } from '@/lib/v3-model/note'
import { hashText } from '@/lib/ops/version'
import { isResearchId, isResearchProposal, parseResearchItemId, researchProposalProblem, stableStringify } from '@/lib/research-map/proposal-adapter'
import type { CollectInput, FileChange, Proposal, SplitSource } from './types'

export const COLLECT_ITEMS_KEY = 'collectItems'
/** Fork（almanac ALMNC-96.8）：讀不懂的研究資料原封不動收在這裡（清掉之前一定先存好）。 */
export const RESEARCH_QUARANTINE_KEY = 'researchQuarantineV1'

export interface ResearchQuarantineEntry {
  /** raw 的指紋；同一份壞資料只收一次。 */
  hash: string
  reason: string
  quarantinedAt: number
  itemId: string
  /** 看得出是哪個 journal 步驟時才有（用來把步驟標成待維修）。 */
  publicationId?: string
  stepId?: string
  /** 原始的收集項目（只含被隔離的提案）。 */
  raw: unknown
}

/**
 * 隔離資料沒有存成功。這時不能發布清掉壞資料的清單，也不能覆寫 collectItems：呼叫端要讓整個收集保持未就緒（可重試）。
 */
export class CollectQuarantineError extends Error {
  constructor(cause?: unknown) {
    super('COLLECT_QUARANTINE_NOT_SAVED', { cause })
    this.name = 'CollectQuarantineError'
  }
}
/** 全部處理完的項目保留多久（毫秒）；沒處理完的一直留著。 */
export const DECIDED_KEEP_MS = 3 * 86_400_000

type Status = 'wait' | 'ok' | 'no'

export interface PersistedProposal extends Proposal {
  status: Status
  /** 只留寫入的檔案路徑；復原資料（整份日誌前後內容）重開後不留，所以重開後不能再復原。 */
  result?: { path: string }
}

export interface PersistedItem {
  id: string
  input: CollectInput
  createdAt: number
  state: 'ready'
  source?: SplitSource
  proposals: PersistedProposal[]
  recordId?: number
}

interface ItemLike {
  id: string
  input: CollectInput
  createdAt: number
  state: 'reading' | 'ready'
  source?: SplitSource
  proposals: Array<Proposal & { status: Status, result?: { path: string } }>
  recordId?: number
}

/** 存檔前：只存拆完的項目，圖片資料網址（可能很大）不存。 */
export function serializeItems(items: readonly ItemLike[]): PersistedItem[] {
  return items.filter(item => item.state === 'ready').map(item => ({
    id: item.id,
    input: { kind: item.input.kind, text: item.input.text, name: item.input.name },
    createdAt: item.createdAt,
    state: 'ready',
    source: item.source,
    recordId: item.recordId,
    proposals: item.proposals.map(proposal => ({
      id: proposal.id, kind: proposal.kind, title: proposal.title, body: proposal.body,
      due: proposal.due, time: proposal.time, tags: [...proposal.tags],
      ...(proposal.slot ? { slot: proposal.slot } : {}),
      ...(proposal.conversationId !== undefined ? { conversationId: proposal.conversationId } : {}),
      // Fork（almanac ALMNC-85.2）：V3 同步帶來的跨裝置對話編號（本機還沒有這段對話時只有它，M2）。
      ...(typeof proposal.conversationSyncId === 'string' ? { conversationSyncId: proposal.conversationSyncId } : {}),
      ...(proposal.previousProposalId ? { previousProposalId: proposal.previousProposalId } : {}),
      ...(proposal.folder !== undefined ? { folder: proposal.folder } : {}),
      ...(proposal.suggested ? { suggested: { ...proposal.suggested } } : {}),
      ...commanderFields(proposal),
      // Fork（almanac ALMNC-90／96.9）：萃取提案連回紀錄筆記的 related。
      ...(proposal.related?.length ? { related: [...proposal.related] } : {}),
      ...(proposal.change ? { change: { ...proposal.change, args: { ...proposal.change.args } } } : {}),
      ...(proposal.edits ? { edits: proposal.edits } : {}),
      ...(proposal.domainEdits ? { domainEdits: proposal.domainEdits } : {}),
      ...(proposal.membershipTransfers ? { membershipTransfers: proposal.membershipTransfers.map(item => ({ ...item })) } : {}),
      ...(proposal.memoryEdits ? { memoryEdits: proposal.memoryEdits } : {}),
      ...(proposal.card ? { card: proposal.card } : {}),
      ...(proposal.cleanup ? { cleanup: proposal.cleanup } : {}),
      ...(proposal.mocBranch ? { mocBranch: proposal.mocBranch } : {}),
      ...(proposal.mocReview ? { mocReview: proposal.mocReview } : {}),
      ...(proposal.review ? { review: proposal.review } : {}),
      // Fork（almanac ALMNC-96.8）：研究記號原樣寫出（有哪個寫哪個）；少寫任何一個，讀回時整則會被隔離。
      ...(proposal.research !== undefined ? { research: structuredClone(proposal.research) } : {}),
      ...(proposal.researchReview !== undefined ? { researchReview: structuredClone(proposal.researchReview) } : {}),
      status: proposal.status,
      result: proposal.result ? { path: proposal.result.path } : undefined,
    })),
  }))
}

function isProposal(value: unknown): value is PersistedProposal {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return typeof p.id === 'string' && (p.kind === 'note' || p.kind === 'task' || p.kind === 'event')
    && typeof p.title === 'string' && typeof p.body === 'string' && typeof p.due === 'string' && typeof p.time === 'string'
    && (p.slot === undefined || (p.kind === 'event' && isSlotTarget(p.slot)))
    && (p.mocBranch === undefined || (p.kind === 'note' && readableMocBranch(p.mocBranch)))
    && Array.isArray(p.tags) && (p.status === 'wait' || p.status === 'ok' || p.status === 'no')
}

function readableMocBranch(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const branch = value as Record<string, unknown>
  if (typeof branch.mocId !== 'string' || !isId(branch.mocId, 'M')) return false
  if (branch.kind === 'merge') return true
  if (typeof branch.chapterId !== 'string' || !isId(branch.chapterId, 'C')) return false
  if (typeof branch.expectedTitle !== 'string' || !stringArray(branch.expectedEntries)) return false
  if (branch.kind === 'split') return true
  return branch.kind === 'split-page' && stringArray(branch.titles)?.length === 2 && Boolean(stringArray(branch.second)?.length)
}

// Fork（almanac ALMNC-54.6）：指揮官提案的來源資料源、筆記類型、領域、相關的人、專案與撰寫者。
// 存檔與讀檔共用：型別不對的欄位只丟那個欄位，提案本身留著。
type CommanderFields = Pick<Proposal, 'sourceIds' | 'noteType' | 'domains' | 'people' | 'project' | 'drafter'>
const DRAFTER_ROLES = ['commander', 'expert', 'secretary']
const COMMANDER_KEYS = ['sourceIds', 'noteType', 'domains', 'people', 'project', 'drafter'] as const

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  return items.length ? items : undefined
}

function commanderFields(raw: Record<string, unknown> | Proposal): CommanderFields {
  const value = raw as Record<string, unknown>
  const out: CommanderFields = {}
  const sourceIds = stringArray(value.sourceIds)
  if (sourceIds) out.sourceIds = sourceIds
  if (typeof value.noteType === 'string' && (NOTE_TYPES as readonly string[]).includes(value.noteType)) out.noteType = value.noteType as CommanderFields['noteType']
  const domains = stringArray(value.domains)
  if (domains) out.domains = domains
  const people = stringArray(value.people)
  if (people) out.people = people
  if (typeof value.project === 'string' && value.project.trim()) out.project = value.project
  const drafter = value.drafter as Record<string, unknown> | undefined
  if (drafter && typeof drafter === 'object' && typeof drafter.role === 'string' && DRAFTER_ROLES.includes(drafter.role)) {
    out.drafter = {
      role: drafter.role as NonNullable<CommanderFields['drafter']>['role'],
      ...(typeof drafter.agentId === 'string' && drafter.agentId ? { agentId: drafter.agentId } : {}),
    }
  }
  return out
}

// Fork（almanac ALMNC-54.7）：右側欄指揮官的檔案變更提案。欄位不齊（例如手動改壞 store.json）就丟掉整個 change，
// 提案留著也不能接受，所以連同提案一起丟（見 isProposal 之後的 filter）。
const CHANGE_KINDS = ['create', 'update', 'delete', 'move', 'copy', 'folder']

function fileChange(value: unknown): FileChange | undefined {
  if (!value || typeof value !== 'object') return undefined
  const c = value as Record<string, unknown>
  if (typeof c.toolName !== 'string' || !c.toolName || typeof c.path !== 'string' || !c.path) return undefined
  if (typeof c.kind !== 'string' || !CHANGE_KINDS.includes(c.kind) || typeof c.summary !== 'string') return undefined
  if (!c.args || typeof c.args !== 'object' || Array.isArray(c.args)) return undefined
  if (c.baseContent !== null && typeof c.baseContent !== 'string') return undefined
  return {
    toolName: c.toolName,
    args: { ...(c.args as Record<string, unknown>) },
    kind: c.kind as FileChange['kind'],
    path: c.path,
    ...(typeof c.targetPath === 'string' ? { targetPath: c.targetPath } : {}),
    ...(typeof c.content === 'string' ? { content: c.content } : {}),
    baseContent: c.baseContent as string | null,
    summary: c.summary,
  }
}

/** 有 change 欄位但讀不懂的提案：接受不了，整則丟掉。 */
function changeReadable(proposal: PersistedProposal): boolean {
  return (proposal as { change?: unknown }).change === undefined || fileChange(proposal.change) !== undefined
}

/** Fork（almanac ALMNC-54.5）：來源對話與取代關係型別不對時只丟那個欄位，提案本身留著。 */
function cleanLinks(proposal: PersistedProposal): PersistedProposal {
  const { conversationId, previousProposalId, change, folder, suggested, ...others } = proposal
  const rest: Record<string, unknown> = { ...others }
  for (const key of COMMANDER_KEYS) delete rest[key]
  const parsedChange = fileChange(change)
  return {
    ...(parsedChange ? { change: parsedChange } : {}),
    ...(rest as Omit<PersistedProposal, 'conversationId' | 'previousProposalId'>),
    ...rest,
    ...(typeof conversationId === 'number' && Number.isInteger(conversationId) ? { conversationId } : {}),
    ...(typeof previousProposalId === 'string' && previousProposalId ? { previousProposalId } : {}),
    // Fork（almanac ALMNC-54.21）：卡片上改過的存放位置；往上跳（..）的不收。
    ...(typeof folder === 'string' && !folder.split('/').includes('..') ? { folder } : {}),
    ...suggestedField(suggested),
    ...commanderFields(proposal),
  }
}

/** Fork（almanac ALMNC-69.2）：新增筆記的原建議（標題、位置）；型別不對就丟掉這個欄位。 */
function suggestedField(value: unknown): Pick<Proposal, 'suggested'> {
  if (!value || typeof value !== 'object') return {}
  const { title, folder } = value as Record<string, unknown>
  if (typeof title !== 'string' || !title || (folder !== undefined && typeof folder !== 'string')) return {}
  return { suggested: { title, ...(typeof folder === 'string' ? { folder } : {}) } }
}

/** 研究項目：命名空間 id、剛好一則完整且自我一致的研究提案、項目和提案 id 對得上。回傳讀不懂的原因。 */
function researchItemProblem(item: Record<string, unknown>): string | null {
  if (typeof item.id !== 'string' || !isResearchId(item.id)) return 'item-id'
  if (!Array.isArray(item.proposals) || item.proposals.length !== 1) return 'item-shape'
  const proposal = item.proposals[0] as unknown
  if (!isProposal(proposal)) return 'proposal-shape'
  const problem = researchProposalProblem(proposal)
  if (problem) return problem
  return proposal.id === `${item.id}:proposal` ? null : 'id-mismatch'
}

const hasResearchMark = (proposal: unknown) =>
  Boolean(proposal) && typeof proposal === 'object' && isResearchProposal(proposal as Record<string, unknown>)

function quarantineEntry(raw: Record<string, unknown>, reason: string, now: number): ResearchQuarantineEntry {
  const itemId = typeof raw.id === 'string' ? raw.id : ''
  const proposals = Array.isArray(raw.proposals) ? raw.proposals as Array<Record<string, unknown> | null> : []
  const ref = proposals.map(proposal => proposal?.research as Record<string, unknown> | undefined).find(Boolean)
  const target = parseResearchItemId(itemId)
    ?? (typeof ref?.publicationId === 'string' && typeof ref.stepId === 'string' ? { publicationId: ref.publicationId, stepId: ref.stepId } : null)
  return {
    hash: hashText(stableStringify(raw)), reason, quarantinedAt: now, itemId,
    ...(target ? { publicationId: target.publicationId, stepId: target.stepId } : {}),
    raw: structuredClone(raw),
  }
}

/**
 * 讀檔後分成可用的項目和要隔離的研究資料。壞掉的一般資料照舊丟掉；
 * 帶研究記號卻讀不懂的整則進 quarantined——絕不剝掉記號留成一般提案。
 */
export function parseCollectItemsWithQuarantine(value: unknown, now: number): { items: PersistedItem[], quarantined: ResearchQuarantineEntry[] } {
  const quarantined: ResearchQuarantineEntry[] = []
  if (!Array.isArray(value)) return { items: [], quarantined }
  const out: PersistedItem[] = []
  const today = toDateKey(new Date(now))
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    let item = raw as Record<string, unknown>
    const rawProposals: unknown[] = Array.isArray(item.proposals) ? item.proposals : []
    const researchItem = isResearchId(item.id) || (rawProposals.length === 1 && hasResearchMark(rawProposals[0]))
    if (researchItem) {
      const problem = researchItemProblem(item)
      if (problem) {
        quarantined.push(quarantineEntry(item, problem, now))
        continue
      }
    } else if (rawProposals.some(hasResearchMark)) {
      // 一般項目裡混進研究記號：研究提案只能自己一個項目，這一則整則隔離。
      for (const proposal of rawProposals.filter(hasResearchMark)) {
        quarantined.push(quarantineEntry({ ...item, proposals: [proposal] }, 'mixed-item', now))
      }
      const rest = rawProposals.filter(proposal => !hasResearchMark(proposal))
      if (!rest.length) continue
      item = { ...item, proposals: rest }
    }
    const input = item.input as Record<string, unknown> | undefined
    if (typeof item.id !== 'string' || typeof item.createdAt !== 'number' || !input || typeof input.text !== 'string') continue
    if (input.kind !== 'text' && input.kind !== 'link' && input.kind !== 'image' && input.kind !== 'file') continue
    // 研究提案上面已經整則驗過，原樣保留（不做逐欄清理）。
    const proposals = researchItem ? structuredClone(item.proposals as PersistedProposal[])
      : Array.isArray(item.proposals) ? item.proposals.filter(isProposal).filter(changeReadable).map(cleanLinks) : []
    const waiting = proposals.some(proposal => proposal.status === 'wait')
    if (proposals.length && proposals.every(proposal => proposal.slot && proposal.due < today)) continue
    const currentMocWeek = item.id.startsWith('cleanup:moc:') && item.id.endsWith(':' + isoWeekKey(new Date(now)))
    if (!waiting && !currentMocWeek && now - item.createdAt > DECIDED_KEEP_MS) continue
    out.push({
      id: item.id,
      input: { kind: input.kind, text: input.text, name: typeof input.name === 'string' ? input.name : undefined },
      createdAt: item.createdAt,
      state: 'ready',
      source: item.source === 'ai' || item.source === 'rules' ? item.source : undefined,
      recordId: typeof item.recordId === 'number' ? item.recordId : undefined,
      proposals,
    })
  }
  return { items: out, quarantined }
}

/** 讀檔後：丟掉壞資料與太舊且已處理完的項目。要保住隔離資料的呼叫端用 parseCollectItemsWithQuarantine（loadItems）。 */
export function parseItems(value: unknown, now: number): PersistedItem[] {
  return parseCollectItemsWithQuarantine(value, now).items
}

/** 新舊合併：以 id 為準，記憶體裡的（本次啟動才送進來的）優先，順序是新的在前。 */
export function mergeItems<T extends { id: string, createdAt: number }>(current: readonly T[], restored: readonly T[]): T[] {
  const ids = new Set(current.map(item => item.id))
  return [...current, ...restored.filter(item => !ids.has(item.id))].sort((a, b) => b.createdAt - a.createdAt)
}

export interface CollectStorage {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: unknown) => Promise<void>
  save: () => Promise<void>
}

const defaultStorage = async (): Promise<CollectStorage> =>
  (await import('@/lib/research-map/local-storage')).loadResearchSafeStorage()

/** 併進隔離區（同一份只收一次）。既有的值看不懂也留著，不覆蓋。 */
async function preserveQuarantine(store: CollectStorage, entries: ResearchQuarantineEntry[], now: number): Promise<void> {
  const stored = await store.get(RESEARCH_QUARANTINE_KEY)
  const kept = Array.isArray(stored) ? stored as ResearchQuarantineEntry[]
    : stored === undefined || stored === null ? []
      : [{ hash: hashText(stableStringify(stored)), reason: 'unreadable-quarantine', quarantinedAt: now, itemId: '', raw: stored }]
  const seen = new Set(kept.map(entry => entry.hash))
  const added = entries.filter(entry => !seen.has(entry.hash) && Boolean(seen.add(entry.hash)))
  // 沒有新的也要再存一次：上次可能只寫進記憶體、沒落到磁碟。
  await store.set(RESEARCH_QUARANTINE_KEY, [...kept, ...added])
  await store.save()
}

export async function loadQuarantine(storage?: CollectStorage): Promise<ResearchQuarantineEntry[]> {
  const store = storage ?? await defaultStorage()
  const stored = await store.get(RESEARCH_QUARANTINE_KEY)
  return Array.isArray(stored) ? stored as ResearchQuarantineEntry[] : []
}

/** 有壞掉的研究資料時，先把它存進隔離區才回傳清單；存不進去就丟 CollectQuarantineError，原本的 collectItems 不動。 */
export async function loadItems(now: number, storage?: CollectStorage): Promise<PersistedItem[]> {
  const store = storage ?? await defaultStorage()
  const { items, quarantined } = parseCollectItemsWithQuarantine(await store.get(COLLECT_ITEMS_KEY), now)
  if (quarantined.length) {
    try {
      await preserveQuarantine(store, quarantined, now)
    } catch (error) {
      throw new CollectQuarantineError(error)
    }
  }
  return items
}

export async function saveItems(items: readonly ItemLike[], storage?: CollectStorage): Promise<void> {
  const store = storage ?? await defaultStorage()
  await store.set(COLLECT_ITEMS_KEY, serializeItems(items))
  await store.save()
}
