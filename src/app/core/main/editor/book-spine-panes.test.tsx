import { describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { BookSpinePanes } from './book-spine-panes'
import { createEditorWorkspaceLayout, splitEditorGroup } from './editor-group-layout'
import { bookSpineDefaults } from '@/stores/book-spine'

describe('BookSpinePanes', () => {
  it('依窗格順序顯示書背，保留展開內容，並提供切換、關閉及新增按鈕', async () => {
    const first = createEditorWorkspaceLayout([])
    const second = splitEditorGroup(first, first.activeGroupId, 'right', 'b')
    const third = splitEditorGroup(second, second.activeGroupId, 'right', 'c')
    const onActivate = vi.fn()
    const onClose = vi.fn()
    const onNew = vi.fn()
    const titles = { [first.activeGroupId]: '甲', [second.activeGroupId]: '乙', [third.activeGroupId]: '丙' }
    const { user, rerender } = renderV3(
      <BookSpinePanes layout={{ ...third, activeGroupId: second.activeGroupId }}
        titles={titles} settings={bookSpineDefaults}
        onActivate={onActivate} onClose={onClose} onNew={onNew}
        renderPane={id => <h2>{titles[id]}內文</h2>} onLayoutChanged={() => {}} />,
    )
    expect(screen.getAllByRole('button', { name: /^展開窗格/ }).map(button => button.textContent)).toEqual(['甲', '乙', '丙'])
    expect(screen.getByRole('button', { name: '展開窗格：乙', current: true })).toBeVisible()
    expect(screen.getByRole('heading', { name: '乙內文' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '甲內文' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '展開窗格：甲' }))
    await user.click(screen.getByRole('button', { name: '關閉窗格：丙' }))
    await user.click(screen.getByRole('button', { name: '新增窗格' }))
    expect(onActivate).toHaveBeenCalledWith(first.activeGroupId)
    expect(onClose).toHaveBeenCalledWith(third.activeGroupId)
    expect(onNew).toHaveBeenCalledOnce()

    rerender(<BookSpinePanes layout={third} titles={titles} settings={{ ...bookSpineDefaults, enabled: false }}
      onActivate={onActivate} onClose={onClose} onNew={onNew}
      renderPane={id => <h2>{titles[id]}內文</h2>} onLayoutChanged={() => {}} />)
    expect(screen.queryByRole('button', { name: /^展開窗格/ })).toBeNull()
    expect(screen.getAllByRole('heading')).toHaveLength(3)
  })

  it('只有一個窗格時維持原本的編輯內容，沒有書背按鈕', () => {
    const layout = createEditorWorkspaceLayout([])
    renderV3(<BookSpinePanes layout={layout} titles={{}} settings={bookSpineDefaults}
      onActivate={() => {}} onClose={() => {}} onNew={() => {}}
      renderPane={() => <h2>內文</h2>} onLayoutChanged={() => {}} />)
    expect(screen.getByRole('heading', { name: '內文' })).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
