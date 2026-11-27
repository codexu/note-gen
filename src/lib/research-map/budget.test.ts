// ALMNC-96.5（P05）：手動付費研究操作的每日額度。帳本走真的 node:sqlite 與公開的 repository。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb } from '@/db/research-map.test-db'
import { RESEARCH_POLICY, reserveResearchBudget, taipeiDay, type BudgetDeps } from './budget'
import { createResearchRepository } from './repository'
import type { ResearchBudgetRequest, ResearchScope } from './types'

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
    const attempt = async (requestId: string, work: () => Promise<never>) => {
      await reserve(requestId)
      await work()
    }
    await expect(attempt('failed', async () => { throw new Error('model failed') })).rejects.toThrow('model failed')
    await expect(attempt('cancelled', async () => { throw new DOMException('cancelled', 'AbortError') })).rejects.toThrow('cancelled')
    expect(rows().map(row => row.requestId)).toEqual(['failed', 'cancelled'])
    // 沒有任何退次數的路徑：重跑要新的 requestId，另外再扣一次。
    await reserve('rerun')
    expect(rows()).toHaveLength(3)
    for (let index = 0; index < 7; index++) await reserve(`fill${index}`)
    await expect(reserve('after-failures')).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' })
  })
})
