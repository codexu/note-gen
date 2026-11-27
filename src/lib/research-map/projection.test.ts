import { describe, expect, it, vi } from 'vitest'
import { researchMocFixture } from './fixtures'
import { applyQuestionEdit, createResearchWorkspace } from './model'
import { projectResearchGraph } from './projection'

const M = 'M-20261127-100000-ABCD'
const C = 'C-20261127-100000-ABCD'
const N = 'N-20261127-100000-ABCD'
const moc = researchMocFixture(M, C, N)
const scope = { vaultIdentity: 'custom:/vault' }
const note = { id: N, path: '30 筆記/新名稱.md', title: '新名稱', contentHash: 'abc' }

describe('MOC read-only projection', () => {
  it('renamed_note_keeps_same_identity', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    const before = projectResearchGraph(draft, moc, () => ({ ...note, path: '30 筆記/舊名稱.md' }))
    const after = projectResearchGraph(draft, moc, () => note)
    expect(before.nodes.find(n => n.kind === 'note')?.refId).toBe(`n:${N}`)
    expect(after.nodes.find(n => n.kind === 'note')?.refId).toBe(`n:${N}`)
    expect(after.nodes.find(n => n.kind === 'note')?.note?.path).toBe(note.path)
    expect(projectResearchGraph(draft, moc, () => null).problems).toContainEqual({ reason: 'missing-note', id: N })
  })
  it('reprojection_preserves_manual_questions_and_positions', () => {
    let draft = createResearchWorkspace(scope, moc, 1)
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0)
    draft = applyQuestionEdit(draft, { type: 'set-layout', id: 'q:one', layout: { x: 1, y: 2, collapsed: false } }, 1)
    const graph = projectResearchGraph(draft, moc, () => note)
    expect(graph.nodes.find(n => n.refId === 'q:one')?.layout).toEqual({ x: 1, y: 2, collapsed: false })
    expect(graph.nodes.find(n => n.refId === `c:${C}`)).toBeDefined()
  })
  it('question_move_does_not_change_moc_membership', () => {
    const writeFormal = vi.fn()
    let draft = createResearchWorkspace(scope, moc, 1)
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0)
    draft = applyQuestionEdit(draft, { type: 'move', id: 'q:one', parentRef: `c:${C}` }, 1, moc)
    const graph = projectResearchGraph(draft, moc, () => note)
    expect(graph.nodes.find(n => n.refId === 'q:one')?.parentRef).toBe(`c:${C}`)
    expect(moc.chapters[0].entries[0].target).toBe(N)
    expect(writeFormal).not.toHaveBeenCalled()
  })
})
