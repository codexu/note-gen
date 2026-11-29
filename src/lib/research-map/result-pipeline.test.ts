// ALMNC-96.7（P07）：回答模型接進 P06 執行器之後的狀態分流、本機診斷與扣次數前的模型檢查。
// 真的研究庫＋任務中心＋parser；只有模型回覆、模型設定、搜尋與擷取是假的。
import { beforeEach, describe, expect, it } from 'vitest'
import { researchBaseline } from './portable'
import { cancelResearchRun, startResearch } from './coordinator'
import { ANSWER, captured, createResearchHarness, deferred, flush, SCOPE, type ResearchHarness } from './lifecycle.test-harness'
import { ResearchModelError } from './model-adapter'
import { parseResearchAnswer } from './result-schema'
import { createResearchTaskRunner } from './task-runner'
import type { FrozenResearchInput, ResearchEvidence, ResearchModelCheck, ResearchModelPort } from './types'

let h: ResearchHarness
beforeEach(async () => { h = await createResearchHarness() })

const MODEL = { provider: '供應者甲', model: 'writer-1' }
const SIZE = { model: MODEL, estimatedTokens: 100, budgetTokens: 1_000 }
const RAW = '{"summary":"x","claims":[],"gaps":[],"sufficiency":"sufficient","tool":"RAW-MARKER"}'
/** 模型回什麼字串，就照真的 parser 處理。 */
const replying = (raw: string): ResearchModelPort['answer'] =>
  async (_input, evidence) => parseResearchAnswer(raw, new Set(evidence.map(item => item.id)))

async function run(over: Partial<FrozenResearchInput> = {}) {
  h.center.registerRunner('research', createResearchTaskRunner(h.deps))
  const input = await h.freeze('w1', over)
  const started = await startResearch(input, h.deps)
  await flush()
  return { input, ...started, run: await h.run(input.runId) }
}
const diagnostic = (runId: string) => h.repo.getDiagnostic(SCOPE, runId)
const exported = async () => JSON.stringify(await h.repo.exportBundle(SCOPE, 'w1', researchBaseline({ id: 'M-20261127-000000-AAAA', content: 'moc' }, [])))

describe('模型回覆與狀態', () => {
  it('回覆不合格：研究失敗、沒有正式結果；原文只進本機診斷，不匯出，也不重問', async () => {
    h.answer.mockImplementation(replying(RAW))
    const { run: stored, taskId, runId } = await run()
    expect(stored).toMatchObject({ status: 'failed', stopReason: 'invalid-output' })
    expect(stored.answer).toBeUndefined()
    expect(stored.evidenceIds).toHaveLength(1)
    expect(h.center.get(taskId)).toMatchObject({ status: 'failed', drafts: [] })
    expect(h.answer).toHaveBeenCalledTimes(1)
    expect(h.budgetRows()).toHaveLength(1)

    await expect(diagnostic(runId)).resolves.toEqual({
      id: runId, kind: 'answer', code: 'INVALID_SHAPE', raw: RAW, model: MODEL, createdAt: expect.any(Number),
    })
    expect(JSON.stringify(stored)).not.toContain('RAW-MARKER')
    expect(await exported()).not.toContain('RAW-MARKER')
    await expect(h.repo.getDiagnostic({ vaultIdentity: 'custom:/other' }, runId)).resolves.toBeNull()
  })

  it('呼叫模型本身失敗是另一種原因，沒有原文可留', async () => {
    h.answer.mockRejectedValue(new Error('HTTP 500'))
    const { run: stored, runId } = await run()
    expect(stored).toMatchObject({ status: 'failed', stopReason: 'model-error' })
    await expect(diagnostic(runId)).resolves.toBeNull()
  })

  it('太長的原文只保存開頭並註明', async () => {
    h.answer.mockImplementation(replying('x'.repeat(300_000)))
    const { runId } = await run()
    const saved = (await diagnostic(runId))!
    expect(saved.raw.length).toBeLessThan(101_000)
    expect(saved.raw).toMatch(/只保存前 100000 字/)
  })

  it('取消之後才回來的壞回覆：維持已取消，不寫診斷', async () => {
    const reply = deferred<string>()
    h.answer.mockImplementation(async () => parseResearchAnswer(await reply.promise, new Set()))
    const { runId } = await run()
    await cancelResearchRun(SCOPE, runId, h.deps)
    reply.resolve(RAW)
    await flush()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled' })
    await expect(diagnostic(runId)).resolves.toBeNull()
  })

  it('模型出錯的同時工作稿已改版：以過期收尾', async () => {
    h.answer.mockImplementation(async () => {
      await h.reword()
      throw new Error('HTTP 500')
    })
    expect((await run()).run).toMatchObject({ status: 'stale', stopReason: 'stale-input' })
  })

  it.each<[string, ResearchModelCheck, string, string]>([
    ['編輯器模型不見了', { ok: false, reason: 'model-unavailable' }, 'unavailable', 'model-unavailable'],
    ['實際內容放不進模型', { ok: false, reason: 'input-too-large', ...SIZE }, 'failed', 'input-too-large'],
  ])('執行當下%s：不呼叫模型，收集到的證據留著', async (_name, check, status, stopReason) => {
    let evidenceSeen: readonly ResearchEvidence[] | undefined
    h.deps.checkModel = async (_input, evidence) => {
      if (!evidence) return { ok: true, ...SIZE }
      evidenceSeen = evidence
      return check
    }
    const { run: stored, runId } = await run()
    expect(stored).toMatchObject({ status, stopReason })
    expect(h.answer).not.toHaveBeenCalled()
    expect(evidenceSeen).toHaveLength(1)
    expect(await h.repo.listEvidence(SCOPE, runId)).toEqual(evidenceSeen)
  })

  it.each([
    ['MODEL_UNAVAILABLE', 'unavailable', 'model-unavailable'],
    ['INPUT_TOO_LARGE', 'failed', 'input-too-large'],
  ] as const)('接點自己擋下（%s）也分到同一種狀態', async (code, status, stopReason) => {
    h.answer.mockRejectedValue(new ResearchModelError(code))
    expect((await run()).run).toMatchObject({ status, stopReason })
  })

  it('結果記下實際用的回答模型與搜尋供應者', async () => {
    h.state.publicWeb = true
    const { run: stored } = await run({ mode: 'public-web' })
    expect(stored).toMatchObject({ status: 'ready', answer: ANSWER, provenance: { answerModel: MODEL, searchProvider: 'bing' } })
    expect(stored.sourceFailures).toBeUndefined()
  })

  it('部分來源失敗：留下部分證據與失敗清單，備份往返不掉', async () => {
    h.state.publicWeb = true
    h.sources.capture.mockImplementation(async url => url.includes('two') ? { ...captured(url), status: 'blocked', plainText: '' } : captured(url))
    const { run: stored, runId } = await run({ mode: 'public-web' })
    expect(stored.status).toBe('ready')
    expect(stored.sourceFailures).toEqual([{ url: 'https://two.test/b', stage: 'capture', code: 'empty-content' }])
    expect((await h.repo.listEvidence(SCOPE, runId)).map(item => item.check)).toEqual(['selected_note', 'page_match'])
    const bundle = JSON.parse(await exported()) as { runs: Array<Record<string, unknown>> }
    expect(bundle.runs[0]).toMatchObject({ sourceFailures: stored.sourceFailures, provenance: stored.provenance })
  })

  it('一則網頁證據都沒有：來源不可用（不是模型錯誤），保留失敗清單', async () => {
    h.state.publicWeb = true
    h.sources.capture.mockRejectedValue(new Error('offline'))
    const { run: stored } = await run({ mode: 'public-web' })
    expect(stored).toMatchObject({ status: 'unavailable', stopReason: 'no-usable-sources' })
    expect(stored.sourceFailures).toHaveLength(2)
    expect(h.answer).not.toHaveBeenCalled()
  })

  it('模型認為資料不足是自己的狀態，缺口照樣保存', async () => {
    h.answer.mockResolvedValue({ ...ANSWER, sufficiency: 'insufficient', gaps: ['缺資料'] })
    expect((await run()).run).toMatchObject({ status: 'insufficient', answer: { gaps: ['缺資料'] } })
  })
})

describe('扣次數之前的模型檢查', () => {
  it.each<[string, ResearchModelCheck]>([
    ['model-unavailable', { ok: false, reason: 'model-unavailable' }],
    ['input-too-large', { ok: false, reason: 'input-too-large', ...SIZE }],
  ])('%s：不建 run、不扣次、不排隊', async (reason, check) => {
    h.deps.checkModel = async () => check
    await expect(startResearch(await h.freeze(), h.deps)).rejects.toMatchObject({ reason })
    expect(await h.repo.listRuns(SCOPE)).toEqual([])
    expect(h.budgetRows()).toEqual([])
    expect(h.center.list()).toEqual([])
    expect(h.networkCalls()).toBe(0)
  })
})
