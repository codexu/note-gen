// ALMNC-96.2（R4）：Wiki 載入錯誤（含資料庫初始化的 expectedRows 衝突）不露出內部前綴。
import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@/test/render-v3'
import { useWikiData } from './use-wiki-data'

vi.mock('@/db', () => ({
  initAllDatabases: async () => {
    throw 'RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.'
  },
}))
vi.mock('@/db/wiki', () => ({}))
vi.mock('@/lib/wiki/context', () => ({}))
vi.mock('@/lib/wiki/settings', () => ({}))
vi.mock('@/stores/setting', () => {
  const store = <T,>(state: T) => Object.assign((select: (value: T) => unknown) => select(state), { getState: () => state, subscribe: () => () => {} })
  return { default: store({ workspacePath: '' }), useSettingsHydrationStore: store({ status: 'ready' }) }
})

describe('useWikiData 錯誤文字', () => {
  it('回傳原句、不含內部前綴', async () => {
    const { result } = renderHook(() => useWikiData())
    await waitFor(() => expect(result.current.error).toBe('Record tags changed. Reopen the tag editor and try again.'))
  })
})
