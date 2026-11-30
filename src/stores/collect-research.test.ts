// ALMNC-96.8（P08）：研究卡不能走 collect 的一般決策方法；隔離資料存不進去時整個收集 fail closed（R5）。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Proposal } from '@/lib/collect/types'
import { commanderPublication, noteStep, researchCollectItem } from '@/lib/research-map/proposal.test-data'

const env = vi.hoisted(() => ({
  values: new Map<string, string>(), sets: [] as string[], failSave: false, writes: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => env.values.has(key) ? JSON.parse(env.values.get(key)!) : undefined,
      set: async (key: string, value: unknown) => { env.sets.push(key); env.values.set(key, JSON.stringify(value)) },
      delete: async (key: string) => env.values.delete(key),
      save: async () => { if (env.failSave) throw new Error('disk full') },
    }),
  },
}))
// ALMNC-102：研究資料存本機私有表（note.db），不在 store.json。
const privateDb = await vi.hoisted(async () => (await import('@/lib/research-map/local-storage.test-db')).createDeviceLocalTestDb())
vi.mock('@/db', () => ({ getDb: async () => privateDb.db, executeRecordTransaction: async () => { throw new Error('not used') } }))
vi.mock('@/lib/daily/note-io', () => ({
  noteExists: async () => false, readNote: async () => null, revealInFileTree: env.writes, writeNote: env.writes,
}))

const scope = { vaultIdentity: 'custom:/vault' }
const publication = commanderPublication(scope, 'pub', 'run-1', { steps: [noteStep('pub', 's1'), noteStep('pub', 's2', 'note.edit')] })
const CARD = researchCollectItem(publication, 's1', Date.now())
const ITEM = CARD.id
const PROPOSAL = CARD.proposals[0].id
const plain: Proposal = { id: 'p1', kind: 'task', title: '一般任務', body: '', due: '', time: '', tags: [] }

async function modules() {
  vi.resetModules()
  // 依序載入：這幾個模組彼此有循環相依，同時 import 會互相等住。
  const collect = await import('./collect')
  const actions = await import('@/lib/decide/actions')
  const write = await import('@/lib/collect/write')
  const project = await import('@/lib/decide/project')
  return { collect, actions, write, project, store: collect.default }
}

beforeEach(() => {
  env.values.clear()
  privateDb.clear()
  env.sets.length = 0
  env.failSave = false
  env.writes.mockClear()
})

describe('研究卡不走一般決策', () => {
  it('接受、放棄、復原、修改、改位置、重開、移除一律拒絕，卡片原封不動', async () => {
    const { store } = await modules()
    store.setState({ items: [structuredClone(CARD)] })
    const before = structuredClone(store.getState().items)
    const state = store.getState()
    await expect(state.accept(ITEM, PROPOSAL)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    state.reject(ITEM, PROPOSAL)
    state.restore(ITEM, PROPOSAL)
    state.edit(ITEM, PROPOSAL, { title: '改標題' })
    state.retarget(ITEM, PROPOSAL, { title: '改位置', folder: 'x' }, '收件')
    state.reopen(ITEM, PROPOSAL)
    expect(await state.undo(ITEM, PROPOSAL)).toBe(false)
    state.remove(ITEM)
    expect(store.getState().items).toEqual(before)
    expect(env.writes).not.toHaveBeenCalled()
  })

  it('決策與寫入的共用入口也拒絕研究提案', async () => {
    const { store, actions, write, project } = await modules()
    store.setState({ items: [structuredClone(CARD)] })
    const [item] = project.projectDecisions({
      items: store.getState().items, tasks: [], journal: null, currentResearchScope: scope, reconciliationReady: true,
    })
    await expect(actions.acceptDecision(item)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    await expect(actions.rejectDecision(item)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    await expect(write.acceptProposal(CARD.proposals[0], { noteFolder: '收件' })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    // 記號被剝掉、只剩命名空間 id 也一樣拒絕。
    await expect(write.acceptProposal({ ...plain, id: PROPOSAL }, { noteFolder: '收件' })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    expect(env.writes).not.toHaveBeenCalled()
    expect(store.getState().items[0].proposals[0].status).toBe('wait')
  })

  it('研究提案不能經 addProposals 進收集（只走研究的送出流程）', async () => {
    const { store } = await modules()
    await expect(store.getState().addProposals(ITEM, '指揮官', [CARD.proposals[0]])).rejects.toThrow('RESEARCH_CHANNEL_REQUIRED')
    await expect(store.getState().addProposals('batch', '指揮官', [plain, CARD.proposals[0]])).rejects.toThrow('RESEARCH_CHANNEL_REQUIRED')
    expect(store.getState().items).toEqual([])
  })
})

describe('R5：隔離資料存不進去時 fail closed', () => {
  const stored = () => {
    const bad = { ...structuredClone(CARD), proposals: [{ ...CARD.proposals[0], research: { ...CARD.proposals[0].research!, version: 2 } }] }
    const good = { id: 'capture-1', createdAt: Date.now(), state: 'ready', input: { kind: 'text', text: '原文' }, proposals: [{ ...plain, status: 'wait' }] }
    return JSON.stringify([bad, good])
  }

  it('collect 保持未就緒、研究與一般都不發布也不覆寫；顯示可重試的錯誤，重試成功才恢復', async () => {
    const original = stored()
    env.values.set('collectItems', original)
    env.failSave = true
    const { store, collect } = await modules()
    await store.getState().hydrate()

    expect(store.getState().loadError).toBe('quarantine')
    expect(store.getState().items).toEqual([])
    await expect(store.getState().addProposals('new-batch', '指揮官', [plain])).rejects.toThrow('COLLECT_NOT_READY')
    await expect(store.getState().submit({ kind: 'text', text: '新的收集' })).rejects.toThrow('COLLECT_NOT_READY')
    await expect(collect.publishResearchItem(CARD as never, async () => true)).rejects.toThrow('COLLECT_NOT_READY')
    await expect(store.getState().persist()).rejects.toThrow()
    expect(store.getState().items).toEqual([])
    // 原始資料一筆都沒少、沒被改過：研究那一筆原封不動搬到本機表，一般那一筆還在 store.json。
    const kept = [...privateDb.stored<unknown[]>('collectItems') ?? [], ...JSON.parse(env.values.get('collectItems')!) as unknown[]]
    expect(kept).toEqual(JSON.parse(original))

    // 重試時還是存不進去：維持錯誤狀態。
    await store.getState().hydrate()
    expect(store.getState().loadError).toBe('quarantine')

    env.failSave = false
    await store.getState().hydrate()
    expect(store.getState().loadError).toBeNull()
    expect(store.getState().items.map(item => item.id)).toEqual(['capture-1'])
    expect(privateDb.stored('researchQuarantineV1')).toHaveLength(1)
    expect(env.values.has('researchQuarantineV1')).toBe(false)
    await store.getState().addProposals('new-batch', '指揮官', [plain])
    await store.getState().persist()
    expect((JSON.parse(env.values.get('collectItems')!) as Array<{ id: string }>).map(item => item.id).sort()).toEqual(['capture-1', 'new-batch'])
  })

  it('其他讀取失敗（例如沒有 Tauri）照舊：不顯示隔離錯誤', async () => {
    env.values.set('collectItems', 'not json {')
    const { store } = await modules()
    await store.getState().hydrate()
    expect(store.getState().loadError).toBeNull()
  })
})
