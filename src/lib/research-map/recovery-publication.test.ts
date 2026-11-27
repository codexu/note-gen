import { describe, expect, it, vi } from 'vitest'
import type { OpRecord } from '@/lib/ops/types'
import { commanderPublication, membershipStep } from './proposal.test-data'
import { createOpsService } from '@/lib/ops/service'
import { createMemoryOpsIo, createMemoryOpsStore } from '@/lib/ops/testing'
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
  const write = vi.fn<PublicationRecoveryDeps['write']>(async () => { throw new Error('RECOVERY_MUST_NOT_WRITE') })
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
  const opsKey = `collect:${first.collectItemId}:${first.proposalId}`
  return { deps, file, write, recordOps, materializeDecision, publication: () => publication,
    setRecords: (value: OpRecord[]) => { records = value },
    setStep: (over: Partial<ResearchPublication['steps'][number]>) => { publication.steps[0] = { ...publication.steps[0], ...over } },
    record: (undoneAt: number | null) => ({ id: 'op-1', batchId: 'batch', proposalId: opsKey, undoneAt }) as OpRecord,
  }
}

const AFTER = () => harness(null).publication().steps[0].after!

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
    h.setStep({ status: 'applied', opIds: ['op-1'] })
    h.setRecords([h.record(100)])
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ undone: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('undone')
    const revision = h.publication().revision
    // 下一次啟動：已經是 undone 的步驟不再改版本。
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ undone: [] })
    expect(h.publication().revision).toBe(revision)
    expect(h.write).not.toHaveBeenCalled()
  })

  it('recovered_note_undo_also_withdraws_its_undecided_membership_card', async () => {
    const h = harness(null)
    h.setStep({ status: 'applied', opIds: ['op-1'], membershipPending: true })
    h.publication().steps.push(membershipStep('pub'))
    h.setRecords([h.record(100)])
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ undone: ['pub:s1'] })
    expect(h.publication().steps[0]).toMatchObject({ status: 'undone', membershipPending: false })
    expect(h.publication().steps[1]).toMatchObject({ status: 'superseded', outboxState: 'withdrawn' })
    expect(h.deps.submitStep).not.toHaveBeenCalled()
  })

  it('applied_step_edited_after_publication_stays_applied_at_boot', async () => {
    const h = harness(`${AFTER()}\n之後自己補的一段。\n`)
    h.setStep({ status: 'applied', opIds: ['op-1'] })
    h.setRecords([h.record(null)])
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ conflicts: [] })
    expect(h.publication().steps[0].status).toBe('applied')
    expect(h.publication().revision).toBe(0)
  })

  it('undone_ops_with_content_that_is_not_the_previous_version_is_a_conflict', async () => {
    for (const content of ['someone else wrote this', AFTER()]) {
      const h = harness(content)
      h.setStep({ status: 'applied', opIds: ['op-1'] })
      h.setRecords([h.record(100)])
      expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ conflicts: ['pub:s1'] })
      expect(h.publication().steps[0].status).toBe('conflict')
      expect(h.file.get('Inbox/research.md')).toBe(content)
      expect(h.write).not.toHaveBeenCalled()
    }
  })

  it('reverted_file_with_ops_still_applied_is_a_conflict_and_never_replayed', async () => {
    const h = harness(null)
    h.setStep({ status: 'applied', opIds: ['op-1'] })
    h.setRecords([h.record(null)])
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ conflicts: ['pub:s1'] })
    expect(h.publication().steps[0].status).toBe('conflict')
    expect(h.write).not.toHaveBeenCalled()
  })

  it('one_unreadable_step_does_not_block_the_rest_of_the_scope', async () => {
    const h = harness(AFTER())
    const first = h.publication().steps[0]
    h.publication().steps.push({ ...first, id: 's2', preparedPath: 'Inbox/broken.md' })
    const read = h.deps.read
    h.deps.read = async (path, current) => {
      if (path === 'Inbox/broken.md') throw new Error('SYMLINK')
      return read(path, current)
    }
    h.publication().steps.reverse()
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ applied: ['pub:s1'], failed: ['pub:s2'] })
  })

  it('scope_switch_during_reconcile_aborts_without_further_writes', async () => {
    const h = harness(AFTER())
    h.deps.currentScope = async () => ({ vaultIdentity: 'other' })
    await expect(reconcileResearchScope(scope, h.deps)).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
    expect(h.publication().revision).toBe(0)
    expect(h.recordOps).not.toHaveBeenCalled()
  })

  it('workbench_and_recovery_do_not_double_log_activity', async () => {
    // 真的 ops service：活動紀錄由 onRecorded 寫。ops 記進去了、journal 之後的存檔全沒存到（等同當掉），啟動對帳不能再記一次。
    const h = harness(AFTER())
    const activity = vi.fn(async () => undefined)
    const store = createMemoryOpsStore()
    const service = createOpsService({ ...createMemoryOpsIo({}), store, onRecorded: activity })
    h.deps.recordOps = (inputs, context) => service.recordOps(inputs, context)
    h.deps.listBatch = batchId => store.listBatch(batchId)
    const save = h.deps.repository.savePublication
    // 兩次：寫 opIds 的那次，和失敗後想改記 partial 的那次。journal 因此完全沒有這些 op 的紀錄。
    let failures = 2
    h.deps.repository.savePublication = async (current, next, expected) => {
      if (next.steps[0].opIds.length && failures-- > 0) throw new Error('JOURNAL_FAILED')
      return save(current, next, expected)
    }
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ failed: ['pub:s1'] })
    expect(h.publication().steps[0]).toMatchObject({ status: 'applying', opIds: [] })
    expect(await reconcileResearchScope(scope, h.deps)).toMatchObject({ applied: ['pub:s1'] })
    expect(h.publication().steps[0].opIds).toEqual([store.rows[0].id])
    await reconcileResearchScope(scope, h.deps)
    expect(store.rows).toHaveLength(1)
    expect(activity).toHaveBeenCalledOnce()
  })
})
