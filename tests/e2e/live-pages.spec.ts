import { expect, test, type Page } from '@playwright/test'
import { setupTauriMock, waitForMainBoot } from './tauri-mock'

const title = '即時頁面（實驗）'
const source = `count = Query("folderNoteCount", {folder: "30 Projects"}, {count: 0})
tasks = Query("openVaultTasks", {}, {count: 0, items: []})
root = Page([NumberCard("專案筆記", count.count), NumberCard("未完成待辦數", tasks.count), TodoList("尚未完成", tasks.items), QuestionCard("D1 刪除修正何時裝進正式版？", ["今天", "下次更新", "先不裝"])])`

async function searchPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: '命令面板' })
  await palette.getByRole('combobox').fill('即時頁面')
  return palette
}

async function openLivePages(page: Page) {
  const palette = await searchPalette(page)
  await palette.getByRole('option', { name: title }).click()
  const dialog = page.getByRole('dialog', { name: title })
  await expect(dialog).toBeVisible()
  return dialog
}

test('預設關閉，開啟旗標後可預覽、儲存及重開並讀到變更後的筆記', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const openUiRequests: string[] = []
  page.on('request', request => {
    if (/openui\.com|thesys\.dev|dgoeivjus9jfp\.cloudfront\.net|\/npm\/@openuidev/.test(request.url())) {
      openUiRequests.push(request.url())
    }
  })
  const mock = await setupTauriMock(page)
  try {
    mock.writeVaultFile('30 Projects/Today.md', '- [ ] 寄信\n- [x] 歸檔')
    mock.writeVaultFile('Root.md', '- [ ] 回信')
    await page.goto('/core/main')
    await waitForMainBoot(page)

    const palette = await searchPalette(page)
    await expect(palette.getByRole('option', { name: title })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '設定', exact: true })
    await settings.getByRole('tab', { name: '常規設定' }).click()
    const flag = settings.getByRole('switch', { name: title })
    await expect(flag).not.toBeChecked()
    await flag.click()
    await expect(flag).toBeChecked()
    await expect.poll(() => mock.getStoreKey('almanacLivePagesV1')).toBe(true)
    await page.keyboard.press('Escape')

    const dialog = await openLivePages(page)
    const preview = dialog.getByRole('region', { name: '預覽' })
    await dialog.getByRole('textbox', { name: 'OpenUI Lang 原始碼' }).fill(source)
    await dialog.getByRole('button', { name: '預覽', exact: true }).click()
    await expect(preview.getByText('1', { exact: true })).toBeVisible()
    await expect(preview.getByText('2', { exact: true })).toBeVisible()
    await expect(preview.getByRole('listitem')).toHaveText(['寄信', '回信'])
    const choice = preview.getByRole('button', { name: '下次更新' })
    await choice.click()
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    expect(mock.readVaultFile('30 Projects/Today.md')).toBe('- [ ] 寄信\n- [x] 歸檔')
    await dialog.getByRole('textbox', { name: '頁面名稱' }).fill('每日摘要')
    await dialog.getByRole('button', { name: '儲存新頁面' }).click()
    await expect(dialog.getByText('已儲存 每日摘要')).toBeVisible()
    expect(mock.readVaultFile('.notegen/live-pages/每日摘要.openui')).toContain(source)

    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(scheme === 'dark')
      await dialog.screenshot({ path: testInfo.outputPath(`live-pages-${scheme}.png`), animations: 'disabled' })
    }

    await dialog.getByRole('button', { name: '關閉', exact: true }).click()
    mock.writeVaultFile('30 Projects/Today.md', '- [x] 寄信\n- [ ] 閱讀')
    mock.writeVaultFile('30 Projects/Next.md', '# 新筆記')
    mock.writeVaultFile('Root.md', '- [ ] 回信\n- [ ] 整理')
    await openLivePages(page)
    await dialog.getByRole('combobox', { name: '已儲存的頁面' }).selectOption('每日摘要')
    await dialog.getByRole('button', { name: '開啟頁面' }).click()
    await expect(preview.getByText('2', { exact: true })).toBeVisible()
    await expect(preview.getByText('3', { exact: true })).toBeVisible()
    await expect(preview.getByRole('listitem')).toHaveText(['閱讀', '回信', '整理'])
    await expect(choice).toHaveAttribute('aria-pressed', 'false')
    expect(pageErrors).toEqual([])
    expect(openUiRequests).toEqual([])
  } finally {
    mock.dispose()
  }
})

test('用 App 主要模型設定產生即時頁面並顯示串流用量', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const mock = await setupTauriMock(page)
  try {
    mock.setStoreKey('almanacLivePagesV1', true)
    const responses = [
      ['顯示數字 7', 'root = Page([NumberCard("測試數字", 7)])', '測試數字'],
      ['列出閱讀待辦', 'root = Page([TodoList("測試待辦", ["閱讀"])])', '測試待辦'],
      ['問我何時開始', 'root = Page([QuestionCard("測試問題", ["早上", "中午", "晚上"])])', '測試問題'],
    ]
    const received: string[] = []
    mock.setAiHandler(({ body }) => {
      const { model, messages, stream } = body as {
        model: string; messages: { role: string; content: string }[]; stream: boolean
      }
      expect(model).toBe('e2e-chat')
      expect(stream).toBe(true)
      expect(messages[0]).toEqual({ role: 'system', content: expect.stringContaining('folderNoteCount') })
      expect(messages).toHaveLength(2)
      const request = messages[1].content
      received.push(request)
      const response = responses.find(([example]) => example === request)
      if (!response) throw new Error('Unexpected AI request')
      const text = response[1]
      return [
        { choices: [{ delta: { content: text.slice(0, 20) } }] },
        { choices: [{ delta: { content: text.slice(20) }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 300, completion_tokens: 24, total_tokens: 324 } },
      ]
    })
    await page.goto('/core/main')
    await waitForMainBoot(page)
    const dialog = await openLivePages(page)
    for (const [request, text, label] of responses) {
      await dialog.getByRole('textbox', { name: '頁面需求' }).fill(request)
      await dialog.getByRole('button', { name: '產生', exact: true }).click()
      await expect(dialog.getByRole('textbox', { name: 'OpenUI Lang 原始碼' })).toHaveValue(text)
      await expect(dialog.getByRole('region', { name: '預覽' }).getByText(label, { exact: true })).toBeVisible()
      await expect(dialog.getByText('輸入 300／輸出 24 tokens')).toBeVisible()
    }
    expect(received).toEqual(responses.map(([request]) => request))
    expect(pageErrors).toEqual([])
  } finally {
    mock.dispose()
  }
})
