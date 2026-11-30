import { describe, expect, it } from 'vitest'
import { defaultEditorShortcuts } from '@/config/editor-shortcuts'
import { adjacentBookSpine, matchBookSpineShortcut } from './book-spine-shortcuts'

describe('book-spine shortcuts', () => {
  it('辨識 macOS Option 產生的字元、五個預設鍵與改綁後的新鍵', () => {
    // unit 專案跑在 node，沒有 KeyboardEvent；比對只看這幾個欄位
    const key = (value: string, code: string, modifiers: Partial<KeyboardEvent> = {}) =>
      ({ key: value, code, altKey: true, shiftKey: false, metaKey: false, ctrlKey: false, ...modifiers }) as KeyboardEvent
    const mod = /Mac/i.test(globalThis.navigator?.platform ?? '') ? { metaKey: true } : { ctrlKey: true }
    expect(matchBookSpineShortcut(key('“', 'BracketLeft', mod), defaultEditorShortcuts)).toBe('pullNextPane')
    expect(matchBookSpineShortcut(key('‘', 'BracketRight', mod), defaultEditorShortcuts)).toBe('pushActivePane')
    expect(matchBookSpineShortcut(key('ˇ', 'KeyT', { shiftKey: true }), defaultEditorShortcuts)).toBe('newBookSpinePane')
    expect(matchBookSpineShortcut(key('„', 'KeyW', { shiftKey: true }), defaultEditorShortcuts)).toBe('closeBookSpinePane')
    expect(matchBookSpineShortcut(key('Í', 'KeyS', { shiftKey: true }), defaultEditorShortcuts)).toBe('toggleBookSpinePanes')
    const rebound = defaultEditorShortcuts.map(shortcut => shortcut.id === 'newBookSpinePane' ? { ...shortcut, value: 'Alt+P' } : shortcut)
    expect(matchBookSpineShortcut(key('π', 'KeyP'), rebound)).toBe('newBookSpinePane')
    expect(matchBookSpineShortcut(key('ˇ', 'KeyT', { shiftKey: true }), rebound)).toBeUndefined()
  })

  it('拉推只切換相鄰窗格，到兩端停止', () => {
    const panes = ['a', 'b', 'c']
    expect(adjacentBookSpine(panes, 'b', 'pullNextPane')).toBe('c')
    expect(adjacentBookSpine(panes, 'b', 'pushActivePane')).toBe('a')
    expect(adjacentBookSpine(panes, 'c', 'pullNextPane')).toBeUndefined()
    expect(adjacentBookSpine(panes, 'a', 'pushActivePane')).toBeUndefined()
  })
})

describe('bookSpineClaimsKey', () => {
  it('並排書背窗格時才搶走拉／推鍵，其他時候讓給日記切換', async () => {
    const { bookSpineClaimsKey, registerBookSpinesActive } = await import('./book-spine-shortcuts')
    const mod = /Mac/i.test(globalThis.navigator?.platform ?? '') ? { metaKey: true } : { ctrlKey: true }
    const event = { key: '“', code: 'BracketLeft', altKey: true, shiftKey: false, metaKey: false, ctrlKey: false, ...mod } as KeyboardEvent
    expect(bookSpineClaimsKey(event)).toBe(false)
    registerBookSpinesActive(() => true)
    expect(bookSpineClaimsKey(event)).toBe(true)
    expect(bookSpineClaimsKey({ ...event, code: 'KeyQ', key: 'œ' } as KeyboardEvent)).toBe(false)
    registerBookSpinesActive(null)
    expect(bookSpineClaimsKey(event)).toBe(false)
  })
})
