// Fork（almanac ALMNC-101）：V3 滑動書背窗格的快捷鍵比對與相鄰窗格計算。
import type { EditorShortcut } from '@/config/editor-shortcuts'
import { keyboardEventMatchesShortcut, physicalKey } from '@/lib/editor-shortcut-utils'
import { BOOK_SPINE_COMMANDS, type BookSpineCommand } from '@/stores/book-spine'
import useEditorShortcutStore from '@/stores/editor-shortcut'

export function matchBookSpineShortcut(event: KeyboardEvent, shortcuts: readonly EditorShortcut[]): BookSpineCommand | undefined {
  const key = physicalKey(event)
  const normalized = {
    key,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
  } as KeyboardEvent
  return BOOK_SPINE_COMMANDS.find(command => {
    const value = shortcuts.find(shortcut => shortcut.id === command)?.value
    return Boolean(value) && keyboardEventMatchesShortcut(normalized, value!)
  })
}

/**
 * 拉／推只換到相鄰的窗格：拉回（pullNextPane）把右邊下一條書背拉過來成為作用中，
 * 推出（pushActivePane）把作用中的推回右邊、左邊那一個成為作用中。到兩端就停。
 */
export function adjacentBookSpine(paneIds: readonly string[], activeId: string, command: 'pullNextPane' | 'pushActivePane'): string | undefined {
  const index = paneIds.indexOf(activeId)
  if (index < 0) return undefined
  return paneIds[command === 'pullNextPane' ? index + 1 : index - 1]
}

/** 編輯區登記：目前是否有兩個以上窗格、書背啟用（V3）。沒有編輯區時一律 false。 */
let bookSpinesActive: () => boolean = () => false
export function registerBookSpinesActive(probe: (() => boolean) | null) {
  bookSpinesActive = probe ?? (() => false)
}

/**
 * 預設的拉／推鍵（⌘⌥[ ⌘⌥]）和日記的前一天／後一天相同（ALMNC-101）。並排兩個以上書背窗格時由書背接手，
 * 其他時候照舊切日記。給其他全域快捷鍵在處理前先問一聲。
 */
export function bookSpineClaimsKey(event: KeyboardEvent): boolean {
  if (!bookSpinesActive()) return false
  return matchBookSpineShortcut(event, useEditorShortcutStore.getState().shortcuts) !== undefined
}
