// ALMNC-96.9：沒有 window（非 Tauri、環境已拆除）時，重試對帳要直接當成不能用，不能去問目前視窗。
import { describe, expect, it, vi } from 'vitest'

vi.mock('./availability', () => ({ isResearchMapAvailableNow: () => true }))

import { useResearchMapStore } from '@/stores/research-map'
import { retryResearchReconcile } from './proposal-runtime'

describe('retryResearchReconcile without a window', () => {
  it('retry_reconcile_is_unavailable_without_window', async () => {
    expect(typeof window).toBe('undefined')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await retryResearchReconcile()
    expect(useResearchMapStore.getState().scopeSnapshot.status).toBe('invalid')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
