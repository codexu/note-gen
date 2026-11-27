// ALMNC-96.9：工作台剛接受完的研究卡按 Z，研究功能不能用時要說「開啟研究功能」，不能說成換了筆記庫。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ available: true, reconciled: true, undoStep: vi.fn() }))
vi.mock('./publication', () => ({ publishResearchStep: async () => ({ status: 'applied', path: 'Inbox/research.md' }) }))
vi.mock('./decision-state', () => ({ actOnResearchStep: vi.fn(), undoResearchOps: vi.fn(), undoResearchStep: fake.undoStep }))
vi.mock('./proposal-runtime', () => ({
  researchProposalDeps: () => ({ repository: {}, currentScope: async () => ({ vaultIdentity: 'vault' }) }),
}))
vi.mock('./availability', () => ({ isResearchMapAvailableNow: () => fake.available }))
vi.mock('@/stores/research-map', () => ({
  currentResearchSettingsKey: () => 'key',
  researchProjectionContext: () => ({ reconciliationReady: fake.reconciled, currentResearchScope: { vaultIdentity: 'vault' } }),
  useResearchMapStore: { getState: () => ({}) },
}))

import { acceptResearchCard } from './publication-runtime'

const ref = { scope: { vaultIdentity: 'vault' }, publicationId: 'pub', stepId: 's1', publicationRevision: 1 }
const accept = () => acceptResearchCard(ref as Parameters<typeof acceptResearchCard>[0], { actor: 'commander' })

beforeEach(() => {
  fake.available = true
  fake.reconciled = true
  fake.undoStep.mockReset().mockResolvedValue({ status: 'undone' })
})

describe('immediate undo of an accepted research card', () => {
  it.each(['available', 'reconciled'] as const)('immediate_undo_refused_as_unavailable_when_not_%s', async flag => {
    const { undo } = await accept()
    fake[flag] = false
    await expect(undo!()).rejects.toThrow('RESEARCH_UNDO_UNAVAILABLE')
    expect(fake.undoStep).not.toHaveBeenCalled()
  })

  it('immediate_undo_goes_through_the_research_journal_when_available', async () => {
    const { undo } = await accept()
    expect(await undo!()).toBe(true)
    expect(fake.undoStep).toHaveBeenCalledOnce()
  })
})
