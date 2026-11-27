// ALMNC-96.8（P08）：對話裡的研究卡只有「前往工作台」。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { commanderPublication, researchCollectItem } from '@/lib/research-map/proposal.test-data'
import useCollectStore from '@/stores/collect'
import useDecideStore from '@/stores/decide'
import useProposalTrailStore from '@/stores/proposals'
import useThreadsStore from '@/stores/threads'
import { ThreadMessageCards } from './thread-cards'

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ get: async () => undefined, set: async () => {}, save: async () => {} }) },
}))
vi.mock('@/stores/chat', async () => {
  const { create } = await import('zustand')
  return { default: create(() => ({ chats: [{ id: 5, conversationId: 3 }], conversations: [], currentConversationId: 3 })) }
})

const item = researchCollectItem(commanderPublication({ vaultIdentity: 'custom:/vault' }, 'pub', 'run-1'), 's1', Date.now())
const proposalId = item.proposals[0].id
const key = `collect:${item.id}:${proposalId}`

beforeEach(() => {
  useCollectStore.setState({ items: [structuredClone(item)] })
  useProposalTrailStore.setState({ trail: {} })
  useDecideStore.setState({ visible: false, selected: null })
  useThreadsStore.setState({ cards: {} })
  useThreadsStore.getState().attachCard(5, {
    type: 'proposal', id: `${item.id}:${proposalId}`, kind: 'note', title: '步行與心血管風險', status: 'wait',
    source: { itemId: item.id, proposalId },
  })
})

describe('對話裡的研究卡畫面', () => {
  it('chat_card_for_research_only_opens_workbench', async () => {
    const { user } = renderV3(<ThreadMessageCards chatId={5} />)
    expect(screen.getByText('步行與心血管風險')).toBeInTheDocument()
    expect(screen.getByText('研究提案只能在工作台處理。')).toBeInTheDocument()
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['前往工作台'])
    await user.click(screen.getByRole('button', { name: '前往工作台' }))
    expect(useDecideStore.getState()).toMatchObject({ visible: true, selected: key })
    expect(useThreadsStore.getState().cards[5][0]).toMatchObject({ status: 'wait' })
  })

  it('chat_research_reject_does_not_apply_local_card_action', () => {
    // 找不到對應的收集提案時也一樣：沒有接受、放棄、復原。
    useCollectStore.setState({ items: [] })
    renderV3(<ThreadMessageCards chatId={5} />)
    for (const name of ['接受', '放棄', '再次討論', '復原']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '前往工作台' })).toBeInTheDocument()
  })

  it('被新版取代的舊卡標明已被取代', () => {
    useProposalTrailStore.setState({ trail: { [key]: { supersededBy: 'collect:x:y' } } })
    renderV3(<ThreadMessageCards chatId={5} />)
    expect(screen.getByText('已被新版取代')).toBeInTheDocument()
  })
})
