import { describe, expect, it, vi } from 'vitest'
import type { OpContext, OpRecord } from '@/lib/ops/types'
import { commanderPublication } from './proposal.test-data'
import { acceptResearchStep, type PublicationDeps } from './publication'
import type { ResearchPublication, ResearchScope } from './types'

const scope: ResearchScope = { vaultIdentity: 'vault' }

function harness() {
  let publication = commanderPublication(scope, 'pub', 'run')
  publication = { ...publication, steps: publication.steps.map(step => ({ ...step, outboxState: 'submitted', submitReceipt: { collectItemId: step.collectItemId!, proposalId: step.proposalId!, submittedAt: 1 } })) }
  const files = new Map<string, string>()
  const ops: OpContext = { actor: 'commander', batchId: 'batch', proposalId: `collect:${publication.steps[0].collectItemId}:${publication.steps[0].proposalId}` }
  const row = { id: 'op-1', batchId: 'batch', proposalId: ops.proposalId } as OpRecord
  const storedOps: OpRecord[] = []
  const reserveNote = vi.fn(async () => ({ id: 'N-20261127-000000-AAAA', path: 'Inbox/research.md' }))
  const write = vi.fn(async (path: string, _scope: ResearchScope, before: string | null, after: string) => {
    if ((files.get(path) ?? null) !== before) throw new Error('CONFLICT')
    files.set(path, after)
  })
  const recordOps = vi.fn(async () => { storedOps.push(row); return [row] })
  const linkSources = vi.fn(async () => undefined)
  const deps: PublicationDeps = {
    repository: {
      getPublication: async () => structuredClone(publication),
      savePublication: async (_scope, next, expected) => {
        if (publication.revision !== expected) throw new Error('STALE_REVISION')
        publication = structuredClone(next)
      },
      getRun: async () => ({ input: { workspaceId: 'workspace' } }) as never,
      getWorkspace: async () => ({ id: 'workspace' }) as never,
    },
    currentScope: async () => scope,
    ready: () => true,
    read: async path => files.get(path) ?? null,
    write,
    reserveNote,
    withResearchEditorMutation: async (_scope, _paths, operation) => operation(),
    markMutation: vi.fn(),
    listBatch: async () => [...storedOps],
    recordOps,
    recordId: vi.fn(async () => undefined),
    linkSources,
    materializeDecision: vi.fn(async () => undefined),
  }
  return { deps, files, ops, reserveNote, write, recordOps, linkSources, publication: () => publication }
}

describe('research publication note step', () => {
  it('double_accept_creates_exactly_one_note', async () => {
    const h = harness()
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('applied')
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('applied')
    expect(h.reserveNote).toHaveBeenCalledOnce()
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.recordOps).toHaveBeenCalledOnce()
    expect(h.publication().steps[0]).toMatchObject({ preparedNoteId: 'N-20261127-000000-AAAA', preparedPath: 'Inbox/research.md', status: 'applied', opIds: ['op-1'] })
  })

  it('file_written_but_journal_update_failed_reconciles_without_rewrite', async () => {
    const h = harness()
    const save = h.deps.repository.savePublication
    let failed = false
    h.deps.repository.savePublication = async (scope, publication, expected) => {
      if (expected === 1 && !failed) { failed = true; throw new Error('JOURNAL_FAILED') }
      return save(scope, publication, expected)
    }
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('JOURNAL_FAILED')
    expect(h.publication().steps[0]).toMatchObject({ status: 'partial', metadataPending: true })
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('applied')
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.recordOps).toHaveBeenCalledOnce()
  })

  it('ops_record_failure_is_not_reported_as_applied', async () => {
    const h = harness()
    h.recordOps.mockRejectedValueOnce(new Error('OPS_RECORD_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('OPS_RECORD_FAILED')
    expect(h.publication().steps[0].status).toBe('partial')
    expect(h.publication().steps[0].opIds).toEqual([])
  })

  it('reserved_n_before_file_write_survives_restart', async () => {
    const h = harness()
    h.write.mockRejectedValueOnce(new Error('INTERRUPTED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('INTERRUPTED')
    expect(h.publication().steps[0]).toMatchObject({ preparedNoteId: 'N-20261127-000000-AAAA', preparedPath: 'Inbox/research.md', status: 'applying' })
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    expect(h.reserveNote).toHaveBeenCalledOnce()
    expect(h.write).toHaveBeenCalledTimes(2)
  })

  it('source_output_link_retry_does_not_rewrite_note', async () => {
    const h = harness()
    h.linkSources.mockRejectedValueOnce(new Error('LINK_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('LINK_FAILED')
    expect(h.publication().steps[0].metadataPending).toBe(true)
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.recordOps).toHaveBeenCalledOnce()
    expect(h.linkSources).toHaveBeenCalledTimes(2)
  })

  it('recovery_never_overwrites_an_unrelated_later_edit', async () => {
    const h = harness()
    h.recordOps.mockRejectedValueOnce(new Error('OPS_RECORD_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow()
    h.files.set('Inbox/research.md', 'later edit')
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('conflict')
    expect(h.files.get('Inbox/research.md')).toBe('later edit')
    expect(h.write).toHaveBeenCalledOnce()
  })
})
