// ALMNC-96.6（P06）：啟動、取消與接續檢查。真的研究庫＋真的任務中心。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRunner } from '@/lib/agent-tasks/task-center'
import { RESEARCH_POLICY } from './budget'
import { cancelResearchRun, researchContinuationBlock, researchTaskId, startResearch } from './coordinator'
import { createResearchHarness, deferred, flush, OTHER_SCOPE, SCOPE, type ResearchHarness } from './lifecycle.test-harness'

let h: ResearchHarness
beforeEach(async () => { h = await createResearchHarness() })

const idleRunner = () => {
  const runner = vi.fn<TaskRunner>(() => new Promise(() => {}))
  h.center.registerRunner('research', runner)
  return runner
}
const runs = () => h.repo.listRuns(SCOPE)

describe('startResearch', () => {
  it('只有在輸入與 run 已持久化、次數已預留之後才排隊', async () => {
    const input = await h.freeze()
    const atEnqueue: unknown[] = []
    const enqueue = h.deps.tasks.enqueue
    h.deps.tasks.enqueue = async task => {
      atEnqueue.push({ run: await h.run(input.runId), budget: h.budgetRows() })
      return enqueue(task)
    }
    const started = await startResearch(input, h.deps)
    expect(started).toEqual({ runId: input.runId, taskId: researchTaskId(SCOPE, input.runId) })
    expect(atEnqueue).toEqual([{
      run: expect.objectContaining({ status: 'queued', revision: 0, taskId: started.taskId, input }), budget: [input.requestId],
    }])
    expect(h.center.get(started.taskId)).toMatchObject({
      kind: 'research', status: 'queued', drafts: [], research: { vaultIdentity: SCOPE.vaultIdentity, runId: input.runId },
    })
    expect(h.networkCalls()).toBe(0)
  })

  it('run 存不進去就不排隊、不扣次', async () => {
    const input = await h.freeze()
    h.db.fail.statement = sql => sql.includes('insert into research_runs') ? 'disk I/O error' : undefined
    await expect(startResearch(input, h.deps)).rejects.toMatchObject({ reason: 'start-failed' })
    expect(h.center.list()).toEqual([])
    expect(h.budgetRows()).toEqual([])
  })

  it('two_starts_same_idempotency_key_enqueue_once', async () => {
    const runner = idleRunner()
    const input = await h.freeze()
    const [first, second] = await Promise.all([startResearch(input, h.deps), startResearch(structuredClone(input), h.deps)])
    const third = await startResearch(input, h.deps)
    await flush()
    expect(second).toEqual(first)
    expect(third).toEqual(first)
    expect(h.center.list()).toHaveLength(1)
    expect(await runs()).toHaveLength(1)
    expect(h.budgetRows()).toEqual([input.requestId])
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('同一個 runId 換了 requestId 或輸入是衝突；同一個 requestId 換 runId 是重放，都不扣次不排隊', async () => {
    idleRunner()
    const input = await h.freeze()
    await startResearch(input, h.deps)
    await expect(startResearch({ ...input, requestId: 'another' }, h.deps)).rejects.toMatchObject({ reason: 'run-conflict' })
    await expect(startResearch({ ...await h.freeze('w2'), requestId: input.requestId }, h.deps))
      .rejects.toMatchObject({ reason: 'duplicate-request' })
    expect(h.budgetRows()).toEqual([input.requestId])
    expect(h.center.list()).toHaveLength(1)
  })

  it('同一工作稿至多一個活躍 run；被擋的那次不扣次', async () => {
    idleRunner()
    const first = await h.freeze()
    await startResearch(first, h.deps)
    await expect(startResearch(await h.freeze(), h.deps)).rejects.toMatchObject({ reason: 'active-run' })
    expect(h.budgetRows()).toEqual([first.requestId])
    const race = await Promise.allSettled([startResearch(await h.freeze('w2'), h.deps), startResearch(await h.freeze('w2'), h.deps)])
    expect(race.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    await startResearch(await h.freeze('w3'), h.deps)
    await flush()
    // 三份工作稿各一個；全域併發仍是 2。
    expect(h.center.list().map(task => task.status).sort()).toEqual(['queued', 'running', 'running'])
    expect(h.budgetRows()).toHaveLength(3)
  })

  it.each([
    ['feature-disabled', () => { h.state.enabled = false }, {}],
    ['scope-changed', () => { h.state.scope = OTHER_SCOPE }, {}],
    ['role-disabled', () => { h.state.role = false }, {}],
    ['public-web-disabled', () => {}, { mode: 'public-web' as const }],
    ['model-unavailable', () => { h.deps.answer = undefined }, {}],
    ['unsupported-intent', () => {}, { intent: 'expand' as const }],
    ['stale-input', () => {}, { frozenText: '被換掉的傳送內容' }],
    ['stale-input', () => {}, { question: '被換掉的問題' }],
    ['no-search-capability', () => {
      h.state.publicWeb = true
      h.sources.checkAvailability.mockResolvedValue({ available: false, layers: [] })
    }, { mode: 'public-web' as const }],
  ])('%s：不算發起，不建 run、不扣次、不排隊', async (reason, arrange, over) => {
    arrange()
    await expect(startResearch(await h.freeze('w1', over), h.deps)).rejects.toMatchObject({ reason })
    expect(await runs()).toEqual([])
    expect(h.budgetRows()).toEqual([])
    expect(h.center.list()).toEqual([])
    expect(h.networkCalls()).toBe(0)
  })

  it('工作稿在凍結後改過：stale-input，不扣次', async () => {
    const input = await h.freeze()
    await h.reword()
    await expect(startResearch(input, h.deps)).rejects.toMatchObject({ reason: 'stale-input' })
    expect(await runs()).toEqual([])
    expect(h.budgetRows()).toEqual([])
  })

  it('凍結之後只改版面：照常發起，連剛好落在建立 run 前一刻的版面修改也一樣', async () => {
    const input = await h.freeze()
    const collapse = (x: number) => h.editWorkspace(() => ({ layout: { 'q:1': { x, y: 0, collapsed: true } } }))
    await collapse(1)
    const execute = h.db.deps.executeRecordTransaction
    let raced = false
    h.db.deps.executeRecordTransaction = async statements => {
      if (!raced && statements[0].sql.includes('insert into research_runs')) {
        raced = true
        await collapse(2)
      }
      return execute(statements)
    }
    await startResearch(input, h.deps)
    expect(raced).toBe(true)
    expect(await h.run(input.runId)).toMatchObject({ status: 'queued' })
    expect(h.budgetRows()).toEqual([input.requestId])
  })

  it('額度用完：run 記成失敗、不排隊、工作稿名額釋放；同一個啟動鍵重送仍回同樣的拒絕', async () => {
    h.deps.policy = { ...RESEARCH_POLICY, manualDailyLimit: 0 as never }
    const input = await h.freeze()
    await expect(startResearch(input, h.deps)).rejects.toMatchObject({ reason: 'budget-exhausted' })
    await expect(startResearch(input, h.deps)).rejects.toMatchObject({ reason: 'budget-exhausted' })
    expect(await runs()).toEqual([expect.objectContaining({ status: 'failed', stopReason: 'start:budget-exhausted' })])
    expect(h.center.list()).toEqual([])
    h.deps.policy = RESEARCH_POLICY
    await startResearch(await h.freeze(), h.deps)
  })

  it('排隊失敗：次數已扣不退，run 記成失敗、名額釋放', async () => {
    const input = await h.freeze()
    const enqueue = h.deps.tasks.enqueue
    h.deps.tasks.enqueue = async () => { throw new Error('disk') }
    await expect(startResearch(input, h.deps)).rejects.toMatchObject({ reason: 'start-failed' })
    expect(await h.run(input.runId)).toMatchObject({ status: 'failed', stopReason: 'start:start-failed' })
    expect(h.budgetRows()).toEqual([input.requestId])
    h.deps.tasks.enqueue = enqueue
    await startResearch(await h.freeze(), h.deps)
  })

  it('啟動途中就被取消：不會留下排隊中的任務', async () => {
    h.center.registerRunner('research', (_task, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))))
    const input = await h.freeze()
    const gate = deferred<void>()
    const enqueue = h.deps.tasks.enqueue
    h.deps.tasks.enqueue = async task => { await gate.promise; return enqueue(task) }
    const starting = startResearch(input, h.deps)
    await flush()
    await cancelResearchRun(SCOPE, input.runId, h.deps)
    gate.resolve()
    const { taskId } = await starting
    await flush()
    expect(await h.run(input.runId)).toMatchObject({ status: 'cancelled' })
    expect(h.center.get(taskId)!.status).toBe('cancelled')
  })

  it('啟動前先等啟動對帳完成', async () => {
    const ready = deferred<void>()
    h.deps.ready = () => ready.promise
    const starting = startResearch(await h.freeze(), h.deps)
    await flush()
    expect(await runs()).toEqual([])
    ready.resolve()
    await starting
    expect(await runs()).toHaveLength(1)
  })
})

describe('取消', () => {
  it('取消排隊中的 run（執行器還沒註冊）：任務與 run 都是已取消，名額釋放', async () => {
    const { runId, taskId } = await startResearch(await h.freeze(), h.deps)
    await cancelResearchRun(SCOPE, runId, h.deps)
    expect(h.center.get(taskId)!.status).toBe('cancelled')
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: 'cancelled' })
    await startResearch(await h.freeze(), h.deps)
  })

  it('從任務清單取消（只呼叫任務中心）也會取消 run', async () => {
    const { runId, taskId } = await startResearch(await h.freeze(), h.deps)
    await h.center.cancel(taskId)
    expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: 'cancelled' })
  })

  it('帶原因的取消把原因記在 run 上；已結束的 run 不改', async () => {
    const { runId } = await startResearch(await h.freeze(), h.deps)
    await cancelResearchRun(SCOPE, runId, h.deps, 'role-disabled')
    const after = await h.run(runId)
    expect(after).toMatchObject({ status: 'cancelled', stopReason: 'role-disabled' })
    await cancelResearchRun(SCOPE, runId, h.deps)
    expect(await h.run(runId)).toEqual(after)
  })

  it('別的筆記庫的 scope 取消不到', async () => {
    const { runId, taskId } = await startResearch(await h.freeze(), h.deps)
    await cancelResearchRun(OTHER_SCOPE, runId, h.deps)
    expect(h.center.get(taskId)!.status).toBe('queued')
    expect(await h.run(runId)).toMatchObject({ status: 'queued' })
  })
})

describe('researchContinuationBlock（P08 提案前必問）', () => {
  const finish = async (status: 'ready' | 'insufficient') => {
    const input = await h.freeze()
    await startResearch(input, h.deps)
    await h.repo.saveRun(SCOPE, { ...await h.run(input.runId), status: 'running', revision: 1 }, 0)
    const running = await h.run(input.runId)
    await h.repo.commitRun(SCOPE, { ...running, status, revision: 2 }, 1, [])
    return input.runId
  }

  it('完成且工作稿沒變的結果可以往下做', async () => {
    expect(await researchContinuationBlock(SCOPE, await finish('ready'), h.deps)).toBeNull()
  })

  it('取消、改版、換庫、關閉功能都擋住', async () => {
    const { runId } = await startResearch(await h.freeze('w2'), h.deps)
    expect(await researchContinuationBlock(SCOPE, runId, h.deps)).toBe('not-finished')
    await cancelResearchRun(SCOPE, runId, h.deps)
    expect(await researchContinuationBlock(SCOPE, runId, h.deps)).toBe('not-finished')
    const done = await finish('insufficient')
    h.state.enabled = false
    expect(await researchContinuationBlock(SCOPE, done, h.deps)).toBe('feature-disabled')
    h.state.enabled = true
    h.state.scope = OTHER_SCOPE
    expect(await researchContinuationBlock(SCOPE, done, h.deps)).toBe('scope-changed')
    h.state.scope = SCOPE
    await h.reword()
    expect(await researchContinuationBlock(SCOPE, done, h.deps)).toBe('stale-input')
    expect(await researchContinuationBlock(SCOPE, 'missing', h.deps)).toBe('not-found')
  })
})
