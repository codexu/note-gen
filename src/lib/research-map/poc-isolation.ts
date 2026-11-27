// Fork（almanac ALMNC-96.4）：研究 PoC 隔離（JS 端）。
import { getIdentifier } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'

/**
 * PoC 模式的唯一判定來源是實際的 bundle identifier（R6），不另設旗標。
 * 需與 src-tauri/tauri.research-poc.conf.json、src-tauri/src/research_poc.rs 一致（有測試交叉比對）。
 */
export const RESEARCH_POC_IDENTIFIER = 'tw.scottchen.NoteGen.research-poc'

/** `unknown`：讀不到 identifier。系統整合（快捷鍵、開機啟動）一律只在 `standard` 開放。 */
export type AppBuild = 'standard' | 'research-poc' | 'unknown'

export async function readAppBuild(): Promise<AppBuild> {
  try {
    return await getIdentifier() === RESEARCH_POC_IDENTIFIER ? 'research-poc' : 'standard'
  } catch (error) {
    console.error('Failed to read the app identifier:', error)
    return 'unknown'
  }
}

/**
 * PoC 執行中改選工作區前，交給 Rust 以啟動 guard 的同一套規則比對正式 AppData／vault；
 * 重疊時 reject。其他版本直接放行（讀不到 identifier 時由下次啟動的 guard 把關）。
 */
export async function assertWorkspaceAllowedForBuild(path: string): Promise<void> {
  if (!path || await readAppBuild() !== 'research-poc') return
  await invoke('assert_research_poc_workspace', { path })
}
