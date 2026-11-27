// Fork（almanac ALMNC-8）：收集頁的狀態。做法同 Inbox、提示詞庫頁：同一時間只開一個全頁覆蓋層。
// 收集項目與提案保存在 store.json 的 collectItems（ALMNC-10：還沒收下的提案關頁、重開後還在，「等你定」才讀得到）；
// 收下的東西寫進筆記檔與今日日誌，不另開資料表。
import { create } from 'zustand'
import { askCollectModel } from '@/lib/collect/ai'
import { CollectQuarantineError, loadItems, mergeItems, saveItems, type PersistedItem } from '@/lib/collect/persist'
import {
  isResearchId, isResearchProposal, readResearchProposal, RESEARCH_CARD_CONFLICT, researchContentHash, researchProposalId,
  ResearchDecisionUnavailable,
} from '@/lib/research-map/proposal-adapter'
import { isResearchCollectItem } from '@/lib/research-map/device-local'
import type { ResearchCollectItem } from '@/lib/research-map/outbox'
import type { ResearchPublication } from '@/lib/research-map/types'
import { without } from '@/lib/research-map/without'
import { splitInput } from '@/lib/collect/split'
import { acceptProposal, undoAccepted, type AcceptResult } from '@/lib/collect/write'
import { collectLinkCandidate } from '@/lib/workbench/auto-accept-sources'
import { linkEditOf } from '@/lib/workbench/auto-accept'
import type { OpContext } from '@/lib/ops/types'
import { linkAcceptedOutputs } from '@/lib/commander/consolidate'

/** Fork（almanac ALMNC-69.3）：替資料源貼上日誌標籤（已經有的不動），貼完重讀資料源分頁。ALMNC-65.2：批次卡整批接受時只貼一次。 */
export async function applyJournalTag(sourceIds: readonly string[]): Promise<void> {
  const db = await import('@/db/v3-sources')
  for (const id of new Set(sourceIds)) await db.setSourceJournal(id, true)
  const { refreshSources } = await import('@/lib/workbench/actions')
  await refreshSources()
}
import type { CollectInput, Proposal, SplitSource } from '@/lib/collect/types'
import { setRecordsProcessed } from '@/lib/inbox/actions'
import { replacedProposalKeys } from '@/lib/proposals/trail'
import { retargetNewNote, type NewNoteTarget } from '@/lib/workbench/new-note'
import { useUiModeStore } from '@/lib/fork-ui'
import useDailySettingsStore from './daily-settings'
import useHomeStore from './home'
import useInboxStore from './inbox'
import usePromptLibraryStore from './prompt-library'
import useProposalTrailStore from './proposals'
import useSettingStore from './setting'

export type ProposalStatus = 'wait' | 'ok' | 'no'

export interface CaptureProposal extends Proposal {
  status: ProposalStatus
  result?: AcceptResult
}

export interface CaptureItem {
  id: string
  input: CollectInput
  createdAt: number
  state: 'reading' | 'ready'
  source?: SplitSource
  proposals: CaptureProposal[]
  /** 從 Inbox 拆進來的既有記錄；提案處理完時把它標成已整理。 */
  recordId?: number
  /** Fork（almanac ALMNC-96.8）：研究卡還沒確定存好、或撤回沒完成：只在記憶體，畫面與投影都不顯示。 */
  held?: boolean
}

interface CollectState {
  visible: boolean
  items: CaptureItem[]
  /**
   * Fork（almanac ALMNC-96.8／R5）：'quarantine'＝讀不懂的研究資料沒有存進隔離區。這時收集保持未就緒：
   * 不發布、不覆寫原本的 collectItems，畫面顯示錯誤與「重試」（再叫一次 hydrate）。
   */
  loadError: 'quarantine' | null
  /** 從 store.json 讀回保存的項目（只做一次；讀回前不寫檔，免得把還沒讀到的內容蓋掉）。 */
  hydrate: () => Promise<void>
  persist: () => Promise<void>
  show: () => void
  hide: () => void
  submit: (input: CollectInput, options?: { recordId?: number }) => Promise<void>
  /** Fork（almanac ALMNC-54.5）：conversationId＝這批提案來自哪段對話（沒有自帶的才補上）。 */
  addProposals: (id: string, origin: string, proposals: Proposal[], options?: { conversationId?: number, recordId?: number }) => Promise<void>
  /** journalTag: false＝這次不貼日誌標籤（ALMNC-65.2 批次卡整批接受，最後一起貼一次）。 */
  accept: (itemId: string, proposalId: string, options?: { journalTag?: boolean, ops?: OpContext }) => Promise<AcceptResult>
  reject: (itemId: string, proposalId: string) => void
  /** Fork（almanac ALMNC-54.8）：工作台「復原」放棄——把放棄的提案改回等你決定。 */
  restore: (itemId: string, proposalId: string) => void
  edit: (itemId: string, proposalId: string, patch: Partial<Pick<Proposal, 'title' | 'due' | 'time'>>) => void
  /** Fork（almanac ALMNC-54.21）：新增筆記的提案，接受前在工作台卡片上改標題與存放位置（lib/workbench/new-note.ts）。 */
  retarget: (itemId: string, proposalId: string, edit: NewNoteTarget, inboxFolder: string) => void
  undo: (itemId: string, proposalId: string) => Promise<boolean>
  /** Fork（almanac ALMNC-69.9）：寫入已由 ops 復原，把提案改回等你決定。 */
  reopen: (itemId: string, proposalId: string) => void
  remove: (itemId: string) => void
  /**
   * Fork（almanac ALMNC-85.2）：V3 同步套用別台的收集項目。記憶體裡的清單是唯一的寫入者（存檔照常由訂閱延遲寫回），
   * 畫面立即更新，之後本機操作存檔也不會把下載前的舊值寫回去（設計 6 風險 6）。
   * 本機已接受的提案保留它的接受結果（含復原資料），只要寫入的路徑跟遠端一樣。
   */
  applySync: (change: { upserts: readonly PersistedItem[], deletes: readonly string[] }) => Promise<void>
}

let itemCounter = 0
const submissions = new Map<string, Promise<void>>()
let hydration: Promise<void> | undefined
let persistReady = false
let pendingSave = Promise.resolve()
let persistTimer: ReturnType<typeof setTimeout> | undefined

function patchProposal(items: CaptureItem[], itemId: string, proposalId: string, patch: Partial<CaptureProposal>): CaptureItem[] {
  return items.map(item => item.id !== itemId ? item : {
    ...item,
    proposals: item.proposals.map(proposal => proposal.id === proposalId ? { ...proposal, ...patch } : proposal),
  })
}

export const COLLECT_NOT_READY = 'COLLECT_NOT_READY'
export const RESEARCH_SUBMIT_STOPPED = 'RESEARCH_SUBMIT_STOPPED'
/** 研究提案只能經研究的送出流程（publishResearchItem）進收集。 */
export const RESEARCH_CHANNEL_REQUIRED = 'RESEARCH_CHANNEL_REQUIRED'

/** Fork（almanac ALMNC-96.8）：研究項目（命名空間 id 或任何一則帶研究記號）。 */
export function isResearchItem(item: { id: string, proposals: Proposal[] } | undefined, itemId = item?.id): boolean {
  return isResearchId(itemId) || Boolean(item?.proposals.some(proposal => isResearchProposal(proposal)))
}

function decisionBlocked(items: CaptureItem[], itemId: string, proposalId: string): boolean {
  // 研究卡的任何決定都不走 collect 的一般方法。
  if (isResearchItem(items.find(item => item.id === itemId), itemId)) return true
  const key = `collect:${itemId}:${proposalId}`
  const entry = useProposalTrailStore.getState().trail[key]
  return Boolean(entry?.discussion || entry?.supersededBy || replacedProposalKeys(items).has(key))
}

const useCollectStore = create<CollectState>((set, get) => ({
  visible: false,
  items: [],
  loadError: null,
  show: () => {
    useHomeStore.getState().hide()
    useInboxStore.getState().hide()
    usePromptLibraryStore.getState().hide()
    set({ visible: true })
  },
  hide: () => set({ visible: false }),

  hydrate: () => hydration ??= loadItems(Date.now())
    .then(restored => {
      set(state => ({ items: mergeItems(state.items, restored as CaptureItem[]), loadError: null }))
      persistReady = true
    })
    .catch(error => {
      // 沒有 Tauri（瀏覽器預覽）或讀檔失敗：本次只放記憶體，也不寫檔
      hydration = undefined
      if (error instanceof CollectQuarantineError) {
        console.error('[collect] research quarantine could not be saved:', error)
        set({ loadError: 'quarantine' })
        return
      }
      console.debug('[collect] restore skipped:', error)
    }),

  persist: () => {
    if (!persistReady) return Promise.reject(new Error('Collect store is not loaded'))
    clearTimeout(persistTimer)
    const saved = pendingSave.then(async () => {
      await saveItems(get().items)
      // Fork（almanac ALMNC-85.2）：開了 V3 同步時排一次 almanac 同步（collectItems 已從設定同步移出）。
      const { notifyAlmanacLocalChange } = await import('@/lib/almanac-sync/notify')
      notifyAlmanacLocalChange('collect-items')
    })
    pendingSave = saved.catch(() => undefined)
    return saved
  },

  submit: async (input, options) => {
    if (get().loadError) throw new Error(COLLECT_NOT_READY)
    itemCounter += 1
    const id = `capture-${Date.now().toString(36)}-${itemCounter}`
    set(state => ({ items: [{ id, input, createdAt: Date.now(), state: 'reading', proposals: [], recordId: options?.recordId }, ...state.items] }))
    const { proposals, source } = await splitInput(input, new Date(), askCollectModel)
    set(state => ({
      items: state.items.map(item => item.id === id
        ? { ...item, state: 'ready', source, proposals: proposals.map(proposal => ({ ...proposal, status: 'wait' as const })) }
        : item),
    }))
  },

  addProposals: (id, origin, proposals, options) => {
    if (isResearchId(id) || proposals.some(proposal => isResearchProposal(proposal))) {
      return Promise.reject(new Error(RESEARCH_CHANNEL_REQUIRED))
    }
    if (get().loadError) return Promise.reject(new Error(COLLECT_NOT_READY))
    const pending = submissions.get(id)
    if (pending) return pending
    if (!proposals.length || get().items.some(item => item.id === id)) return Promise.resolve()

    const entries: CaptureProposal[] = proposals.map(proposal => ({
      ...proposal,
      ...(proposal.conversationId === undefined && options?.conversationId !== undefined ? { conversationId: options.conversationId } : {}),
      status: 'wait',
    }))
    const publish = () => set(state => state.items.some(item => item.id === id) ? state : {
      items: [{
        id,
        input: { kind: 'text', text: '', name: origin },
        createdAt: Date.now(),
        state: 'ready',
        source: 'ai',
        ...(options?.recordId !== undefined ? { recordId: options.recordId } : {}),
        proposals: entries,
      }, ...state.items],
    })

    const candidates = options?.recordId !== undefined ? [] : entries.flatMap((proposal, index) => {
      const candidate = collectLinkCandidate(id, proposal)
      const edit = candidate && linkEditOf(candidate)
      return edit ? [{ candidate, path: edit.path, index }] : []
    })
    if (!candidates.length) {
      publish()
      return Promise.resolve()
    }

    const workspace = useSettingStore.getState().workspacePath || ''
    const submission = (async () => {
      const { autoAcceptWorkspace, autoAcceptLink } = await import('@/lib/workbench/auto-accept-runtime')
      if (autoAcceptWorkspace() !== workspace) return
      for (const { candidate, path, index } of candidates) {
        if (await autoAcceptLink(candidate, workspace)) {
          entries[index] = { ...entries[index], status: 'ok', result: { path } }
        }
      }
    })().catch(error => console.debug('[collect] auto-accept unavailable:', error))
      .then(publish)
      .finally(() => { submissions.delete(id) })
    submissions.set(id, submission)
    return submission
  },

  accept: async (itemId, proposalId, options) => {
    const item = get().items.find(entry => entry.id === itemId)
    const proposal = item?.proposals.find(entry => entry.id === proposalId)
    if (isResearchItem(item, itemId)) throw new ResearchDecisionUnavailable()
    if (!item || !proposal || proposal.status !== 'wait' || decisionBlocked(get().items, itemId, proposalId)) throw new Error('proposal not found')
    await useDailySettingsStore.getState().initSettings()
    if (decisionBlocked(get().items, itemId, proposalId)) throw new Error('proposal is being revised or replaced')
    const result = await acceptProposal(proposal, { noteFolder: useDailySettingsStore.getState().inboxFolder, ...(options?.ops ? { ops: options.ops } : {}) })
    set(state => ({ items: patchProposal(state.items, itemId, proposalId, { status: 'ok', result }) }))
    // Fork（almanac ALMNC-54.6）：指揮官的提案接受、寫入之後才建立「資料源 → 產出」連結；筆記 frontmatter 的 sources 已同時寫好，
    // 連結表寫失敗也查得到來源（lib/v3-model/links.ts sourcesOfNote 取聯集），所以只記錯、不擋接受。
    if (proposal.sourceIds?.length) {
      await linkAcceptedOutputs(proposal, result).catch(error => console.error('[collect] source output link failed:', error))
    }
    // Fork（almanac ALMNC-69.3）：指揮官「判斷為日誌」隨 Scott 接受一起生效。寫失敗只記錯，不擋已經寫好的筆記。
    if (options?.journalTag !== false && proposal.journalTag && proposal.sourceIds?.length) {
      await applyJournalTag(proposal.sourceIds).catch(error => console.error('[collect] journal tag failed:', error))
    }
    // Fork（almanac ALMNC-54.12）：新筆記寫入後，負責的專家在背景比對同領域的類似筆記（發現時機 1）；不擋接受。
    if (proposal.kind === 'note' && !proposal.slot && !proposal.change && !proposal.edits?.length && !proposal.review && !proposal.mocBranch && result.path) {
      void import('@/lib/cleanup/runtime').then(module => module.checkAfterWrite(result.path, 'written')).catch(() => undefined)
    }
    if (item.recordId !== undefined) {
      const items = get().items
      const replaced = replacedProposalKeys(items)
      const { trail } = useProposalTrailStore.getState()
      const proposals = items.filter(entry => entry.recordId === item.recordId)
        .flatMap(entry => entry.proposals.filter(p => {
          const key = `collect:${entry.id}:${p.id}`
          return !replaced.has(key) && !trail[key]?.supersededBy
        }))
      if (proposals.every(entry => entry.status !== 'wait')) {
        const note = proposals.find(entry => entry.status === 'ok' && entry.kind === 'note')
        await setRecordsProcessed([item.recordId], note?.result?.path ?? null).catch(error => console.error('[collect] mark record processed failed:', error))
      }
    }
    return result
  },

  reject: (itemId, proposalId) => set(state => decisionBlocked(state.items, itemId, proposalId)
    ? state : { items: patchProposal(state.items, itemId, proposalId, { status: 'no' }) }),

  restore: (itemId, proposalId) => set(state => ({
    items: state.items.map(item => item.id !== itemId || isResearchItem(item) ? item : {
      ...item,
      proposals: item.proposals.map(proposal => proposal.id === proposalId && proposal.status === 'no' ? { ...proposal, status: 'wait' as const } : proposal),
    }),
  })),

  edit: (itemId, proposalId, patch) => set(state => isResearchItem(state.items.find(item => item.id === itemId), itemId)
    ? state : { items: patchProposal(state.items, itemId, proposalId, patch) }),
  retarget: (itemId, proposalId, edit, inboxFolder) => set(state => {
    const proposal = state.items.find(item => item.id === itemId)?.proposals.find(entry => entry.id === proposalId)
    if (!proposal || proposal.status !== 'wait' || isResearchProposal(proposal, itemId)) return state
    const next = retargetNewNote(proposal, edit, inboxFolder)
    return next === proposal ? state : { items: patchProposal(state.items, itemId, proposalId, next) }
  }),

  undo: async (itemId, proposalId) => {
    if (isResearchItem(get().items.find(entry => entry.id === itemId), itemId)) return false
    const proposal = get().items.find(entry => entry.id === itemId)?.proposals.find(entry => entry.id === proposalId)
    if (!proposal?.result) return false
    const undone = await undoAccepted(proposal.result)
    if (undone) set(state => ({ items: patchProposal(state.items, itemId, proposalId, { status: 'wait', result: undefined }) }))
    return undone
  },

  reopen: (itemId, proposalId) => set(state => isResearchItem(state.items.find(item => item.id === itemId), itemId)
    ? state : { items: patchProposal(state.items, itemId, proposalId, { status: 'wait', result: undefined }) }),

  // Fork（almanac ALMNC-96.8）：研究卡不能用公開的移除拿掉；撤回與清理走研究的送出流程。
  remove: itemId => set(state => ({ items: state.items.filter(item => item.id !== itemId || isResearchItem(item)) })),

  applySync: async change => {
    await get().hydrate()
    if (!persistReady) throw new Error('Collect store is not loaded')
    if (!change.upserts.length && !change.deletes.length) return
    set(state => {
      // Fork（almanac ALMNC-96）：研究項目只存這台。這裡是最後的寫入者：同步不能刪、不能蓋，也不能帶進研究項目。
      const removed = new Set(change.deletes)
      const incoming = new Map(change.upserts.filter(item => !isResearchCollectItem(item)).map(item => [item.id, item]))
      const items = state.items.filter(item => isResearchCollectItem(item) || !removed.has(item.id)).map(item => {
        const next = incoming.get(item.id)
        if (!next || isResearchCollectItem(item)) return item
        incoming.delete(item.id)
        const localProposals = new Map(item.proposals.map(proposal => [proposal.id, proposal]))
        return {
          ...item,
          ...next,
          state: 'ready' as const,
          proposals: next.proposals.map(proposal => {
            const local = localProposals.get(proposal.id)
            const result = local?.result && proposal.result?.path === local.result.path ? local.result : proposal.result as AcceptResult | undefined
            return { ...proposal, ...(result ? { result } : { result: undefined }) } as CaptureProposal
          }),
        }
      })
      const existing = new Set(items.map(item => item.id))
      const added = [...incoming.values()].filter(item => !existing.has(item.id)).map(item => ({ ...item, state: 'ready' as const, proposals: item.proposals as CaptureProposal[] }))
      return { items: mergeItems(items, added) }
    })
  },
}))

// 項目有變動就存檔（延遲 300 ms 合併連續變動）。
// Fork（almanac ALMNC-96.8）：研究卡的專用入口。只給研究的 outbox 用（lib/research-map/outbox.ts），不是 store 的公開動作。

/** 收集讀回來了、而且寫得進去；否則研究不能送出任何東西。 */
export async function readyCollect(): Promise<void> {
  await useCollectStore.getState().hydrate()
  if (!persistReady || useCollectStore.getState().loadError) throw new Error(COLLECT_NOT_READY)
}

export const findResearchProposal = (itemId: string): Proposal | null =>
  useCollectStore.getState().items.find(item => item.id === itemId)?.proposals[0] ?? null

function setHeld(itemId: string, held: boolean): void {
  useCollectStore.setState(state => ({
    items: state.items.map(item => item.id !== itemId ? item : held ? { ...item, held: true } : without(item, 'held')),
  }))
}

/** 扣住一張研究卡：留在記憶體但畫面與投影都不顯示。 */
export function holdResearchItem(itemId: string): void {
  if (isResearchId(itemId)) setHeld(itemId, true)
}

/**
 * 持久放進一張研究卡。回傳時已經存到磁碟才解除扣住；存檔失敗或 stillAllowed 不放行就丟錯，卡片維持扣住
 * （呼叫端先在 journal 記撤回，再 materializeResearchCollectStep 拿掉）。同 id 同內容可重送。
 */
export async function publishResearchItem(item: ResearchCollectItem, stillAllowed: () => Promise<boolean>): Promise<void> {
  await readyCollect()
  const [proposal] = item.proposals
  if (item.proposals.length !== 1 || !readResearchProposal(proposal) || proposal.id !== researchProposalId(item.id)) {
    throw new Error('RESEARCH_CARD_INVALID')
  }
  if (!await stillAllowed()) throw new Error(RESEARCH_SUBMIT_STOPPED)
  const existing = useCollectStore.getState().items.find(entry => entry.id === item.id)
  if (existing) {
    const [stored] = existing.proposals
    if (existing.proposals.length !== 1 || !stored || researchContentHash(stored) !== researchContentHash(proposal)) {
      throw new Error(RESEARCH_CARD_CONFLICT)
    }
  } else {
    useCollectStore.setState(state => ({ items: [{ ...structuredClone(item), held: true }, ...state.items] }))
  }
  await useCollectStore.getState().persist()
  if (!await stillAllowed()) {
    holdResearchItem(item.id)
    throw new Error(RESEARCH_SUBMIT_STOPPED)
  }
  setHeld(item.id, false)
}

/**
 * 依 journal 拿掉一張研究卡。只收 journal 已經記成撤回、被取代或移除的步驟——不能拿來改決定。
 * 存檔失敗時卡片放回記憶體並扣住，再丟出錯誤。
 */
export async function materializeResearchCollectStep(publication: ResearchPublication, stepId: string): Promise<void> {
  const step = publication.steps.find(entry => entry.id === stepId)
  if (!step?.collectItemId || !(step.outboxState === 'withdrawn' || step.status === 'superseded' || step.status === 'removed')) {
    throw new Error('RESEARCH_MATERIALIZE_REFUSED')
  }
  await readyCollect()
  const itemId = step.collectItemId
  const current = useCollectStore.getState().items.find(item => item.id === itemId)
  useCollectStore.setState(state => ({ items: state.items.filter(item => item.id !== itemId) }))
  try {
    await useCollectStore.getState().persist()
  } catch (error) {
    if (current) useCollectStore.setState(state => ({ items: [{ ...current, held: true }, ...state.items] }))
    throw error
  }
}

/** Journal is authoritative; this only mirrors a decided research card into collect's persisted view. */
export async function materializeResearchDecision(publication: ResearchPublication, stepId: string): Promise<void> {
  const step = publication.steps.find(entry => entry.id === stepId)
  if (!step?.collectItemId || !step.proposalId || step.outboxState !== 'submitted'
    || !['applied', 'rejected', 'undone'].includes(step.status)) throw new Error('RESEARCH_MATERIALIZE_REFUSED')
  await readyCollect()
  const status = step.status === 'applied' ? 'ok' : 'no'
  const item = useCollectStore.getState().items.find(entry => entry.id === step.collectItemId)
  // 已處理的卡三天後就從收集清掉：沒有可鏡像的卡不算失敗，也不補卡。
  if (!item) return
  if (!item.proposals.some(proposal => proposal.id === step.proposalId)) throw new Error('RESEARCH_CARD_MISSING')
  useCollectStore.setState(state => ({ items: patchProposal(state.items, step.collectItemId!, step.proposalId!, { status }) }))
  try {
    await useCollectStore.getState().persist()
  } catch (error) {
    holdResearchItem(step.collectItemId)
    throw error
  }
}

useCollectStore.subscribe((state, previous) => {
  if (!persistReady || state.items === previous.items) return
  clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    useCollectStore.getState().persist().catch(error => console.error('[collect] save failed:', error))
  }, 300)
})

// 其他全頁覆蓋層打開時收起收集頁；切回舊介面時也收起。
useHomeStore.subscribe((state, previous) => {
  if (state.visible && !previous.visible) useCollectStore.getState().hide()
})
useInboxStore.subscribe((state, previous) => {
  if (state.visible && !previous.visible) useCollectStore.getState().hide()
})
usePromptLibraryStore.subscribe((state, previous) => {
  if (state.visible && !previous.visible) useCollectStore.getState().hide()
})
useUiModeStore.subscribe((state) => {
  if (state.mode !== 'v3') useCollectStore.getState().hide()
})

export default useCollectStore
