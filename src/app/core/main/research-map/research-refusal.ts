// Fork（almanac ALMNC-96.6／96.7）：發起研究或展開被拒絕時，畫面上有對應說明的原因；其他一律顯示一般的失敗訊息。
// 文案在 researchMap.runs.refused。
const REFUSALS = [
  'feature-disabled', 'scope-changed', 'role-disabled', 'stale-input', 'public-web-disabled', 'model-unavailable', 'active-run',
  'budget-exhausted', 'input-changed', 'materials-changed', 'run-active', 'frozen', 'not-found',
  'input-too-large', 'no-search-capability', 'question-too-long',
] as const

export type ResearchRefusalKey = typeof REFUSALS[number] | 'other'

export const refusalKey = (reason: unknown): ResearchRefusalKey => REFUSALS.find(item => item === reason) ?? 'other'
