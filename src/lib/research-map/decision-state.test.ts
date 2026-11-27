import { describe, expect, it, vi } from 'vitest'
import type { OpRecord } from '@/lib/ops/types'
import { contentVersion } from '@/lib/ops/version'
import { actOnResearchStep, undoResearchStep, type DecisionDeps } from './decision-state'
import { commanderPublication } from './proposal.test-data'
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
    rebuildMoc: vi.fn(async () => undefined),
    now: () => 100,
  }
  return { deps, file, materializeDecision, materializeRemoval, submitStep, undoBatch, markMutation,
    publication: () => publication,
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
    await actOnResearchStep(scope, ref, 'reject', h.deps)
    expect(await actOnResearchStep(scope, ref, 'restore', h.deps)).toMatchObject({ status: 'pending' })
    expect(h.publication().steps[0]).toMatchObject({ status: 'pending', outboxState: 'pending', collectItemId: 'research:pub:s1:r1' })
    expect(h.submitStep).toHaveBeenCalledOnce()
  })

  it('terminal_or_removed_journal_is_never_recreated_by_outbox', async () => {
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
    expect(await undoResearchStep(scope, ref, h.deps)).toMatchObject({ status: 'conflict' })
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
