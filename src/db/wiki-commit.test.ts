// ALMNC-96.2（R4）：wiki 的樂觀鎖衝突只認 expectedRows 的穩定前綴，不依錯誤文案猜測。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WikiSourceRevision } from '@/types/wiki'

const { executeRecordTransaction } = vi.hoisted(() => ({ executeRecordTransaction: vi.fn() }))
const current = { contextId: 'c', stableId: 's', contentHash: 'h', status: 'pending', version: 1 }
vi.mock('./index', () => ({
  executeRecordTransaction,
  db: { execute: async () => ({}), select: async () => [{ payload: JSON.stringify(current) }] },
}))
vi.mock('@/lib/wiki/files', () => ({ writeWikiPageFile: async (page: unknown) => page }))

import { commitWikiSourceRevision } from './wiki'

const revision = { id: 'r', contextId: 'c', source: { stableId: 's', contentHash: 'h' }, inputHash: 'i', outputHash: 'o' } as unknown as WikiSourceRevision

describe('commitWikiSourceRevision 的錯誤分類', () => {
  beforeEach(() => { executeRecordTransaction.mockReset() })

  it('native 回報 expectedRows 不符時回傳 false', async () => {
    executeRecordTransaction.mockRejectedValue('RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.')
    await expect(commitWikiSourceRevision(revision, [])).resolves.toBe(false)
  })

  it('只是文字裡有 changed 的其他錯誤照常拋出', async () => {
    executeRecordTransaction.mockRejectedValue('database schema has changed')
    await expect(commitWikiSourceRevision(revision, [])).rejects.toBe('database schema has changed')
  })
})
