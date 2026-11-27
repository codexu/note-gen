// ALMNC-96.9（P09-AC7）：活動紀錄的復原遇到研究發表的 op，要走研究 journal；不能用通用復原繞過，也不能強制覆蓋。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpRecord } from './types'
import { contentVersion } from './version'

const fake = vi.hoisted(() => ({ rows: [] as OpRecord[], research: vi.fn(), write: vi.fn() }))
vi.mock('@/db/ops', () => ({
  opsStore: {
    get: async (id: string) => fake.rows.find(row => row.id === id) ?? null,
    listBatch: async (batchId: string) => fake.rows.filter(row => row.batchId === batchId),
    getMany: async () => [], insert: async () => [], markUndone: async () => undefined, prune: async () => 0,
  },
}))
vi.mock('@/lib/research-map/publication-runtime', () => ({ undoResearchRecords: fake.research }))
vi.mock('@/lib/daily/note-io', () => ({ readNote: async () => 'a later edit', writeNote: fake.write, removeNote: fake.write }))
vi.mock('@/db/id-index', () => ({ getIdEntry: async () => null, idExists: async () => false }))
vi.mock('@/stores/vault-index', () => ({ default: { getState: () => ({ notes: new Map() }) } }))

import { undoBatch, undoOp } from './runtime'

const row = (proposalId: string): OpRecord => ({
  id: 'op-1', batchId: 'batch', proposalId, at: Date.now(), seq: 1, actor: 'commander', kind: 'note.create',
  payload: { kind: 'note.create', path: 'Inbox/research.md', title: 'r', content: '# research' },
  inverse: { kind: 'note.delete', path: 'Inbox/research.md', title: 'r', content: '# research' },
  baseVersions: { 'Inbox/research.md': contentVersion('# research')! }, undoneAt: null,
})
const RESEARCH = 'collect:research:pub:s1:r0:research:pub:s1:r0:proposal'

beforeEach(() => { fake.rows.length = 0; fake.research.mockReset(); fake.write.mockReset() })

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

  it('research_ops_never_force_over_later_edits_when_the_journal_is_unavailable', async () => {
    fake.rows.push(row(RESEARCH))
    fake.research.mockResolvedValue(null)
    expect(await undoOp('op-1', { force: true })).toMatchObject({ status: 'conflict' })
    expect(await undoBatch('batch', { force: true })).toMatchObject({ status: 'conflict' })
    expect(fake.write).not.toHaveBeenCalled()
  })

  it('ordinary_ops_do_not_touch_the_research_journal', async () => {
    fake.rows.push(row('collect:capture-1:p1'))
    expect(await undoOp('op-1')).toMatchObject({ status: 'conflict' })
    expect(await undoBatch('batch')).toMatchObject({ status: 'conflict' })
    expect(fake.research).not.toHaveBeenCalled()
  })
})
