// Fork（almanac ALMNC-96.8／P08）：畫面認出「研究提案被拒絕」的原因，用來顯示 researchMap.proposal.refused 的說明。
// 單獨一個小檔：畫面不必為了這個把整套提案流程載進來。
import type { ResearchProposalRefusal } from './proposals'

export function researchRefusalOf(error: unknown): ResearchProposalRefusal | null {
  return error instanceof Error && error.name === 'ResearchProposalRefusedError'
    ? (error as Error & { reason: ResearchProposalRefusal }).reason : null
}
