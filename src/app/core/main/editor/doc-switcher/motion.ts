// Fork（almanac ALMNC-97.3）：文件切換動畫的共用設定。
/** 切換動畫長度（ms）：疊卡展開與切換、切換後多久收合、原生 webview 藏多久。 */
export const SWITCH_MS = 300

/** 樣式 B 的底板滑動與內容淡入長度（ms），要比 SWITCH_MS 短。 */
export const TAB_SLIDE_MS = 240

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}
