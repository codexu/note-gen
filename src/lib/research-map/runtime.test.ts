// ALMNC-96.6（P06）：預設接線與生命週期監看。設定與介面模式用真的 store。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUiModeStore } from '@/lib/fork-ui'
import useSettingStore from '@/stores/setting'
import { startResearch } from './coordinator'
import {
  ANSWER, createResearchHarness, deferred, flush, NOTE, SCOPE, type ResearchHarness,
} from './lifecycle.test-harness'
import { materialsMatch, PUBLIC_WEB_RESEARCH_ENABLED, researchRuntimeDeps, watchResearchLifecycle } from './runtime'
import { createResearchTaskRunner } from './task-runner'
import type { ResearchAnswer } from './types'

const env = vi.hoisted(() => ({ candidates: [] as Array<{ ref: string; versionHash: string }> }))
vi.mock('@/lib/agent-tasks', () => ({ agentTaskCenter: { list: () => [], cancel: async () => {} }, startAgentTaskCenter: async () => {} }))
vi.mock('./material-sources', () => ({ loadMaterialCandidates: async () => ({ candidates: env.candidates, unavailable: [] }) }))

let h: ResearchHarness
let unwatch: () => void

beforeEach(async () => {
  h = await createResearchHarness()
  useUiModeStore.setState({ mode: 'v3' })
  useSettingStore.setState({ workspacePath: '/vault', almanacResearchMapV1: true })
  unwatch = watchResearchLifecycle(() => h.center.list(), h.deps)
})
afterEach(() => unwatch())

describe('生命週期監看', () => {
  it.each([
    ['scope-changed', () => {
      useSettingStore.setState({ workspacePath: '/elsewhere' })
      // 換回原本的庫也不能讓舊的研究接著寫。
      useSettingStore.setState({ workspacePath: '/vault' })
    }],
    ['feature-disabled', () => {
      useUiModeStore.setState({ mode: 'classic' })
      useUiModeStore.setState({ mode: 'v3' })
    }],
    ['feature-disabled', () => {
      useSettingStore.setState({ almanacResearchMapV1: false })
      useSettingStore.setState({ almanacResearchMapV1: true })
    }],
  ])('%s：執行中與排隊中的研究立刻取消，晚到的回答不寫入', async (reason, change) => {
    const answers: Array<ReturnType<typeof deferred<ResearchAnswer>>> = []
    h.answer.mockImplementation(() => {
      const next = deferred<ResearchAnswer>()
      answers.push(next)
      return next.promise
    })
    h.center.registerRunner('research', createResearchTaskRunner(h.deps))
    const runIds: string[] = []
    for (const workspaceId of ['w1', 'w2', 'w3']) {
      const input = await h.freeze(workspaceId)
      await startResearch(input, h.deps)
      runIds.push(input.runId)
    }
    await flush()
    expect(answers).toHaveLength(2)
    change()
    expect(h.answer.mock.calls.every(call => call[2].aborted)).toBe(true)
    await flush()
    answers.forEach(answer => answer.resolve(ANSWER))
    await flush()
    for (const runId of runIds) {
      expect(await h.run(runId)).toMatchObject({ status: 'cancelled', stopReason: reason })
      expect((await h.run(runId)).answer).toBeUndefined()
    }
    expect(h.center.list().map(task => task.status)).toEqual(Array(3).fill('cancelled'))
    // 排隊中的第三個從沒呼叫過模型。
    expect(h.answer).toHaveBeenCalledTimes(2)
  })

  it('無關的設定變動不取消研究', async () => {
    await startResearch(await h.freeze(), h.deps)
    useSettingStore.setState({ uiScale: 110 })
    useUiModeStore.setState({ loaded: true })
    await flush()
    expect(h.center.list()[0].status).toBe('queued')
    expect((await h.repo.listRuns(SCOPE))[0].status).toBe('queued')
  })
})

describe('預設接線', () => {
  it('公開網路搜尋在原生驗證前關著；回答模型與模型檢查已接上', () => {
    expect(PUBLIC_WEB_RESEARCH_ENABLED).toBe(false)
    const deps = researchRuntimeDeps()
    expect(deps.publicWebEnabled()).toBe(false)
    expect(deps.answer).toBeTypeOf('function')
    expect(deps.checkModel).toBeTypeOf('function')
    expect(researchRuntimeDeps()).toBe(deps)
    expect(deps.policy).toMatchObject({ timeoutMs: 120_000, manualDailyLimit: 10, automaticRetries: 0 })
  })

  it('材料版本和目前筆記一致才算沒變', async () => {
    env.candidates = [{ ref: NOTE.ref, versionHash: NOTE.versionHash }]
    expect(await materialsMatch(SCOPE, [NOTE])).toBe(true)
    expect(await materialsMatch(SCOPE, [])).toBe(true)
    expect(await materialsMatch(SCOPE, [{ ...NOTE, versionHash: 'changed' }])).toBe(false)
    env.candidates = []
    expect(await materialsMatch(SCOPE, [NOTE])).toBe(false)
    expect(await materialsMatch(SCOPE, [{ ...NOTE, kind: 'source' }])).toBe(false)
  })
})
