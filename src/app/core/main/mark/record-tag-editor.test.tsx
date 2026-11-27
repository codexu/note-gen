// ALMNC-96.2（R4）：標籤編輯器儲存失敗時顯示原句，不露出內部前綴。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/components/ui/sonner'
import type { Mark } from '@/db/marks'
import { renderV3, screen } from '@/test/render-v3'
import zhTW from '../../../../../messages/zh-TW.json'
import { RecordTagEditor } from './record-tag-editor'

const SENTENCE = 'Record tags changed. Reopen the tag editor and try again.'
const NATIVE = `RECORD_EXPECTED_ROWS_MISMATCH: ${SENTENCE}`
const { updateRecordTags, mark } = vi.hoisted(() => ({
  updateRecordTags: vi.fn(),
  mark: { id: 1, tagId: 1, tagIds: [1], type: 'text', content: '', url: '', deleted: 0, createdAt: 0 },
}))

vi.mock('@/db/marks', () => ({ getMarkById: async () => mark, updateRecordTags }))
vi.mock('@/stores/tag', () => ({ default: () => ({ tags: [{ id: 1, name: '靈感' }], fetchTags: async () => {} }) }))
vi.mock('@/stores/mark', () => ({ default: { getState: () => ({}) } }))

// 語系檔目前沒有 `common` 命名空間（R4 之前就如此）；這裡只在測試內補齊按鈕與標題。
const messages = { ...zhTW, common: { cancel: '取消', save: '儲存', saving: '儲存中', error: '錯誤' } }

async function saveAndFail(error: unknown) {
  updateRecordTags.mockRejectedValue(error)
  const { user } = renderV3(<><RecordTagEditor mark={mark as unknown as Mark} /><Toaster /></>, { messages })
  await user.click(screen.getByRole('button', { name: '管理標籤' }))
  await user.click(await screen.findByRole('button', { name: '儲存' }))
}

describe('RecordTagEditor 儲存失敗的錯誤文字', () => {
  beforeEach(() => { updateRecordTags.mockReset() })

  it.each([
    ['Tauri 字串拒絕', NATIVE, SENTENCE],
    ['Error 物件', new Error(NATIVE), `Error: ${SENTENCE}`],
  ])('expectedRows 不符（%s）顯示原句、不顯示內部前綴', async (_name, error, shown) => {
    await saveAndFail(error)
    expect(await screen.findByText(shown)).toBeInTheDocument()
    expect(screen.queryByText(/RECORD_EXPECTED_ROWS_MISMATCH/)).not.toBeInTheDocument()
  })

  it('其他錯誤照原樣顯示', async () => {
    await saveAndFail(new Error('Record not found'))
    expect(await screen.findByText('Error: Record not found')).toBeInTheDocument()
  })
})
