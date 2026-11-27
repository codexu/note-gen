import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProposalCardData } from '@/lib/threads/cards'
import { commanderPublication, researchCollectItem } from '@/lib/research-map/proposal.test-data'
import type { WorkbenchCard } from '@/lib/workbench/cards'
import type { DecideItem } from './project'

const fake = vi.hoisted(() => ({
  acceptResearchCard: vi.fn(async () => ({ path: 'notes/a.md', undo: async () => true })), open: vi.fn(), write: vi.fn(),
}))
vi.mock('@/lib/research-map/publication-runtime', () => ({ acceptResearchCard: fake.acceptResearchCard }))
vi.mock('@/lib/research-map/open-workbench', async original => ({
  ...await original<typeof import('@/lib/research-map/open-workbench')>(), openResearchInWorkbench: fake.open,
}))
vi.mock('@/lib/daily/note-io', async original => ({ ...await original<typeof import('@/lib/daily/note-io')>(), writeNote: fake.write }))
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: async () => ({ get: async () => undefined, set: vi.fn(), save: vi.fn() }) } }))
vi.mock('@/stores/chat', async () => {
  const { create } = await import('zustand')
  return { default: create(() => ({})) }
})

// 依序載入：這幾個模組互相 import，用 Promise.all 會卡住。
const { acceptDecision } = await import('./actions')
const useCollectStore = (await import('@/stores/collect')).default
const useThreadsStore = (await import('@/stores/threads')).default
const { acceptBatchCard } = await import('@/lib/workbench/actions')
const { agentTaskCenter, applyTaskDraft, applyTaskDraftsInBulk } = await import('@/lib/agent-tasks')

const publication = commanderPublication({ vaultIdentity: 'vault' }, 'pub', 'run')
const collectItem = researchCollectItem(publication, 's1')
const proposal = collectItem.proposals[0]
const research: DecideItem = {
  key: `collect:${collectItem.id}:${proposal.id}`, source: 'collect', kind: 'note', title: '研究', origin: '', summary: '', when: '', at: 0,
  preview: { type: 'newNote', diff: { context: [], removed: [], added: [], hidden: 0 } }, duplicates: [], status: 'wait',
  ref: { source: 'collect', itemId: collectItem.id, proposalId: proposal.id },
  research: proposal.research,
}

beforeEach(() => {
  fake.acceptResearchCard.mockClear(); fake.open.mockClear(); fake.write.mockClear()
  useCollectStore.setState({ items: [structuredClone(collectItem)] })
})

describe('research decision surface', () => {
  it('collect_chat_and_task_bulk_cannot_accept_research', async () => {
    // 預設與其他頁面。
    await expect(acceptDecision(research)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    await expect(acceptDecision(research, { surface: 'other', ops: { actor: 'commander' } })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    // 收集頁（單筆與全部接受都走 store.accept）。
    await expect(useCollectStore.getState().accept(collectItem.id, proposal.id)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    // 對話裡的卡：只導向工作台。
    const card: ProposalCardData = { type: 'proposal', id: `${collectItem.id}:${proposal.id}`, kind: 'note', title: '研究', status: 'wait',
      source: { itemId: collectItem.id, proposalId: proposal.id } }
    useThreadsStore.getState().attachCard(5, card)
    await useThreadsStore.getState().actOnCard(5, card.id, 'accept')
    expect(fake.open).toHaveBeenCalledWith(research.key)
    // 工作台的「全部接受」批次：研究項目一律失敗，不寫入。
    const batch = await acceptBatchCard({ key: 'batch', kind: 'batch', batch: [research] } as unknown as WorkbenchCard)
    expect(batch.accepted).toEqual([])
    expect(batch.failed).toHaveLength(1)
    // 任務中心：research 任務的單筆與整批套用都拒絕。
    const spy = vi.spyOn(agentTaskCenter, 'get').mockReturnValue({ id: 't', kind: 'research', drafts: [] } as never)
    await expect(applyTaskDraft('t', 'd')).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    await expect(applyTaskDraftsInBulk('t')).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    spy.mockRestore()
    expect(fake.acceptResearchCard).not.toHaveBeenCalled()
    expect(fake.write).not.toHaveBeenCalled()
    expect(useCollectStore.getState().items[0].proposals[0].status).toBe('wait')
  })

  it('workbench_dispatches_research_with_op_context', async () => {
    const ops = { actor: 'commander' as const, batchId: 'batch', proposalId: research.key }
    await expect(acceptDecision(research, { surface: 'workbench', ops })).resolves.toMatchObject({ path: 'notes/a.md' })
    expect(fake.acceptResearchCard).toHaveBeenCalledWith(research.research, ops)
  })

  it('unexpected_research_duplicate_is_not_silently_rejected', async () => {
    const item: DecideItem = { ...research, research: undefined, ref: { source: 'collect', itemId: 'ordinary', proposalId: 'p' }, duplicates: [research.ref] }
    await expect(acceptDecision(item, { surface: 'workbench' })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    expect(useCollectStore.getState().items[0].proposals[0].status).toBe('wait')
  })
})
