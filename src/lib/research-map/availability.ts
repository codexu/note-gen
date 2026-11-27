// 目前環境下研究圖能不能用（ALMNC-96.3）。按鈕、openResearchMap、畫面三處都走這裡。
import { checkIsTauri, isMobileDevice } from '@/lib/check'
import { useUiModeStore } from '@/lib/fork-ui'
import useSettingStore from '@/stores/setting'
import { isResearchMapAvailable, type ResearchMapEnvironment } from './feature'

function platformEnvironment() {
  const isTauri = checkIsTauri()
  // 純瀏覽器沒有 OS plugin，不必（也不能）再問是不是行動裝置。
  return { isTauri, isMobile: isTauri && isMobileDevice() }
}

const environment = (uiMode: ResearchMapEnvironment['uiMode'], flag: unknown) =>
  isResearchMapAvailable({ uiMode, flag, ...platformEnvironment() })

export function isResearchMapAvailableNow(): boolean {
  return environment(useUiModeStore.getState().mode, useSettingStore.getState().almanacResearchMapV1)
}

export function useResearchMapAvailable(): boolean {
  const uiMode = useUiModeStore(state => state.mode)
  const flag = useSettingStore(state => state.almanacResearchMapV1)
  return environment(uiMode, flag)
}

/** 設定開關用：除了旗標以外的條件都成立，才值得顯示開關（classic、行動裝置、瀏覽器不顯示）。 */
export function useResearchMapSupported(): boolean {
  const uiMode = useUiModeStore(state => state.mode)
  return environment(uiMode, true)
}
