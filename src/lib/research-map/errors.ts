// 研究工作稿持久層的錯誤代碼（ALMNC-96.2）。呼叫端只看 code，不看訊息文字。
export type ResearchErrorCode =
  | 'STALE_REVISION'
  | 'DB_ERROR'
  | 'SCOPE_MISMATCH'
  | 'INVALID_VALUE'
  | 'EVIDENCE_CONFLICT'
  | 'BUDGET_EXHAUSTED'
  | 'NOT_FOUND'
  | 'WORKSPACE_FROZEN'
  | 'READONLY_HISTORY'
  | 'ID_CONFLICT'
  | 'ACTIVE_RUN'
  | 'DUPLICATE_REQUEST'
  | 'STALE_INPUT'
  | 'RUN_CLOSED'
  | 'INVALID_BUNDLE'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_IMPORT'
  | 'UNSUPPORTED_SCHEMA'
  | 'INPUT_TOO_LARGE'

export class ResearchError extends Error {
  readonly code: ResearchErrorCode
  constructor(code: ResearchErrorCode, cause?: unknown) {
    super(cause === undefined ? code : `${code}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'ResearchError'
    this.code = code
  }
}
