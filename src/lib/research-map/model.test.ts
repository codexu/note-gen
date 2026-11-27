import { describe, expect, it } from 'vitest'
import { researchMocFixture } from './fixtures'
import { applyQuestionEdit, createResearchWorkspace, rebindResearchWorkspace } from './model'

const M = 'M-20261127-100000-ABCD'
const C = 'C-20261127-100000-ABCD'
const N = 'N-20261127-100000-ABCD'
const moc = researchMocFixture(M, C, N)
const scope = { vaultIdentity: 'custom:/vault' }

describe('research draft contract', () => {
  it('reprojection_preserves_manual_questions_and_positions', () => {
    let draft = createResearchWorkspace(scope, moc, 1)
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0)
    draft = applyQuestionEdit(draft, { type: 'set-layout', id: 'q:one', layout: { x: 12, y: 34, collapsed: false } }, 1)
    expect(draft.questions[0].text).toBe('為何？')
    expect(draft.layout['q:one']).toEqual({ x: 12, y: 34, collapsed: false })
    expect(() => applyQuestionEdit(draft, { type: 'move', id: 'q:one', parentRef: `m:${M}` }, 1)).toThrow('STALE_REVISION')
  })
  it('invalid_parent_and_cycle_are_rejected', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    expect(() => applyQuestionEdit(draft, { type: 'add', question: { id: 'q:a', parentRef: 'q:missing', text: 'a', origin: 'manual' } }, 0)).toThrow('INVALID_PARENT')
    const a = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:a', parentRef: `m:${M}`, text: 'a', origin: 'manual' } }, 0)
    const b = applyQuestionEdit(a, { type: 'add', question: { id: 'q:b', parentRef: 'q:a', text: 'b', origin: 'manual' } }, 1)
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: 'q:b' }, 2)).toThrow('CYCLE')
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: `n:${N}` as never }, 2)).toThrow('INVALID_PARENT')
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: 'c:C-20261127-100000-WXYZ' }, 2, moc)).toThrow('INVALID_PARENT')
  })
  it('workspace_move_requires_explicit_rebind', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    expect(rebindResearchWorkspace(draft, scope, { ...scope, vaultIdentity: 'custom:/new-vault' }).scope.vaultIdentity).toBe('custom:/new-vault')
    expect(() => rebindResearchWorkspace(draft, { ...scope, vaultIdentity: 'custom:/other' }, scope)).toThrow('SCOPE_MISMATCH')
  })
})
