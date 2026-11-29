// ALMNC-96.4（P04 AC2）：凍結研究輸入。列出什麼就送什麼；超過上限直接拒絕，絕不靜默截斷。
import { describe, expect, it } from 'vitest'
import { countCharacters, excerptOf, freezeResearchInput, isResearchInputCurrent, researchSelectionHash, RESEARCH_INPUT_CHAR_LIMIT } from './freeze'
import type { ResearchWorkspace, SelectedMaterial } from './types'

const workspace: ResearchWorkspace = {
  id: 'w1', schemaVersion: 1, scope: { vaultIdentity: 'custom:/vault' }, mocId: 'M-20261127-100000-AAAA', revision: 4,
  createdAt: 1, updatedAt: 1, layout: {}, selectedMaterials: [],
  questions: [{ id: 'q:1', parentRef: 'm:M-20261127-100000-AAAA', text: '管線怎麼重跑', origin: 'manual' }],
}
const material = (excerpt: string | undefined, ref = 'n:N-20261127-100000-ABCD'): SelectedMaterial =>
  ({ ref, kind: 'note', versionHash: 'v1', ...(excerpt === undefined ? {} : { excerpt }) })

describe('freezeResearchInput', () => {
  it('凍結目前版本的問題與列出的內容，內容原封不動', () => {
    const input = freezeResearchInput(workspace, 'q:1', [material('完整內文\n最後一行')])

    expect(input).toMatchObject({
      workspaceId: 'w1', scope: workspace.scope, nodeId: 'q:1', inputRevision: 4, question: '管線怎麼重跑',
      mode: 'selected', intent: 'research', materials: [material('完整內文\n最後一行')],
    })
    expect(input.frozenText).toContain('管線怎麼重跑')
    expect(input.frozenText).toContain('完整內文\n最後一行')
    expect(input.runId).not.toBe(input.requestId)
  })

  it('同樣內容雜湊相同；內容或版本變了雜湊就不同', () => {
    const first = freezeResearchInput(workspace, 'q:1', [material('甲')])

    expect(freezeResearchInput(workspace, 'q:1', [material('甲')]).inputHash).toBe(first.inputHash)
    expect(freezeResearchInput(workspace, 'q:1', [material('乙')]).inputHash).not.toBe(first.inputHash)
    expect(freezeResearchInput({ ...workspace, revision: 5 }, 'q:1', [material('甲')]).inputHash).not.toBe(first.inputHash)
  })

  it('超過上限就拒絕，不回傳截短的版本', () => {
    expect(() => freezeResearchInput(workspace, 'q:1', [material('長'.repeat(RESEARCH_INPUT_CHAR_LIMIT))]))
      .toThrow('INPUT_TOO_LARGE')
  })

  it('剛好到上限可以凍結', () => {
    const overhead = countCharacters(freezeResearchInput(workspace, 'q:1', [material('甲')]).frozenText) - 1
    const fits = material('甲'.repeat(RESEARCH_INPUT_CHAR_LIMIT - overhead))

    expect(countCharacters(freezeResearchInput(workspace, 'q:1', [fits]).frozenText)).toBe(RESEARCH_INPUT_CHAR_LIMIT)
  })

  it.each([
    ['沒列出內容的來源', 'q:1', [material(undefined)]],
    ['空內容', 'q:1', [material('')]],
    ['重複的來源', 'q:1', [material('甲'), material('乙')]],
    ['不在工作稿裡的問題', 'q:missing', [material('甲')]],
  ])('拒絕：%s', (_name, nodeId, scope) => {
    expect(() => freezeResearchInput(workspace, nodeId, scope)).toThrow('INVALID_VALUE')
  })

  it('凍結稿不能再凍結新的輸入', () => {
    const frozen: ResearchWorkspace = { ...workspace, conflict: { reason: 'version-mismatch', mismatches: [], detectedAt: 1 } }

    expect(() => freezeResearchInput(frozen, 'q:1', [])).toThrow('WORKSPACE_FROZEN')
  })
})

describe('isResearchInputCurrent', () => {
  const selection = [{ ref: 'n:N-20261127-100000-ABCD', kind: 'note' as const, versionHash: 'v1' }, { ref: 'n:N-20261127-100000-EFGH', kind: 'note' as const, versionHash: 'v2', excerpt: '節錄' }]
  const selected: ResearchWorkspace = { ...workspace, selectedMaterials: selection }
  const input = () => freezeResearchInput(selected, 'q:1', [material('甲')])

  it('版本、版面、選取順序、其他問題改了仍是目前的輸入', () => {
    expect(isResearchInputCurrent({
      ...selected, revision: 99, layout: { 'q:1': { x: 1, y: 2, collapsed: true } }, selectedMaterials: [...selection].reverse(),
      questions: [...selected.questions, { id: 'q:2', parentRef: 'q:1', text: '子問題', origin: 'manual' }],
    }, input())).toBe(true)
  })

  it.each<[string, Partial<ResearchWorkspace>]>([
    ['問題改名', { questions: [{ ...workspace.questions[0], text: '改過' }] }],
    ['問題刪除', { questions: [] }],
    ['少選一項', { selectedMaterials: selection.slice(1) }],
    ['節錄內容改了', { selectedMaterials: [selection[0], { ...selection[1], excerpt: '另一段' }] }],
    ['凍結', { conflict: { reason: 'version-mismatch', mismatches: [], detectedAt: 1 } }],
  ])('%s：過期', (_name, change) => {
    expect(isResearchInputCurrent({ ...selected, ...change }, input())).toBe(false)
  })

  it('材料指紋被 inputHash 蓋住：改掉指紋就不算同一份輸入', () => {
    const frozen = input()
    const emptied: ResearchWorkspace = { ...selected, selectedMaterials: [] }
    expect(isResearchInputCurrent(emptied, { ...frozen, selectionHash: researchSelectionHash([]) })).toBe(false)
  })
})

describe('excerptOf', () => {
  it('節錄寫明範圍，而且不切壞代理對字元', () => {
    const excerpt = excerptOf('𠮷野家的筆記內容', 2)

    expect(excerpt.startsWith('𠮷野\n')).toBe(true)
    expect(excerpt).toContain('節錄：以上是前 2 字，原文共 8 字')
    expect(excerpt).not.toContain('家')
  })
})
