import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { setupTauriMock, waitForMainBoot, type TauriMockController } from './tauri-mock'

let mock: TauriMockController
let pageErrors: Error[]

test.beforeEach(async ({ page }) => {
  pageErrors = []
  page.on('pageerror', error => pageErrors.push(error))
  mock = await setupTauriMock(page)
  mock.setStoreKey('outlinePlacement', 'editor')
  mock.writeVaultFile('排版測試筆記.md', '## 觀察\n\n工具列、大綱和筆記標題各有自己的空間。\n\n## 核對\n\n拖曳大綱後仍可繼續編輯。\n')
})

test.afterEach(() => {
  mock?.dispose()
  expect(pageErrors).toEqual([])
})

async function openNote(page: Page, { width, position, open, scheme }: {
  width: number
  position: 'left' | 'right'
  open: boolean
  scheme: 'light' | 'dark'
}) {
  await page.emulateMedia({ colorScheme: scheme })
  await page.setViewportSize({ width, height: 860 })
  mock.setStoreKey('outlinePosition', position)
  mock.setStoreKey('enableOutline', open)
  await page.goto('/core/main')
  await waitForMainBoot(page)
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(scheme === 'dark')

  const tree = page.getByRole('tree', { name: '工作區檔案' })
  const expand = page.getByRole('button', { name: '展開我的筆記', exact: true })
  await expect(tree.or(expand)).toBeVisible()
  if (await expand.isVisible()) await expand.click()
  await tree.getByRole('treeitem', { name: /^排版測試筆記/ }).dblclick()
  const title = page.getByRole('textbox', { name: '標題', exact: true })
  await expect(title).toHaveValue('排版測試筆記')
  const toolbar = page.getByRole('toolbar', { name: '筆記工具列' })
  await expect(toolbar).toBeVisible()
  return {
    title,
    toolbar,
    handle: page.getByRole('separator', { name: '拖曳調整大綱寬度' }),
    search: page.getByRole('textbox', { name: '搜尋標題', exact: true }),
    more: toolbar.getByRole('button', { name: '更多', exact: true }),
  }
}

async function expectAbove(toolbar: Locator, ...targets: Locator[]) {
  for (const target of targets) {
    await expect(target).toBeVisible()
    await expect.poll(async () => {
      const row = (await toolbar.boundingBox())!
      const box = (await target.boundingBox())!
      return row.y + row.height - box.y
    }).toBeLessThanOrEqual(0)
  }
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: testInfo.outputPath(name), animations: 'disabled' })
}

test('淺色寬窗的右側大綱與筆記標題位於工具列下方', async ({ page }, testInfo) => {
  const { toolbar, handle, search, title } = await openNote(page, {
    width: 1800, position: 'right', open: true, scheme: 'light',
  })
  await expect(toolbar.getByRole('button', { name: '版本歷史', exact: true })).toBeVisible()
  await expect(search).toBeEnabled()
  await capture(page, testInfo, 'right-outline-light-1800.png')
  await expectAbove(toolbar, handle, search, title)
  expect((await search.boundingBox())!.x).toBeGreaterThan((await title.boundingBox())!.x)
})

test('深色窄窗透過「更多」開關右側大綱，拖曳後工具列仍可操作', async ({ page }, testInfo) => {
  const { toolbar, handle, search, title, more } = await openNote(page, {
    width: 900, position: 'right', open: false, scheme: 'dark',
  })
  const outlineItem = page.getByRole('menuitemcheckbox', { name: /^大綱/ })

  await expectAbove(toolbar, title)
  await expect(handle).toBeHidden()
  await more.click()
  await expect(outlineItem).toHaveAttribute('aria-checked', 'false')
  await outlineItem.click()
  await expectAbove(toolbar, handle, search, title)

  const width = Number(await handle.getAttribute('aria-valuenow'))
  const box = (await handle.boundingBox())!
  // 右側大綱的把手只有右半部在面板內。
  const startX = box.x + box.width * 0.75
  const startY = box.y + 16
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX - 32, startY, { steps: 4 })
  await page.mouse.up()
  await expect(handle).toHaveAttribute('aria-valuenow', String(width + 32))
  await expectAbove(toolbar, handle, search, title)
  await capture(page, testInfo, 'right-outline-dark-900.png')

  await more.click()
  await expect(outlineItem).toHaveAttribute('aria-checked', 'true')
  await outlineItem.click()
  await expect(search).toBeHidden()
  await expectAbove(toolbar, title)
})

test('左側大綱開啟時，工具列隨視窗縮小收起部分操作', async ({ page }) => {
  const { toolbar, handle, search, title, more } = await openNote(page, {
    width: 1800, position: 'left', open: true, scheme: 'light',
  })
  await expect(toolbar.getByRole('button', { name: '版本歷史', exact: true })).toBeVisible()
  await expectAbove(toolbar, handle, search, title)
  expect((await search.boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x)

  await page.setViewportSize({ width: 900, height: 860 })
  await more.click()
  await expect(page.getByRole('menuitem', { name: '版本歷史', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expectAbove(toolbar, handle, search, title)
})

test('classic 筆記仍可從狀態列打開大綱', async ({ page }) => {
  mock.setStoreKey('almanacUiMode', 'classic')
  mock.setStoreKey('enableOutline', false)
  await page.addInitScript(() => localStorage.setItem('almanacUiMode', 'classic'))
  await page.goto('/core/main')
  await page.getByRole('treeitem', { name: '排版測試筆記.md', exact: true }).dblclick()
  await expect(page.getByRole('heading', { name: /^觀察/ })).toBeVisible()
  await expect(page.getByRole('toolbar', { name: '筆記工具列' })).toHaveCount(0)
  await page.getByRole('button', { name: '大綱', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '搜尋標題', exact: true })).toBeEnabled()
})

test('手機版筆記仍從標題列打開大綱抽屜', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  mock.setStoreKey('enableOutline', false)
  await page.goto('/mobile/writing')
  await page.getByRole('button', { name: /^排版測試筆記\.md 僅本機/ }).click()
  await expect(page.getByRole('heading', { name: /^觀察/ })).toBeVisible()
  await expect(page.getByRole('toolbar', { name: '筆記工具列' })).toHaveCount(0)
  await page.getByRole('button', { name: '開啟大綱', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: '大綱' })
  await expect(drawer.getByRole('textbox', { name: '搜尋標題', exact: true })).toBeEnabled()
})
