// Fork（almanac ALMNC-101）：V3 編輯區滑動書背窗格——開三個窗格、點書背切換、關閉、關掉滑動模式回到一般並排。
import { expect, test, type Page } from '@playwright/test'
import { setupTauriMock, waitForMainBoot, type TauriMockController } from './tauri-mock'

let mock: TauriMockController
let pageErrors: Error[] = []

const NOTES = [
  ['知識/原子習慣.md', '# 原子習慣\n\n每天進步 1%。\n'],
  ['知識/番茄鐘.md', '# 番茄鐘\n\n一次 25 分鐘。\n'],
  ['知識/卡片盒.md', '# 卡片盒\n\n一張卡一個想法。\n'],
] as const

async function openNote(page: Page, name: string) {
  const tree = page.getByRole('tree', { name: '工作區檔案' })
  const expand = page.getByRole('button', { name: '展開我的筆記', exact: true })
  await expect(tree.or(expand)).toBeVisible()
  if (await expand.isVisible()) await expand.click()
  const folder = tree.getByRole('treeitem', { name: '知識', exact: true })
  if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click()
  await tree.getByRole('treeitem', { name: new RegExp(name) }).dblclick()
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveValue(name)
}

async function runPaletteCommand(page: Page, title: string) {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog').filter({ has: page.getByRole('combobox') })
  await palette.getByRole('combobox').fill(title)
  await palette.getByRole('option', { name: new RegExp(`^${title}`) }).click()
  await expect(palette).toBeHidden()
}

const spines = (page: Page) => page.getByRole('button', { name: /^展開窗格：/ })

test.beforeEach(async ({ page }) => {
  pageErrors = []
  page.on('pageerror', error => { pageErrors.push(error) })
  mock = await setupTauriMock(page)
  for (const [file, body] of NOTES) mock.writeVaultFile(file, body)
  await page.setViewportSize({ width: 1500, height: 900 })
  await page.goto('/core/main')
  await waitForMainBoot(page)
})

test.afterEach(() => {
  mock?.dispose()
  expect(pageErrors, `Uncaught page errors: ${pageErrors.map(e => e.message).join('; ')}`).toHaveLength(0)
})

test('開三個窗格收成書背，點書背切換、x 關閉，關掉滑動模式回到一般並排', async ({ page }) => {
  await openNote(page, '原子習慣')
  // 只有一個窗格時沒有書背
  await expect(spines(page)).toHaveCount(0)

  // 新窗格用快捷鍵（⌥⇧T），第三個用指令面板
  await page.keyboard.press('Alt+Shift+KeyT')
  await expect(spines(page)).toHaveCount(2)
  await openNote(page, '番茄鐘')
  await runPaletteCommand(page, '新增窗格')
  await expect(spines(page)).toHaveCount(3)
  await openNote(page, '卡片盒')

  // 書背依窗格順序排列，作用中是最後開的那個
  await expect(spines(page)).toHaveText(['原子習慣', '番茄鐘', '卡片盒'])
  await expect(page.getByRole('button', { name: '展開窗格：卡片盒' })).toHaveAttribute('aria-current', 'true')
  // 書背寬度預設 38px，作用中窗格佔滿其餘寬度
  const spineBox = await page.getByRole('button', { name: '展開窗格：原子習慣' }).locator('..').boundingBox()
  expect(Math.round(spineBox!.width)).toBe(38)
  await page.screenshot({ path: test.info().outputPath('book-spines.png') })

  // 點書背：該窗格滑開成為作用中
  await page.getByRole('button', { name: '展開窗格：原子習慣' }).click()
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('原子習慣')
  await expect(page.getByRole('button', { name: '展開窗格：原子習慣' })).toHaveAttribute('aria-current', 'true')

  // ⌘⌥] 推到右邊沒有左鄰（第一個）時不動；⌘⌥[ 拉回右邊下一條
  await page.keyboard.press('ControlOrMeta+Alt+BracketLeft')
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('番茄鐘')

  // x 關閉其中一個窗格
  await page.getByRole('button', { name: '關閉窗格：卡片盒' }).click()
  await expect(spines(page)).toHaveText(['原子習慣', '番茄鐘'])

  // 關掉滑動模式（⌥⇧S）：兩個窗格並排顯示，窗格與分頁都還在
  await page.keyboard.press('Alt+Shift+KeyS')
  await expect(spines(page)).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveCount(2)
  await page.screenshot({ path: test.info().outputPath('plain-split.png') })
  await page.keyboard.press('Alt+Shift+KeyS')
  await expect(spines(page)).toHaveText(['原子習慣', '番茄鐘'])
})

test('Shift+點文件連結在新書背窗格開啟；檔案樹 Shift+點仍是範圍多選', async ({ page }) => {
  mock.writeVaultFile('知識/原子習慣.md', '# 原子習慣\n\n搭配 [[番茄鐘]] 一起用。\n')
  await openNote(page, '原子習慣')
  await expect(spines(page)).toHaveCount(0)

  // wikilink 是沒有 href 的 <a>，無障礙樹裡沒有 link 角色，用段落裡的可見文字找
  const link = () => page.getByRole('paragraph').filter({ hasText: '搭配' }).getByText('番茄鐘', { exact: true })
  await link().click({ modifiers: ['Shift'] })
  await expect(spines(page)).toHaveText(['原子習慣', '番茄鐘'])
  await expect(page.getByRole('button', { name: '展開窗格：番茄鐘' })).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('番茄鐘')

  // 一般點連結照舊在同一個窗格開，不新增窗格
  await page.getByRole('button', { name: '展開窗格：原子習慣' }).click()
  await link().click()
  await expect(spines(page)).toHaveCount(2)

  // 檔案樹的 Shift+點是範圍多選，不開新窗格
  const tree = page.getByRole('tree', { name: '工作區檔案' })
  await tree.getByRole('treeitem', { name: /卡片盒/ }).click({ modifiers: ['Shift'] })
  await expect(spines(page)).toHaveCount(2)
})

test('打開「點側欄筆記直接開新窗格」後，點側欄筆記會開新書背', async ({ page }) => {
  await openNote(page, '原子習慣')
  await page.evaluate(() => localStorage.setItem('almanac:book-spine-settings', JSON.stringify({
    enabled: true, width: 38, showActiveSpine: true, hideTabBar: true, sidebarOpensPane: true,
  })))
  await page.reload()
  await waitForMainBoot(page)
  await openNote(page, '原子習慣')
  const tree = page.getByRole('tree', { name: '工作區檔案' })
  await tree.getByRole('treeitem', { name: /番茄鐘/ }).click()
  await expect(spines(page)).toHaveText(['原子習慣', '番茄鐘'])
  await expect(page.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('番茄鐘')
})
