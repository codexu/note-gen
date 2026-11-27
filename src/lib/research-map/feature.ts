// 研究圖能不能用（ALMNC-96.3）。純函式；讀 store 與平台的版本在 availability.ts。
import type { UiMode } from '@/lib/fork-ui'

export interface ResearchMapEnvironment {
  uiMode: UiMode
  isTauri: boolean
  isMobile: boolean
  /** 設定值可能來自舊版或手改的 store.json，所以收 unknown。 */
  flag: unknown
}

/** 第一版只給 V3＋桌面 Tauri＋實驗旗標明確開啟。 */
export function isResearchMapAvailable({ uiMode, isTauri, isMobile, flag }: ResearchMapEnvironment): boolean {
  return uiMode === 'v3' && isTauri && !isMobile && flag === true
}
