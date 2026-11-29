// ALMNC-96.8（P08）測試資料：一份指揮官提案的 journal（兩種步驟），只組出公開型別的值。
import { contentVersion } from '@/lib/ops/version'
import { researchItemId, researchProposalId, toResearchProposal } from './proposal-adapter'
import type { ResearchPublication, ResearchPublicationStep, ResearchScope, ResearchStepReview } from './types'

export const REVIEW_NOTE_ID = 'N-20261127-000000-CCCC'
export const EDIT_BEFORE = '---\nid: N-20261127-000000-CCCC\n---\n# 步行筆記\n\n原本的內文。\n'

export function reviewFixture(over: Partial<ResearchStepReview> = {}): ResearchStepReview {
  return {
    version: 1, itemRevision: 0, title: '步行與心血管風險', body: '每天步行和較低的心血管風險相關。', evidenceIds: ['e-note', 'e-meta'],
    sources: [
      { evidenceId: 'e-note', title: '步行筆記', noteId: REVIEW_NOTE_ID, check: 'selected_note' },
      { evidenceId: 'e-meta', title: '被擋的頁面', url: 'https://blocked.test/b', check: 'metadata_only' },
    ],
    question: '步行和心血管風險有什麼關係？', sufficiency: 'sufficient', commander: { agentId: 'mia', name: 'Mia' },
    researcher: { agentId: 'nora', name: 'Nora' }, answerModel: { provider: '供應者甲', model: 'writer-1' }, requestId: 'req-propose',
    ...over,
  }
}

export function noteStep(publicationId: string, stepId: string, type: 'note.create' | 'note.edit' = 'note.create', over: Partial<ResearchStepReview> = {}): ResearchPublicationStep {
  const edit = type === 'note.edit'
  const review = reviewFixture(edit
    ? { title: '步行筆記', body: '補充：步數越多風險越低。', noteId: REVIEW_NOTE_ID, notePath: '筆記/步行筆記.md', ...over }
    : over)
  const before = edit ? EDIT_BEFORE : null
  const after = edit ? `${EDIT_BEFORE.trimEnd()}\n\n${review.body}\n` : `# ${review.title}\n\n${review.body}\n`
  const itemId = researchItemId(publicationId, stepId, review.itemRevision)
  return {
    id: stepId, type, targetRef: edit ? `n:${REVIEW_NOTE_ID}` : `new:${review.title}`, status: 'pending',
    beforeHash: contentVersion(before), afterHash: contentVersion(after), before, after, opIds: [], dependsOn: [], review,
    outboxState: 'pending', collectItemId: itemId, proposalId: researchProposalId(itemId),
  }
}

export function commanderPublication(scope: ResearchScope, id: string, runId: string, over: Partial<ResearchPublication> = {}): ResearchPublication {
  return {
    id, scope: { ...scope }, runId, revision: 0, authorRole: 'commander', authorAgentId: 'mia', sourceIds: [], createdAt: 1000,
    steps: [noteStep(id, 's1')], ...over,
  }
}

/** 工作台上的一張研究卡：journal 步驟轉成的收集項目。 */
export function researchCollectItem(publication: ResearchPublication, stepId: string, createdAt = 1000) {
  const step = publication.steps.find(item => item.id === stepId)!
  return {
    id: step.collectItemId!, createdAt, state: 'ready' as const, source: 'ai' as const,
    input: { kind: 'text' as const, text: '', name: '指揮官研究提案' },
    proposals: [{ ...toResearchProposal(publication, stepId), status: 'wait' as 'wait' | 'ok' | 'no' }],
  }
}

export const MOC_BEFORE = '---\nid: M-20261127-000000-AAAA\nkind: domain\n---\n# 健康\n\n## ③ 章節\n\n### 運動\n<!-- C-20261127-000000-BBBB -->\n- [[舊筆記]] ── 原本就在\n\n## ④ 重點結論\n\n先留著。\n'

/** P09：筆記接受後生出的收錄步驟（只在 MOC 章節裡插一行）。 */
export function membershipStep(publicationId: string, stepId = 'm1', dependsOn = 's1'): ResearchPublicationStep {
  const notePath = '10 Inbox/步行與心血管風險.md'
  const chapter = { mocId: 'M-20261127-000000-AAAA', mocTitle: '健康', chapterId: 'C-20261127-000000-BBBB', chapterTitle: '運動', relation: '研究整理' }
  const review = reviewFixture({ chapter, body: chapter.relation, noteId: REVIEW_NOTE_ID, notePath, mocPath: '健康.md' })
  const after = MOC_BEFORE.replace('- [[舊筆記]] ── 原本就在\n', '- [[舊筆記]] ── 原本就在\n- [[10 Inbox/步行與心血管風險]] ── 研究整理\n')
  const itemId = researchItemId(publicationId, stepId, review.itemRevision)
  return {
    id: stepId, type: 'moc.entry.add', targetRef: `c:${chapter.chapterId}`, status: 'pending', before: MOC_BEFORE, after,
    beforeHash: contentVersion(MOC_BEFORE), afterHash: contentVersion(after), opIds: [], dependsOn: [dependsOn], review,
    outboxState: 'pending', collectItemId: itemId, proposalId: researchProposalId(itemId), preparedPath: '健康.md',
  }
}
