// ALMNC-96.8（P08）：指揮官提案——只有按下去才提、只准新增與補充、journal 先行、收集卡持久送出、失敗不留可接受的卡。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { projectDecisions } from '@/lib/decide/project'
import { researchItemId, researchProposalId, toResearchProposal } from './proposal-adapter'
import { commanderPublication, membershipStep, noteStep } from './proposal.test-data'
import { CHAPTER_ID, createProposalHarness, MOC_ID, NOTE_ID, NOTE_PATH, NOTE_RAW, type ProposalHarness } from './proposals.test-harness'
import { NOTE, OTHER_SCOPE, SCOPE } from './lifecycle.test-harness'
import { reconcileResearchOutbox, type ResearchCollectItem } from './outbox'
import { checkResearchStepForAction, draftResearchPublication, reviseResearchProposal } from './proposals'
import { materializeResearchDecision } from '@/stores/collect'
import { parseCollectItemsWithQuarantine } from '@/lib/collect/persist'

const store = vi.hoisted(() => ({
  values: new Map<string, string>(), failSave: 0, onSave: undefined as undefined | (() => void | Promise<void>),
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => store.values.has(key) ? JSON.parse(store.values.get(key)!) : undefined,
      set: async (key: string, value: unknown) => { store.values.set(`memory:${key}`, JSON.stringify(value)) },
      delete: async (key: string) => { store.values.delete(`memory:${key}`); return store.values.delete(key) },
      save: async () => {
        await store.onSave?.()
        if (store.failSave > 0) { store.failSave -= 1; throw new Error('disk full') }
        for (const [key, value] of [...store.values]) {
          if (key.startsWith('memory:')) store.values.set(key.slice('memory:'.length), value)
        }
      },
    }),
  },
}))

// ALMNC-102：研究資料存本機私有表（note.db），不在 store.json。
const privateDb = await vi.hoisted(async () => (await import('@/lib/research-map/local-storage.test-db')).createDeviceLocalTestDb())
vi.mock('@/db', () => ({ getDb: async () => privateDb.db, executeRecordTransaction: async () => { throw new Error('not used') } }))
const useCollectStore = (await import('@/stores/collect')).default
type SavedItem = { id: string, proposals: Array<{ id: string }> }
/** 存下來的收集清單：研究卡在本機私有表，其他在 store.json。 */
const saved = () => [
  ...privateDb.stored<SavedItem[]>('collectItems') ?? [],
  ...JSON.parse(store.values.get('collectItems') ?? '[]') as SavedItem[],
]

let p: ProposalHarness
beforeEach(async () => {
  store.values.clear()
  privateDb.clear()
  store.failSave = 0
  store.onSave = undefined
  useCollectStore.setState({ items: [], loadError: null })
  p = await createProposalHarness(useCollectStore)
})

const signal = () => new AbortController().signal
const draft = (over: Parameters<ProposalHarness['request']>[0] = {}, abort = signal()) =>
  draftResearchPublication(p.request(over), p.deps, abort)
/** 工作台看得到的卡（研究範圍正確、對帳完成）。 */
const visible = () => projectDecisions({
  items: useCollectStore.getState().items, tasks: [], journal: null, currentResearchScope: SCOPE, reconciliationReady: true,
})
const refusal = (reason: string) => expect.objectContaining({ reason })

describe('draftResearchPublication', () => {
  it('decided_cards_pruned_by_retention_stay_undoable_and_are_not_flagged_for_repair', async () => {
    const publication = await draft()
    const step = publication.steps[0]
    const applied = { ...publication, revision: publication.revision + 1, steps: [{ ...step, status: 'applied' as const }] }
    await p.h.repo.savePublication(SCOPE, applied, publication.revision)
    await materializeResearchDecision(applied, step.id)
    // 四天後重開：收集只留三天已決定的項目（DECIDED_KEEP_MS），研究的復原窗口是 30 天。
    const reloaded = parseCollectItemsWithQuarantine(saved(), publication.createdAt + 4 * 86_400_000)
    expect(reloaded.items).toEqual([])
    useCollectStore.setState({ items: [] })
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect((await p.h.repo.getPublication(SCOPE, publication.id))!.steps[0]).not.toHaveProperty('repairState')
    expect(p.cards()).toEqual([])
    // 復原時卡片已經不在：journal 照樣記，鏡像不用重建卡片。
    await expect(materializeResearchDecision({ ...applied, steps: [{ ...applied.steps[0], status: 'undone' }] }, step.id)).resolves.toBeUndefined()
    expect(p.cards()).toEqual([])
  })

  it('terminal_or_removed_journal_is_never_recreated_by_outbox', async () => {
    await draft()
    p.h.db.sqlite.exec('delete from research_publications')
    useCollectStore.setState({ items: [] })
    store.values.delete('collectItems')
    privateDb.remove('collectItems')
    const statuses = ['applied', 'rejected', 'undone', 'removed', 'superseded', 'conflict'] as const
    // outbox 還是 pending（沒送完）和 submitted（送過）兩種都不能因為卡片不在就補一張。
    const steps = statuses.flatMap((status, index) => [
      { ...noteStep('final', `p${index}`), status },
      { ...noteStep('final', `s${index}`), status, outboxState: 'submitted' as const },
    ])
    steps.push({ ...noteStep('final', 'tomb'), tombstone: { removedAt: 1 } } as typeof steps[number])
    await p.h.repo.savePublication(SCOPE, commanderPublication(SCOPE, 'final', p.runId, { steps }), null)
    await reconcileResearchOutbox(SCOPE, p.deps)
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    expect(saved()).toEqual([])
  })

  it('direct_collect_undo_cannot_bypass_research_journal', async () => {
    const publication = await draft()
    const step = publication.steps[0]
    const collect = useCollectStore.getState()
    await expect(collect.accept(step.collectItemId!, step.proposalId!)).rejects.toThrow('RESEARCH_DECISION_UNAVAILABLE')
    expect(await collect.undo(step.collectItemId!, step.proposalId!)).toBe(false)
    collect.reject(step.collectItemId!, step.proposalId!)
    collect.reopen(step.collectItemId!, step.proposalId!)
    collect.restore(step.collectItemId!, step.proposalId!)
    collect.remove(step.collectItemId!)
    expect((await p.h.repo.getPublication(SCOPE, publication.id))!.steps[0].status).toBe('pending')
    expect(useCollectStore.getState().items.find(item => item.id === step.collectItemId)?.proposals[0].status).toBe('wait')
  })

  it('restore_crash_before_collect_save_reconciles_at_boot', async () => {
    const publication = await draft()
    const step = publication.steps[0]
    const rejected = { ...publication, revision: publication.revision + 1,
      steps: [{ ...step, status: 'rejected' as const }] }
    await p.h.repo.savePublication(SCOPE, rejected, publication.revision)
    await materializeResearchDecision(rejected, step.id)
    const itemId = researchItemId(publication.id, step.id, step.review!.itemRevision + 1)
    const restored = { ...rejected, revision: rejected.revision + 1,
      steps: [{ ...step, status: 'pending' as const, outboxState: 'pending' as const, submitReceipt: undefined,
        collectItemId: itemId, proposalId: researchProposalId(itemId), review: { ...step.review!, itemRevision: step.review!.itemRevision + 1 } }] }
    await p.h.repo.savePublication(SCOPE, restored, rejected.revision)
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect((await p.h.repo.getPublication(SCOPE, publication.id))!.steps[0]).toMatchObject({ status: 'pending', outboxState: 'submitted', collectItemId: itemId })
    expect(useCollectStore.getState().items.find(item => item.id === itemId)?.proposals[0].status).toBe('wait')
    expect(useCollectStore.getState().items.find(item => item.id === step.collectItemId)?.proposals[0].status).toBe('no')
  })
  it('research_ready_alone_does_not_submit_a_proposal', async () => {
    // 研究跑完（任務中心也收工了），沒有按「交給指揮官」：沒有提案、沒有卡、沒有多扣次數、沒有問指揮官。
    expect(p.run.status).toBe('ready')
    expect(await p.publications()).toEqual([])
    expect(p.cards()).toEqual([])
    expect(saved()).toEqual([])
    expect(p.charged()).toEqual([])
    expect(p.ask).not.toHaveBeenCalled()

    const publication = await draft()
    expect(await p.publications()).toEqual([publication])
    expect(visible()).toHaveLength(1)
    expect(p.charged()).toEqual([{ operation: 'propose', request_id: 'request-1' }])
    expect(p.ask).toHaveBeenCalledTimes(1)
  })

  it('journal 先記、收集卡持久存好才算送出；卡片帶指揮官、研究員、來源與完整內容', async () => {
    p.plan.reply(p.plan.create({ chapter: { chapterId: CHAPTER_ID, relation: '研究整理' } }), p.plan.edit())
    const publication = await draft()
    // revision 2＝寫下時 0，兩個步驟各記一次送出回條。
    expect(publication).toMatchObject({ authorRole: 'commander', authorAgentId: 'mia', revision: 2, sourceIds: [], runId: p.runId })
    expect(publication.steps.map(step => [step.type, step.status, step.outboxState])).toEqual([
      ['note.create', 'pending', 'submitted'], ['note.edit', 'pending', 'submitted'],
    ])
    // 首次只有筆記步驟；章節收錄意圖記在步驟上，MOC 步驟由 P09 在接受筆記後生成。
    expect(publication.steps.some(step => step.type === 'moc.entry.add')).toBe(false)
    expect(publication.steps[0].review?.chapter).toEqual({
      mocId: MOC_ID, mocTitle: '健康', chapterId: CHAPTER_ID, chapterTitle: '運動', relation: '研究整理',
    })
    expect(publication.steps[1]).toMatchObject({ targetRef: `n:${NOTE_ID}`, before: NOTE_RAW })
    expect(publication.steps[1].after).toBe(`${NOTE_RAW.trimEnd()}\n\n補充：步數越多風險越低。\n`)
    for (const step of publication.steps) {
      expect(step.submitReceipt).toMatchObject({ collectItemId: step.collectItemId, proposalId: step.proposalId })
    }
    expect(saved().map(item => item.id).sort()).toEqual(publication.steps.map(step => step.collectItemId).sort())
    const card = visible()[0]
    expect(card.drafter).toEqual({ role: 'commander', agentId: 'mia' })
    expect(card.researchReview).toMatchObject({
      researcher: { agentId: 'nora', name: 'Nora' }, commander: { agentId: 'mia', name: 'Mia' },
      sources: [{ evidenceId: p.evidence.id, check: 'selected_note', noteId: NOTE_ID }],
    })
    expect(useCollectStore.getState().items.every(item => !item.held)).toBe(true)
  })

  it('only_commander_can_author_research_publication', async () => {
    p.commander.current = null
    await expect(draft()).rejects.toEqual(refusal('commander-disabled'))
    expect(await p.publications()).toEqual([])
    expect(p.charged()).toEqual([])
    expect(p.ask).not.toHaveBeenCalled()
    // 資料庫層也只收指揮官寫的 journal。
    const forged = commanderPublication(SCOPE, 'forged', p.runId)
    for (const over of [{ authorRole: 'expert' as never }, { authorAgentId: '' }]) {
      await expect(p.h.repo.savePublication(SCOPE, { ...forged, ...over }, null)).rejects.toMatchObject({ code: 'INVALID_VALUE' })
      await expect(p.h.repo.commitPublication(SCOPE, { ...forged, ...over })).rejects.toMatchObject({ code: 'INVALID_VALUE' })
    }
    expect(await p.publications()).toEqual([])
  })

  it('unsupported_structural_actions_are_rejected', async () => {
    const replies: unknown[][] = [
      [{ type: 'note.delete', noteId: NOTE_ID, evidenceIds: [] }],
      [{ type: 'note.move', noteId: NOTE_ID, folder: '封存', evidenceIds: [] }],
      [{ type: 'note.merge', noteId: NOTE_ID, into: 'N-20261127-000000-DDDD', evidenceIds: [] }],
      [{ type: 'domain.create', title: '新領域', evidenceIds: [] }],
      [{ type: 'task.create', title: '排一個行程', due: '2026-11-30', evidenceIds: [] }],
      // 收錄不能單獨提：首次只有筆記步驟。
      [{ type: 'moc.entry.add', chapterId: CHAPTER_ID, noteId: NOTE_ID, evidenceIds: [] }],
      // 合法步驟裡夾帶別的欄位（整份改寫、刪除、搬移）也整則拒絕。
      [p.plan.edit({ before: '整份換掉' })],
      [p.plan.create({ folder: '../別處' })],
      [p.plan.create({ delete: [NOTE_PATH] })],
      [p.plan.create({ title: '../逃出資料夾' })],
      // 只能補充研究看過的筆記、收進現有章節、引用本次的證據。
      [p.plan.edit({ noteId: 'N-20261127-000000-ZZZZ' })],
      [p.plan.create({ chapter: { chapterId: 'C-20261127-000000-ZZZZ', relation: '新章節' } })],
      [p.plan.create({ evidenceIds: ['e-invented'] })],
      [p.plan.edit(), p.plan.edit({ append: '同一則補兩次' })],
      // 一則合法、一則不合法：整份不收。
      [p.plan.create(), { type: 'note.delete', noteId: NOTE_ID, evidenceIds: [] }],
      [],
    ]
    for (const steps of replies.slice(0, 9)) {
      p.plan.reply(...steps)
      await expect(draft()).rejects.toEqual(refusal('invalid-output'))
    }
    // 每次發起都扣一次；超過當日上限後換一個乾淨的帳本繼續驗其餘回覆。
    p.h.db.sqlite.exec("delete from research_budget where operation = 'propose'")
    for (const steps of replies.slice(9)) {
      p.plan.reply(...steps)
      await expect(draft()).rejects.toEqual(refusal('invalid-output'))
    }
    expect(await p.publications()).toEqual([])
    expect(p.cards()).toEqual([])
  })

  it('接點被換掉時，不合格的提案在寫入前再擋一次', async () => {
    p.deps.propose = async () => ({ steps: [{ type: 'note.delete', noteId: NOTE_ID } as never] })
    await expect(draft()).rejects.toEqual(refusal('invalid-output'))
    expect(await p.publications()).toEqual([])
  })

  it('cancel_before_submit_commits_no_collect_proposal', async () => {
    // 1. 指揮官回覆途中取消：沒有 journal、沒有卡。
    const first = new AbortController()
    p.ask.mockImplementationOnce(async () => { first.abort(); return p.reply.value })
    await expect(draft({}, first.signal)).rejects.toEqual(refusal('cancelled'))
    expect(await p.publications()).toEqual([])
    expect(p.cards()).toEqual([])

    // 2. journal 已經寫下、卡片送出之前取消：journal 標成撤回，收集裡什麼都沒有，之後的對帳也不補。
    const second = new AbortController()
    const commit = p.h.repo.commitPublication
    p.deps.repository = { ...p.h.repo, commitPublication: async (scope, value) => { await commit(scope, value); second.abort() } }
    await expect(draft({}, second.signal)).rejects.toEqual(refusal('cancelled'))
    let [publication] = await p.publications()
    expect(publication.steps.map(step => [step.status, step.outboxState])).toEqual([['pending', 'withdrawn']])
    expect(p.cards()).toEqual([])
    expect(saved()).toEqual([])
    p.deps.repository = p.h.repo
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])

    // 3. 卡片存檔途中取消：已寫到磁碟的也撤掉，畫面上從沒出現過。
    p.h.db.sqlite.exec('delete from research_publications')
    const third = new AbortController()
    const seen: number[] = []
    store.onSave = () => { seen.push(visible().length); third.abort() }
    await expect(draft({}, third.signal)).rejects.toEqual(refusal('cancelled'))
    expect(seen[0]).toBe(0)
    expect(p.cards()).toEqual([])
    expect(saved()).toEqual([])
    ;[publication] = await p.publications()
    expect(publication.steps[0].outboxState).toBe('withdrawn')
  })

  it('切庫、關功能、指揮官中途停用：提交前最後檢查擋下', async () => {
    const cases: Array<[string, () => void, () => void]> = [
      ['scope-changed', () => { p.h.state.scope = OTHER_SCOPE }, () => { p.h.state.scope = SCOPE }],
      ['feature-disabled', () => { p.h.state.enabled = false }, () => { p.h.state.enabled = true }],
      ['commander-disabled', () => { p.commander.current = null }, () => { p.commander.current = { agentId: 'mia', name: 'Mia', instructions: '' } }],
    ]
    for (const [reason, change, restore] of cases) {
      p.ask.mockImplementationOnce(async () => { change(); return p.reply.value })
      await expect(draft()).rejects.toEqual(refusal(reason))
      restore()
      expect(await p.publications()).toEqual([])
      expect(p.cards()).toEqual([])
    }
  })

  it('durable_submit_failure_leaves_no_acceptable_in_memory_card', async () => {
    await useCollectStore.getState().hydrate()
    const during: Array<{ memory: number, shown: number }> = []
    store.onSave = () => { during.push({ memory: p.cards().length, shown: visible().length }) }
    store.failSave = 1
    await expect(draft()).rejects.toEqual(refusal('submit-failed'))
    // 存檔進行中卡片只在記憶體、不投影；失敗後連記憶體也沒有。
    expect(during[0]).toEqual({ memory: 1, shown: 0 })
    expect(p.cards()).toEqual([])
    expect(visible()).toEqual([])
    expect(saved()).toEqual([])
    const [publication] = await p.publications()
    expect(publication.steps[0]).toMatchObject({ status: 'pending', outboxState: 'withdrawn' })
    expect(publication.steps[0].submitReceipt).toBeUndefined()
    // 扣掉的次數不退；撤回的出版不擋下一次重新交給指揮官。
    store.onSave = undefined
    await draft()
    expect(visible()).toHaveLength(1)
    expect(p.charged()).toHaveLength(2)
  })

  it('failed_submit_withdraws_without_public_remove', async () => {
    await useCollectStore.getState().hydrate()
    const remove = vi.fn(useCollectStore.getState().remove)
    const original = useCollectStore.getState().remove
    useCollectStore.setState({ remove })
    const order: string[] = []
    const saveRepo = p.h.repo.savePublication
    p.deps.repository = {
      ...p.h.repo,
      savePublication: async (scope, value, expected) => {
        order.push(`journal:${value.steps[0].outboxState}:cards=${p.cards().length}`)
        await saveRepo(scope, value, expected)
      },
    }
    store.failSave = 1
    await expect(draft()).rejects.toEqual(refusal('submit-failed'))
    expect(remove).not.toHaveBeenCalled()
    // 先把撤回記進 journal（那時卡片還扣在記憶體裡），才把卡片拿掉。
    expect(order).toEqual(['journal:withdrawn:cards=1'])
    expect(p.cards()).toEqual([])
    expect(p.scopeHidden).not.toHaveBeenCalled()

    // 撤回時也存不進去：卡片扣住不投影，整個研究範圍先收起來。
    p.h.db.sqlite.exec('delete from research_publications')
    store.failSave = 2
    await expect(draft()).rejects.toEqual(refusal('submit-failed'))
    expect(p.cards().map(item => item.held)).toEqual([true])
    expect(visible()).toEqual([])
    expect(p.scopeHidden).toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    useCollectStore.setState({ remove: original })
    // 下次對帳依 journal（已撤回）清掉。
    p.deps.repository = p.h.repo
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    expect(saved()).toEqual([])
  })

  it('each_step_revision_has_its_own_collect_item', async () => {
    p.plan.reply(p.plan.create(), p.plan.edit())
    const publication = await draft()
    const ids = publication.steps.map(step => `research:${publication.id}:${step.id}:r0`)
    expect(publication.steps.map(step => step.collectItemId)).toEqual(ids)
    expect(publication.steps.map(step => step.proposalId)).toEqual(ids.map(researchProposalId))
    expect(p.cards().map(item => [item.id, item.proposals.length]).sort()).toEqual(ids.map(id => [id, 1]).sort())

    // 同一個 id 重送：內容一樣才算同一張，不同內容回衝突，不能默默跳過當成功。
    const [card] = p.cards()
    const copy = structuredClone(card) as unknown as ResearchCollectItem
    await p.deps.cards.publish(copy, async () => true)
    expect(p.cards()).toHaveLength(2)
    const changed = structuredClone(copy)
    const review = changed.proposals[0].researchReview!
    changed.proposals[0] = { ...changed.proposals[0], title: '不同內容', researchReview: { ...review, title: '不同內容' } }
    await expect(p.deps.cards.publish(changed, async () => true)).rejects.toThrow('RESEARCH_CARD_CONFLICT')
    expect(p.cards().find(item => item.id === card.id)?.proposals[0].title).toBe(card.proposals[0].title)
  })

  it('journal_collect_outbox_reconciles_without_duplicate_cards', async () => {
    // A. journal 寫好了、卡片還沒送（App 在中間關掉）：對帳補送一次，再對帳不會多出第二張。
    const outbox = commanderPublication(SCOPE, 'crash', p.runId, { createdAt: 5 })
    await p.h.repo.commitPublication(SCOPE, outbox)
    await reconcileResearchOutbox(SCOPE, p.deps)
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards().map(item => item.id)).toEqual(['research:crash:s1:r0'])
    expect(saved()).toHaveLength(1)
    let stored = (await p.h.repo.getPublication(SCOPE, 'crash'))!
    expect(stored.steps[0]).toMatchObject({ outboxState: 'submitted', submitReceipt: { collectItemId: 'research:crash:s1:r0' } })

    // B. 卡片存好了、回條沒寫進 journal：對帳只補回條。
    await p.h.repo.savePublication(SCOPE, {
      ...stored, revision: stored.revision + 1, steps: [{ ...stored.steps[0], outboxState: 'pending', submitReceipt: undefined }],
    }, stored.revision)
    useCollectStore.setState({ items: [] })
    await useCollectStore.getState().hydrate()
    useCollectStore.setState({ items: saved() as never })
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toHaveLength(1)
    stored = (await p.h.repo.getPublication(SCOPE, 'crash'))!
    expect(stored.steps[0].outboxState).toBe('submitted')

    // C. 送出過、卡片後來不見了：不能自己長回來，標成待維修。
    useCollectStore.setState({ items: [] })
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    stored = (await p.h.repo.getPublication(SCOPE, 'crash'))!
    expect(stored.steps[0]).toMatchObject({ status: 'pending', repairState: 'needs_repair', repairReason: 'card-missing' })

    // D. 已決定、被取代、撤回、有墓碑的步驟一律不補；別的筆記庫的不碰。
    p.h.db.sqlite.exec('delete from research_publications')
    const done = (['applied', 'rejected', 'removed', 'superseded', 'undone'] as const).map((status, index) =>
      ({ ...noteStep('done', `s${index}`), status }))
    const tombstoned = { ...noteStep('done', 'tomb'), tombstone: { removedAt: 1 } }
    const withdrawn = { ...noteStep('done', 'gone'), outboxState: 'withdrawn' as const }
    await p.h.repo.savePublication(SCOPE, commanderPublication(SCOPE, 'done', p.runId, { steps: [...done, tombstoned, withdrawn] }), null)
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    p.h.state.scope = OTHER_SCOPE
    await expect(reconcileResearchOutbox(SCOPE, p.deps)).rejects.toThrow()
    expect(p.cards()).toEqual([])
  })

  it('對帳補送前研究對象已經改版：撤回而不是補出一張舊卡', async () => {
    await p.h.repo.commitPublication(SCOPE, commanderPublication(SCOPE, 'late', p.runId))
    await p.h.reword()
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    expect((await p.h.repo.getPublication(SCOPE, 'late'))!.steps[0].outboxState).toBe('withdrawn')
  })

  it('隔離區裡的研究卡：journal 步驟標成待維修，不補送', async () => {
    await p.h.repo.commitPublication(SCOPE, commanderPublication(SCOPE, 'bad', p.runId))
    store.values.set('researchQuarantineV1', JSON.stringify([
      { hash: 'h', reason: 'invalid-metadata', quarantinedAt: 1, itemId: 'research:bad:s1:r0', publicationId: 'bad', stepId: 's1', raw: {} },
      { hash: 'i', reason: 'invalid-metadata', quarantinedAt: 1, itemId: 'research:none:s1:r0', publicationId: 'none', stepId: 's1', raw: {} },
    ]))
    await reconcileResearchOutbox(SCOPE, p.deps)
    await reconcileResearchOutbox(SCOPE, p.deps)
    expect(p.cards()).toEqual([])
    expect((await p.h.repo.getPublication(SCOPE, 'bad'))!.steps[0])
      .toMatchObject({ status: 'pending', outboxState: 'pending', repairState: 'needs_repair', repairReason: 'quarantined' })
    expect(privateDb.stored('researchQuarantineV1')).toHaveLength(2)
  })
})

describe('發起前的檢查（不過就不扣次、不問模型）', () => {
  const refusedWithoutCharge = async (reason: string, over: Parameters<ProposalHarness['request']>[0] = {}) => {
    await expect(draft(over)).rejects.toEqual(refusal(reason))
    expect(p.charged()).toEqual([])
    expect(p.ask).not.toHaveBeenCalled()
    expect(await p.publications()).toEqual([])
  }
  const setStatus = (status: string) => p.h.db.sqlite.exec(
    `update research_runs set status = '${status}', payload = json_set(payload, '$.status', '${status}') where id = '${p.runId}'`)

  it.each(['interrupted', 'failed', 'cancelled', 'stale', 'unavailable', 'running'])('%s 的研究不能交給指揮官，資料庫同一交易也擋', async status => {
    setStatus(status)
    await refusedWithoutCharge('not-finished')
    await expect(p.h.repo.commitPublication(SCOPE, commanderPublication(SCOPE, 'x', p.runId))).rejects.toMatchObject({ code: 'RUN_CLOSED' })
    await expect(p.h.repo.savePublication(SCOPE, commanderPublication(SCOPE, 'y', p.runId), null)).rejects.toMatchObject({ code: 'RUN_CLOSED' })
    expect(await p.publications()).toEqual([])
  })

  it('資料不足（insufficient）的研究可以交給指揮官', async () => {
    setStatus('insufficient')
    await draft()
    expect(visible()).toHaveLength(1)
  })

  it('研究完成後工作稿改了問題或材料：擋在發起前，也擋在同一個寫入交易', async () => {
    await p.h.reword()
    await refusedWithoutCharge('stale-input')
    await expect(p.h.repo.commitPublication(SCOPE, commanderPublication(SCOPE, 'x', p.runId))).rejects.toMatchObject({ code: 'STALE_INPUT' })
    expect(await p.publications()).toEqual([])
  })

  it('問指揮官途中工作稿改版：交易擋下，不留 journal', async () => {
    p.ask.mockImplementationOnce(async () => {
      // 研究之後改選了材料（這份稿原本沒有選任何一則）。
      await p.h.editWorkspace(() => ({ selectedMaterials: [NOTE] }))
      return p.reply.value
    })
    await expect(draft()).rejects.toEqual(refusal('stale-input'))
    expect(await p.publications()).toEqual([])
    expect(p.cards()).toEqual([])
  })

  it('檢查通過後、寫入前一刻才改版：只靠交易本身也擋得下來', async () => {
    const commit = p.h.repo.commitPublication
    p.deps.repository = {
      ...p.h.repo,
      commitPublication: async (scope, value) => { await p.h.reword(); await commit(scope, value) },
    }
    await expect(draft()).rejects.toEqual(refusal('stale-input'))
    expect(await p.publications()).toEqual([])
  })

  it('筆記內容在研究之後變了、版本對不上、答案版本不符、目標不在範圍內', async () => {
    vi.mocked(p.deps.materialsCurrent).mockResolvedValueOnce(false)
    await refusedWithoutCharge('materials-changed')
    vi.mocked(p.deps.readNotes).mockResolvedValueOnce([{ noteId: NOTE_ID, title: '步行筆記', path: NOTE_PATH, content: '改過', versionHash: 'v-new' }])
    await refusedWithoutCharge('materials-changed')
    await refusedWithoutCharge('answer-changed', { answerRevision: p.run.revision - 1 })
    await refusedWithoutCharge('invalid-targets', { requestedTargets: ['n:N-20261127-000000-ZZZZ'] })
    await refusedWithoutCharge('invalid-targets', { requestedTargets: ['c:C-20261127-000000-ZZZZ'] })
    await refusedWithoutCharge('not-found', { runId: 'missing' })
  })

  it('模型沒設定或放不下：不扣次', async () => {
    vi.mocked(p.deps.checkModel).mockResolvedValueOnce({ ok: false, reason: 'model-unavailable' })
    await refusedWithoutCharge('model-unavailable')
    vi.mocked(p.deps.checkModel).mockResolvedValueOnce({
      ok: false, reason: 'input-too-large', model: { provider: 'a', model: 'b' }, estimatedTokens: 9, budgetTokens: 1,
    })
    await refusedWithoutCharge('input-too-large')
  })

  it('當日次數用完不問模型；同一個 requestId 不能重放成免費的一次', async () => {
    for (let index = 0; index < 9; index++) {
      await p.h.repo.reserveBudget(SCOPE, { requestId: `filler-${index}`, operation: 'expand' }, { day: '2026-11-27', limit: 10, now: 1 })
    }
    await expect(draft()).rejects.toEqual(refusal('budget-exhausted'))
    expect(p.ask).not.toHaveBeenCalled()
    p.h.db.sqlite.exec("delete from research_budget where request_id like 'filler-%'")

    p.ask.mockRejectedValueOnce(new Error('503'))
    await expect(draft({ requestId: 'once' })).rejects.toEqual(refusal('model-error'))
    await expect(draft({ requestId: 'once' })).rejects.toEqual(refusal('duplicate-request'))
    expect(p.ask).toHaveBeenCalledTimes(1)
    expect(p.charged()).toEqual([{ operation: 'propose', request_id: 'once' }])
  })

  it('同一份研究已經有還沒決定的提案就不再提第二份；連按兩下只提一次', async () => {
    const first = draft()
    const second = draft()
    const results = await Promise.allSettled([first, second])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    await expect(draft()).rejects.toEqual(refusal('already-proposed'))
    expect(await p.publications()).toHaveLength(1)
    expect(p.charged()).toHaveLength(1)
    expect(visible()).toHaveLength(1)
  })

  it('逾時視為失敗，晚到的回覆不寫入', async () => {
    p.deps.policy = { ...p.deps.policy, timeoutMs: 5 as never }
    p.ask.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(p.reply.value), 40)))
    await expect(draft()).rejects.toEqual(refusal('timeout'))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(await p.publications()).toEqual([])
  })
})

describe('生命週期', () => {
  it('換庫、切回舊介面、關掉實驗開關會立刻中止進行中的提案', async () => {
    const { watchResearchLifecycle } = await import('./runtime')
    const useSettingStore = (await import('@/stores/setting')).default
    const unwatch = watchResearchLifecycle(() => [], p.h.deps)
    try {
      for (const [reason, change] of [
        ['scope-changed', () => useSettingStore.setState({ workspacePath: `/other-${Math.random()}` })],
        ['feature-disabled', () => {
          useSettingStore.setState({ almanacResearchMapV1: true })
          useSettingStore.setState({ almanacResearchMapV1: false })
        }],
      ] as const) {
        p.ask.mockImplementationOnce(async () => {
          change()
          return new Promise<string>(() => {})
        })
        await expect(draft()).rejects.toEqual(refusal(reason))
      }
    } finally {
      unwatch()
    }
    expect(await p.publications()).toEqual([])
    expect(p.cards()).toEqual([])
  })
})

describe('送給指揮官的內容', () => {
  it('沒有工具；來源附核對等級，沒核對過的明說不能當事實', async () => {
    await draft()
    const [prompt] = p.ask.mock.calls[0]
    expect(prompt).toContain('You have no tools')
    expect(prompt).toContain('指揮官指示')
    expect(prompt).toContain('"check":"selected_note"')
    expect(prompt).toContain('metadata_only')
    expect(prompt).toContain('unverified')
    expect(prompt).toContain(NOTE_ID)
    expect(prompt).toContain(CHAPTER_ID)
    expect(prompt).toContain('note.create')
    expect(prompt).not.toContain('note.delete')
  })
})

describe('既有來源 S', () => {
  it('cited_evidence_with_an_existing_source_carries_its_id_into_the_publication', async () => {
    await p.h.repo.saveEvidence(SCOPE, [{ ...p.evidence, id: 'e-source', sourceId: 'src_existing' }])
    p.plan.reply(p.plan.create({ evidenceIds: ['e-source', p.evidence.id] }))
    const publication = await draft()
    expect(publication.sourceIds).toEqual(['src_existing'])
  })

  it('evidence_without_a_source_never_invents_one', async () => {
    expect((await draft()).sourceIds).toEqual([])
  })
})

describe('收錄提案', () => {
  it('membership_cards_cannot_be_revised_into_note_edits', async () => {
    const step = { ...membershipStep('moc-pub'), outboxState: 'submitted' as const }
    const publication = commanderPublication(SCOPE, 'moc-pub', p.runId, { steps: [step] })
    await p.h.repo.savePublication(SCOPE, publication, null)
    const original = toResearchProposal(publication, step.id)
    await expect(reviseResearchProposal({ original, note: '換個說法', history: [], requestId: 'revise-moc', scope: SCOPE }, p.deps, signal()))
      .rejects.toEqual(refusal('membership-no-revise'))
    expect(p.ask).not.toHaveBeenCalled()
    expect(p.charged()).toEqual([])
  })
})

describe('checkResearchStepForAction', () => {
  it('每個動作前比對 journal：版本、狀態、送出與內容都要對得上', async () => {
    const publication = await draft()
    const [card] = p.cards()
    const proposal = card.proposals[0]
    const check = () => checkResearchStepForAction(SCOPE, proposal, p.h.repo)
    await expect(check()).resolves.toMatchObject({ publication: { id: publication.id, revision: 1 }, step: { id: 's1' } })
    await expect(checkResearchStepForAction(OTHER_SCOPE, proposal, p.h.repo)).rejects.toEqual(refusal('scope-changed'))
    await expect(checkResearchStepForAction(SCOPE, toResearchProposal(commanderPublication(SCOPE, 'none', p.runId), 's1'), p.h.repo))
      .rejects.toEqual(refusal('stale-card'))
    // 卡片內容和 journal 快照不一致。
    const edited = { ...proposal, researchReview: { ...proposal.researchReview!, sufficiency: 'insufficient' as const } }
    await expect(checkResearchStepForAction(SCOPE, edited, p.h.repo)).rejects.toEqual(refusal('stale-card'))
    // 維修標記讓版本前進、決策狀態不變：動作被擋。
    const stored = (await p.h.repo.getPublication(SCOPE, publication.id))!
    const marked = await p.h.repo.setStepRepair(SCOPE, publication.id, 's1', { reason: 'x' }, stored.revision)
    await expect(check()).rejects.toEqual(refusal('needs-repair'))
    const cleared = await p.h.repo.setStepRepair(SCOPE, publication.id, 's1', null, marked.revision)
    await expect(check()).resolves.toBeTruthy()
    await p.h.repo.savePublication(SCOPE, {
      ...cleared, revision: cleared.revision + 1, steps: [{ ...cleared.steps[0], status: 'applied' }],
    }, cleared.revision)
    await expect(check()).rejects.toEqual(refusal('decided'))
  })
})
