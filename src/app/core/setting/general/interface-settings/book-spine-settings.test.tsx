import { beforeEach, describe, expect, it } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { BookSpineSettings } from './book-spine-settings'
import { bookSpineDefaults, BOOK_SPINE_KEY, readBookSpineSettings, useBookSpineStore } from '@/stores/book-spine'

describe('BookSpineSettings', () => {
  beforeEach(() => {
    localStorage.removeItem(BOOK_SPINE_KEY)
    useBookSpineStore.setState(bookSpineDefaults)
  })

  it('顯示五個預設值，調整設定立即生效，並可從本機儲存讀回', async () => {
    const { user } = renderV3(<BookSpineSettings />)
    expect(screen.getByRole('switch', { name: '啟用滑動書背' })).toBeChecked()
    expect(screen.getByRole('switch', { name: '顯示作用中窗格的書背' })).toBeChecked()
    expect(screen.getByRole('switch', { name: '隱藏水平頁籤列' })).toBeChecked()
    expect(screen.getByRole('switch', { name: '點側欄筆記直接開新窗格' })).not.toBeChecked()
    const width = screen.getByRole('spinbutton', { name: '書背寬度' })
    expect(width).toHaveValue(38)
    expect(width).toHaveAttribute('min', '28')
    expect(width).toHaveAttribute('max', '60')
    await user.click(screen.getByRole('switch', { name: '點側欄筆記直接開新窗格' }))
    expect(useBookSpineStore.getState().sidebarOpensPane).toBe(true)
    expect(readBookSpineSettings()).toEqual({ ...bookSpineDefaults, sidebarOpensPane: true })
  })
})
