// ALMNC-96.8（P08）：研究卡的再次討論走同一個 discussProposal／trail 入口，改版走研究的受控流程。
// 真的研究庫、真的 collect store、真的模型接點與嚴格解析；模型回覆、聊天與 store.json 是替身。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadItems } from '@/lib/collect/persist'
import type { ProposalDeps } from '@/lib/research-map/proposals'

const env = vi.hoisted(() => ({
  values: new Map<string, string>(), deps: undefined as unknown as ProposalDeps, genericAsk: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => env.values.has(key) ? JSON.parse(env.values.get(key)!) : undefined,
      set: async (key: string, value: unknown) => { env.values.set(`memory:${key}`, JSON.stringify(value)) },
      delete: async (key: string) => { env.values.delete(`memory:${key}`); return env.values.delete(key) },
      save: async () => {
        for (const [key, value] of [...env.values]) if (key.startsWith('memory:')) env.values.set(key.slice(7), value)
      },
    }),
  },
}))
// ALMNC-102：研究資料存本機私有表（note.db），不在 store.json。
const privateDb = await vi.hoisted(async () => (await import('@/lib/research-map/local-storage.test-db')).createDeviceLocalTestDb())
vi.mock('@/db', () => ({ getDb: async () => privateDb.db, executeRecordTransaction: async () => { throw new Error('not used') } }))
vi.mock('@/stores/chat', async () => {
  const { create } = await import('zustand')
  return { default: create(() => ({})) }
})
vi.mock('@/lib/research-map/proposal-runtime', () => ({ researchProposalDeps: () => env.deps }))
// 研究卡不能走一般的指揮官改版。
vi.mock('@/lib/commander/default-deps', () => ({
  createDefaultCommanderDeps: async () => ({
    ask: env.genericAsk, agentPrompt: async () => '', roster: async () => [], submitProposals: env.genericAsk, labels: { origin: () => '' },
  }),
}))

const useChatStore = (await import('@/stores/chat')).default
const useThreadsStore = (await import('@/stores/threads')).default
const useDecideStore = (await import('@/stores/decide')).default
const useProposalTrailStore = (await import('@/stores/proposals')).default
const useCollectStore = (await import('@/stores/collect')).default
const { projectDecisions, projectProposals } = await import('@/lib/decide/project')
const { discussProposal } = await import('./actions')
const { reviseProposal } = await import('@/lib/commander/revise')
const { createProposalHarness, NOTE_ID, CHAPTER_ID } = await import('@/lib/research-map/proposals.test-harness')
const { SCOPE } = await import('@/lib/research-map/lifecycle.test-harness')
const { draftResearchPublication, reviseResearchProposal } = await import('@/lib/research-map/proposals')
const { reconcileResearchOutbox } = await import('@/lib/research-map/outbox')

const conv = { id: 7, syncId: 's7', syncUpdatedAt: 0, title: '對話 7', createdAt: 1, updatedAt: 1, messageCount: 3, isPinned: false }
let chat: Record<string, ReturnType<typeof vi.fn>>
let p: Awaited<ReturnType<typeof createProposalHarness>>

beforeEach(async () => {
  vi.clearAllMocks()
  env.values.clear()
  privateDb.clear()
  let messages = 10
  chat = {
    initConversations: vi.fn(async () => {}),
    createConversation: vi.fn(async () => 7),
    switchConversation: vi.fn(async (id: number) => { useChatStore.setState({ currentConversationId: id, chats: [{ id: 1 }] as never }) }),
    insert: vi.fn(async (message: object) => ({ ...message, id: ++messages, createdAt: 0 })),
  }
  useChatStore.setState({ conversations: [conv], currentConversationId: null, chats: [], ...chat } as never, true)
  useThreadsStore.setState({ ...useThreadsStore.getInitialState(), projectsLoaded: true })
  useDecideStore.setState({ visible: true })
  useProposalTrailStore.setState({ trail: {} })
  useCollectStore.setState({ items: [], loadError: null })
  p = await createProposalHarness(useCollectStore)
  env.deps = p.deps
})

const format = (note: string) => `再次討論：${note}`
const pending = () => projectDecisions({
  items: useCollectStore.getState().items, tasks: [], journal: null, trail: useProposalTrailStore.getState().trail,
  currentResearchScope: SCOPE, reconciliationReady: true,
})
const keyOf = (item: { id: string, proposals: Array<{ id: string }> }) => `collect:${item.id}:${item.proposals[0].id}`
const draft = () => draftResearchPublication(p.request(), p.deps, new AbortController().signal)
const discuss = (key: string, note = '內文寫得保守一點') => discussProposal({ key, conversationId: 7 }, note, format)
const revisionReply = (value: unknown) => { p.reply.value = JSON.stringify(value) }

describe('研究卡的再次討論', () => {
  it('revision_supersedes_old_publication_without_double_cards', async () => {
    const original = await draft()
    const [oldCard] = useCollectStore.getState().items
    const oldKey = keyOf(oldCard)
    revisionReply({ title: '步行與心血管風險（保守版）', body: '目前資料只能說兩者相關。' })

    // 存檔途中不能同時看到兩張可決定的卡。
    const seen: number[] = []
    const persist = useCollectStore.getState().persist
    useCollectStore.setState({ persist: async () => { seen.push(pending().length); await persist() } })
    await expect(discuss(oldKey)).resolves.toBe(7)
    useCollectStore.setState({ persist })
    expect(Math.max(...seen)).toBeLessThanOrEqual(1)

    const [old, next] = await p.publications().then(list => [list.find(item => item.id === original.id)!, list.find(item => item.id !== original.id)!])
    expect(old.supersededBy).toBe(next.id)
    expect(old.steps[0].status).toBe('superseded')
    // 新出版寫下時版本是 1（接在舊版後面），記下送出回條後是 2。
    expect(next).toMatchObject({ revision: 2, runId: p.runId, authorRole: 'commander', authorAgentId: 'mia' })
    expect(next.steps[0].review?.itemRevision).toBe(1)
    expect(next.steps[0]).toMatchObject({ id: 's1', status: 'pending', outboxState: 'submitted' })

    const itemId = `research:${next.id}:s1:r1`
    expect(useCollectStore.getState().items.map(item => item.id)).toEqual([itemId])
    const newKey = `collect:${itemId}:${itemId}:proposal`
    expect(pending().map(item => item.key)).toEqual([newKey])
    expect(useProposalTrailStore.getState().trail[oldKey]?.supersededBy).toBe(newKey)
    expect(useThreadsStore.getState().cards[12]?.[0]).toMatchObject({
      title: '步行與心血管風險（保守版）', status: 'wait', source: { itemId, proposalId: `${itemId}:proposal` },
    })
    // 扣的是新的一次「再次討論」，用新的 requestId；一般的指揮官改版完全沒有被呼叫。
    expect(p.charged().map(row => row.operation)).toEqual(['propose', 'revise'])
    expect(new Set(p.charged().map(row => row.request_id)).size).toBe(2)
    expect(env.genericAsk).not.toHaveBeenCalled()
    // 再按一次舊卡：沒有舊版可討論了。
    await expect(discuss(oldKey)).resolves.toBeNull()
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(pending().map(item => item.key)).toEqual([newKey])

    // research_revision_id_is_namespaced_and_survives_reload（實際存檔→讀回）。
    const restored = await loadItems(Date.now())
    expect(restored.map(item => item.id)).toEqual([itemId])
    expect(restored[0].proposals[0]).toMatchObject({
      id: `${itemId}:proposal`, status: 'wait', previousProposalId: oldKey, conversationId: 7,
      research: { publicationId: next.id, publicationRevision: 1 },
    })
    useCollectStore.setState({ items: restored })
    expect(pending().map(item => item.key)).toEqual([newKey])
  })

  it('research_discussion_preserves_scope_and_evidence_metadata', async () => {
    p.plan.reply(p.plan.create({ chapter: { chapterId: CHAPTER_ID, relation: '研究整理' } }), p.plan.edit())
    const original = await draft()
    const cards = useCollectStore.getState().items
    const edit = cards.find(item => item.proposals[0].researchReview?.action === 'note.edit')!
    const before = structuredClone(edit.proposals[0])
    revisionReply({ append: '補充：只有觀察性證據。' })
    // 角色表換了人也不改掉原本記下的研究員與來源。
    p.deps.researcher = async () => ({ agentId: 'other', name: '別人' })
    await discuss(keyOf(edit))

    const revised = useCollectStore.getState().items.find(item => item.proposals[0].previousProposalId === keyOf(edit))!.proposals[0]
    expect(revised.research).toMatchObject({ scope: SCOPE, stepId: before.research!.stepId, evidenceIds: before.research!.evidenceIds })
    expect(revised.drafter).toEqual(before.drafter)
    const review = revised.researchReview!
    for (const field of ['sources', 'question', 'researcher', 'commander', 'noteId', 'notePath', 'action', 'before', 'chapter', 'answerModel'] as const) {
      expect(review[field]).toEqual(before.researchReview![field])
    }
    expect(review).toMatchObject({ body: '補充：只有觀察性證據。', itemRevision: 1, noteId: NOTE_ID })
    expect(review.after.startsWith(before.researchReview!.before!.trimEnd())).toBe(true)
    expect(revised.sourceIds).toBeUndefined()

    // 同一份出版的另一步不受影響，整份也還沒被標成被取代。
    const stored = (await p.h.repo.getPublication(SCOPE, original.id))!
    expect(stored.steps.map(step => step.status)).toEqual(['pending', 'superseded'])
    expect(stored.supersededBy).toBeUndefined()
    expect(pending()).toHaveLength(2)
    // 送給指揮官的內容：原步驟、使用者說明與對話，沒有工具。
    const prompt = p.ask.mock.calls.at(-1)![0]
    expect(prompt).toContain('You have no tools')
    expect(prompt).toContain('內文寫得保守一點')
    expect(prompt).toContain('補充：步數越多風險越低。')
    expect(prompt).toContain('"append"')
  })

  const failures: Array<[string, () => void]> = [
    ['模型呼叫失敗', () => { p.ask.mockRejectedValueOnce(new Error('503')) }],
    ['回覆想改種類', () => revisionReply({ type: 'note.delete', noteId: NOTE_ID })],
    ['回覆夾帶別的欄位', () => revisionReply({ title: '新標題', body: '新內文', evidenceIds: [] })],
    ['回覆沒有任何改變', () => revisionReply({ title: '步行與心血管風險', body: '每天步行和較低的心血管風險相關。' })],
    ['新版存不進去', () => {
      revisionReply({ title: '新標題', body: '新內文' })
      // 只讓收集的下一次存檔失敗（trail 也寫同一個 store.json）。
      const persist = useCollectStore.getState().persist
      useCollectStore.setState({ persist: async () => { useCollectStore.setState({ persist }); throw new Error('disk full') } })
    }],
    ['當日次數用完', () => p.h.db.sqlite.exec(
      `with recursive n(i) as (select 1 union all select i + 1 from n where i < 8)
       insert into research_budget (vault, request_id, day, operation, reserved_at, schema_version)
       select '${SCOPE.vaultIdentity}', 'full-' || i, '2026-11-27', 'expand', 1, 1 from n`)],
    ['研究之後工作稿改版', () => {
      revisionReply({ title: '新標題', body: '新內文' })
      p.ask.mockImplementationOnce(async () => { await p.h.reword(); return p.reply.value })
    }],
    ['指揮官停用', () => { p.commander.current = null }],
    ['舊版標不成被取代', () => {
      revisionReply({ title: '新標題', body: '新內文' })
      const save = p.h.repo.savePublication
      p.deps.repository = {
        ...p.h.repo,
        savePublication: async (scope, value, expected) => {
          if (value.steps.some(step => step.status === 'superseded')) throw new Error('db busy')
          await save(scope, value, expected)
        },
      }
    }],
  ]

  it.each(failures)('failed_discussion_keeps_original_pending：%s', async (_name, arrange) => {
    const original = await draft()
    const [card] = useCollectStore.getState().items
    const key = keyOf(card)
    arrange()
    await expect(discuss(key)).rejects.toThrow()

    expect(useCollectStore.getState().items.filter(item => !item.held)).toEqual([card])
    expect(pending().map(item => [item.key, item.status])).toEqual([[key, 'wait']])
    expect(useProposalTrailStore.getState().trail[key]?.supersededBy).toBeUndefined()
    expect(useProposalTrailStore.getState().trail[key]?.discussion).toBeUndefined()
    const publications = await p.publications()
    expect(publications.find(item => item.id === original.id)!.steps[0].status).toBe('pending')
    // 失敗的新版（如果寫進過 journal）一定是撤回，之後的對帳不會補出第二張。
    for (const other of publications.filter(item => item.id !== original.id)) {
      expect(other.steps[0].outboxState).toBe('withdrawn')
    }
    p.deps.repository = p.h.repo
    if (_name !== '研究之後工作稿改版') {
      await reconcileResearchOutbox(SCOPE, p.deps)
      expect(useCollectStore.getState().items.map(item => item.id)).toEqual([card.id])
    }
    expect(useThreadsStore.getState().cards).toEqual({})
  })

  it.each(['applied', 'partial', 'conflict', 'rejected'] as const)('%s 的步驟不能再修訂，也不扣次', async status => {
    const publication = await draft()
    const [card] = useCollectStore.getState().items
    const stored = (await p.h.repo.getPublication(SCOPE, publication.id))!
    await p.h.repo.savePublication(SCOPE, { ...stored, revision: stored.revision + 1, steps: [{ ...stored.steps[0], status }] }, stored.revision)
    await expect(discuss(keyOf(card))).rejects.toMatchObject({ reason: 'decided' })
    expect(p.charged().map(row => row.operation)).toEqual(['propose'])
    expect(p.ask).toHaveBeenCalledTimes(1)
  })

  it('改版途中舊步驟被別處決定：新版撤回，不出現第二張卡', async () => {
    const publication = await draft()
    const [card] = useCollectStore.getState().items
    revisionReply({ title: '新標題', body: '新內文' })
    p.ask.mockImplementationOnce(async () => {
      const stored = (await p.h.repo.getPublication(SCOPE, publication.id))!
      await p.h.repo.savePublication(SCOPE, { ...stored, revision: stored.revision + 1, steps: [{ ...stored.steps[0], status: 'rejected' }] }, stored.revision)
      return p.reply.value
    })
    await expect(discuss(keyOf(card))).rejects.toMatchObject({ reason: 'decided' })
    expect(useCollectStore.getState().items.map(item => item.id)).toEqual([card.id])
    expect(await p.publications()).toHaveLength(1)
  })

  it('新版已送出、舊步驟還沒標成被取代時中斷：對帳補標並清掉舊卡', async () => {
    const original = await draft()
    const [card] = useCollectStore.getState().items
    revisionReply({ title: '新標題', body: '新內文' })
    await reviseResearchProposal({
      original: card.proposals[0], note: '改', history: [], requestId: 'rev-1', scope: SCOPE,
    }, p.deps, new AbortController().signal)
    const stored = (await p.h.repo.getPublication(SCOPE, original.id))!
    await p.h.repo.savePublication(SCOPE, {
      ...stored, revision: stored.revision + 1, supersededBy: undefined, steps: [{ ...stored.steps[0], status: 'pending' }],
    }, stored.revision)
    useCollectStore.setState(state => ({ items: [...state.items, structuredClone(card)] }))
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect((await p.h.repo.getPublication(SCOPE, original.id))!.steps[0].status).toBe('superseded')
    expect(pending()).toHaveLength(1)
    expect(useCollectStore.getState().items).toHaveLength(1)
  })

  it('一般的指揮官改版拒絕研究提案：不能用通用欄位改寫研究卡', async () => {
    await draft()
    const [card] = useCollectStore.getState().items
    const ask = vi.fn(async () => '{"title":"改"}')
    await expect(reviseProposal(
      { original: card.proposals[0], key: keyOf(card), conversationId: 7, note: '改', history: [] },
      { ask, roster: async () => [], agentPrompt: async () => '' },
    )).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    expect(ask).not.toHaveBeenCalled()
  })

  it('再次討論中的研究卡仍算待決定；中途重開後回到待審', async () => {
    await draft()
    const [card] = useCollectStore.getState().items
    const key = keyOf(card)
    let during: Array<[string, string]> = []
    p.ask.mockImplementationOnce(async () => {
      during = projectProposals({
        items: useCollectStore.getState().items, tasks: [], journal: null, trail: useProposalTrailStore.getState().trail,
        currentResearchScope: SCOPE, reconciliationReady: true,
      }).map(item => [item.key, item.status])
      throw new Error('closed')
    })
    await expect(discuss(key)).rejects.toThrow()
    expect(during).toEqual([[key, 'discussing']])
  })
})
