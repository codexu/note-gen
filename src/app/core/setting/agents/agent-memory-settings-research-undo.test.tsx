// ALMNC-96.9：活動紀錄復原研究 op 被拒絕時，只說拒絕的原因，不顯示一般的「復原失敗」或「已復原」。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen, waitFor } from '@/test/render-v3'
import type { ActivityEntry } from '@/lib/agent-memory'
import { ResearchUndoUnavailable } from '@/lib/research-map/publication-errors'
import en from '../../../../../messages/en.json'
import zh from '../../../../../messages/zh.json'
import zhTW from '../../../../../messages/zh-TW.json'

const fake = vi.hoisted(() => ({ toastError: vi.fn(), undoOp: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: fake.toastError }) }))
vi.mock('@/db/agent-memory', () => ({
  getAgentMemory: vi.fn(),
  writeAgentMemory: vi.fn(),
  getSharedContext: async () => ({ projects: [], weeklyFocus: [], people: [], updatedAt: 1, updatedBy: 'scott' }),
  saveSharedContext: vi.fn(),
  listActivity: async (): Promise<ActivityEntry[]> => [{
    id: 1, at: 1000, actorId: 'scott', actorRole: 'scott', action: 'created', targetLink: 'note:Inbox/research.md',
    source: { kind: 'proposal', ref: 'op:op-1' }, note: '研究筆記', opId: 'op-1', correctsId: null, archivedAt: null,
  } as ActivityEntry],
  listActivityActors: async () => [],
  getScottPreferences: async () => ({ content: '', updatedAt: 1 }),
  saveScottPreferences: vi.fn(),
}))
vi.mock('@/lib/ops/runtime', () => ({
  opUiStates: async () => new Map([['op-1', { state: 'undoable', batchSize: 1 }]]),
  undoOp: fake.undoOp,
  undoBatch: vi.fn(),
}))
vi.mock('@/lib/ops/domain-undo-runtime', () => ({
  proposalExpertForTarget: async () => null,
  removeProposalExpert: vi.fn(),
}))

import { AgentMemorySettings } from './agent-memory-settings'

beforeEach(() => {
  fake.toastError.mockReset()
  fake.undoOp.mockReset().mockRejectedValue(new ResearchUndoUnavailable())
})

describe('活動紀錄復原研究發表的變更', () => {
  it.each([['zh-TW', zhTW], ['en', en], ['zh', zh]] as const)('unavailable_research_undo_is_explained_in_activity_log（%s）', async (locale, messages) => {
    const { user } = renderV3(<AgentMemorySettings agents={[]} />, { locale })
    const button = await screen.findByRole('button', { name: messages.agents.memory.undo })
    await user.click(button)
    await waitFor(() => expect(fake.toastError).toHaveBeenCalledWith(messages.researchMap.proposal.publish.undoUnavailable))
    await waitFor(() => expect(button).toBeEnabled())
    expect(screen.queryByText(messages.agents.memory.undoFailed)).not.toBeInTheDocument()
    expect(screen.queryByText(messages.agents.memory.undoDone)).not.toBeInTheDocument()
  })
})
