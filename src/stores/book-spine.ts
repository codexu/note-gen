import { create } from 'zustand'
import emitter from '@/lib/emitter'
import { isUiV3 } from '@/lib/fork-ui'

// Fork（almanac ALMNC-101）：V3 編輯區滑動書背窗格的設定（設定 › 外觀）。
// 跟文件切換樣式一樣是這台電腦的偏好（螢幕大小不同），存 localStorage、不同步；讀寫失敗就只在這次啟動有效。
export interface BookSpineSettings {
  /** 啟用滑動書背：兩個以上窗格時，非作用中的收成直條書背。 */
  enabled: boolean
  /** 書背寬度（px），28–60。 */
  width: number
  /** 作用中窗格也顯示自己的書背。 */
  showActiveSpine: boolean
  /** 書背啟用時隱藏窗格上方的水平頁籤列（文件切換器）。 */
  hideTabBar: boolean
  /** 點側欄筆記直接開成新書背，不必按 Shift。 */
  sidebarOpensPane: boolean
}

export const BOOK_SPINE_WIDTH_MIN = 28
export const BOOK_SPINE_WIDTH_MAX = 60

export const bookSpineDefaults: BookSpineSettings = {
  enabled: true,
  width: 38,
  showActiveSpine: true,
  hideTabBar: true,
  sidebarOpensPane: false,
}

export const BOOK_SPINE_KEY = 'almanac:book-spine-settings'

export function clampBookSpineWidth(value: number): number {
  if (!Number.isFinite(value)) return bookSpineDefaults.width
  return Math.min(BOOK_SPINE_WIDTH_MAX, Math.max(BOOK_SPINE_WIDTH_MIN, Math.round(value)))
}

function normalize(value: unknown): BookSpineSettings {
  const source = value && typeof value === 'object' ? value as Partial<BookSpineSettings> : {}
  const bool = (key: keyof BookSpineSettings) => typeof source[key] === 'boolean' ? source[key] as boolean : bookSpineDefaults[key] as boolean
  return {
    enabled: bool('enabled'),
    width: typeof source.width === 'number' ? clampBookSpineWidth(source.width) : bookSpineDefaults.width,
    showActiveSpine: bool('showActiveSpine'),
    hideTabBar: bool('hideTabBar'),
    sidebarOpensPane: bool('sidebarOpensPane'),
  }
}

export function readBookSpineSettings(): BookSpineSettings {
  try {
    return normalize(JSON.parse(globalThis.localStorage?.getItem(BOOK_SPINE_KEY) ?? 'null'))
  } catch {
    return { ...bookSpineDefaults }
  }
}

function pick(state: BookSpineSettings): BookSpineSettings {
  return {
    enabled: state.enabled,
    width: state.width,
    showActiveSpine: state.showActiveSpine,
    hideTabBar: state.hideTabBar,
    sidebarOpensPane: state.sidebarOpensPane,
  }
}

interface BookSpineState extends BookSpineSettings {
  update: (patch: Partial<BookSpineSettings>) => void
}

export const useBookSpineStore = create<BookSpineState>(set => ({
  ...readBookSpineSettings(),
  update: patch => set(state => normalize({ ...pick(state), ...patch })),
}))

useBookSpineStore.subscribe((state, prev) => {
  const next = pick(state)
  if (JSON.stringify(next) === JSON.stringify(pick(prev))) return
  try {
    globalThis.localStorage?.setItem(BOOK_SPINE_KEY, JSON.stringify(next))
  } catch {
    // 私密模式或被擋：只在這次啟動有效
  }
})

/** 五個書背快捷動作（也是指令面板的指令）。 */
export const BOOK_SPINE_COMMANDS = ['pullNextPane', 'pushActivePane', 'newBookSpinePane', 'closeBookSpinePane', 'toggleBookSpinePanes'] as const
export type BookSpineCommand = typeof BOOK_SPINE_COMMANDS[number]

export function runBookSpineCommand(command: BookSpineCommand) {
  emitter.emit('book-spine-command', command)
}

/**
 * 在新書背窗格開啟筆記（Shift+點連結或檔案、或設定「點側欄直接開新書背」）。
 * 只在 V3 且啟用滑動書背時接手，回傳 false 時呼叫端照原本方式開啟。
 */
export function openPathInNewBookSpinePane(path: string): boolean {
  if (!path || !isUiV3() || !useBookSpineStore.getState().enabled) return false
  // 編輯區還沒掛上（沒有人接）時交回呼叫端，免得點了沒反應
  if (!emitter.all.get('book-spine-open-path')?.length) return false
  emitter.emit('book-spine-open-path', { path })
  return true
}
