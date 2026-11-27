// ALMNC-96.5（P05）：手動付費研究操作的每日額度。帳本走真的 node:sqlite 與公開的 repository。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb } from '@/db/research-map.test-db'
import { RESEARCH_POLICY, reserveResearchBudget, taipeiDay, type BudgetDeps } from './budget'
import { createResearchRepository } from './repository'
import { collectResearchEvidence, type SourceDeps } from './source-adapter'
import type { FrozenResearchInput, ResearchBudgetRequest, ResearchScope } from './types'

const scope: ResearchScope = { vaultIdentity: 'default:article' }
const OPERATIONS: ResearchBudgetRequest['operation'][] = ['research', 'expand', 'propose', 'revise']
/** 台北 2026-11-27 00:00:00.000（UTC 還是 11-26）。 */
const TAIPEI_MIDNIGHT = Date.UTC(2026, 10, 26, 16, 0, 0, 0)

function ledger(start = TAIPEI_MIDNIGHT) {
  const db = createTestResearchDb()
  const clock = { now: start }
  const deps: BudgetDeps = { repository: createResearchRepository(db.deps), now: () => clock.now }
  const rows = () => db.rows<{ vault: string, requestId: string, day: string, operation: string }>(
    'select vault, request_id as requestId, day, operation from research_budget order by rowid')
  const reserve = (requestId: string, operation: ResearchBudgetRequest['operation'] = 'research', owner = scope) =>
    reserveResearchBudget(owner, { requestId, operation }, RESEARCH_POLICY, deps)
  return { clock, deps, rows, reserve }
}

afterEach(() => vi.unstubAllEnvs())

describe('taipeiDay', () => {
  it.each(['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati'])('不看本機時區（TZ=%s），只看 Asia/Taipei 的日期', timeZone => {
    vi.stubEnv('TZ', timeZone)
    expect(taipeiDay(TAIPEI_MIDNIGHT - 1)).toBe('2026-11-26')
    expect(taipeiDay(TAIPEI_MIDNIGHT)).toBe('2026-11-27')
    expect(taipeiDay(Date.UTC(2026, 11, 31, 16, 0))).toBe('2027-01-01')
  })
})

describe('reserveResearchBudget', () => {
  it('day 與 reservedAt 取同一次 now()，跨午夜不會分裂', async () => {
    const { deps, reserve } = ledger()
    const now = vi.fn().mockReturnValueOnce(TAIPEI_MIDNIGHT - 1).mockReturnValue(TAIPEI_MIDNIGHT)
    deps.now = now
    await expect(reserve('r1')).resolves.toEqual(
      { requestId: 'r1', scope, operation: 'research', day: '2026-11-26', reservedAt: TAIPEI_MIDNIGHT - 1 })
    expect(now).toHaveBeenCalledTimes(1)
  })

  it('eleventh_manual_operation_in_taipei_day_is_rejected', async () => {
    const { clock, rows, reserve } = ledger()
    // 四種付費操作加起來算同一個總量。
    for (let index = 0; index < 10; index++) {
      clock.now = TAIPEI_MIDNIGHT + index
      await reserve(`r${index}`, OPERATIONS[index % OPERATIONS.length])
    }
    await expect(reserve('r10', 'revise')).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' })
    // 台北同一天的最後一毫秒仍然是滿的，UTC 已經換日也一樣。
    clock.now = TAIPEI_MIDNIGHT + 24 * 3_600_000 - 1
    await expect(reserve('r11')).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' })
    expect(rows()).toHaveLength(10)
    // 別的筆記庫分開算。
    await expect(reserve('other', 'research', { vaultIdentity: '/vault-b' })).resolves.toMatchObject({ day: '2026-11-27' })
    // 台北換日才重新有額度。
    clock.now += 1
    await expect(reserve('r12')).resolves.toMatchObject({ day: '2026-11-28' })
  })

  it('same_request_id_reserves_budget_once', async () => {
    const { clock, rows, reserve } = ledger()
    const first = await reserve('same')
    clock.now += 60_000
    await expect(reserve('same')).resolves.toEqual(first)
    expect(rows()).toHaveLength(1)
    // 額度滿了之後重送舊的 requestId 仍回原預留，不是拒絕，也不多扣。
    for (let index = 0; index < 9; index++) await reserve(`fill${index}`)
    await expect(reserve('same')).resolves.toEqual(first)
    expect(rows()).toHaveLength(10)
  })

  it('failed_or_cancelled_attempt_still_consumes_one_reservation', async () => {
    const { rows, reserve } = ledger()
    const input = (runId: string): FrozenResearchInput => ({
      runId, requestId: runId, workspaceId: 'w1', scope, nodeId: 'q:1', inputRevision: 0, inputHash: 'hash',
      mode: 'public-web', intent: 'research', question: '問題', materials: [], frozenText: '凍結內容',
    })
    const sources: SourceDeps = {
      checkAvailability: async () => ({ available: true, layers: [{ kind: 'basic' }] }),
      search: async () => { throw new Error('search failed') },
      capture: async () => { throw new Error('unused') },
      now: () => 1,
    }
    // 搜尋失敗。
    await reserve('failed')
    await expect(collectResearchEvidence(input('failed'), RESEARCH_POLICY, sources, new AbortController().signal))
      .resolves.toMatchObject({ status: 'unavailable' })
    // 搜尋途中取消。
    await reserve('cancelled')
    const controller = new AbortController()
    await expect(collectResearchEvidence(input('cancelled'), RESEARCH_POLICY,
      { ...sources, search: () => { controller.abort(); return new Promise<never>(() => {}) } }, controller.signal))
      .resolves.toMatchObject({ status: 'cancelled' })
    // 預留之後、任何呼叫之前就取消，也照扣。
    await reserve('cancelled-early')
    await expect(collectResearchEvidence(input('cancelled-early'), RESEARCH_POLICY, sources, controller.signal))
      .resolves.toMatchObject({ status: 'cancelled', searchCalls: 0 })
    // 之後要呼叫模型的 selected 模式一樣先扣，模型失敗不退。
    await expect((async () => { await reserve('model-failed'); throw new Error('model failed') })()).rejects.toThrow('model failed')
    expect(rows().map(row => row.requestId)).toEqual(['failed', 'cancelled', 'cancelled-early', 'model-failed'])
    // 沒有任何退次數的路徑：重跑要新的 requestId，另外再扣一次，用滿就擋。
    for (let index = 0; index < 6; index++) await reserve(`rerun${index}`)
    expect(rows()).toHaveLength(10)
    await expect(reserve('after-failures')).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' })
  })
})
