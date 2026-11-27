// ALMNC-96.8（P08）：研究卡在「等你定」與工作台的投影——只驗目前筆記庫與對帳是否完成，不合併、不混批。
import { describe, expect, it } from 'vitest'
import type { Proposal } from '@/lib/collect/types'
import { projectDecisions, projectProposals, sameThingKey, type CollectItemLike, type ProjectInput } from '@/lib/decide/project'
import { staleProposals } from '@/lib/proposals/trail'
import { actionForKey, buildReviewCards } from '@/lib/workbench/cards'
import { commanderPublication, noteStep, researchCollectItem } from './proposal.test-data'

const scope = { vaultIdentity: 'custom:/vault' }
const other = { vaultIdentity: 'custom:/other' }
const publication = commanderPublication(scope, 'pub', 'run-1', { steps: [noteStep('pub', 's1'), noteStep('pub', 's2', 'note.edit')] })
const research = () => [researchCollectItem(publication, 's1'), researchCollectItem(publication, 's2')]
const plainProposal = (id: string, over: Partial<Proposal> = {}) => ({
  id, kind: 'note' as const, title: '步行與心血管風險', body: '', due: '', time: '', tags: [] as string[], status: 'wait' as const, ...over,
})
const plain = (id = 'capture-1', proposals = [plainProposal('p1')]): CollectItemLike =>
  ({ id, createdAt: 1, state: 'ready', input: { text: '原文' }, proposals })
const ready = { currentResearchScope: scope, reconciliationReady: true }
const keys = (items: CollectItemLike[], over: Partial<ProjectInput> = {}) =>
  projectProposals({ items, tasks: [], journal: null, ...over }).map(item => item.key)
const researchKeys = research().map(item => `collect:${item.id}:${item.proposals[0].id}`)

describe('研究卡的投影', () => {
  it('foreign_research_collect_proposal_is_not_projected', () => {
    const items = [plain(), ...research()]
    expect(keys(items, ready)).toEqual(['collect:capture-1:p1', ...researchKeys])
    // 別的筆記庫的研究卡看不到；一般卡不受影響。
    expect(keys(items, { ...ready, currentResearchScope: other })).toEqual(['collect:capture-1:p1'])

    // 記憶體裡被剝掉記號、被改成別種提案的研究卡，也不能當一般提案投影出來。
    const [card] = research()
    const stripped = { ...card, proposals: [{ ...card.proposals[0], research: undefined, researchReview: undefined }] }
    const tampered = { ...card, proposals: [{ ...card.proposals[0], kind: 'task' as const }] }
    const moved = { ...card, id: 'capture-9' }
    for (const bad of [stripped, tampered, moved]) expect(keys([bad], ready)).toEqual([])
  })

  it('missing_scope_hides_all_research_collect_items', () => {
    const items = [plain(), ...research()]
    const hidden: Array<Partial<ProjectInput>> = [
      {}, { reconciliationReady: true }, { currentResearchScope: null, reconciliationReady: true },
      { currentResearchScope: scope }, { currentResearchScope: scope, reconciliationReady: false },
    ]
    for (const context of hidden) {
      expect(keys(items, context)).toEqual(['collect:capture-1:p1'])
      expect(projectDecisions({ items, tasks: [], journal: null, ...context }).map(item => item.key)).toEqual(['collect:capture-1:p1'])
    }
    // 每週回顧與電子紙投影時不給 scope：研究卡刻意不列進去（連 14 天清單也沒有）。
    const pending = projectProposals({ items, tasks: [], journal: null })
    expect(staleProposals(pending, 100 * 86_400_000).map(item => item.key)).toEqual(['collect:capture-1:p1'])
    // 還沒確定存好（held）的卡，scope 對了也不投影。
    expect(keys(research().map(item => ({ ...item, held: true })), ready)).toEqual([])
  })

  it('research_card_never_merges_as_duplicate', () => {
    // 標題完全相同的兩份研究出版，加上一則同名的一般提案：三張卡各自一列。
    const twin = commanderPublication(scope, 'twin', 'run-2')
    const items = [researchCollectItem(publication, 's1'), researchCollectItem(twin, 's1'), plain()]
    const out = projectDecisions({ items, tasks: [], journal: null, ...ready })
    expect(out).toHaveLength(3)
    expect(out.map(item => item.duplicates)).toEqual([[], [], []])
    const [first, second] = [items[0], items[1]].map(item => sameThingKey(item.proposals[0] as Proposal))
    expect(first).not.toBe(second)
    expect(first).not.toBe(sameThingKey(plainProposal('p1')))
    expect(first).toBe(JSON.stringify(['research', scope.vaultIdentity, 'pub', 's1', 0]))
    // 同一個版本在記憶體裡出現兩次（不該發生）也不併進 duplicates：放棄一張不能順手處理另一張。
    const doubled = projectDecisions({ items: [items[0], items[0]], tasks: [], journal: null, ...ready })
    expect(doubled.map(item => item.duplicates)).toEqual([[]])
  })

  it('research_proposals_do_not_merge_into_plain_collect_batch', () => {
    const knowledge = (id: string) => plainProposal(id, { title: `知識 ${id}`, noteType: 'knowledge', sourceIds: ['S-20261127-000000-EEEE'] })
    const items = [plain('capture-1', [knowledge('a'), knowledge('b')]), ...research()]
    const proposals = projectDecisions({ items, tasks: [], journal: null, ...ready })
    const cards = buildReviewCards({ proposals, now: 2000 })
    const batch = cards.find(card => card.kind === 'batch')!
    expect(batch.batch?.map(item => item.key)).toEqual(['collect:capture-1:a', 'collect:capture-1:b'])
    const single = cards.filter(card => card.kind === 'proposal')
    expect(single.map(card => card.key)).toEqual(researchKeys)

    // 就算研究卡哪天帶了和一般知識筆記一樣的合批條件，也不併進那一批。
    const forged = proposals.map(item => item.research
      ? { ...item, noteType: 'knowledge' as const, sourceIds: ['S-20261127-000000-EEEE'], preview: { type: 'newNote' as const, diff: { context: [], removed: [], added: [], hidden: 0 } } }
      : item)
    const mixed = buildReviewCards({ proposals: forged, now: 2000 }).find(card => card.kind === 'batch')!
    expect(mixed.batch?.map(item => item.key)).toEqual(['collect:capture-1:a', 'collect:capture-1:b'])

    // 工作台上的研究卡：新增／補充，這一版接受不能按、也沒有放棄；只能再次討論。
    expect(single.map(card => card.verb)).toEqual(['add', 'supplement'])
    for (const card of single) {
      expect(card.label).toBe('knowledge')
      expect(card.actions).toEqual(['accept', 'discuss'])
      expect(card.disabledActions).toEqual(['accept'])
      expect(actionForKey(card, 'A')).toBeUndefined()
      expect(actionForKey(card, 'X')).toBeUndefined()
      expect(actionForKey(card, 'D')).toBe('discuss')
    }
    // 投影帶著研究參照與完整審核內容，預覽不必再讀資料庫。
    expect(proposals.find(item => item.key === researchKeys[1])).toMatchObject({
      research: { publicationId: 'pub', stepId: 's2' },
      researchReview: { action: 'note.edit', notePath: '筆記/步行筆記.md' },
      preview: { type: 'file', path: '筆記/步行筆記.md' },
      duplicates: [],
    })
  })

  it('新版本還沒確定存好之前不會讓舊版消失；存好之後舊版被取代、只剩一張', () => {
    const old = researchCollectItem(publication, 's1')
    const oldKey = researchKeys[0]
    const revised = commanderPublication(scope, 'pub2', 'run-1', {
      revision: 1,
      steps: [noteStep('pub2', 's1', 'note.create', { itemRevision: 1, body: '改過的內文', supersedes: { publicationId: 'pub', stepId: 's1', proposalKey: oldKey } })],
    })
    const next = researchCollectItem(revised, 's1')
    expect(keys([{ ...next, held: true }, old], ready)).toEqual([oldKey])
    expect(keys([next, old], ready)).toEqual([`collect:${next.id}:${next.proposals[0].id}`])
  })
})
