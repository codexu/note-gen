// ALMNC-96.6（P06）：重啟對帳與「重新執行」。真的研究庫＋真的任務中心。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadItems, saveItems } from '@/lib/collect/persist'
import { cancelResearchRun, createResearchRecovery, retryResearch, startResearch } from './coordinator'
import {
  ANSWER, createResearchHarness, deferred, flush, OTHER_SCOPE, SCOPE, type ResearchHarness,
} from './lifecycle.test-harness'
import { toResearchProposal } from './proposal-adapter'
import { commanderPublication } from './proposal.test-data'
import { createResearchTaskRunner } from './task-runner'
import type { ResearchAnswer } from './types'

let h: ResearchHarness
beforeEach(async () => { h = await createResearchHarness() })

const register = () => h.center.registerRunner('research', createResearchTaskRunner(h.deps))
const start = async (workspaceId = 'w1') => {
  const input = await h.freeze(workspaceId)
  const started = await startResearch(input, h.deps)
  await flush()
  return { ...started, input }
}
const recovery = (isMainWindow = true) => createResearchRecovery({
  isMainWindow: () => isMainWindow, repository: h.repo, now: () => h.state.clock,
})

/** collect 自己的保存（store.json 的替身）。 */
const collectStorage = () => {
  const values = new Map<string, unknown>()
  return {
    values,
    get: async <T>(key: string) => structuredClone(values.get(key)) as T | undefined,
    set: async (key: string, value: unknown) => { values.set(key, structuredClone(value)) },
    save: async () => {},
  }
}
const PENDING_CARD = toResearchProposal(commanderPublication(SCOPE, 'pub', 'r1'), 's1')
const PENDING_ITEM = {
  id: 'research:pub:s1:r0', input: { kind: 'text' as const, text: '研究提案' }, createdAt: 1, state: 'ready' as const,
  proposals: [{ ...PENDING_CARD, status: 'wait' as const }],
}

describe('重啟', () => {
  it('reopen_does_not_resend_and_collect_pending_proposals_survive', async () => {
    const answers: Array<ReturnType<typeof deferred<ResearchAnswer>>> = []
    h.answer.mockImplementation(() => {
      const next = deferred<ResearchAnswer>()
      answers.push(next)
      return next.promise
    })
    register()
    const first = await start('w1')
    const second = await start('w2')
    const waiting = await start('w3')
    expect([(await h.run(first.runId)).status, (await h.run(waiting.runId)).status]).toEqual(['running', 'queued'])
    const storage = collectStorage()
    await saveItems([PENDING_ITEM], storage)
    const saved = structuredClone([...storage.values])
    const calls = h.networkCalls()
    const budget = h.budgetRows()
    const evidence = h.db.rows('select * from research_evidence')

    // 重開：任務中心從存下來的任務列載入，啟動對帳跑一次。
    const center = h.restart()
    register()
    await center.init()
    expect(await recovery().run()).toEqual([
      { vaultIdentity: SCOPE.vaultIdentity, interruptedRunIds: expect.arrayContaining([first.runId, second.runId, waiting.runId]) },
    ])
    await flush()
    for (const { runId, taskId } of [first, second, waiting]) {
      expect(await h.run(runId)).toMatchObject({ status: 'interrupted' })
      expect(center.get(taskId)!.status).toBe('interrupted')
      await center.resume(taskId)
    }
    await flush()
    expect(h.networkCalls()).toBe(calls)
    expect(h.budgetRows()).toEqual(budget)
    expect(await h.repo.listRuns(SCOPE)).toHaveLength(3)
    // 舊程序晚到的回答寫不進去。
    answers.forEach(answer => answer.resolve(ANSWER))
    await flush()
    expect((await h.repo.listRuns(SCOPE)).map(run => [run.status, run.answer])).toEqual(Array(3).fill(['interrupted', undefined]))
    expect(h.db.rows('select * from research_evidence')).toEqual(evidence)
    // 待審提案由 collect 保存：和研究任務列在不在最近 100 筆無關，對帳也完全不碰它。
    h.rows.clear()
    await h.restart().init()
    expect(h.center.list()).toEqual([])
    expect([...storage.values]).toEqual(saved)
    expect((await loadItems(Date.now(), storage))[0].proposals[0]).toMatchObject({ id: 'research:pub:s1:r0:proposal', status: 'wait' })
  })

  it('每次程序啟動只對帳一次：之後換庫、重呼叫都不會把執行中的 run 標中斷', async () => {
    const once = recovery()
    expect(await once.run()).toEqual([])
    h.answer.mockImplementation(() => new Promise(() => {}))
    register()
    const live = await start()
    h.state.scope = OTHER_SCOPE
    expect(await once.run()).toEqual([])
    expect(await once.reconcile(SCOPE)).toEqual({ vaultIdentity: SCOPE.vaultIdentity, interruptedRunIds: [] })
    expect(await h.run(live.runId)).toMatchObject({ status: 'running' })
  })

  it('獨立視窗不對帳', async () => {
    const { runId } = await start()
    const other = recovery(false)
    expect(await other.run()).toEqual([])
    expect((await other.reconcile(SCOPE)).interruptedRunIds).toEqual([])
    expect(await h.run(runId)).toMatchObject({ status: 'queued' })
  })

  it('對所有還有未完成 run 的筆記庫各做一次，回報各自改到的 run', async () => {
    const { runId } = await start()
    const done = await start('w2')
    await cancelResearchRun(SCOPE, done.runId, h.deps)
    await h.repo.createWorkspace({ ...(await h.repo.getWorkspace(SCOPE, 'w1'))!, scope: OTHER_SCOPE })
    const foreign = { ...await h.run(runId), id: 'foreign' }
    foreign.input = { ...foreign.input, runId: 'foreign', requestId: 'foreign-request', scope: OTHER_SCOPE }
    await h.repo.claimRun(OTHER_SCOPE, { ...foreign, status: 'queued', revision: 0 })
    const once = recovery()
    // 第一次呼叫就把兩個庫一起對完；回報只給問的那一庫，之後再呼叫什麼都不改。
    expect(await once.reconcile(OTHER_SCOPE)).toEqual({ vaultIdentity: OTHER_SCOPE.vaultIdentity, interruptedRunIds: ['foreign'] })
    expect(await once.run()).toEqual([])
    expect(await h.repo.listUnfinishedScopes()).toEqual([])
    expect(await h.run(runId)).toMatchObject({ status: 'interrupted' })
    expect(await h.run(done.runId)).toMatchObject({ status: 'cancelled' })
    expect(h.networkCalls()).toBe(0)
  })

  it('對帳失敗可以重試', async () => {
    const { runId } = await start()
    const once = recovery()
    h.db.fail.select = sql => sql.includes('sqlite_master') ? 'database is locked' : undefined
    await expect(once.run()).rejects.toMatchObject({ code: 'DB_ERROR' })
    h.db.fail.select = undefined
    await once.run()
    expect(await h.run(runId)).toMatchObject({ status: 'interrupted' })
  })

  it('從沒用過研究的 App：對帳不建任何研究表', async () => {
    const { createTestResearchDb } = await import('@/db/research-map.test-db')
    const { createResearchRepository } = await import('./repository')
    const empty = createTestResearchDb()
    const once = createResearchRecovery({ isMainWindow: () => true, repository: createResearchRepository(empty.deps), now: () => 1 })
    expect(await once.run()).toEqual([])
    expect(empty.rows('select name from sqlite_master')).toEqual([])
  })
})

describe('retryResearch', () => {
  const interrupted = async () => {
    const started = await start()
    await cancelResearchRun(SCOPE, started.runId, h.deps)
    return started
  }

  it('用同一份問題與材料開新的 run／requestId，重新預留次數；舊 run 不動', async () => {
    const old = await interrupted()
    const before = await h.run(old.runId)
    const retried = await retryResearch(SCOPE, old.runId, h.deps)
    const next = await h.run(retried.runId)
    expect(retried.runId).not.toBe(old.runId)
    expect(retried.taskId).not.toBe(old.taskId)
    expect(next.input.requestId).not.toBe(old.input.requestId)
    expect(next.input).toMatchObject({
      question: old.input.question, materials: old.input.materials, mode: 'selected', intent: 'research', workspaceId: 'w1',
    })
    expect(h.budgetRows()).toEqual([old.input.requestId, next.input.requestId])
    expect(await h.run(old.runId)).toEqual(before)
  })

  it('工作稿改版（問題沒變）時新 run 用新版本', async () => {
    const old = await interrupted()
    await h.editWorkspace(() => ({ layout: { 'q:1': { collapsed: true } } }))
    const retried = await retryResearch(SCOPE, old.runId, h.deps)
    expect((await h.run(retried.runId)).input.inputRevision).toBe(1)
  })

  it.each([
    ['input-changed', async () => { await h.reword() }],
    ['materials-changed', async () => { h.deps.materialsCurrent = async () => false }],
    ['scope-changed', async () => { h.state.scope = OTHER_SCOPE }],
    ['model-unavailable', async () => { h.deps.answer = undefined }],
  ])('%s：拒絕，不建新 run、不扣次', async (reason, arrange) => {
    const old = await interrupted()
    await arrange()
    await expect(retryResearch(SCOPE, old.runId, h.deps)).rejects.toMatchObject({ reason })
    expect(await h.repo.listRuns(SCOPE)).toHaveLength(1)
    expect(h.budgetRows()).toEqual([old.input.requestId])
  })

  it('還在跑的 run 不能重跑；不存在的回 not-found', async () => {
    const { runId } = await start()
    await expect(retryResearch(SCOPE, runId, h.deps)).rejects.toMatchObject({ reason: 'run-active' })
    await expect(retryResearch(SCOPE, 'missing', h.deps)).rejects.toMatchObject({ reason: 'not-found' })
    expect(h.budgetRows()).toHaveLength(1)
  })

  it('同時按兩次「重新執行」只開一個、只扣一次', async () => {
    const old = await interrupted()
    const results = await Promise.allSettled([retryResearch(SCOPE, old.runId, h.deps), retryResearch(SCOPE, old.runId, h.deps)])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(h.budgetRows()).toHaveLength(2)
  })

  it('materialsCurrent 預設比對目前筆記的版本', async () => {
    const check = vi.fn(async () => true)
    h.deps.materialsCurrent = check
    const old = await interrupted()
    await retryResearch(SCOPE, old.runId, h.deps)
    expect(check).toHaveBeenCalledWith(SCOPE, old.input.materials)
  })
})
