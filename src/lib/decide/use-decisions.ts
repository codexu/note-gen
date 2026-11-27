'use client'

// Fork（almanac ALMNC-10）：訂閱兩個來源與今日日誌快取，回傳投影後的清單。首頁、側欄、等你定頁都用這一個。
import { useMemo } from 'react'
import { useAgentTaskStore } from '@/lib/agent-tasks'
import { useJobs } from '@/lib/jobs'
import { useUiModeStore, useUiV3 } from '@/lib/fork-ui'
import { pendingCountByConversation, staleProposals } from '@/lib/proposals/trail'
import useChatStore from '@/stores/chat'
import useCollectStore from '@/stores/collect'
import useDecideStore from '@/stores/decide'
import useProposalTrailStore from '@/stores/proposals'
import { researchProjectionContext, researchSettingsKey, useResearchMapStore } from '@/stores/research-map'
import useSettingStore from '@/stores/setting'
import { projectProposals, type DecideItem } from './project'
import type { ResearchProjectionContext } from '@/lib/research-map/proposal-adapter'

const NONE: DecideItem[] = []

/**
 * Fork（almanac ALMNC-96.8）：研究卡只在研究範圍快照仍屬於目前的設定、而且送出對帳完成時看得到。
 * 設定鍵在這次 render 就算出來：換庫的當下就藏起來，不等任何非同步解析。
 */
export function useResearchProjectionContext(): ResearchProjectionContext {
  const workspace = useSettingStore(state => state.workspacePath)
  const researchFlag = useSettingStore(state => state.almanacResearchMapV1)
  const uiMode = useUiModeStore(state => state.mode)
  const snapshot = useResearchMapStore(state => state.scopeSnapshot)
  const reconciledEpoch = useResearchMapStore(state => state.reconciledEpoch)
  const settingsKey = researchSettingsKey(workspace, researchFlag, uiMode)
  return useMemo(() => researchProjectionContext(snapshot, reconciledEpoch, settingsKey), [snapshot, reconciledEpoch, settingsKey])
}

/**
 * Fork（almanac ALMNC-54.5）：所有還沒決定的提案（含再次討論中的），帶來源對話。
 * 舊介面（classic）一律回空：等你定的入口與擴充都不出現。
 */
export function usePendingProposals(): DecideItem[] {
  const isV3 = useUiV3()
  const items = useCollectStore(state => state.items)
  const tasks = useAgentTaskStore(state => state.tasks)
  const jobs = useJobs(state => state.jobs)
  const journal = useDecideStore(state => state.journal)
  const workspace = useSettingStore(state => state.workspacePath)
  const trail = useProposalTrailStore(state => state.trail)
  const conversations = useChatStore(state => state.conversations)
  const research = useResearchProjectionContext()
  return useMemo(
    () => (isV3 ? projectProposals({ items, tasks, journal, jobs, workspace, trail, conversations, ...research }) : NONE),
    [isV3, items, tasks, journal, jobs, workspace, trail, conversations, research],
  )
}

/** 等你接受或放棄的（再次討論中的回到對話，不列在這裡）。 */
export function useDecisions(): DecideItem[] {
  const pending = usePendingProposals()
  return useMemo(() => {
    const waiting = pending.filter(item => item.status === 'wait')
    return waiting.length === pending.length ? pending : waiting
  }, [pending])
}

/** Fork（almanac ALMNC-54.5）：對話 id → 還有幾則提案待決定。 */
export function usePendingCounts(): Map<number, number> {
  const pending = usePendingProposals()
  return useMemo(() => pendingCountByConversation(pending), [pending])
}

/** Fork（almanac ALMNC-54.5）：超過 14 天沒決定、要列進每週回顧的提案（不會因此消失）。now 由呼叫端給，方便固定。 */
export function useStaleProposals(now: number): DecideItem[] {
  const pending = usePendingProposals()
  return useMemo(() => staleProposals(pending, now), [pending, now])
}
