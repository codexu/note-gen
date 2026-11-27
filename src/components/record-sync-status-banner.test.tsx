// ALMNC-96.2（R4）：同步狀態橫幅顯示最後一次錯誤時，不露出內部前綴。
import { describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { RecordSyncStatusBanner } from './record-sync-status-banner'

const SENTENCE = 'Record tags changed. Reopen the tag editor and try again.'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('@/lib/sync/auto-data-sync-queue', () => ({
  getAutoDataSyncState: () => ({
    phase: 'failed', affectedDomains: ['records'], currentDomain: null, lastCompletedAt: null,
    lastError: 'RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.',
  }),
  retryAutoDataSync: () => {},
  subscribeAutoDataSyncState: () => () => {},
}))

describe('RecordSyncStatusBanner 錯誤文字', () => {
  it('顯示原句、不顯示內部前綴', () => {
    renderV3(<RecordSyncStatusBanner />)
    expect(screen.getByRole('alert')).toHaveTextContent(SENTENCE)
    expect(screen.getByRole('alert')).not.toHaveTextContent('RECORD_EXPECTED_ROWS_MISMATCH')
  })
})
