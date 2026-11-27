// Fork（almanac ALMNC-96.9／P09）：研究 → 交給指揮官 → 工作台接受筆記 → 另一張收錄卡 → 重開 → 復原。
// 檔案、ops、研究 journal 都是真的（暫存 vault＋node:sqlite）；模型回覆固定，不呼叫任何真實模型或搜尋。
import { expect, test, type Page } from '@playwright/test'
import { setupTauriMock, type TauriMockController } from './tauri-mock'

let mock: TauriMockController
let pageErrors: Error[] = []

const MOC_ID = 'M-20261127-090000-AAAA'
const CHAPTER_ID = 'C-20261127-090000-BBBB'
const SEED_ID = 'N-20261127-090000-CCCC'
const MOC_PATH = '20 領域/健康.md'
const SEED_PATH = '知識/步行筆記.md'
const MOC = `---\nid: ${MOC_ID}\nkind: domain\ntitle: 健康\n---\n# 健康\n\n## ③ 章節\n\n### 運動\n<!-- ${CHAPTER_ID} -->\n- [[步行筆記]] ── 原本就在\n`
const SEED = `---\nid: ${SEED_ID}\n---\n# 步行筆記\n\n每天走三十分鐘。\n`
const TITLE = '步行與心血管風險'

function completion(content: string) {
  return { id: 'e2e', object: 'chat.completion', created: 0, model: 'e2e-chat', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }
}
const promptOf = (body: unknown) => ((body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? [])
  .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
/** 提示裡的一個資料段落（<<<BEGIN name nonce>>> … <<<END name nonce>>>）。 */
const block = (prompt: string, name: string) => new RegExp(`<<<BEGIN ${name} ([^>]+)>>>\\n([\\s\\S]*?)\\n<<<END ${name} \\1>>>`).exec(prompt)?.[2]

test.beforeEach(async ({ page }) => {
  pageErrors = []
  page.on('pageerror', error => { pageErrors.push(error) })
  mock = await setupTauriMock(page)
})

test.afterEach(() => {
  mock?.dispose()
  expect(pageErrors, `Uncaught page errors: ${pageErrors.map(e => e.message).join('; ')}`).toHaveLength(0)
})

const mdFiles = () => mock.listVaultFiles().filter(name => name.endsWith('.md'))
const publishedPath = () => mdFiles().find(name => name.includes(TITLE))
const journalSteps = () => mock.querySql<{ payload: string }>('select payload from research_publications order by created_at')
  .flatMap(row => (JSON.parse(row.payload) as { steps: Array<{ type: string, status: string, opIds: string[] }> }).steps)
const stepStates = () => journalSteps().map(step => `${step.type}:${step.status}`)
const opRows = () => mock.querySql<{ kind: string, undone_at: number | null }>('select kind, undone_at from ops order by rowid')

async function boot(page: Page) {
  await page.goto('/core/main')
  await expect(page.getByRole('navigation', { name: '主要導覽' })).toBeVisible()
  await expect(page.getByRole('button', { name: '新增', exact: true }).first()).toBeVisible()
}

const workbench = (page: Page) => page.getByRole('region', { name: '工作台' })
async function openReview(page: Page) {
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: /^工作台/ }).click()
  await workbench(page).getByRole('tab', { name: /審核/ }).click()
}
async function expandCard(page: Page, name: RegExp) {
  const toggle = workbench(page).getByRole('button', { name }).first()
  await expect(toggle).toBeVisible({ timeout: 20_000 })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  return toggle
}

/** 研究 → 交給指揮官 → 接受筆記卡 → 接受收錄卡。回傳寫出的筆記路徑。 */
async function publishNoteAndMembership(page: Page): Promise<string> {
  mock.setAiHandler(req => {
    if (req.path === '/models') return { object: 'list', data: [{ id: 'e2e-chat', object: 'model', created: 0, owned_by: 'e2e' }] }
    const prompt = promptOf(req.body)
    if (prompt.includes('<<<BEGIN material-index')) {
      const [material] = JSON.parse(block(prompt, 'material-index')!) as Array<{ evidenceId: string }>
      return completion(JSON.stringify({
        summary: '每天步行和較低的心血管風險相關。', claims: [{ text: '步行有幫助。', stance: 'supports', evidenceIds: [material.evidenceId] }],
        gaps: [], sufficiency: 'sufficient',
      }))
    }
    if (prompt.includes('<<<BEGIN existing-chapters')) {
      const [evidence] = JSON.parse(block(prompt, 'evidence')!) as Array<{ evidenceId: string }>
      return completion(JSON.stringify({ steps: [{
        type: 'note.create', title: TITLE, body: '每天步行和較低的心血管風險相關。', evidenceIds: [evidence.evidenceId],
        chapter: { chapterId: CHAPTER_ID, relation: '研究整理' },
      }] }))
    }
    return completion('OK')
  })
  mock.writeVaultFile(MOC_PATH, MOC)
  mock.writeVaultFile(SEED_PATH, SEED)
  mock.setStoreKey('almanacResearchMapV1', true)

  await boot(page)
  // 啟動會自動開今天的日誌；在它開好之前切到全頁畫面會被收起。
  await expect(page.getByRole('textbox', { name: '標題' })).toBeVisible()
  await page.waitForTimeout(1500)
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: '整理', exact: true }).click()
  await page.getByRole('tab', { name: '領域' }).or(page.getByRole('button', { name: '領域', exact: true })).first().click()
  await page.getByRole('button', { name: /^健康/ }).first().click()
  await page.getByRole('button', { name: '研究圖', exact: true }).click()
  const map = page.getByRole('region', { name: '研究圖' })
  const outline = map.getByRole('list', { name: '研究大綱' })
  await outline.getByRole('button', { name: '章節 運動' }).click()
  await map.getByRole('button', { name: '新增子問題' }).click()
  await map.getByRole('textbox', { name: '子問題內容' }).fill('步行和心血管風險有什麼關係？')
  await map.getByRole('button', { name: '新增', exact: true }).click()
  await outline.getByRole('button', { name: /^問題 步行和心血管風險/ }).click()
  await map.getByRole('button', { name: '選擇來源' }).click()
  const sources = page.getByRole('dialog', { name: '選擇研究來源' })
  await sources.getByRole('checkbox', { name: /步行筆記/ }).check()
  await sources.getByRole('button', { name: '確認傳送範圍' }).click()
  await sources.getByRole('button', { name: '關閉' }).click()
  await map.getByRole('button', { name: '開始研究' }).click()
  await map.getByRole('button', { name: '交給指揮官' }).click()
  await expect(page.getByText('指揮官的提案已送到工作台。')).toBeVisible()
  // 提案階段不寫筆記庫。
  expect(publishedPath()).toBeUndefined()
  expect(mock.readVaultFile(MOC_PATH)).toBe(MOC)

  // ① 接受筆記卡：只寫筆記；收錄另成一張卡，MOC 還沒動。
  await openReview(page)
  await expandCard(page, new RegExp(TITLE))
  await workbench(page).getByRole('button', { name: /^接受/ }).first().click()
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'moc.entry.add:pending'])
  const notePath = publishedPath()!
  const written = mock.readVaultFile(notePath)
  expect(written).toContain('每天步行和較低的心血管風險相關。')
  expect(written).toMatch(/^---\nid: N-/)
  expect(mock.readVaultFile(MOC_PATH)).toBe(MOC)
  expect(opRows().map(row => row.kind)).toEqual(['note.create'])

  // ② 收錄卡：預覽只標插入行，沒有「再次討論」。
  const linkName = notePath.replace(/\.md$/, '')
  await expect(workbench(page).getByRole('region', { name: '研究提案預覽' }).or(workbench(page).getByRole('tab', { name: /審核/ })).first()).toBeVisible()
  await expandCard(page, new RegExp(TITLE))
  const preview = workbench(page).getByRole('region', { name: '研究提案預覽' })
  await expect(preview).toContainText('收錄到「20 領域/健康.md」的章節「運動」')
  await expect(preview.getByRole('insertion')).toHaveText([`+ - [[${linkName}]] ── 研究整理`])
  await expect(workbench(page).getByRole('button', { name: /^再次討論/ })).toHaveCount(0)
  await workbench(page).getByRole('button', { name: /^接受/ }).first().click()
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'moc.entry.add:applied'])
  expect(mock.readVaultFile(MOC_PATH)).toContain(`[[${linkName}]] ── 研究整理`)
  expect(opRows().map(row => row.kind)).toEqual(['note.create', 'moc.entry.add'])
  // MOC 重建把領域寫回筆記；收錄卡不再生出下一張。
  await expect.poll(() => mock.readVaultFile(notePath)).toContain('domains:')
  await page.waitForTimeout(1000)
  expect(journalSteps()).toHaveLength(2)

  return notePath
}

async function reboot(page: Page) {
  await page.reload()
  await boot(page)
  await expect(page.getByRole('textbox', { name: '標題' })).toBeVisible()
  await page.waitForTimeout(3000)
}

test('研究提案逐步發表：筆記與收錄分兩張卡接受，重開不改口；活動紀錄復原走研究 journal、要先復原收錄', async ({ page }) => {
  test.setTimeout(120_000)
  const notePath = await publishNoteAndMembership(page)

  // ③ 重開：寫好的步驟不改口、不重寫、不重記。
  const beforeReload = { note: mock.readVaultFile(notePath), moc: mock.readVaultFile(MOC_PATH), ops: opRows().length }
  await reboot(page)
  expect(stepStates()).toEqual(['note.create:applied', 'moc.entry.add:applied'])
  expect(mock.readVaultFile(notePath)).toBe(beforeReload.note)
  expect(mock.readVaultFile(MOC_PATH)).toBe(beforeReload.moc)
  expect(opRows()).toHaveLength(beforeReload.ops)
  // 研究寫進 MOC 的那一行不能被「App 外手動編輯」比對當成 Scott 改的。
  expect(mock.querySql('select 1 from ops where actor = ?', ['scott'])).toEqual([])
  expect(mdFiles().filter(name => name.includes(TITLE))).toHaveLength(1)

  // ④ 重開後 Z 堆疊不在了：活動紀錄是 30 天內的復原入口，一樣走研究 journal。
  await page.getByRole('button', { name: '設定', exact: true }).click()
  await page.getByRole('dialog', { name: '設定' }).getByRole('tab', { name: '常規設定' }).click()
  const log = page.getByRole('list', { name: '活動紀錄' })
  const entry = (action: RegExp) => log.getByRole('listitem').filter({ hasText: action }).filter({ hasText: TITLE })
  const noteEntry = entry(/新增/).first()
  const mocEntry = entry(/連結/).first()
  await noteEntry.getByRole('button', { name: /復原|撤回/ }).click()
  await expect(page.getByText('請先復原這則筆記的收錄，再復原筆記。')).toBeVisible()
  expect(stepStates()).toEqual(['note.create:applied', 'moc.entry.add:applied'])
  expect(mock.readVaultFile(notePath)).toBe(beforeReload.note)

  await mocEntry.getByRole('button', { name: /復原|撤回/ }).click()
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'moc.entry.add:undone'])
  expect(mock.readVaultFile(MOC_PATH)).toBe(MOC)
  await expect.poll(() => mock.readVaultFile(notePath)).not.toContain('domains:')

  await entry(/新增/).first().getByRole('button', { name: /復原|撤回/ }).click()
  await expect.poll(() => stepStates()).toEqual(['note.create:undone', 'moc.entry.add:undone'])
  expect(mock.fileExists(notePath)).toBe(false)
  // 研究用過的材料筆記本來就收錄在 MOC：內文原封不動（domains 由 MOC 重建維護）。
  expect(mock.readVaultFile(SEED_PATH)).toContain('# 步行筆記\n\n每天走三十分鐘。\n')
  expect(opRows().filter(row => row.undone_at === null)).toEqual([])
})

test('工作台 Z 依相反順序復原：只動這兩步寫的內容，重開不補卡也不重寫', async ({ page }) => {
  test.setTimeout(120_000)
  const notePath = await publishNoteAndMembership(page)

  await workbench(page).getByRole('tab', { name: /審核/ }).press('z')
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'moc.entry.add:undone'])
  expect(mock.readVaultFile(MOC_PATH)).toBe(MOC)
  await expect.poll(() => mock.readVaultFile(notePath)).not.toContain('domains:')

  await workbench(page).getByRole('tab', { name: /審核/ }).press('z')
  await expect.poll(() => stepStates()).toEqual(['note.create:undone', 'moc.entry.add:undone'])
  expect(mock.fileExists(notePath)).toBe(false)

  await reboot(page)
  expect(stepStates()).toEqual(['note.create:undone', 'moc.entry.add:undone'])
  expect(publishedPath()).toBeUndefined()
  expect(mock.readVaultFile(MOC_PATH)).toBe(MOC)
  await openReview(page)
  await expect(workbench(page).getByRole('button', { name: new RegExp(TITLE) })).toHaveCount(0)
})
