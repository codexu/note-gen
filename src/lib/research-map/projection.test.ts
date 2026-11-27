import { describe, expect, it, vi } from 'vitest'
import { parseMoc } from '@/lib/moc/parse'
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
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0, 2)
    draft = applyQuestionEdit(draft, { type: 'set-layout', id: 'q:one', layout: { x: 1, y: 2, collapsed: false } }, 1, 3)
    const graph = projectResearchGraph(draft, moc, () => note)
    expect(graph.nodes.find(n => n.refId === 'q:one')?.layout).toEqual({ x: 1, y: 2, collapsed: false })
    expect(graph.nodes.find(n => n.refId === `c:${C}`)).toBeDefined()
  })
  it('question_move_does_not_change_moc_membership', () => {
    const writeFormal = vi.fn()
    let draft = createResearchWorkspace(scope, moc, 1)
    draft = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: `m:${M}`, text: '為何？', origin: 'manual' } }, 0, 2)
    draft = applyQuestionEdit(draft, { type: 'move', id: 'q:one', parentRef: `c:${C}` }, 1, 3, moc)
    const graph = projectResearchGraph(draft, moc, () => note)
    expect(graph.nodes.find(n => n.refId === 'q:one')?.parentRef).toBe(`c:${C}`)
    expect(moc.chapters[0].entries[0].target).toBe(N)
    expect(writeFormal).not.toHaveBeenCalled()
  })

  it('same_note_linked_twice_in_one_chapter_keeps_node_keys_unique', () => {
    const doubled = parseMoc(`---\nid: ${M}\nkind: domain\ntitle: 測試領域\n---\n## ③ 章節\n### 測試章節\n<!-- ${C} -->\n- [[${N}]] ── 相關\n- [[新名稱]] ── 同一則\n`, '20 領域/測試領域.md')
    const graph = projectResearchGraph(createResearchWorkspace(scope, doubled, 1), doubled, () => note)
    const keys = graph.nodes.map(n => n.instanceId)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toContain(`c:${C}/n:${N}`)
  })

  it('chapter_without_id_gets_title_key_and_reports_problem', () => {
    const other = 'N-20261127-100000-WXYZ'
    // 兩個不同標題、一個同標題，外加固定的「尚未分章」。
    const loose = parseMoc(`---\nid: ${M}\nkind: domain\ntitle: 測試領域\n---\n## ③ 章節\n### Alpha\n- [[${N}]] ── 相關\n### 乙\n- [[${other}]] ── 相關\n### alpha\n- [[甲的標題]] ── 相關\n- [[乙的標題]] ── 相關\n### 尚未分章\n`, '20 領域/測試領域.md')
    // 解析器規定同一目標全 MOC 只算第一條，所以用標題寫法再連到同樣兩則。
    const aliases: Record<string, string> = { 甲的標題: N, 乙的標題: other }
    const resolve = (_: unknown, target: string) => ({ ...note, id: aliases[target] ?? target })
    const draft = createResearchWorkspace(scope, loose, 1)
    const graph = projectResearchGraph(draft, loose, resolve)
    const keys = [`c:${M}:title:alpha`, `c:${M}:title:乙`, `c:${M}:title:alpha#2`]
    expect(graph.nodes.filter(n => n.kind === 'chapter').map(n => n.instanceId)).toEqual([...keys, `c:${M}:unsorted`])
    expect(graph.problems.filter(p => p.reason === 'invalid-moc')).toEqual(keys.map(id => ({ reason: 'invalid-moc', id })))
    // 第二個 alpha 底下的 N 與第一個相同：章節鍵分開後兩個節點都要保留。
    expect(graph.nodes.filter(n => n.kind === 'note').map(n => n.instanceId).sort()).toEqual([
      `${keys[0]}/n:${N}`, `${keys[1]}/n:${other}`, `${keys[2]}/n:${N}`, `${keys[2]}/n:${other}`,
    ].sort())

    // 同一組鍵要能當問題父節點，章節與底下筆記都能存位置。
    const asked = applyQuestionEdit(draft, { type: 'add', question: { id: 'q:one', parentRef: keys[2] as `c:${string}`, text: '為何？', origin: 'manual' } }, 0, 2, loose)
    const placed = applyQuestionEdit(asked, { type: 'set-layout', id: keys[2], layout: { x: 3, y: 4, collapsed: false } }, 1, 3, loose)
    const moved = applyQuestionEdit(placed, { type: 'set-layout', id: `${keys[2]}/n:${N}`, layout: { x: 5, y: 6, collapsed: false } }, 2, 4, loose, resolve)
    const after = projectResearchGraph(moved, loose, resolve)
    expect(after.problems.map(p => p.reason)).toEqual(['invalid-moc', 'invalid-moc', 'invalid-moc'])
    expect(after.nodes.find(n => n.instanceId === keys[2])?.layout).toEqual({ x: 3, y: 4, collapsed: false })
    expect(after.nodes.find(n => n.instanceId === `${keys[2]}/n:${N}`)?.layout).toEqual({ x: 5, y: 6, collapsed: false })
  })

  it('literal_hash_title_does_not_collide_with_duplicate_suffix', () => {
    const tricky = parseMoc(`---\nid: ${M}\nkind: domain\n---\n## ③ 章節\n### 甲#2\n### 甲\n### 甲\n`, 'm.md')
    const keys = projectResearchGraph(createResearchWorkspace(scope, tricky, 1), tricky, () => null).nodes.map(n => n.instanceId)
    expect(new Set(keys).size).toBe(4)
  })
})
