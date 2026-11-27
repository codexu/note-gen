// Fork（almanac ALMNC-96.8／P08）：讓研究範圍快照跟著設定走，並在每一輪就緒時對一次 outbox。主視窗啟動時掛一次。
import { useUiModeStore } from '@/lib/fork-ui'
import { currentResearchSettingsKey, useResearchMapStore, type ResearchScopeDeps } from '@/stores/research-map'
import useSettingStore from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'

/**
 * 立刻解析一次。之後：筆記庫、實驗開關、介面模式一改，在同一個同步步驟就讓舊快照失效再重新解析；
 * 筆記索引掃描完成而快照還沒就緒時補一次。回傳解除監看。
 */
export function watchResearchScope(deps: ResearchScopeDeps): () => void {
  let key = currentResearchSettingsKey()
  const refresh = () => void useResearchMapStore.getState().refreshResearchScope(deps)
  const onSettings = () => {
    const next = currentResearchSettingsKey()
    if (next === key) return
    key = next
    refresh()
  }
  const unwatch = [
    useSettingStore.subscribe(onSettings),
    useUiModeStore.subscribe(onSettings),
    useVaultIndexStore.subscribe((state, previous) => {
      const ready = state.status === 'ready' && (previous.status !== 'ready' || state.workspace !== previous.workspace)
      if (ready && useResearchMapStore.getState().scopeSnapshot.status !== 'ready') refresh()
    }),
  ]
  refresh()
  return () => unwatch.forEach(stop => stop())
}
