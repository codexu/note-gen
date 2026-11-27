// Fork（almanac ALMNC-96.5／P05）：研究的產品上限與手動付費操作的每日額度。
// 帳本是 P02 的 repository.reserveBudget（research_budget，和 run 完全分開）；這裡只決定「哪一天」和「上限多少」。
// 和例行探索的每週 3 則（lib/review）是兩套獨立的計數。
import type { ResearchRepository } from './repository'
import type { BudgetReservation, ResearchBudgetRequest, ResearchPolicy, ResearchScope } from './types'

export const RESEARCH_POLICY: ResearchPolicy = {
  maxSearchRequests: 1, maxNewSources: 3, maxQuestionSuggestions: 5, timeoutMs: 120_000, automaticRetries: 0, manualDailyLimit: 10,
}

export interface BudgetDeps {
  repository: Pick<ResearchRepository, 'reserveBudget'>
  now: () => number
}

const TAIPEI_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })

/** 這個時間點在台北是哪一天（YYYY-MM-DD）；不看本機時區。 */
export function taipeiDay(now: number): string {
  const parts = new Map(TAIPEI_DATE.formatToParts(now).map(part => [part.type, part.value]))
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`
}

/**
 * 研究／展開／交指揮官／再討論在「發起」時各預留一次；之後失敗或取消都不退，沒有退次數的操作。
 * 呼叫端要先過能力與問題預檢（source-adapter 的 preflightResearch），沒過不算發起。
 *
 * 注意：同一個 requestId 重送會拿回原本那筆預留、不再扣次，回傳值本身分不出是不是重送。
 * 所以一個 requestId 只能對應一次實際執行；重跑要用新的 requestId（P06 要擋重放）。
 */
export async function reserveResearchBudget(
  scope: ResearchScope, request: ResearchBudgetRequest, policy: ResearchPolicy, deps: BudgetDeps,
): Promise<BudgetReservation> {
  const now = deps.now()
  return deps.repository.reserveBudget(scope, request, { day: taipeiDay(now), limit: policy.manualDailyLimit, now })
}
