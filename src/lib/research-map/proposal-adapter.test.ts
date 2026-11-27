// ALMNC-96.8（P08）：journal → 收集提案的轉換與讀回時的形狀檢查。
import { describe, expect, it } from 'vitest'
import type { Proposal } from '@/lib/collect/types'
import { isResearchProposal, readResearchProposal, researchItemId, researchProposalId, toResearchProposal } from './proposal-adapter'
import { commanderPublication, EDIT_BEFORE, noteStep } from './proposal.test-data'

const scope = { vaultIdentity: 'custom:/vault' }
const publication = commanderPublication(scope, 'pub', 'run-1', { steps: [noteStep('pub', 's1'), noteStep('pub', 's2', 'note.edit')] })

describe('toResearchProposal', () => {
  it('collect_research_proposal_has_origin_evidence_and_full_preview', () => {
    const step = publication.steps[0]
    const proposal = toResearchProposal(publication, step.id)
    expect(proposal.research?.publicationId).toBe(publication.id)
    // 提出者是指揮官；研究員、研究問題、回答模型與每一則來源的核對等級都跟著走。
    expect(proposal.drafter).toEqual({ role: 'commander', agentId: 'mia' })
    expect(proposal.research).toEqual({
      version: 1, scope, publicationId: 'pub', stepId: 's1', publicationRevision: 0, evidenceIds: ['e-note', 'e-meta'],
    })
    expect(proposal.researchReview).toMatchObject({
      action: 'note.create', before: null, after: step.after, question: '步行和心血管風險有什麼關係？',
      commander: { agentId: 'mia', name: 'Mia' }, researcher: { agentId: 'nora', name: 'Nora' },
      answerModel: { provider: '供應者甲', model: 'writer-1' },
    })
    expect(proposal.researchReview?.sources.map(source => source.check)).toEqual(['selected_note', 'metadata_only'])
    // 研究證據不能變成資料源：收下時才不會建立 S 連結或寫進 frontmatter。
    expect(proposal.sourceIds).toBeUndefined()
    expect(proposal.journalTag).toBeUndefined()

    const edit = toResearchProposal(publication, 's2')
    expect(edit.researchReview).toMatchObject({ action: 'note.edit', before: EDIT_BEFORE, notePath: '筆記/步行筆記.md' })
    expect(edit.researchReview?.after.startsWith(EDIT_BEFORE.trimEnd())).toBe(true)
  })

  it('research_revision_id_is_namespaced_and_survives_reload', () => {
    const revised = commanderPublication(scope, 'pub2', 'run-1', { revision: 1, steps: [noteStep('pub2', 's1', 'note.create', { itemRevision: 1 })] })
    const proposal = toResearchProposal(revised, 's1')
    expect(researchItemId('pub2', 's1', 1)).toBe('research:pub2:s1:r1')
    expect(proposal.id).toBe(researchProposalId('research:pub2:s1:r1'))
    expect(proposal.research?.publicationRevision).toBe(1)
    expect(readResearchProposal(structuredClone(proposal))).toEqual(proposal.research)
  })

  it('only_commander_can_author_research_publication', () => {
    for (const bad of [
      { ...publication, authorRole: 'expert' as never },
      { ...publication, authorAgentId: '' },
      { ...publication, authorAgentId: 'someone-else' },
    ]) expect(() => toResearchProposal(bad, 's1')).toThrow('INVALID_VALUE')
    const proposal = toResearchProposal(publication, 's1')
    expect(readResearchProposal({ ...proposal, drafter: { role: 'expert', agentId: 'mia' } })).toBeNull()
    expect(readResearchProposal({ ...proposal, drafter: undefined })).toBeNull()
  })

  it('匯入歷史、沒有審核內容、id 對不上、不是筆記步驟的都轉不成卡', () => {
    const [step] = publication.steps
    const bad = [
      { ...publication, historical: { sourcePublicationId: 'x', sourceVaultIdentity: 'y', importedAt: 1 } },
      { ...publication, steps: [{ ...step, review: undefined }] },
      { ...publication, steps: [{ ...step, collectItemId: 'research:pub:s1:r9' }] },
      { ...publication, steps: [{ ...step, type: 'moc.entry.add' as const }] },
    ]
    for (const value of bad) expect(() => toResearchProposal(value, 's1')).toThrow('INVALID_VALUE')
    expect(() => toResearchProposal(publication, 'nope')).toThrow('INVALID_VALUE')
  })
})

describe('readResearchProposal', () => {
  const good = toResearchProposal(publication, 's1')
  const edit = toResearchProposal(publication, 's2')
  const cases: Array<[string, Proposal]> = [
    ['未知版本', { ...good, research: { ...good.research!, version: 2 as never } }],
    ['多了欄位', { ...good, research: { ...good.research!, approval: 'yes' } as never }],
    ['缺 metadata', { ...good, research: undefined }],
    ['缺審核內容', { ...good, researchReview: undefined }],
    ['id 和版本對不上', { ...good, research: { ...good.research!, publicationRevision: 3 } }],
    ['證據清單被改', { ...good, research: { ...good.research!, evidenceIds: ['e-note'] } }],
    ['內文和審核內容不一致', { ...good, body: '偷換的內文' }],
    ['帶了資料源', { ...good, sourceIds: ['S-20261127-000000-EEEE'] }],
    ['帶了檔案變更', { ...good, change: { toolName: 'note_delete_file', args: {}, kind: 'delete', path: 'a.md', baseContent: 'a', summary: 'd' } }],
    ['帶了多則變更', { ...good, edits: [] }],
    ['變成任務', { ...good, kind: 'task' }],
    ['補充改掉了原文', { ...edit, researchReview: { ...edit.researchReview!, after: '# 整份換掉\n' } }],
    ['新增卻有原文', { ...good, researchReview: { ...good.researchReview!, before: '原文' } }],
  ]
  it.each(cases)('%s → 讀不出研究參照', (_name, proposal) => {
    expect(readResearchProposal(proposal)).toBeNull()
  })

  it('任何研究痕跡都算研究提案：metadata、審核內容或命名空間 id', () => {
    expect(isResearchProposal(good)).toBe(true)
    expect(isResearchProposal({ ...good, research: undefined, researchReview: undefined })).toBe(true)
    expect(isResearchProposal({ id: 'p1', research: good.research })).toBe(true)
    expect(isResearchProposal({ id: 'p1', researchReview: good.researchReview })).toBe(true)
    expect(isResearchProposal({ id: 'p1' }, 'research:pub:s1:r0')).toBe(true)
    expect(isResearchProposal({ id: 'p1' }, 'capture-1')).toBe(false)
  })
})
