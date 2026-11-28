import { expect, test } from '@playwright/test'
import { setupTauriMock } from './tauri-mock'

test('V3 首次使用引導可以儲存範例記錄並在 Inbox 開啟整理練習', async ({ page }) => {
  const pageErrors: Error[] = []
  page.on('pageerror', error => pageErrors.push(error))
  const mock = await setupTauriMock(page)
  try {
    mock.setStoreKey('state', {
      schemaVersion: 1,
      status: 'pending',
      step: 'welcome',
      isNewInstallation: true,
    }, 'initial-setup.json')

    await page.goto('/core/main')
    await expect(page.getByRole('heading', { name: '先記錄，再整理' })).toBeVisible()
    await page.getByRole('button', { name: '開始練習', exact: true }).click()

    await page.getByRole('button', { name: '文字', exact: true }).click()
    const capture = page.getByRole('dialog', { name: '記錄文字' })
    await expect(capture.getByRole('textbox')).toHaveValue(/先記後寫/)
    await capture.getByRole('button', { name: '記錄', exact: true }).click()
    await page.getByRole('button', { name: '繼續下一步', exact: true }).click()
    await page.getByRole('button', { name: '整理成筆記', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '將記錄整理成...' })).toBeVisible()

    expect(mock.getStoreKey('state', 'initial-setup.json')).toMatchObject({ status: 'completed' })
    expect(pageErrors).toEqual([])
  } finally {
    mock.dispose()
  }
})
