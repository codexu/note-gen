import { describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { LivePagePreview } from './preview'

describe('LivePagePreview', () => {
  it('呈現數字與待辦，問題卡的選擇只更新目前頁面', async () => {
    const { user } = renderV3(<LivePagePreview source={'root = Page([NumberCard("筆記", 7), TodoList("待辦", ["寄信"]), QuestionCard("何時寄？", ["早上", "中午", "晚上"])])'} />)
    expect(await screen.findByText('7')).toBeInTheDocument()
    expect(screen.getByRole('listitem')).toHaveTextContent('寄信')
    await user.click(screen.getByRole('button', { name: '中午' }))
    expect(screen.getByRole('button', { name: '中午' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: '晚上' }))
    expect(screen.getByRole('button', { name: '中午' })).toHaveAttribute('aria-pressed', 'false')
  })

  it.each([
    'unused = @Unknown()\nroot = Page([NumberCard("筆記", 7)])',
    'root = Unknown()',
    'root = Page([NumberCard("筆記", @Unknown())])',
    'write = Mutation("folderNoteCount", {folder: ""})\nroot = Page([NumberCard("筆記", 7)])',
    'x = Query("constructor", {}, {count: 0})\nroot = Page([NumberCard("筆記", x.count)])',
    'root = Page([NumberCard("筆記", 7)',
  ])('拒絕未定義、未完成或禁止的程式 %s', async source => {
    const folderNoteCount = vi.fn()
    renderV3(<LivePagePreview source={source} tools={{ folderNoteCount }} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('無法預覽')
    expect(folderNoteCount).not.toHaveBeenCalled()
  })

  it('串流期間先顯示卡片，完成後才執行唯讀查詢', async () => {
    const folderNoteCount = vi.fn(async () => ({ count: 12 }))
    const source = 'x = Query("folderNoteCount", {folder: ""}, {count: 0})\nroot = Page([NumberCard("筆記", x.count), TodoList("今天", ["閱讀"])])'
    const { rerender } = renderV3(<LivePagePreview source={source} tools={{ folderNoteCount }} streaming />)
    expect(await screen.findByText('閱讀')).toBeInTheDocument()
    expect(folderNoteCount).not.toHaveBeenCalled()
    rerender(<LivePagePreview source={source} tools={{ folderNoteCount }} />)
    expect(await screen.findByText('12')).toBeInTheDocument()
    expect(folderNoteCount).toHaveBeenCalledWith({ folder: '' })
  })
})
