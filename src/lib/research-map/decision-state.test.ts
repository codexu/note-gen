import { describe, expect, it, vi } from 'vitest'
import type { OpRecord } from '@/lib/ops/types'
import { contentVersion } from '@/lib/ops/version'
import { createOpsService } from '@/lib/ops/service'
import { createMemoryOpsIo, createMemoryOpsStore } from '@/lib/ops/testing'
import { snapshotInputs } from '@/lib/ops/refs'
import { UNDO_WINDOW_MS } from '@/lib/ops/types'
import { actOnResearchStep, undoResearchOps, undoResearchStep, type DecisionDeps } from './decision-state'
import { commanderPublication } from './proposal.test-data'
import { researchPublicationNotice } from './publication-errors'
import type { ResearchPublication, ResearchScope } from './types'

const scope: ResearchScope = { vaultIdentity: 'vault' }
const ref = { publicationId: 'pub', stepId: 's1', expectedRevision: 0 }

function harness() {
  let publication: ResearchPublication = commanderPublication(scope, 'pub', 'run')
  const first = publication.steps[0]
  publication = { ...publication, steps: [{ ...first, outboxState: 'submitted', submitReceipt: { collectItemId: first.collectItemId!, proposalId: first.proposalId!, submittedAt: 1 } }] }
  const file = new Map<string, string>()
  const materializeDecision = vi.fn(async () => undefined)
  const materializeRemoval = vi.fn(async () => undefined)
  const submitStep = vi.fn(async () => undefined)
  const undoBatch = vi.fn(async (): Promise<import('@/lib/ops/types').UndoResult> => ({ status: 'conflict', ops: [], files: [] }))
  const markMutation = vi.fn()
  const deps: DecisionDeps = {
    repository: {
      getPublication: async () => structuredClone(publication),
      savePublication: async (_scope, next, expected) => {
        if (publication.revision !== expected) throw new Error('STALE_REVISION')
        publication = structuredClone(next)
      },
    },
    currentScope: async () => scope,
    ready: () => true,
    materializeDecision, materializeRemoval, submitStep,
    withResearchEditorMutation: async (_scope, _paths, operation) => operation(),
    read: async path => file.get(path) ?? null,
    listBatch: async () => [{ id: 'op-1' } as OpRecord],
    undoBatch,
    markMutation,
    withMocChange: async operation => operation(),
    rebuildMoc: vi.fn(async () => undefined),
    now: () => 100,
  }
  return { deps, file, materializeDecision, materializeRemoval, submitStep, undoBatch, markMutation,
    publication: () => publication,
    setStep: (over: Partial<ResearchPublication['steps'][number]>) => { publication.steps[0] = { ...publication.steps[0], ...over } },
    addMembership: (status: ResearchPublication['steps'][number]['status']) => {
      publication.steps.push({ ...publication.steps[0], id: 'moc', type: 'moc.entry.add', status, dependsOn: ['s1'],
        collectItemId: 'research:pub:moc:r0', proposalId: 'research:pub:moc:r0:proposal', preparedPath: 'Domain.md', batchId: undefined, opIds: [] })
    },
    setApplied: () => {
      publication.steps[0] = { ...publication.steps[0], status: 'applied', preparedPath: 'notes/a.md', batchId: 'batch', opIds: ['op-1'],
        before: null, beforeHash: contentVersion(null), after: '# research', afterHash: contentVersion('# research') }
      file.set('notes/a.md', '# research')
    },
  }
}

describe('research journal decisions', () => {
  it('reject_writes_no_vault_files', async () => {
    const h = harness()
    expect(await actOnResearchStep(scope, ref, 'reject', h.deps)).toMatchObject({ status: 'rejected' })
    expect(h.publication().steps[0].status).toBe('rejected')
    expect(h.file.size).toBe(0)
    expect(h.materializeDecision).toHaveBeenCalledOnce()
  })

  it('restore_after_drop_revises_research_journal_first', async () => {
    const h = harness()
    let journalAtSubmit: ResearchPublication['steps'][number] | undefined
    h.submitStep.mockImplementationOnce(async () => { journalAtSubmit = structuredClone(h.publication().steps[0]) })
    await actOnResearchStep(scope, ref, 'reject', h.deps)
    expect(await actOnResearchStep(scope, ref, 'restore', h.deps)).toMatchObject({ status: 'pending' })
    expect(h.publication().steps[0]).toMatchObject({ status: 'pending', outboxState: 'pending', collectItemId: 'research:pub:s1:r1' })
    expect(h.submitStep).toHaveBeenCalledOnce()
    expect(journalAtSubmit).toMatchObject({ status: 'pending', outboxState: 'pending', collectItemId: 'research:pub:s1:r1' })
  })

  it('restore_after_an_abandoned_prepare_goes_back_to_the_reviewed_content', async () => {
    const h = harness()
    const reviewed = h.publication().steps[0].after!
    // 準備好（加了 N 編號）但沒寫成，之後拒絕再重開：不能帶著舊的 prepared 內容。
    h.setStep({ status: 'interrupted', reviewedAfter: reviewed, after: `---\nid: N-1\n---\n${reviewed}`, afterHash: contentVersion('x'),
      reviewedBefore: null, before: 'rebased', beforeHash: contentVersion('rebased'),
      preparedPath: 'notes/a.md', preparedNoteId: 'N-1', batchId: 'batch', membershipPending: true })
    await actOnResearchStep(scope, ref, 'reject', h.deps)
    await actOnResearchStep(scope, ref, 'restore', h.deps)
    expect(h.publication().steps[0]).toMatchObject({ status: 'pending', before: null, beforeHash: contentVersion(null), after: reviewed, afterHash: contentVersion(reviewed) })
    for (const key of ['reviewedBefore', 'reviewedAfter', 'preparedPath', 'preparedNoteId', 'batchId', 'membershipPending'] as const) {
      expect(h.publication().steps[0][key]).toBeUndefined()
    }
  })

  it('stuck_cards_can_be_dropped_only_when_nothing_was_written', async () => {
    for (const status of ['applying', 'interrupted', 'conflict'] as const) {
      const h = harness()
      h.setStep({ status, preparedPath: 'notes/a.md', afterHash: contentVersion('# research') })
      expect(await actOnResearchStep(scope, ref, 'reject', h.deps)).toMatchObject({ status: 'rejected' })
      expect(h.file.size).toBe(0)
    }
    for (const status of ['applying', 'partial', 'interrupted', 'applied'] as const) {
      const h = harness()
      h.setStep({ status, preparedPath: 'notes/a.md', afterHash: contentVersion('# research') })
      h.file.set('notes/a.md', '# research')
      await expect(actOnResearchStep(scope, ref, 'reject', h.deps)).rejects.toMatchObject({ code: 'STALE_REVISION' })
      expect(h.publication().steps[0].status).toBe(status)
    }
  })

  it('remove_refuses_a_step_that_wrote_but_has_not_finished', async () => {
    for (const status of ['applying', 'partial', 'interrupted'] as const) {
      const h = harness()
      h.setStep({ status, preparedPath: 'notes/a.md', afterHash: contentVersion('# research') })
      h.file.set('notes/a.md', '# research')
      await expect(actOnResearchStep(scope, ref, 'remove', h.deps)).rejects.toMatchObject({ code: 'STALE_REVISION' })
      expect(h.publication().steps[0].tombstone).toBeUndefined()
    }
  })

  it('rejecting_membership_keeps_the_note_applied_and_unattributed', async () => {
    const h = harness()
    h.setApplied()
    h.addMembership('pending')
    h.publication().steps[1] = { ...h.publication().steps[1], outboxState: 'submitted' }
    await actOnResearchStep(scope, { publicationId: 'pub', stepId: 'moc', expectedRevision: 0 }, 'reject', h.deps)
    expect(h.publication().steps.map(step => step.status)).toEqual(['applied', 'rejected'])
    expect(h.file.get('notes/a.md')).toBe('# research')
    expect(h.file.has('Domain.md')).toBe(false)
  })

  it('reject_and_undo_from_another_vault_change_nothing', async () => {
    const h = harness()
    h.deps.currentScope = async () => ({ vaultIdentity: 'other' })
    await expect(actOnResearchStep(scope, ref, 'reject', h.deps)).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
    h.setApplied()
    await expect(undoResearchStep(scope, ref, h.deps)).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
    expect(h.publication().revision).toBe(0)
    expect(h.undoBatch).not.toHaveBeenCalled()
  })

  it('note_undo_waits_until_its_membership_is_undone', async () => {
    for (const status of ['applying', 'partial', 'applied'] as const) {
      const h = harness()
      h.setApplied()
      h.addMembership(status)
      expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: 'dependent' })
      expect(h.undoBatch).not.toHaveBeenCalled()
      expect(h.publication().steps[0].status).toBe('applied')
    }
  })

  it('undoing_the_note_withdraws_its_undecided_membership_card', async () => {
    const h = harness()
    h.setApplied()
    h.setStep({ membershipPending: true })
    h.addMembership('pending')
    h.undoBatch.mockImplementationOnce(async () => { h.file.delete('notes/a.md'); return { status: 'undone' as const, ops: [] } })
    expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: 'undone' })
    expect(h.publication().steps[0]).toMatchObject({ status: 'undone', membershipPending: false })
    expect(h.publication().steps[1]).toMatchObject({ status: 'superseded', outboxState: 'withdrawn' })
    expect(h.materializeRemoval).toHaveBeenCalledWith(expect.anything(), 'moc')
  })

  it('undo_uses_the_shared_undo_window_and_keeps_sources_and_draft', async () => {
    const day = 86_400_000
    expect(UNDO_WINDOW_MS).toBe(30 * day)
    for (const [age, expected] of [[UNDO_WINDOW_MS - day, 'undone'], [UNDO_WINDOW_MS + 1, 'expired']] as const) {
      const h = harness()
      h.setApplied()
      const io = createMemoryOpsIo({ 'notes/a.md': '# research' })
      const store = createMemoryOpsStore()
      let clock = 1_000_000
      const service = createOpsService({ ...io, store, now: () => clock, newOpId: () => 'op-1' })
      await service.recordOps(snapshotInputs([{ path: 'notes/a.md', before: null, after: '# research' }]), { actor: 'commander', batchId: 'batch' })
      clock += age
      h.deps.listBatch = batchId => store.listBatch(batchId)
      h.deps.undoBatch = batchId => service.undoBatch(batchId)
      h.deps.read = async path => io.files[path] ?? null
      expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: expected })
      expect(h.publication().steps[0].status).toBe(expected === 'undone' ? 'undone' : 'applied')
      expect(io.files['notes/a.md']).toBe(expected === 'undone' ? undefined : '# research')
      // 只動這一步寫的檔：來源與整份出版紀錄都在。
      expect(h.publication().steps).toHaveLength(1)
    }
  })

  it('activity_log_op_resolves_to_the_exact_step_and_revision', async () => {
    const h = harness()
    h.setApplied()
    const op = { id: 'op-1', batchId: 'batch', proposalId: 'collect:research:pub:s1:r0:research:pub:s1:r0:proposal', undoneAt: null } as OpRecord
    await expect(undoResearchOps([op], h.deps)).rejects.toMatchObject({ status: 'conflict' })
    h.undoBatch.mockImplementationOnce(async () => { h.file.delete('notes/a.md'); return { status: 'undone' as const, ops: [] } })
    expect(await undoResearchOps([op], h.deps)).toMatchObject({ status: 'undone', ops: [{ id: 'op-1', undoneAt: 100 }] })
    expect(h.publication().steps[0].status).toBe('undone')
    // 舊版本的 op 不能復原到新版本的步驟上。
    const stale = harness()
    stale.setApplied()
    stale.setStep({ review: { ...stale.publication().steps[0].review!, itemRevision: 1 } })
    await expect(undoResearchOps([op], stale.deps)).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(stale.undoBatch).not.toHaveBeenCalled()
  })

  it('synced_research_op_without_a_local_journal_is_refused_as_missing', async () => {
    // V3 同步把 ops 帶到另一台，但研究 journal 不同步：要說找不到紀錄（不是「換了筆記庫」），而且什麼都不能寫。
    const h = harness()
    h.deps.repository.getPublication = async () => null
    const op = { id: 'op-1', batchId: 'batch', proposalId: 'collect:research:pub:s1:r0:research:pub:s1:r0:proposal', undoneAt: null } as OpRecord
    const error = await undoResearchOps([op], h.deps).catch(error => error)
    expect(error).toMatchObject({ name: 'ResearchUndoRefused', status: 'not-found' })
    expect(researchPublicationNotice(error)).toBe('publish.undoMissing')
    expect(h.undoBatch).not.toHaveBeenCalled()
    expect(h.markMutation).not.toHaveBeenCalled()
  })

  it('membership_undo_writes_inside_the_moc_queue_and_rebuilds_outside_it', async () => {
    const h = harness()
    h.setApplied()
    h.setStep({ type: 'moc.entry.add', review: { ...h.publication().steps[0].review!, notePath: '筆記/步行筆記.md' } })
    let queued = false
    h.deps.withMocChange = async operation => { queued = true; try { return await operation() } finally { queued = false } }
    h.undoBatch.mockImplementationOnce(async () => { expect(queued).toBe(true); h.file.delete('notes/a.md'); return { status: 'undone' as const, ops: [] } })
    h.deps.rebuildMoc = vi.fn(async () => { expect(queued).toBe(false) })
    await undoResearchStep(scope, ref, h.deps)
    expect(h.deps.rebuildMoc).toHaveBeenCalledExactlyOnceWith(['筆記/步行筆記.md'])
  })

  it('remove_writes_the_tombstone_before_dropping_the_card', async () => {
    const h = harness()
    await actOnResearchStep(scope, ref, 'remove', h.deps)
    expect(h.publication().steps[0]).toMatchObject({ status: 'removed', outboxState: 'withdrawn', tombstone: { removedAt: 100 } })
    expect(h.materializeRemoval).toHaveBeenCalledOnce()
    expect(h.submitStep).not.toHaveBeenCalled()
  })

  it('undo_after_later_edit_requires_review', async () => {
    const h = harness()
    h.setApplied()
    h.file.set('notes/a.md', 'later edit')
    // 就算反向操作會照做，後續編輯也不能讓它跑起來。
    h.undoBatch.mockImplementation(async () => { h.file.delete('notes/a.md'); return { status: 'undone' as const, ops: [] } })
    expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: 'conflict' })
    expect(h.undoBatch).not.toHaveBeenCalled()
    expect(h.publication().steps[0].status).toBe('applied')
    expect(h.file.get('notes/a.md')).toBe('later edit')
  })

  it('undo_marks_step_undone_without_reopening_stale_card', async () => {
    const h = harness()
    h.setApplied()
    h.undoBatch.mockImplementationOnce(async () => { h.file.delete('notes/a.md'); return { status: 'undone' as const, ops: [] } })
    expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: 'undone' })
    expect(h.publication().steps[0].status).toBe('undone')
    expect(h.materializeDecision).toHaveBeenCalledOnce()
    expect(h.submitStep).not.toHaveBeenCalled()
    expect(h.markMutation).toHaveBeenCalledWith('notes/a.md')
  })

  it('undo_file_mutation_is_marked_even_when_ops_finalization_fails', async () => {
    const h = harness()
    h.setApplied()
    h.undoBatch.mockImplementationOnce(async () => { h.file.delete('notes/a.md'); throw new Error('OPS_MARK_UNDONE_FAILED') })
    await expect(undoResearchStep(scope, ref, h.deps)).rejects.toThrow('OPS_MARK_UNDONE_FAILED')
    expect(h.markMutation).toHaveBeenCalledWith('notes/a.md')
    expect(h.publication().steps[0].status).toBe('applied')
  })
})
