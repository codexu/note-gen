// ALMNC-96.2（R4）：標籤編輯器儲存失敗時顯示原句，不露出內部前綴。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '@/db/marks'
import { renderV3, screen, waitFor } from '@/test/render-v3'
import zhTW from '../../../../../messages/zh-TW.json'
import { RecordTagEditor } from './record-tag-editor'

const SENTENCE = 'Record tags changed. Reopen the tag editor and try again.'
const NATIVE = `RECORD_EXPECTED_ROWS_MISMATCH: ${SENTENCE}`
const { updateRecordTags, toast, mark, tagState } = vi.hoisted(() => ({
  updateRecordTags: vi.fn(),
  toast: vi.fn(),
  tagState: { tags: [{ id: 1, name: '靈感' }], fetchTags: async () => {} },
  mark: { id: 1, tagId: 1, tagIds: [1], type: 'text', content: '', url: '', deleted: 0, createdAt: 0 },
}))

vi.mock('@/db/marks', () => ({ getMarkById: async () => mark, updateRecordTags }))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/stores/tag', () => ({ default: (selector: (state: unknown) => unknown) => selector(tagState) }))
vi.mock('@/stores/mark', () => ({ default: { getState: () => ({}) } }))

// 語系檔目前沒有 `common` 命名空間（R4 之前就如此）；這裡只在測試內補齊按鈕與標題。
const messages = { ...zhTW, common: { cancel: '取消', save: '儲存', saving: '儲存中', error: '錯誤' } }

async function saveAndFail(error: unknown) {
  updateRecordTags.mockRejectedValue(error)
  const { user } = renderV3(<RecordTagEditor mark={mark as unknown as Mark} open onOpenChange={() => {}} />, { messages })
  const save = await screen.findByRole('button', { name: '儲存' })
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
  await waitFor(() => expect(toast).toHaveBeenCalled())
}

describe('RecordTagEditor 儲存失敗的錯誤文字', () => {
  beforeEach(() => { updateRecordTags.mockReset(); toast.mockReset() })

  it.each([
    ['Tauri 字串拒絕', NATIVE, SENTENCE],
    ['Error 物件', new Error(NATIVE), `Error: ${SENTENCE}`],
  ])('expectedRows 不符（%s）顯示原句、不顯示內部前綴', async (_name, error, shown) => {
    await saveAndFail(error)
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: shown }))
  })

  it('其他錯誤照原樣顯示', async () => {
    await saveAndFail(new Error('Record not found'))
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Error: Record not found' }))
  })
})
