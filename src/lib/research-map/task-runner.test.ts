// ALMNC-96.6（P06）：研究執行器。真的研究庫、真的任務中心、真的 P05 收集；搜尋、擷取和回答模型是假的。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { researchPublication } from '@/db/research-map.test-data'
import { RESEARCH_POLICY } from './budget'
import { cancelResearchRun, researchContinuationBlock, researchTaskId, startResearch } from './coordinator'
import {
  ANSWER, captured, createResearchHarness, deferred, flush, OTHER_SCOPE, SCOPE, type ResearchHarness,
} from './lifecycle.test-harness'
import { applyQuestionEdit } from './model'
import { createResearchTaskRunner } from './task-runner'
import type { FrozenResearchInput, QuestionEdit, ResearchAnswer, SelectedMaterial } from './types'
import type { WebCaptureResult } from '@/lib/web-capture/types'

let h: ResearchHarness
beforeEach(async () => { h = await createResearchHarness() })

const register = () => h.center.registerRunner('research', createResearchTaskRunner(h.deps))
const start = async (over: Partial<FrozenResearchInput> = {}, workspaceId = 'w1') => {
  const input = await h.freeze(workspaceId, over)
  const { taskId } = await startResearch(input, h.deps)
  await flush()
  return { input, taskId, runId: input.runId }
}
const evidence = (runId: string) => h.repo.listEvidence(SCOPE, runId)
const task = (id: string) => h.center.get(id)!
const rowsIn = (vault: string) => ['research_runs', 'research_evidence', 'research_publications', 'research_budget']
  .map(table => h.db.rows(`select * from ${table} where vault = $1`, [vault]).length)

/** 公開研究：第一個網頁擷取停住，讓測試在「搜尋之後、結果回來之前」動手腳。 */
const publicWeb = () => {
  h.state.publicWeb = true
  const pages: Array<ReturnType<typeof deferred<WebCaptureResult>> & { url: string }> = []
  h.sources.capture.mockImplementation(url => {
    const page = Object.assign(deferred<WebCaptureResult>(), { url })
    pages.push(page)
    return page.promise
  })
  const finishPages = () => pages.forEach(page => page.resolve(captured(page.url)))
  return { pages, finishPages }
}

const pendingAnswer = () => {
  const answer = deferred<ResearchAnswer>()
  h.answer.mockImplementation(() => answer.promise)
  return answer
}

describe('正常執行', () => {
  it('不網搜：零搜尋；證據與結果寫進研究庫，任務沒有草稿', async () => {
    register()
    const { input, runId, taskId } = await start()
    const run = await h.run(runId)
    expect(run).toMatchObject({ status: 'ready', answer: ANSWER, evidenceIds: [expect.any(String)] })
    expect((await evidence(runId)).map(item => item.id)).toEqual(run.evidenceIds)
    expect(h.answer).toHaveBeenCalledExactlyOnceWith(input, await evidence(runId), expect.any(AbortSignal))
    expect(h.sources.search).not.toHaveBeenCalled()
    expect(h.chat).not.toHaveBeenCalled()
    expect(task(taskId)).toMatchObject({ status: 'completed', drafts: [], result: 'ready' })
  })

  it('公開研究（總開關打開時）：一次搜尋，網頁證據只進研究庫', async () => {
    h.state.publicWeb = true
    register()
    const { runId } = await start({ mode: 'public-web' })
    expect(h.sources.search).toHaveBeenCalledTimes(1)
    expect(await evidence(runId)).toHaveLength(3)
    expect(await h.run(runId)).toMatchObject({ status: 'ready' })
  })

  it('資料不足、來源不可用、模型錯誤是三種不同結果；模型錯誤保留已提交的證據', async () => {
    register()
    h.answer.mockResolvedValueOnce({ ...ANSWER, sufficiency: 'insufficient' })
    const short = await start()
    expect(await h.run(short.runId)).toMatchObject({ status: 'insufficient' })
    expect(task(short.taskId).status).toBe('completed')

    h.state.publicWeb = true
    h.sources.search.mockResolvedValueOnce({ query: 'q', provider: 'bing', sources: [] })
    const nothing = await start({ mode: 'public-web' }, 'w2')
    expect(await h.run(nothing.runId)).toMatchObject({ status: 'unavailable', stopReason: 'no-results', evidenceIds: [] })
    expect(task(nothing.taskId)).toMatchObject({ status: 'failed', error: 'RESEARCH_UNAVAILABLE: no-results' })
    expect(h.answer).toHaveBeenCalledTimes(1)

    h.answer.mockRejectedValueOnce(new Error('HTTP 500'))
    const broken = await start({}, 'w3')
    expect(await h.run(broken.runId)).toMatchObject({ status: 'failed', stopReason: 'model-error' })
    expect((await h.run(broken.runId)).answer).toBeUndefined()
    expect(await evidence(broken.runId)).toHaveLength(1)
    expect(task(broken.taskId).status).toBe('failed')
  })

  it('不是 queued 的 run 絕不再呼叫一次：預留成功不代表可以呼叫', async () => {
    const input = await h.freeze()
    const { taskId } = await startResearch(input, h.deps)
    // 別人已經認領了這個 run。
    await h.repo.saveRun(SCOPE, { ...await h.run(input.runId), status: 'running', revision: 1 }, 0)
    register()
    await flush()
    expect(h.networkCalls()).toBe(0)
    expect(task(taskId)).toMatchObject({ status: 'failed', error: 'RESEARCH_RUN_NOT_QUEUED' })
    expect(await h.run(input.runId)).toMatchObject({ status: 'running', revision: 1 })
  })

  it('同一個 run 被兩個任務中心同時撿到，只有認領到的那個會呼叫', async () => {
    const answer = pendingAnswer()
    const input = await h.freeze()
    await startResearch(input, h.deps)
    const queued = task(researchTaskId(SCOPE, input.runId))
    const runner = createResearchTaskRunner(h.deps)
    const context = () => ({ signal: new AbortController().signal, setTokens: () => {}, draftSink: { drafts: () => [], add: vi.fn() } })
    const both = Promise.allSettled([runner(queued, context()), runner(queued, context())])
    await flush()
    answer.resolve(ANSWER)
    const results = await both
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(h.answer).toHaveBeenCalledTimes(1)
  })

  it('任務指不到 run 或 id 對不上就拒絕', async () => {
    const input = await h.freeze()
    await startResearch(input, h.deps)
    const queued = task(researchTaskId(SCOPE, input.runId))
    const runner = createResearchTaskRunner(h.deps)
    const context = { signal: new AbortController().signal, setTokens: () => {}, draftSink: { drafts: () => [], add: vi.fn() } }
    await expect(runner({ ...queued, research: undefined }, context)).rejects.toThrow('RESEARCH_TASK_INVALID')
    await expect(runner({ ...queued, id: 'research-forged' }, context)).rejects.toThrow('RESEARCH_TASK_INVALID')
    await expect(runner({ ...queued, research: { vaultIdentity: OTHER_SCOPE.vaultIdentity, runId: input.runId } }, context)).rejects.toThrow()
    expect(h.networkCalls()).toBe(0)
  })
})

describe('取消', () => {
  it('cancelled_late_result_is_not_persisted_or_proposed', async () => {
    register()
    // 回答還在路上就取消；供應者不理 abort，晚到的回答照樣回來。
    const answer = pendingAnswer()
    const { runId, taskId } = await start()
    const signal = h.answer.mock.calls[0][2]
    await cancelResearchRun(SCOPE, runId, h.deps)
    expect(signal.aborted).toBe(true)
    await flush()
    // 不必等供應者回應，任務就結束了。
    expect(task(taskId).status).toBe('cancelled')
    answer.resolve(ANSWER)
    await flush()
    const run = await h.run(runId)
    expect(run).toMatchObject({ status: 'cancelled', stopReason: 'cancelled' })
    expect(run.answer).toBeUndefined()
    // 取消前已經提交的證據保留；取消後沒有新增。
    expect(await evidence(runId)).toHaveLength(1)
    expect(await researchContinuationBlock(SCOPE, runId, h.deps)).toBe('not-finished')
    await expect(h.repo.savePublication(SCOPE, researchPublication(SCOPE, 'p1', runId), null)).rejects.toMatchObject({ code: 'RUN_CLOSED' })
    expect(await h.repo.listPublications(SCOPE)).toEqual([])
    expect(task(taskId)).toMatchObject({ status: 'cancelled', drafts: [] })
  })

  it('收集途中取消：晚到的網頁不寫成證據，也不再呼叫模型', async () => {
    const web = publicWeb()
    register()
    const { runId, taskId } = await start({ mode: 'public-web' })
    expect(web.pages.length).toBeGreaterThan(0)
    await h.center.cancel(taskId)
    web.finishPages()
    await flush()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', evidenceIds: [] })
    expect(await evidence(runId)).toEqual([])
    expect(h.answer).not.toHaveBeenCalled()
  })

  it('取消剛好落在最後一次檢查與寫入之間：交易擋下結果', async () => {
    const commit = h.repo.commitRun
    h.deps.repository = {
      ...h.repo,
      commitRun: async (scope, run, expected, items) => {
        if (run.answer) await h.repo.saveRun(scope, { ...await h.run(run.id), status: 'cancelled', revision: expected + 1 }, expected)
        return commit(scope, run, expected, items)
      },
    }
    register()
    const { runId, taskId } = await start()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled' })
    expect((await h.run(runId)).answer).toBeUndefined()
    expect(task(taskId).status).toBe('cancelled')
  })

  it('結果先寫入就保留，之後的取消不改它', async () => {
    register()
    const { runId } = await start()
    await cancelResearchRun(SCOPE, runId, h.deps)
    expect(await h.run(runId)).toMatchObject({ status: 'ready', answer: ANSWER })
  })

  it('排隊期間在別處被取消的 run：執行器不呼叫任何東西，任務收成已取消', async () => {
    const input = await h.freeze()
    const { taskId } = await startResearch(input, h.deps)
    await h.repo.saveRun(SCOPE, { ...await h.run(input.runId), status: 'cancelled', revision: 1 }, 0)
    register()
    await flush()
    expect(task(taskId).status).toBe('cancelled')
    expect(h.networkCalls()).toBe(0)
  })
})

describe('攔截：換庫、停用、關閉、過期', () => {
  it('switching_vault_stops_old_scope_writes', async () => {
    const web = publicWeb()
    register()
    const { runId, taskId } = await start({ mode: 'public-web' })
    const before = h.sources.capture.mock.calls.length
    h.state.scope = OTHER_SCOPE
    web.finishPages()
    await flush()
    expect(h.sources.capture.mock.calls.length).toBe(before)
    expect(await evidence(runId)).toEqual([])
    expect(h.answer).not.toHaveBeenCalled()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: 'scope-changed', evidenceIds: [] })
    expect(task(taskId).status).toBe('cancelled')
    expect(rowsIn(OTHER_SCOPE.vaultIdentity)).toEqual([0, 0, 0, 0])

    // 回答途中換庫：晚到的回答不寫回舊庫。
    h.state.scope = SCOPE
    const answer = pendingAnswer()
    const second = await start({}, 'w2')
    h.state.scope = OTHER_SCOPE
    answer.resolve(ANSWER)
    await flush()
    expect(await h.run(second.runId)).toMatchObject({ status: 'cancelled', stopReason: 'scope-changed' })
    expect((await h.run(second.runId)).answer).toBeUndefined()
  })

  it('能力檢查途中換庫：搜尋根本不發出', async () => {
    h.state.publicWeb = true
    const input = await h.freeze('w1', { mode: 'public-web' })
    await startResearch(input, h.deps)
    h.sources.checkAvailability.mockImplementationOnce(async () => {
      h.state.scope = OTHER_SCOPE
      return { available: true, layers: [{ kind: 'basic' }] }
    })
    register()
    await flush()
    expect(h.sources.search).not.toHaveBeenCalled()
    expect(await h.run(input.runId)).toMatchObject({ status: 'cancelled', stopReason: 'scope-changed' })
  })

  it('搜尋之後換庫：不再擷取任何網頁', async () => {
    h.state.publicWeb = true
    h.sources.search.mockImplementationOnce(async () => {
      h.state.scope = OTHER_SCOPE
      return { query: 'q', provider: 'bing', sources: [{ title: '一', url: 'https://one.test/a' }] }
    })
    register()
    const { runId } = await start({ mode: 'public-web' })
    expect(h.sources.capture).not.toHaveBeenCalled()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: 'scope-changed' })
  })

  it('question_revision_change_marks_result_stale', async () => {
    const answer = pendingAnswer()
    register()
    const { runId, taskId } = await start()
    await h.reword()
    answer.resolve(ANSWER)
    await flush()
    const run = await h.run(runId)
    expect(run).toMatchObject({ status: 'stale', stopReason: 'stale-input' })
    expect(run.answer).toBeUndefined()
    // 舊 run 與它改版前提交的證據保留。
    expect(await evidence(runId)).toHaveLength(1)
    expect(task(taskId)).toMatchObject({ status: 'failed', error: 'RESEARCH_STALE' })
    expect(await researchContinuationBlock(SCOPE, runId, h.deps)).toBe('not-finished')
  })

  it('改版剛好落在最後一次檢查與寫入之間：交易擋下並標成過期', async () => {
    const commit = h.repo.commitRun
    h.deps.repository = {
      ...h.repo,
      commitRun: async (scope, run, expected, items) => {
        if (run.answer) await h.reword()
        return commit(scope, run, expected, items)
      },
    }
    register()
    const { runId } = await start()
    expect(await h.run(runId)).toMatchObject({ status: 'stale' })
    expect((await h.run(runId)).answer).toBeUndefined()
  })

  it('排隊期間改版：直接過期，零呼叫', async () => {
    const input = await h.freeze()
    await startResearch(input, h.deps)
    await h.reword()
    register()
    await flush()
    expect(await h.run(input.runId)).toMatchObject({ status: 'stale' })
    expect(h.networkCalls()).toBe(0)
  })

  it('搜尋途中改版或停用研究員：後續擷取與模型都不發生', async () => {
    for (const [workspaceId, disturb, expected] of [
      ['w1', () => h.reword('w1'), { status: 'stale', stopReason: 'stale-input' }],
      ['w2', async () => { h.state.role = false }, { status: 'cancelled', stopReason: 'role-disabled' }],
    ] as const) {
      h.state.publicWeb = true
      h.state.role = true
      h.sources.search.mockImplementationOnce(async () => {
        await disturb()
        return { query: 'q', provider: 'bing', sources: [{ title: '一', url: 'https://one.test/a' }] }
      })
      register()
      const { runId } = await start({ mode: 'public-web' }, workspaceId)
      expect(await h.run(runId)).toMatchObject(expected)
      expect(await evidence(runId)).toEqual([])
    }
    expect(h.sources.capture).not.toHaveBeenCalled()
    expect(h.answer).not.toHaveBeenCalled()
  })

  it.each([
    ['feature-disabled', () => { h.state.enabled = false }],
    ['role-disabled', () => { h.state.role = false }],
  ])('回答途中 %s：晚到的回答不寫入', async (reason, disable) => {
    const answer = pendingAnswer()
    register()
    const { runId, taskId } = await start()
    disable()
    answer.resolve(ANSWER)
    await flush()
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: reason })
    expect((await h.run(runId)).answer).toBeUndefined()
    expect(task(taskId).status).toBe('cancelled')
  })

  it('功能關閉時執行器仍在，但拒絕執行：零呼叫', async () => {
    const input = await h.freeze()
    await startResearch(input, h.deps)
    h.state.enabled = false
    register()
    await flush()
    expect(await h.run(input.runId)).toMatchObject({ status: 'cancelled', stopReason: 'feature-disabled' })
    expect(h.networkCalls()).toBe(0)
  })

  it.each([
    ['public-web-disabled', () => { h.state.publicWeb = false }],
    ['model-unavailable', () => { h.deps.answer = undefined }],
  ])('執行當下 %s：run 失敗，不搜尋也不呼叫模型', async (reason, arrange) => {
    h.state.publicWeb = true
    const input = await h.freeze('w1', { mode: 'public-web' })
    await startResearch(input, h.deps)
    arrange()
    register()
    await flush()
    expect(await h.run(input.runId)).toMatchObject({ status: 'failed', stopReason: reason })
    expect(h.networkCalls()).toBe(0)
  })
})

/** P04 研究圖真正會做的編輯，照畫面的存法寫回工作稿（每次升一版）。 */
const edit = async (change: QuestionEdit, workspaceId = 'w1') => {
  const workspace = (await h.repo.getWorkspace(SCOPE, workspaceId))!
  await h.repo.saveWorkspace(SCOPE, applyQuestionEdit(workspace, change, workspace.revision, 1), workspace.revision)
}
const LAYOUT_ONLY: QuestionEdit[] = [
  { type: 'set-layout', id: 'q:1', layout: { collapsed: true } },
  { type: 'set-layout', id: 'q:1', layout: { x: 120, y: 80, collapsed: false } },
  // 重設位置：清掉座標。
  { type: 'set-layout', id: 'q:1', layout: { collapsed: false } },
  { type: 'set-layout', id: 'q:2', layout: { x: 5, y: 5, collapsed: true } },
  // 其他節點的內容修改。
  { type: 'rename', id: 'q:2', text: '改過的子問題' },
  { type: 'add', question: { id: 'q:3', parentRef: 'q:1', text: '另一個子問題', origin: 'manual' } },
  { type: 'move', id: 'q:3', parentRef: 'q:2' },
  { type: 'remove', id: 'q:3' },
]
/** 在每一次結果寫入「讀完工作稿、還沒寫」的空檔插一個改動；回傳寫入嘗試次數。 */
const disturbCommits = (change: () => Promise<void>) => {
  const execute = h.db.deps.executeRecordTransaction
  const attempts = { count: 0 }
  h.db.deps.executeRecordTransaction = async statements => {
    if (statements[0].sql.includes("status = 'running' and json_extract") && ++attempts.count % 2 === 1) await change()
    return execute(statements)
  }
  return attempts
}

describe('過期只看問題與材料', () => {
  it('layout_change_during_run_does_not_stale_result', async () => {
    const web = publicWeb()
    const answer = pendingAnswer()
    const input = await h.freeze('w1', { mode: 'public-web' })
    const { taskId } = await startResearch(input, h.deps)
    // 排隊中、擷取途中、回答途中、以及寫入的前一刻，各自動版面和其他節點。
    await edit(LAYOUT_ONLY[0])
    register()
    await flush()
    await edit(LAYOUT_ONLY[1])
    web.finishPages()
    await flush()
    for (const change of LAYOUT_ONLY.slice(2)) await edit(change)
    let nudge = 0
    const attempts = disturbCommits(() => edit({ type: 'set-layout', id: 'q:1', layout: { x: ++nudge, y: 0, collapsed: false } }))
    answer.resolve(ANSWER)
    await flush()
    const run = await h.run(input.runId)
    expect(run).toMatchObject({ status: 'ready', answer: ANSWER })
    // 寫入前一刻版面被改：重讀重驗後再寫一次，不是當成過期。
    expect(attempts.count).toBe(2)
    expect((await h.repo.getWorkspace(SCOPE, 'w1'))!.revision).toBeGreaterThan(run.input.inputRevision + LAYOUT_ONLY.length)
    expect(await evidence(input.runId)).toHaveLength(3)
    expect(task(taskId).status).toBe('completed')
    expect(await researchContinuationBlock(SCOPE, input.runId, h.deps)).toBeNull()
  })

  it('寫入前一刻的版面修改在兩次提交（證據、結果）都重試成功', async () => {
    let nudge = 0
    const attempts = disturbCommits(() => edit({ type: 'set-layout', id: 'q:1', layout: { x: ++nudge, y: 0, collapsed: false } }))
    register()
    const { runId } = await start()
    expect(await h.run(runId)).toMatchObject({ status: 'ready' })
    expect(attempts.count).toBe(4)
    expect(await evidence(runId)).toHaveLength(1)
  })

  const material: SelectedMaterial = { ref: 'n:N-20261127-000000-DDDD', kind: 'note', versionHash: 'v-other' }
  const changes: Array<[string, () => Promise<void>]> = [
    ['問題改名', () => edit({ type: 'rename', id: 'q:1', text: '改過的問題' })],
    ['問題被刪除', () => edit({ type: 'remove', id: 'q:1' })],
    ['材料選取改變', () => h.editWorkspace(() => ({ selectedMaterials: [material] }))],
  ]

  it.each(changes)('%s：回答途中發生 → 過期', async (_name, change) => {
    const answer = pendingAnswer()
    register()
    const { runId } = await start()
    await change()
    answer.resolve(ANSWER)
    await flush()
    expect(await h.run(runId)).toMatchObject({ status: 'stale' })
    expect((await h.run(runId)).answer).toBeUndefined()
  })

  it.each(changes)('%s：落在結果寫入的前一刻 → 交易擋下並過期', async (_name, change) => {
    const answer = pendingAnswer()
    register()
    const { runId } = await start()
    const execute = h.db.deps.executeRecordTransaction
    let done = false
    h.db.deps.executeRecordTransaction = async statements => {
      if (!done && statements[0].sql.includes("status = 'running' and json_extract")) {
        done = true
        await change()
      }
      return execute(statements)
    }
    answer.resolve(ANSWER)
    await flush()
    expect(done).toBe(true)
    expect(await h.run(runId)).toMatchObject({ status: 'stale' })
    expect((await h.run(runId)).answer).toBeUndefined()
  })

  it('材料的節錄改回全文、或版本不同，都算材料變更', async () => {
    const excerpted: SelectedMaterial = { ...material, excerpt: '節錄' }
    for (const [workspaceId, before, after] of [
      ['w1', [excerpted], [material]],
      ['w2', [material], [{ ...material, versionHash: 'v-new' }]],
    ] as const) {
      await h.editWorkspace(() => ({ selectedMaterials: [...before] }), workspaceId)
      const input = await h.freeze(workspaceId)
      await startResearch(input, h.deps)
      await h.editWorkspace(() => ({ selectedMaterials: [...after] }), workspaceId)
      register()
      await flush()
      expect(await h.run(input.runId)).toMatchObject({ status: 'stale' })
    }
    expect(h.networkCalls()).toBe(0)
  })
})

describe('整個 run 的期限', () => {
  it('回答不理 abort 也會在期限到時結束', async () => {
    h.deps.policy = { ...RESEARCH_POLICY, timeoutMs: 60 as never }
    pendingAnswer()
    register()
    const { runId, taskId } = await start()
    await vi.waitFor(async () => expect(await h.run(runId)).toMatchObject({ status: 'failed', stopReason: 'timeout' }))
    expect(h.answer.mock.calls[0][2].aborted).toBe(true)
    await flush()
    expect(task(taskId)).toMatchObject({ status: 'failed', error: 'RESEARCH_TIMEOUT' })
  })

  it('收集拿到的是剩下的時間，不是重新起算的 120 秒', async () => {
    h.state.publicWeb = true
    h.sources.search.mockImplementation(() => new Promise(() => {}))
    // 認領之後、開始收集之前，時鐘走掉到只剩 40ms。
    const block = h.deps.researcherEnabled
    h.deps.researcherEnabled = async () => {
      if ((await h.repo.listRuns(SCOPE)).some(run => run.status === 'running')) {
        h.state.clock = (await h.run(runId)).updatedAt + RESEARCH_POLICY.timeoutMs - 40
      }
      return block()
    }
    const input = await h.freeze('w1', { mode: 'public-web' })
    const runId = input.runId
    await startResearch(input, h.deps)
    register()
    await vi.waitFor(async () => expect(await h.run(runId)).toMatchObject({ status: 'failed', stopReason: 'timeout' }), { timeout: 2000 })
    expect(h.answer).not.toHaveBeenCalled()
  })
})
