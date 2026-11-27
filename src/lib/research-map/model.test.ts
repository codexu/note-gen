import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { researchMocFixture } from './fixtures'
import { applyQuestionEdit, createResearchWorkspace, rebindResearchWorkspace } from './model'
import { projectResearchGraph } from './projection'

const M = 'M-20261127-100000-ABCD'
const C = 'C-20261127-100000-ABCD'
const N = 'N-20261127-100000-ABCD'
const moc = researchMocFixture(M, C, N)
const scope = { vaultIdentity: 'custom:/vault' }
// vitest 的 timeout 無法中斷同步迴圈；vm 的 timeout 可以，卡住時會丟錯讓測試變紅。
const bounded = <T>(run: () => T): T => runInNewContext('run()', { run }, { timeout: 500 }) as T

describe('research draft contract', () => {
  it('reprojection_preserves_manual_questions_and_positions', () => {
    let draft = createResearchWorkspace(scope, moc, 1)
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0, 10)
    draft = applyQuestionEdit(draft, { type: 'set-layout', id: 'q:one', layout: { x: 12, y: 34, collapsed: false } }, 1, 11)
    expect(draft.questions[0].text).toBe('為何？')
    expect(draft.layout['q:one']).toEqual({ x: 12, y: 34, collapsed: false })
    expect(() => applyQuestionEdit(draft, { type: 'move', id: 'q:one', parentRef: `m:${M}` }, 1, 12)).toThrow('STALE_REVISION')
  })
  it('invalid_parent_and_cycle_are_rejected', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    expect(() => applyQuestionEdit(draft, { type: 'add', question: { id: 'q:a', parentRef: 'q:missing', text: 'a', origin: 'manual' } }, 0, 2)).toThrow('INVALID_PARENT')
    const a = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:a', parentRef: `m:${M}`, text: 'a', origin: 'manual' } }, 0, 2)
    const b = applyQuestionEdit(a, { type: 'add', question: { id: 'q:b', parentRef: 'q:a', text: 'b', origin: 'manual' } }, 1, 3)
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: 'q:b' }, 2, 4)).toThrow('CYCLE')
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: `n:${N}` as never }, 2, 4)).toThrow('INVALID_PARENT')
    expect(() => applyQuestionEdit(b, { type: 'move', id: 'q:a', parentRef: 'c:C-20261127-100000-WXYZ' }, 2, 4, moc)).toThrow('INVALID_PARENT')
  })
  it('workspace_move_requires_explicit_rebind', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    expect(rebindResearchWorkspace(draft, scope, { ...scope, vaultIdentity: 'custom:/new-vault' }).scope.vaultIdentity).toBe('custom:/new-vault')
    expect(() => rebindResearchWorkspace(draft, { ...scope, vaultIdentity: 'custom:/other' }, scope)).toThrow('SCOPE_MISMATCH')
  })

  it('saved_cycle_is_rejected_by_add_and_move_without_hanging', { timeout: 2000 }, () => {
    const root = `m:${M}` as const
    const corrupt = {
      ...createResearchWorkspace(scope, moc, 1),
      questions: [
        { id: 'q:x', parentRef: 'q:y' as const, text: 'x', origin: 'manual' as const },
        { id: 'q:y', parentRef: 'q:x' as const, text: 'y', origin: 'manual' as const },
        { id: 'q:w', parentRef: root, text: 'w', origin: 'manual' as const },
      ],
    }
    const before = structuredClone(corrupt)
    expect(() => bounded(() => applyQuestionEdit(corrupt, { type: 'add', question: { id: 'q:z', parentRef: 'q:x', text: 'z', origin: 'manual' } }, 0, 2))).toThrow('CYCLE')
    expect(() => bounded(() => applyQuestionEdit(corrupt, { type: 'move', id: 'q:w', parentRef: 'q:y' }, 0, 2))).toThrow('CYCLE')
    expect(corrupt).toEqual(before)
    // 把環上的節點搬回根節點仍可修復損壞的工作稿。
    const repaired = bounded(() => applyQuestionEdit(corrupt, { type: 'move', id: 'q:x', parentRef: root }, 0, 2))
    expect(repaired.questions.map(q => q.parentRef)).toEqual([root, 'q:x', root])
  })

  it('set_layout_accepts_only_instance_keys_in_current_projection', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    const resolve = () => ({ id: N, path: '30 筆記/a.md', title: 'a', contentHash: 'h' })
    const key = `c:${C}/n:${N}`
    const layout = { x: 5, y: 6, collapsed: true }
    const next = applyQuestionEdit(draft, { type: 'set-layout', id: key, layout }, 0, 2, moc, resolve)
    expect(projectResearchGraph(next, moc, resolve).nodes.find(n => n.instanceId === key)?.layout).toEqual(layout)
    const missing = `c:${C}/n:N-20261127-100000-WXYZ`
    expect(() => applyQuestionEdit(draft, { type: 'set-layout', id: missing, layout }, 0, 2, moc, resolve)).toThrow('INVALID_PARENT')
    expect(() => applyQuestionEdit(draft, { type: 'set-layout', id: key, layout }, 0, 2, moc)).toThrow('INVALID_PARENT')
    expect(() => applyQuestionEdit(draft, { type: 'set-layout', id: key, layout }, 0, 2)).toThrow('INVALID_PARENT')
    // note instance key 只供定位，仍不可當問題父節點。
    expect(() => applyQuestionEdit(draft, { type: 'add', question: { id: 'q:n', parentRef: key as never, text: 'n', origin: 'manual' } }, 0, 2, moc, resolve)).toThrow('INVALID_PARENT')
  })

  it('question_edit_takes_updated_at_from_injected_now', () => {
    const draft = createResearchWorkspace(scope, moc, 1)
    const edit = { type: 'set-layout', id: `m:${M}`, layout: { x: 0, y: 0, collapsed: false } } as const
    expect(applyQuestionEdit(draft, edit, 0, 987).updatedAt).toBe(987)
    expect(applyQuestionEdit(draft, edit, 0, 987)).toEqual(applyQuestionEdit(draft, edit, 0, 987))
  })
})
