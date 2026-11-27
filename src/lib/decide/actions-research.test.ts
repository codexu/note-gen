import { describe, expect, it, vi } from 'vitest'
import type { DecideItem } from './project'

const acceptResearchCard = vi.hoisted(() => vi.fn(async () => ({ path: 'notes/a.md', undo: async () => true })))
vi.mock('@/lib/research-map/publication-runtime', () => ({ acceptResearchCard }))
import { acceptDecision } from './actions'

const research: DecideItem = {
  key: 'collect:research:pub:step:r0:research:pub:step:r0:proposal', source: 'collect', kind: 'note', title: '研究', origin: '', summary: '', when: '', at: 0,
  preview: { type: 'newNote', diff: { context: [], removed: [], added: [], hidden: 0 } }, duplicates: [], status: 'wait',
  ref: { source: 'collect', itemId: 'research:pub:step:r0', proposalId: 'research:pub:step:r0:proposal' },
  research: { version: 1, scope: { vaultIdentity: 'vault' }, publicationId: 'pub', stepId: 'step', publicationRevision: 0, evidenceIds: [] },
}

describe('research decision surface', () => {
  it('collect_chat_and_task_bulk_cannot_accept_research', async () => {
    await expect(acceptDecision(research)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    await expect(acceptDecision(research, { surface: 'other', ops: { actor: 'commander' } })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    expect(acceptResearchCard).not.toHaveBeenCalled()
  })

  it('workbench_dispatches_research_with_op_context', async () => {
    const ops = { actor: 'commander' as const, batchId: 'batch', proposalId: research.key }
    await expect(acceptDecision(research, { surface: 'workbench', ops })).resolves.toMatchObject({ path: 'notes/a.md' })
    expect(acceptResearchCard).toHaveBeenCalledWith(research.research, ops)
  })

  it('unexpected_research_duplicate_is_not_silently_rejected', async () => {
    const item: DecideItem = { ...research, research: undefined, ref: { source: 'collect', itemId: 'ordinary', proposalId: 'p' }, duplicates: [research.ref] }
    await expect(acceptDecision(item, { surface: 'workbench' })).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
  })
})
