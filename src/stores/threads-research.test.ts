// ALMNC-96.8（P08）：對話裡的研究卡只能導向工作台，任何決定都不在這裡做。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProposalCardData } from '@/lib/threads/cards'
import { commanderPublication, researchCollectItem } from '@/lib/research-map/proposal.test-data'

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ get: async () => undefined, set: vi.fn(), save: vi.fn() }) },
}))
vi.mock('@/stores/chat', async () => {
  const { create } = await import('zustand')
  return { default: create(() => ({})) }
})

const useThreadsStore = (await import('./threads')).default
const useCollectStore = (await import('./collect')).default
const useDecideStore = (await import('./decide')).default
const useWorkbenchStore = (await import('./workbench')).default

const publication = commanderPublication({ vaultIdentity: 'custom:/vault' }, 'pub', 'run-1')
const item = researchCollectItem(publication, 's1')
const proposalId = item.proposals[0].id
const key = `collect:${item.id}:${proposalId}`
const card: ProposalCardData = {
  type: 'proposal', id: `${item.id}:${proposalId}`, kind: 'note', title: '步行與心血管風險', status: 'wait',
  source: { itemId: item.id, proposalId },
}
const spies = () => {
  const state = useCollectStore.getState()
  const calls = { accept: vi.fn(), reject: vi.fn(), undo: vi.fn(), restore: vi.fn() }
  useCollectStore.setState(calls as never)
  return { calls, restore: () => useCollectStore.setState({ accept: state.accept, reject: state.reject, undo: state.undo, restore: state.restore }) }
}

beforeEach(() => {
  useCollectStore.setState({ items: [structuredClone(item)] })
  useThreadsStore.setState({ cards: {}, visible: true })
  useDecideStore.setState({ visible: false, selected: null })
  useWorkbenchStore.setState({ tab: 'sources', filter: 'source', cursor: null, expanded: null })
  useThreadsStore.getState().attachCard(5, structuredClone(card))
})

const expectWorkbench = () => {
  expect(useDecideStore.getState()).toMatchObject({ visible: true, selected: key })
  expect(useWorkbenchStore.getState()).toMatchObject({ tab: 'review', filter: 'all', cursor: key, expanded: key })
  expect(useThreadsStore.getState().visible).toBe(false)
}

describe('對話裡的研究卡', () => {
  it('chat_card_for_research_only_opens_workbench', async () => {
    // 掛上對話時研究參照原樣保留。
    expect(useThreadsStore.getState().cards[5][0]).toEqual(card)
    const { calls, restore } = spies()
    for (const action of ['accept', 'discuss'] as const) {
      useDecideStore.setState({ visible: false, selected: null })
      useThreadsStore.setState({ visible: true })
      await useThreadsStore.getState().actOnCard(5, card.id, action)
      expectWorkbench()
    }
    expect(calls.accept).not.toHaveBeenCalled()
    expect(useThreadsStore.getState().cards[5][0]).toEqual(card)
    restore()
  })

  it('chat_research_reject_does_not_apply_local_card_action', async () => {
    const { calls, restore } = spies()
    for (const action of ['reject', 'undo'] as const) {
      await useThreadsStore.getState().actOnCard(5, card.id, action)
      expectWorkbench()
    }
    expect(Object.values(calls).flatMap(call => call.mock.calls)).toEqual([])
    expect(useThreadsStore.getState().cards[5][0]).toMatchObject({ status: 'wait' })
    expect(useCollectStore.getState().items[0].proposals[0].status).toBe('wait')
    restore()

    // 找不到對應收集項目的研究參照（被清掉或隔離）也不能當一般卡改本地狀態。
    useCollectStore.setState({ items: [] })
    await useThreadsStore.getState().actOnCard(5, card.id, 'reject')
    expect(useThreadsStore.getState().cards[5][0]).toMatchObject({ status: 'wait' })
    // 卡片參照只剩收集項目帶研究 metadata（id 不是命名空間）時同樣只導向工作台。
    const odd: ProposalCardData = { ...card, id: 'odd', source: { itemId: 'capture-1', proposalId: 'p1' } }
    useCollectStore.setState({ items: [{ ...structuredClone(item), id: 'capture-1', proposals: [{ ...item.proposals[0], id: 'p1' }] }] })
    useThreadsStore.getState().attachCard(5, odd)
    await useThreadsStore.getState().actOnCard(5, 'odd', 'reject')
    expect(useThreadsStore.getState().cards[5].find(entry => entry.id === 'odd')).toMatchObject({ status: 'wait' })
    expect(useCollectStore.getState().items[0].proposals[0].status).toBe('wait')
  })
})
