// Fork（almanac ALMNC-96.8／P08）：研究卡的決定只在工作台做。其他頁面（對話、收集、今天、首頁）用這裡導過去。
import type { ProposalCardData } from '@/lib/threads/cards'
import { openWorkbench } from '@/lib/workbench/open'
import useDecideStore from '@/stores/decide'
import useThreadsStore from '@/stores/threads'
import useWorkbenchStore from '@/stores/workbench'
import type { Proposal } from '@/lib/collect/types'
import { isResearchId, isResearchProposal } from './proposal-adapter'

/** 對話裡的研究卡：參照在研究命名空間，或對到的收集提案帶研究記號。提案不在了也照參照判斷。 */
export function isResearchThreadCard(card: ProposalCardData, items: ReadonlyArray<{ id: string, proposals: Proposal[] }>): boolean {
  const { source } = card
  if (isResearchId(card.id) || isResearchId(source?.itemId) || isResearchId(source?.proposalId)) return true
  const proposal = source && items.find(item => item.id === source.itemId)?.proposals.find(entry => entry.id === source.proposalId)
  return Boolean(proposal && isResearchProposal(proposal))
}

/** 打開工作台的審核分頁並展開那張卡。key 是工作台項目 key（collect:<itemId>:<proposalId>）。 */
export function openResearchInWorkbench(key: string): void {
  useThreadsStore.getState().hide()
  openWorkbench('review')
  const workbench = useWorkbenchStore.getState()
  workbench.setFilter('all')
  workbench.setCursor(key)
  workbench.setExpanded(key)
  useDecideStore.getState().select(key)
}
