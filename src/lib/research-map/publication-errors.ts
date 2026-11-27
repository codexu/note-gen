// Fork（almanac ALMNC-96.9／P09）：接受與復原沒成功時的錯誤型別，以及畫面要說哪一句（researchMap.proposal 底下的鍵）。
// 單獨一個小檔：畫面不必為了這個把整套發表流程載進來。
import { ResearchError } from './errors'
import type { ResearchStepOutcome } from './publication'
import type { ResearchUndoOutcome } from './decision-state'

export class ResearchEditorBusy extends Error {
  constructor() {
    super('EditorBusy: 請先保存並關閉目標筆記的分頁或獨立編輯視窗')
    this.name = 'ResearchEditorBusy'
  }
}

export class ResearchTargetReadonly extends Error {
  constructor() {
    super('ResearchTargetReadonly: 目標筆記設成唯讀')
    this.name = 'ResearchTargetReadonly'
  }
}

type PublishRefusal = Exclude<ResearchStepOutcome['status'], 'applied'>
export class ResearchPublishRefused extends Error {
  constructor(readonly status: PublishRefusal) {
    super(`RESEARCH_${status.toUpperCase()}`)
    this.name = 'ResearchPublishRefused'
  }
}

type UndoRefusal = Exclude<ResearchUndoOutcome['status'], 'undone'>
export class ResearchUndoRefused extends Error {
  constructor(readonly status: UndoRefusal) {
    super(`RESEARCH_UNDO_${status.toUpperCase()}`)
    this.name = 'ResearchUndoRefused'
  }
}

export class ResearchUndoUnavailable extends Error {
  constructor() {
    super('RESEARCH_UNDO_UNAVAILABLE')
    this.name = 'ResearchUndoUnavailable'
  }
}

const UNDO_NOTICE = {
  conflict: 'publish.undoConflict', expired: 'publish.undoExpired', dependent: 'publish.undoDependent', 'not-found': 'publish.undoMissing',
} as const satisfies Record<UndoRefusal, string>

export function researchPublicationNotice(error: unknown) {
  if (error instanceof ResearchEditorBusy) return 'publish.editorBusy' as const
  if (error instanceof ResearchTargetReadonly) return 'publish.readonly' as const
  if (error instanceof ResearchPublishRefused) return `publish.${error.status}` as const
  if (error instanceof ResearchUndoRefused) return UNDO_NOTICE[error.status]
  if (error instanceof ResearchUndoUnavailable) return 'publish.undoUnavailable' as const
  if (error instanceof Error && error.message === 'RESEARCH_WRITE_CONFLICT') return 'publish.conflict' as const
  if (error instanceof ResearchError) {
    if (error.code === 'STALE_REVISION') return 'publish.stale' as const
    if (error.code === 'WORKSPACE_FROZEN') return 'publish.frozen' as const
    if (error.code === 'SCOPE_MISMATCH') return 'refused.scope-changed' as const
  }
  return null
}
