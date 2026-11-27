// ALMNC-96.9（P09-AC7）：活動紀錄的復原遇到研究發表的 op，要走研究 journal；不能用通用復原繞過，也不能強制覆蓋。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpRecord } from './types'
import { contentVersion } from './version'
import { researchPublicationNotice } from '@/lib/research-map/publication-errors'
import en from '../../../messages/en.json'
import zh from '../../../messages/zh.json'
import zhTW from '../../../messages/zh-TW.json'

const fake = vi.hoisted(() => ({
  rows: [] as OpRecord[], research: vi.fn(), available: vi.fn(), write: vi.fn(), disk: 'a later edit',
}))
vi.mock('@/db/ops', () => ({
  opsStore: {
    get: async (id: string) => fake.rows.find(row => row.id === id) ?? null,
    listBatch: async (batchId: string) => fake.rows.filter(row => row.batchId === batchId),
    getMany: async () => [], insert: async () => [], markUndone: async () => undefined, prune: async () => 0,
  },
}))
vi.mock('@/lib/research-map/publication-runtime', () => ({ undoResearchRecords: fake.research, researchUndoAvailable: fake.available }))
vi.mock('@/lib/moc/runtime', () => ({ runMocRebuild: async () => undefined, reconcileDomainIndexes: async () => [] }))
vi.mock('@/db/agent-memory', () => ({ appendActivity: async () => undefined }))
vi.mock('@/lib/daily/note-io', () => ({ readNote: async () => fake.disk, writeNote: fake.write, removeNote: fake.write }))
vi.mock('@/db/id-index', () => ({ getIdEntry: async () => null, idExists: async () => false }))
vi.mock('@/stores/vault-index', () => ({ default: { getState: () => ({ notes: new Map() }) } }))

import { undoBatch, undoOp, undoRecords } from './runtime'

const row = (proposalId: string): OpRecord => ({
  id: 'op-1', batchId: 'batch', proposalId, at: Date.now(), seq: 1, actor: 'commander', kind: 'note.create',
  payload: { kind: 'note.create', path: 'Inbox/research.md', title: 'r', content: '# research' },
  inverse: { kind: 'note.delete', path: 'Inbox/research.md', title: 'r', content: '# research' },
  baseVersions: { 'Inbox/research.md': contentVersion('# research')! }, undoneAt: null,
})
const RESEARCH = 'collect:research:pub:s1:r0:research:pub:s1:r0:proposal'

beforeEach(() => {
  fake.rows.length = 0
  fake.disk = 'a later edit'
  fake.research.mockReset()
  fake.available.mockReset()
  fake.write.mockReset()
})

describe('activity-log undo of research publications', () => {
  it('research_ops_are_undone_through_the_research_journal_even_when_forced', async () => {
    fake.rows.push(row(RESEARCH))
    fake.research.mockResolvedValue({ status: 'undone', ops: [] })
    expect(await undoOp('op-1', { force: true })).toMatchObject({ status: 'undone' })
    expect(await undoBatch('batch', { force: true })).toMatchObject({ status: 'undone' })
    expect(fake.research).toHaveBeenCalledTimes(2)
    expect(fake.research).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'op-1' })])
    expect(fake.write).not.toHaveBeenCalled()
  })

  it('research_op_undo_refused_when_research_unavailable_never_uses_generic', async () => {
    fake.rows.push(row(RESEARCH))
    fake.research.mockResolvedValue(null)
    await expect(undoOp('op-1', { force: true })).rejects.toThrow('RESEARCH_UNDO_UNAVAILABLE')
    await expect(undoBatch('batch', { force: true })).rejects.toThrow('RESEARCH_UNDO_UNAVAILABLE')
    expect(fake.write).not.toHaveBeenCalled()
  })

  it('unavailable_research_undo_has_a_message_in_every_locale', async () => {
    fake.rows.push(row(RESEARCH))
    fake.research.mockResolvedValue(null)
    const error = await undoOp('op-1').catch(error => error)
    const key = researchPublicationNotice(error)
    expect(key).toBe('publish.undoUnavailable')
    for (const messages of [en, zh, zhTW]) {
      expect(messages.researchMap.proposal.publish.undoUnavailable).toBeTruthy()
    }
  })

  it('mixed_batch_with_research_op_is_refused_whole', async () => {
    fake.rows.push(row(RESEARCH), { ...row('collect:capture-1:p1'), id: 'op-2', seq: 2 })
    fake.research.mockResolvedValue(null)
    await expect(undoBatch('batch')).rejects.toThrow('RESEARCH_UNDO_UNAVAILABLE')
    expect(fake.research).toHaveBeenCalledOnce()
    expect(fake.write).not.toHaveBeenCalled()
  })

  it('mixed_records_across_batches_are_refused_before_any_generic_undo', async () => {
    // 不同批的立即復原是一筆一筆做（後面的先）：研究 op 排在前面時，要在動任何一般 op 之前就整批拒絕。
    const records = [row(RESEARCH), { ...row('collect:capture-1:p1'), id: 'op-2', batchId: 'other', seq: 2 }]
    fake.rows.push(...records)
    fake.disk = '# research'
    fake.research.mockResolvedValue(null)
    fake.available.mockResolvedValue(false)
    await expect(undoRecords(records)!()).rejects.toThrow('RESEARCH_UNDO_UNAVAILABLE')
    expect(fake.write).not.toHaveBeenCalled()
  })

  it('non_research_undo_unchanged', async () => {
    fake.rows.push(row('collect:capture-1:p1'))
    expect(await undoOp('op-1')).toMatchObject({ status: 'conflict' })
    expect(await undoBatch('batch')).toMatchObject({ status: 'conflict' })
    expect(fake.research).not.toHaveBeenCalled()
  })
})
