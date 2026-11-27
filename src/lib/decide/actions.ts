// Fork（almanac ALMNC-10）：接受或拒絕一條「等你定」項目＝回頭改來源的狀態，清單由投影自然更新。
// 不在這裡留任何待決紀錄。
import { agentTaskCenter, applyTaskDraft, discardTaskDrafts } from '@/lib/agent-tasks'
import { dailyNotePath, toDateKey } from '@/lib/daily/format'
import { acceptOrganizeDraft, rejectOrganizeDraft } from '@/lib/organize/review'
import { ORGANIZE_KIND } from '@/lib/organize/drafts'
import { jobCenter } from '@/lib/jobs'
import { readNote } from '@/lib/daily/note-io'
import { QUICK_ADD_SECTION } from '@/lib/today/today-actions'
import useCollectStore from '@/stores/collect'
import useDailySettingsStore from '@/stores/daily-settings'
import useDecideStore from '@/stores/decide'
import useSettingStore from '@/stores/setting'
import type { DecideItem, DecideRef } from './project'
import type { OpContext } from '@/lib/ops/types'
import { isResearchId, ResearchDecisionUnavailable } from '@/lib/research-map/proposal-adapter'

/** 草稿衝突（檔案在草稿之後被改過）或寫入失敗：不在這裡硬寫，交給任務中心的審核畫面逐條確認。 */
export class DraftNotApplied extends Error {
  constructor(readonly taskId: string, readonly conflict: boolean, detail?: string) {
    super(detail ?? (conflict ? 'CONFLICT' : 'draft not applied'))
  }
}

export interface AcceptOutcome {
  /** 任務、時段寫進今日日誌時可復原。 */
  undo?: () => Promise<boolean>
  /** Fork（almanac ALMNC-54.21）：寫到哪個檔案（活動紀錄的對象連結）；不知道就沒有。 */
  path?: string
}

/** 重新讀今日日誌，給預覽與「已在日誌裡」去重用；讀不到（沒有 Tauri 等）就維持原樣。 */
export async function refreshJournal(now: Date = new Date()): Promise<void> {
  try {
    await useDailySettingsStore.getState().initSettings()
    const { dailyFolder, dailyPattern } = useDailySettingsStore.getState()
    const path = dailyNotePath(now, dailyFolder, dailyPattern)
    const workspace = useSettingStore.getState().workspacePath
    const content = await readNote(path)
    if (workspace !== useSettingStore.getState().workspacePath) return
    useDecideStore.getState().setJournal({ before: content ?? '', fileMissing: content === null, section: QUICK_ADD_SECTION, today: toDateKey(now), path, workspace })
  } catch (error) {
    console.debug('[decide] journal read skipped:', error)
  }
}

/** Fork（almanac ALMNC-96.8）：研究卡的決策不走這裡（P09 另接研究自己的流程）。 */
function assertDecidable(item: DecideItem) {
  if (item.research || (item.ref.source === 'collect' && isResearchId(item.ref.itemId))
    || item.duplicates.some(ref => ref.source === 'collect' && isResearchId(ref.itemId))) throw new ResearchDecisionUnavailable()
}

function refs(item: DecideItem): DecideRef[] {
  return [item.ref, ...item.duplicates]
}

/**
 * options.journalTag: false＝收集提案這次不貼日誌標籤（ALMNC-65.2 批次卡整批接受時，最後一起貼一次）。
 * options.ops（ALMNC-69.9）：收集提案的寫入記成這個情境的操作（工作台接受時給；其他路徑照舊）。
 */
export async function acceptDecision(item: DecideItem, options?: { journalTag?: boolean, ops?: OpContext, surface?: 'workbench' | 'other' }): Promise<AcceptOutcome> {
  if (item.research) {
    if (options?.surface !== 'workbench' || !options.ops || item.ref.source !== 'collect' || item.duplicates.length) throw new ResearchDecisionUnavailable()
    const { acceptResearchCard } = await import('@/lib/research-map/publication-runtime')
    return acceptResearchCard(item.research, options.ops)
  }
  assertDecidable(item)
  const { ref } = item
  if (ref.source === 'collect') {
    const store = useCollectStore.getState()
    const result = await store.accept(ref.itemId, ref.proposalId, options)
    // 同一件事的重複提案：寫過一次就夠，其餘標成不要
    for (const dup of item.duplicates) if (dup.source === 'collect') store.reject(dup.itemId, dup.proposalId)
    void refreshJournal()
    const path = result.path ? { path: result.path } : {}
    return result.record
      ? { ...path, undo: async () => {
          const ok = await useCollectStore.getState().undo(ref.itemId, ref.proposalId)
          void refreshJournal()
          return ok
        } }
      : path
  }
  if (ref.source === 'job') {
    await jobCenter.act(ref.jobId, ref.stepId, 'accept')
    return {}
  }
  if (agentTaskCenter.get(ref.taskId)?.kind === ORGANIZE_KIND) {
    return { undo: await acceptOrganizeDraft(ref.taskId, ref.draftId) }
  }
  await applyTaskDraft(ref.taskId, ref.draftId)
  const draft = agentTaskCenter.get(ref.taskId)?.drafts.find(entry => entry.id === ref.draftId)
  if (draft?.state === 'failed') throw new DraftNotApplied(ref.taskId, draft.error === 'CONFLICT', draft.error)
  const path = draft?.targetPath ?? draft?.path
  return path ? { path } : {}
}

export async function rejectDecision(item: DecideItem): Promise<void> {
  assertDecidable(item)
  for (const ref of refs(item)) {
    if (ref.source === 'collect') useCollectStore.getState().reject(ref.itemId, ref.proposalId)
    else if (ref.source === 'job') await jobCenter.act(ref.jobId, ref.stepId, 'reject')
    else if (agentTaskCenter.get(ref.taskId)?.kind === ORGANIZE_KIND) await rejectOrganizeDraft(ref.taskId, ref.draftId)
    else await discardTaskDrafts(ref.taskId, [ref.draftId])
  }
}
