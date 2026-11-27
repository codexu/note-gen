import { describe, expect, it, vi } from 'vitest'
import type { OpRecord } from '@/lib/ops/types'
import { commanderPublication } from './proposal.test-data'
import { reconcileResearchScope, type PublicationRecoveryDeps } from './recovery-publication'
import type { ResearchPublication, ResearchScope } from './types'

const scope: ResearchScope = { vaultIdentity: 'vault' }

function harness(content: string | null) {
  let publication: ResearchPublication = commanderPublication(scope, 'pub', 'run')
  const first = publication.steps[0]
  publication = { ...publication, steps: [{ ...first, status: 'applying', preparedPath: 'Inbox/research.md',
    preparedNoteId: 'N-20261127-000000-AAAA', batchId: 'batch', outboxState: 'submitted',
    submitReceipt: { collectItemId: first.collectItemId!, proposalId: first.proposalId!, submittedAt: 1 } }] }
  const file = new Map<string, string>()
  if (content !== null) file.set('Inbox/research.md', content)
  const write = vi.fn(async (_path: string, _scope: ResearchScope, _before: string | null, _after: string) => { throw new Error('RECOVERY_MUST_NOT_WRITE') })
  const recordOps = vi.fn(async () => [{ id: 'op-1', proposalId: `collect:${first.collectItemId}:${first.proposalId}` } as OpRecord])
  const materializeDecision = vi.fn(async () => undefined)
  let records: OpRecord[] = []
  const deps: PublicationRecoveryDeps = {
    repository: {
      getPublication: async () => structuredClone(publication),
      listExistingPublications: async () => [structuredClone(publication)],
      savePublication: async (_scope, next, expected) => {
        if (publication.revision !== expected) throw new Error('STALE_REVISION')
        publication = structuredClone(next)
      },
      getRun: async () => ({ input: { workspaceId: 'workspace' } }) as never,
      getWorkspace: async () => ({ id: 'workspace' }) as never,
    },
    currentScope: async () => scope,
    ready: () => true,
    read: async path => file.get(path) ?? null,
    write,
    reserveNote: vi.fn(async () => { throw new Error('RECOVERY_MUST_NOT_RESERVE') }),
    withResearchEditorMutation: async (_scope, _paths, operation) => operation(),
    markMutation: vi.fn(),
    listBatch: async () => records,
    recordOps,
    recordId: vi.fn(async () => undefined),
    linkSources: vi.fn(async () => undefined),
    materializeDecision,
    withMocChange: async operation => operation(),
    rebuildMoc: vi.fn(async () => undefined),
    mocPath: async () => null,
    newStepId: () => 'moc-step',
    submitStep: vi.fn(async () => undefined),
  }
  return { deps, file, write, recordOps, materializeDecision, publication: () => publication,
    setRecords: (value: OpRecord[]) => { records = value },
  }
}

describe('startup publication reconciliation', () => {
  it('file_written_but_journal_update_failed_reconciles_without_rewrite', async () => {
    const initial = harness(null)
    const after = initial.publication().steps[0].after!
    const h = harness(after)
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ applied: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('applied')
    expect(h.write).not.toHaveBeenCalled()
    expect(h.recordOps).toHaveBeenCalledOnce()
    expect(h.materializeDecision).toHaveBeenCalledOnce()
  })

  it('recovery_never_overwrites_an_unrelated_later_edit', async () => {
    const h = harness('a later archive rewrite')
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ conflicts: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('conflict')
    expect(h.file.get('Inbox/research.md')).toBe('a later archive rewrite')
    expect(h.write).not.toHaveBeenCalled()
  })

  it('prepared_but_not_written_remains_interrupted', async () => {
    const h = harness(null)
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ interrupted: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('interrupted')
    expect(h.write).not.toHaveBeenCalled()
  })

  it('undo_finished_before_journal_save_is_reconciled_once', async () => {
    const h = harness(null)
    h.setRecords([{ id: 'op-1', proposalId: `collect:${h.publication().steps[0].collectItemId}:${h.publication().steps[0].proposalId}`, undoneAt: 100 } as OpRecord])
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ undone: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('undone')
    expect(h.write).not.toHaveBeenCalled()
  })
})
