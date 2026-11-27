import { describe, expect, it, vi } from 'vitest'
import type { OpContext, OpRecord } from '@/lib/ops/types'
import { contentVersion } from '@/lib/ops/version'
import { commanderPublication, noteStep } from './proposal.test-data'
import { parseV3Note } from '@/lib/v3-model/note'
import { toResearchProposal } from './proposal-adapter'
import { acceptResearchStep, ensureMocMembershipProposal, publishResearchStep, type PublicationDeps } from './publication'
import type { ResearchPublication, ResearchScope } from './types'
import { serializeMocChange } from '@/lib/moc/runtime'

const scope: ResearchScope = { vaultIdentity: 'vault' }

function harness() {
  let publication = commanderPublication(scope, 'pub', 'run')
  let workspace: Record<string, unknown> = { id: 'workspace' }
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
  const markMutation = vi.fn()
  const deps: PublicationDeps = {
    repository: {
      getPublication: async () => structuredClone(publication),
      savePublication: async (_scope, next, expected) => {
        if (publication.revision !== expected) throw new Error('STALE_REVISION')
        publication = structuredClone(next)
      },
      getRun: async () => ({ input: { workspaceId: 'workspace' } }) as never,
      getWorkspace: async () => workspace as never,
    },
    currentScope: async () => scope,
    ready: () => true,
    read: async path => files.get(path) ?? null,
    write,
    reserveNote,
    withResearchEditorMutation: async (_scope, _paths, operation) => operation(),
    markMutation,
    listBatch: async () => [...storedOps],
    recordOps,
    recordId: vi.fn(async () => undefined),
    linkSources,
    materializeDecision: vi.fn(async () => undefined),
    withMocChange: async operation => operation(),
    rebuildMoc: vi.fn(async () => undefined),
    mocPath: async () => null,
    newStepId: () => 'moc-step',
    submitStep: vi.fn(async (_scope, _publicationId, stepId) => {
      publication = { ...publication, revision: publication.revision + 1, steps: publication.steps.map(step => step.id === stepId
        ? { ...step, outboxState: 'submitted', submitReceipt: { collectItemId: step.collectItemId!, proposalId: step.proposalId!, submittedAt: 2 } }
        : step) }
    }),
  }
  return { deps, files, ops, reserveNote, write, recordOps, linkSources, markMutation, submitStep: deps.submitStep, publication: () => publication,
    setStoredOps: (value: OpRecord[]) => { storedOps.splice(0, storedOps.length, ...value) },
    setWorkspace: (value: Record<string, unknown>) => { workspace = value },
    setChapter: () => { publication.steps[0].review!.chapter = { mocId: 'M-20261127-000000-AAAA', mocTitle: 'Domain', chapterId: 'C-20261127-000000-AAAA', chapterTitle: 'Chapter', relation: 'supports' } },
    setEdit: (before: string) => {
      const step = noteStep('pub', 's1', 'note.edit')
      const after = `${before.trimEnd()}\n\n${step.review!.body}\n`
      publication.steps[0] = { ...step, before, beforeHash: contentVersion(before), after, afterHash: contentVersion(after),
        outboxState: 'submitted', submitReceipt: { collectItemId: step.collectItemId!, proposalId: step.proposalId!, submittedAt: 1 } }
      files.set(step.review!.notePath!, before)
    },
  }
}

const DOMAIN = '---\nkind: domain\n---\n# Domain\n\n## ③ 章節\n\n### Chapter\n<!-- C-20261127-000000-AAAA -->\n'
const mocOps = (step: ResearchPublication['steps'][number]): OpContext => ({
  actor: 'commander', batchId: 'moc-batch', proposalId: `collect:${step.collectItemId}:${step.proposalId}`,
})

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

  it('edited_target_invalidates_previous_acceptance_revision', async () => {
    const h = harness()
    h.setEdit('---\nid: N-20261127-000000-CCCC\n---\n# Research\n')
    h.files.set('筆記/步行筆記.md', 'edited before acceptance')
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('conflict')
    expect(h.publication().steps[0].status).toBe('conflict')
    expect(h.files.get('筆記/步行筆記.md')).toBe('edited before acceptance')
    expect(h.write).not.toHaveBeenCalled()
    // 衝突之後同一個版本再按一次也不會寫。
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(h.write).not.toHaveBeenCalled()
  })

  it('applied_step_edited_later_stays_applied_and_reports_conflict', async () => {
    const h = harness()
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    h.files.set('Inbox/research.md', 'A later archive rewrite')
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('conflict')
    // 寫入已經完成：journal 不能改口說沒套用。
    expect(h.publication().steps[0].status).toBe('applied')
    expect(h.files.get('Inbox/research.md')).toBe('A later archive rewrite')
    expect(h.write).toHaveBeenCalledOnce()
  })

  it('rebuild_failure_after_applied_does_not_downgrade_the_step', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    h.deps.rebuildMoc = vi.fn(async () => { throw new Error('REBUILD_FAILED') })
    const step = h.publication().steps[1]
    const result = await acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)
    expect(result.status).toBe('applied')
    expect(h.publication().steps[1]).toMatchObject({ status: 'applied', metadataPending: false })
  })

  it('card_save_failure_after_applied_does_not_downgrade_and_retry_rematerializes', async () => {
    const h = harness()
    const materialize = vi.fn(async () => undefined)
    materialize.mockRejectedValueOnce(new Error('COLLECT_SAVE_FAILED'))
    h.deps.materializeDecision = materialize
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('COLLECT_SAVE_FAILED')
    expect(h.publication().steps[0]).toMatchObject({ status: 'applied' })
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('applied')
    expect(materialize).toHaveBeenCalledTimes(2)
    expect(h.write).toHaveBeenCalledOnce()
  })

  it('accepted_membership_step_never_spawns_another_membership_proposal', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    const step = h.publication().steps[1]
    await acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)
    expect(await ensureMocMembershipProposal(scope, 'pub', step.id, h.deps)).toBeNull()
    expect(h.publication().steps).toHaveLength(2)
  })

  it('membership_cannot_be_accepted_once_its_note_is_no_longer_applied', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    h.publication().steps[0] = { ...h.publication().steps[0], status: 'undone' }
    const step = h.publication().steps[1]
    await expect(acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(h.files.get('Domain.md')).toBe(DOMAIN)
  })

  it('membership_is_added_to_the_current_moc_not_the_snapshot_from_proposal_time', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    const step = h.publication().steps[1]
    const card = toResearchProposal(h.publication(), step.id)
    // 另一張收錄卡先接受了（或 Scott 在 MOC 加了別的內容）。
    const moved = `${DOMAIN}- [[另一則筆記]] ── 先收進來\n`
    h.files.set('Domain.md', moved)
    expect((await acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)).status).toBe('applied')
    const written = h.files.get('Domain.md')!
    expect(written).toContain('- [[另一則筆記]] ── 先收進來')
    expect(written).toContain('- [[Inbox/research]] ── supports')
    // journal 的前後內容是實際寫入的那一版（復原比對用）；卡片內容維持審核時的快照，對帳不會當成卡片衝突。
    expect(h.publication().steps[1]).toMatchObject({ before: moved, after: written, beforeHash: contentVersion(moved), afterHash: contentVersion(written) })
    expect(toResearchProposal(h.publication(), step.id)).toEqual(card)
  })

  it('membership_conflicts_without_writing_when_the_chapter_is_gone_or_already_listed', async () => {
    for (const changed of ['---\nkind: domain\n---\n# Domain\n', `${DOMAIN}- [[Inbox/research]] ── 我自己加的\n`]) {
      const h = harness()
      h.setChapter()
      h.files.set('Domain.md', DOMAIN)
      h.deps.mocPath = async () => 'Domain.md'
      await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
      await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
      h.files.set('Domain.md', changed)
      const step = h.publication().steps[1]
      expect((await acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)).status).toBe('conflict')
      expect(h.files.get('Domain.md')).toBe(changed)
      expect(h.write).toHaveBeenCalledOnce()
    }
  })

  it('membership_write_never_adds_source_frontmatter_to_the_moc', async () => {
    const h = harness()
    h.setChapter()
    h.publication().sourceIds.push('S-20261127-000000-AAAA')
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    // restore 清掉 preparedPath 之後再接受的情況。
    h.publication().steps[1] = { ...h.publication().steps[1], preparedPath: undefined }
    const step = h.publication().steps[1]
    await acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)
    expect(h.files.get('Domain.md')).not.toContain('sources:')
    expect(h.linkSources).toHaveBeenCalledOnce()
  })

  it('note_edit_preserves_related_and_deduplicates_sources', async () => {
    const h = harness()
    const before = '---\nid: N-20261127-000000-CCCC\nrelated:\n  - "[[Project]]"\nsources:\n  - S-20261127-000000-AAAA\narchive: retained\n---\n# Research\n'
    h.setEdit(before)
    h.publication().sourceIds.push('S-20261127-000000-AAAA', 'S-20261127-000000-BBBB')
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    const after = h.files.get('筆記/步行筆記.md')!
    expect(parseV3Note(after).fields.related).toEqual(['[[Project]]'])
    expect(parseV3Note(after).fields.sources).toEqual(['S-20261127-000000-AAAA', 'S-20261127-000000-BBBB'])
    expect(parseV3Note(after).extra.archive).toBe('retained')
    expect(h.linkSources).toHaveBeenCalledOnce()
  })

  it('verified_import_accepts_and_moc_changes_do_not_refreeze_it', async () => {
    const h = harness()
    h.setWorkspace({ id: 'workspace', importOrigin: { verifiedAt: 123 } })
    h.setChapter()
    const outcome = await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    expect(outcome.status).toBe('applied')
    expect(h.publication().steps[0].membershipPending).toBe(true)
    expect(h.write).toHaveBeenCalledOnce()
  })

  it('unverified_or_conflicted_import_cannot_publish', async () => {
    const h = harness()
    h.setWorkspace({ id: 'workspace', importOrigin: {} })
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toMatchObject({ code: 'WORKSPACE_FROZEN' })
    h.setWorkspace({ id: 'workspace', conflict: { reason: 'version-mismatch' } })
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toMatchObject({ code: 'WORKSPACE_FROZEN' })
    expect(h.write).not.toHaveBeenCalled()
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

  it('workbench_and_recovery_do_not_double_log_activity', async () => {
    const h = harness()
    h.recordOps.mockRejectedValueOnce(new Error('OPS_RECORD_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('OPS_RECORD_FAILED')
    h.setStoredOps([{ id: 'op-1', proposalId: h.ops.proposalId, batchId: h.ops.batchId } as OpRecord])
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps, 'recovery')
    expect(h.recordOps).toHaveBeenCalledOnce()
    expect(h.write).toHaveBeenCalledOnce()
  })

  it('ops_record_failure_is_not_reported_as_applied', async () => {
    const h = harness()
    h.recordOps.mockRejectedValueOnce(new Error('OPS_RECORD_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('OPS_RECORD_FAILED')
    expect(h.publication().steps[0].status).toBe('partial')
    expect(h.publication().steps[0].opIds).toEqual([])
  })

  it('editor_path_mutation_is_marked_even_if_ops_recording_fails', async () => {
    const h = harness()
    h.recordOps.mockRejectedValueOnce(new Error('OPS_RECORD_FAILED'))
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('OPS_RECORD_FAILED')
    expect(h.markMutation).toHaveBeenCalledWith('Inbox/research.md')
  })

  it('post_write_refresh_failure_still_marks_the_editor_path', async () => {
    const h = harness()
    h.write.mockImplementationOnce(async (path, _scope, before, after) => {
      expect(before).toBeNull()
      h.files.set(path, after)
      throw new Error('UI_REFRESH_FAILED')
    })
    expect((await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).status).toBe('applied')
    expect(h.markMutation).toHaveBeenCalledWith('Inbox/research.md')
  })

  it('editor_busy_never_claims_an_external_same_content_write', async () => {
    const h = harness()
    h.deps.withResearchEditorMutation = async () => {
      h.files.set('Inbox/research.md', h.publication().steps[0].after!)
      throw new Error('EditorBusy')
    }
    await expect(acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).rejects.toThrow('EditorBusy')
    expect(h.recordOps).not.toHaveBeenCalled()
    expect(h.markMutation).not.toHaveBeenCalled()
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

  it('membership_proposal_exists_only_after_note_step_reconciled', async () => {
    const h = harness()
    h.setChapter()
    const raw = '---\nkind: domain\n---\n# Domain\n\n## ③ 章節\n\n### Chapter\n<!-- C-20261127-000000-AAAA -->\n'
    h.files.set('Domain.md', raw)
    h.deps.mocPath = async () => 'Domain.md'
    expect(await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)).toBeNull()
    expect(h.publication().steps).toHaveLength(1)
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    expect(await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)).toBe('moc-step')
    expect(h.publication().steps).toHaveLength(2)
    expect(h.publication().steps[1]).toMatchObject({ type: 'moc.entry.add', dependsOn: ['s1'], status: 'pending' })
    expect(toResearchProposal(h.publication(), 'moc-step').researchReview?.action).toBe('moc.entry.add')
    expect(h.publication().steps[0].membershipPending).toBe(false)
    expect(await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)).toBeNull()
    expect(h.publication().steps).toHaveLength(2)
  })

  it('moc_step_failure_keeps_new_note_and_partial_state', async () => {
    const h = harness()
    h.setChapter()
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await expect(ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)).rejects.toThrow('NOT_FOUND')
    expect(h.files.has('Inbox/research.md')).toBe(true)
    expect(h.publication().steps[0]).toMatchObject({ status: 'applied', membershipPending: true })
    // 工作台那一次接受：筆記寫好就是成功，收錄提案出不來只留待補，不能回報整次失敗。
    expect(await publishResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)).toMatchObject({ status: 'applied' })
    expect(h.publication().steps).toHaveLength(1)
    expect(h.publication().steps[0]).toMatchObject({ status: 'applied', membershipPending: true })
  })

  it('workbench_publish_creates_one_membership_card_and_accepting_it_creates_no_more', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await publishResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    expect(h.publication().steps.map(step => step.type)).toEqual(['note.create', 'moc.entry.add'])
    expect(h.files.get('Domain.md')).toBe(DOMAIN)
    const step = h.publication().steps[1]
    await publishResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps)
    expect(h.publication().steps).toHaveLength(2)
    expect(h.submitStep).toHaveBeenCalledOnce()
  })

  it('moc_chapter_add_records_ops_and_rebuilds_domains', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', '---\nkind: domain\n---\n# Domain\n\n## ③ 章節\n\n### Chapter\n<!-- C-20261127-000000-AAAA -->\n')
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    const step = h.publication().steps[1]
    const ops: OpContext = { actor: 'commander', batchId: 'moc-batch', proposalId: `collect:${step.collectItemId}:${step.proposalId}` }
    const result = await acceptResearchStep(scope, 'pub', step.id, 0, ops, h.deps)
    expect(result.status).toBe('applied')
    expect(h.files.get('Domain.md')).toContain('- [[Inbox/research]] ── supports')
    expect(h.recordOps).toHaveBeenCalledWith([expect.objectContaining({ spec: expect.objectContaining({ kind: 'moc.entry.add', chapterId: 'C-20261127-000000-AAAA' }) })], expect.objectContaining({ proposalId: ops.proposalId }))
    // 筆記索引可能還沒收到剛寫的新筆記：重建要指名帶上它，domains 才寫得回去。
    expect(h.deps.rebuildMoc).toHaveBeenCalledExactlyOnceWith(['Inbox/research.md'])
  })

  it('moc_rebuild_does_not_reenter_same_queue', async () => {
    const h = harness()
    h.setChapter()
    h.files.set('Domain.md', DOMAIN)
    h.deps.mocPath = async () => 'Domain.md'
    await acceptResearchStep(scope, 'pub', 's1', 0, h.ops, h.deps)
    await ensureMocMembershipProposal(scope, 'pub', 's1', h.deps)
    // 真的佇列：重建和 runMocRebuild 一樣會再排進 serializeMocChange；在佇列裡 await 它會自己等自己。
    const rebuilt = vi.fn(async () => undefined)
    h.deps.withMocChange = serializeMocChange
    h.deps.rebuildMoc = () => serializeMocChange(rebuilt)
    const step = h.publication().steps[1]
    const outcome = await Promise.race([
      acceptResearchStep(scope, 'pub', step.id, 0, mocOps(step), h.deps),
      new Promise<'deadlock'>(resolve => setTimeout(() => resolve('deadlock'), 500)),
    ])
    expect(outcome).toMatchObject({ status: 'applied' })
    expect(rebuilt).toHaveBeenCalledOnce()
  })
})
