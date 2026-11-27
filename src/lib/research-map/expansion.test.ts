// ALMNC-96.7（P07）：展開子題。只回傳建議：不建 run、不寫工作稿；扣次、取消與關卡和研究一樣。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RESEARCH_POLICY } from './budget'
import { cancelExpansions, expandQuestion } from './expansion'
import { createResearchHarness, deferred, flush, OTHER_SCOPE, SCOPE, type ResearchHarness } from './lifecycle.test-harness'
import { ResearchModelError } from './model-adapter'
import { parseQuestionExpansion } from './result-schema'
import type { QuestionSuggestion, ResearchModelCheck } from './types'

let h: ResearchHarness
beforeEach(async () => { h = await createResearchHarness() })
afterEach(() => { vi.useRealTimers() })

const SUGGESTIONS: QuestionSuggestion[] = [{ text: '走多少步？', parentRef: 'q:1' }, { text: '走多快？', parentRef: 'q:1' }]
const signal = () => new AbortController().signal
const budget = () => h.db.rows<{ request_id: string; operation: string }>('select request_id, operation from research_budget order by rowid')
const workspace = () => h.repo.getWorkspace(SCOPE, 'w1')

describe('expandQuestion', () => {
  it('先預留一次「展開」再呼叫模型；回傳建議，工作稿與研究紀錄都不動', async () => {
    const before = await workspace()
    const input = await h.freeze()
    const charged: number[] = []
    h.expand.mockImplementation(async frozen => {
      charged.push(budget().length)
      expect(frozen).toMatchObject({ intent: 'expand', mode: 'selected', question: input.question, frozenText: input.frozenText })
      return SUGGESTIONS
    })
    const result = await expandQuestion({ ...input, mode: 'public-web' }, h.deps, signal())
    expect(result).toEqual({ status: 'ready', requestId: expect.any(String), suggestions: SUGGESTIONS, model: { provider: '供應者甲', model: 'writer-1' } })
    expect(charged).toEqual([1])
    expect(budget()).toEqual([{ request_id: result.requestId, operation: 'expand' }])
    // 扣次用自己的 requestId：同一份凍結輸入之後拿去研究，仍要另外扣。
    expect(result.requestId).not.toBe(input.requestId)
    expect(await workspace()).toEqual(before)
    expect(await h.repo.listRuns(SCOPE)).toEqual([])
    expect(h.center.list()).toEqual([])
    expect(h.sources.search).not.toHaveBeenCalled()
    expect(h.sources.capture).not.toHaveBeenCalled()
  })

  it('同時按兩次只呼叫一次、扣一次；結束後再按是新的一次', async () => {
    const reply = deferred<QuestionSuggestion[]>()
    h.expand.mockImplementationOnce(() => reply.promise)
    const input = await h.freeze()
    const first = expandQuestion(input, h.deps, signal())
    const second = expandQuestion(structuredClone(input), h.deps, signal())
    await flush()
    reply.resolve(SUGGESTIONS)
    expect(await second).toEqual(await first)
    expect(h.expand).toHaveBeenCalledTimes(1)
    expect(budget()).toHaveLength(1)
    await expandQuestion(input, h.deps, signal())
    expect(budget()).toHaveLength(2)
  })

  it.each<[string, () => void]>([
    ['feature-disabled', () => { h.state.enabled = false }],
    ['scope-changed', () => { h.state.scope = OTHER_SCOPE }],
    ['role-disabled', () => { h.state.role = false }],
    ['model-unavailable', () => { h.deps.expand = undefined }],
    ['model-unavailable', () => { h.deps.checkModel = async () => ({ ok: false, reason: 'model-unavailable' }) }],
    ['input-too-large', () => {
      h.deps.checkModel = async (): Promise<ResearchModelCheck> =>
        ({ ok: false, reason: 'input-too-large', model: { provider: 'p', model: 'm' }, estimatedTokens: 2, budgetTokens: 1 })
    }],
  ])('%s：不算發起，不扣次、不呼叫', async (reason, arrange) => {
    const input = await h.freeze()
    arrange()
    await expect(expandQuestion(input, h.deps, signal())).rejects.toMatchObject({ reason })
    expect(budget()).toEqual([])
    expect(h.expand).not.toHaveBeenCalled()
  })

  it('工作稿已改版：stale-input，不扣次；每日次數用完：不呼叫', async () => {
    const input = await h.freeze()
    await h.reword()
    await expect(expandQuestion(input, h.deps, signal())).rejects.toMatchObject({ reason: 'stale-input' })
    h.deps.policy = { ...RESEARCH_POLICY, manualDailyLimit: 0 as never }
    await expect(expandQuestion(await h.freeze('w2'), h.deps, signal())).rejects.toMatchObject({ reason: 'budget-exhausted' })
    expect(budget()).toEqual([])
    expect(h.expand).not.toHaveBeenCalled()
  })

  it('取消：signal 傳到模型呼叫，晚到的建議丟掉；次數已扣不退', async () => {
    const reply = deferred<QuestionSuggestion[]>()
    let seen: AbortSignal | undefined
    h.expand.mockImplementation((_input, abort) => {
      seen = abort
      return reply.promise
    })
    const controller = new AbortController()
    const pending = expandQuestion(await h.freeze(), h.deps, controller.signal)
    await flush()
    controller.abort()
    await expect(pending).resolves.toMatchObject({ status: 'cancelled', reason: 'cancelled' })
    expect(seen!.aborted).toBe(true)
    reply.resolve(SUGGESTIONS)
    expect(budget()).toHaveLength(1)
  })

  it.each(['scope-changed', 'feature-disabled'] as const)('%s（生命週期監看）：立刻中止，就算馬上切回來也不交出建議', async reason => {
    const reply = deferred<QuestionSuggestion[]>()
    h.expand.mockImplementation(() => reply.promise)
    const pending = expandQuestion(await h.freeze(), h.deps, signal())
    await flush()
    cancelExpansions(reason)
    reply.resolve(SUGGESTIONS)
    await expect(pending).resolves.toMatchObject({ status: 'cancelled', reason })
    expect(h.expand.mock.calls[0][1].aborted).toBe(true)
  })

  it.each<[string, () => unknown, object]>([
    ['換庫', () => { h.state.scope = OTHER_SCOPE }, { status: 'cancelled', reason: 'scope-changed' }],
    ['研究員停用', () => { h.state.role = false }, { status: 'cancelled', reason: 'role-disabled' }],
    ['問題改版', () => h.reword(), { status: 'stale', reason: 'stale-input' }],
  ])('回覆回來時%s：不交出建議', async (_name, change, expected) => {
    h.expand.mockImplementation(async () => {
      await change()
      return SUGGESTIONS
    })
    const result = await expandQuestion(await h.freeze(), h.deps, signal())
    expect(result).toMatchObject(expected)
    expect(result).not.toHaveProperty('suggestions')
  })

  it('超過整個期限：失敗（逾時）', async () => {
    h.deps.policy = { ...RESEARCH_POLICY, timeoutMs: 5 as never }
    h.expand.mockImplementation(() => new Promise(() => {}))
    await expect(expandQuestion(await h.freeze(), h.deps, signal())).resolves.toMatchObject({ status: 'failed', reason: 'timeout' })
  })

  it('回覆不合格：失敗並把原文留在本機診斷，不重問', async () => {
    const raw = '{"suggestions":[{"text":"a","action":"write"}]}'
    h.expand.mockImplementation(async () => parseQuestionExpansion(raw, 'q:1'))
    const result = await expandQuestion(await h.freeze(), h.deps, signal())
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid-output' })
    await expect(h.repo.getDiagnostic(SCOPE, result.requestId)).resolves.toMatchObject({ kind: 'expand', code: 'INVALID_SHAPE', raw })
    expect(h.expand).toHaveBeenCalledTimes(1)
  })

  it('接點交回超過 5 個或掛到別的問題底下，一樣整批不收', async () => {
    for (const bad of [
      Array.from({ length: 6 }, (_, i) => ({ text: `題 ${i}`, parentRef: 'q:1' as const })),
      [{ text: '題', parentRef: 'q:2' as const }],
    ]) {
      h.expand.mockResolvedValueOnce(bad)
      await expect(expandQuestion(await h.freeze(), h.deps, signal())).resolves.toMatchObject({ status: 'failed', reason: 'invalid-output' })
    }
  })

  it.each([
    ['呼叫失敗', new Error('HTTP 500'), { status: 'failed', reason: 'model-error' }],
    ['模型不見了', new ResearchModelError('MODEL_UNAVAILABLE'), { status: 'unavailable', reason: 'model-unavailable' }],
    ['放不進模型', new ResearchModelError('INPUT_TOO_LARGE'), { status: 'failed', reason: 'input-too-large' }],
  ])('%s', async (_name, error, expected) => {
    h.expand.mockRejectedValue(error)
    await expect(expandQuestion(await h.freeze(), h.deps, signal())).resolves.toMatchObject(expected)
    expect(h.expand).toHaveBeenCalledTimes(1)
  })
})
