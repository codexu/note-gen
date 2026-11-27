// Fork（almanac ALMNC-96.9／P09）：認出研究發表寫下的 op，並從它找回 journal 的步驟與版本。
// 單獨一個小檔：lib/ops 只需要這個判斷，不必載入研究流程。
import type { OpRecord } from '@/lib/ops/types'

const PATTERN = /^collect:research:([^:]+):([^:]+):r(\d+):/

export const isResearchOp = (record: Pick<OpRecord, 'proposalId'>) => Boolean(record.proposalId?.startsWith('collect:research:'))

export function researchStepRefOfOp(record: Pick<OpRecord, 'proposalId'>): { publicationId: string; stepId: string; expectedRevision: number } | null {
  const match = PATTERN.exec(record.proposalId ?? '')
  return match ? { publicationId: match[1], stepId: match[2], expectedRevision: Number(match[3]) } : null
}
