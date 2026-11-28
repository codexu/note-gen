import { describe, expect, it, vi } from 'vitest'
import { renderV3, screen } from '@/test/render-v3'
import { SettingAbout } from './setting-about'

vi.mock('./updater', () => ({ default: () => null }))

describe('SettingAbout', () => {
  it.each([
    ['zh-TW', '原始碼'],
    ['zh', '源代码'],
    ['en', 'Source code'],
  ] as const)('顯示 %s 語系的 GPL 授權、fork 原始碼及上游署名', (locale, sourceLabel) => {
    renderV3(<SettingAbout id="about" />, { locale })

    expect(screen.getByRole('link', { name: 'GPL-3.0' })).toHaveAttribute(
      'href',
      'https://github.com/ShiGaChenTW/note-gen/blob/dev/LICENSE',
    )
    expect(screen.getByRole('link', { name: sourceLabel })).toHaveAttribute(
      'href',
      'https://github.com/ShiGaChenTW/note-gen',
    )
    expect(screen.getByText(/Almanac Notes.*codexu\/note-gen/)).toBeVisible()
  })
})
