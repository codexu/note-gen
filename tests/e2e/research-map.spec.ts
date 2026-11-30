// Fork（almanac ALMNC-96.10／P10）：研究圖完整 UI 流程。檔案、ops、研究 journal 是真的（暫存 vault＋node:sqlite），
// 模型回覆固定，不呼叫任何真實模型或搜尋。這裡的 reload 不算原生重開；崩潰恢復與原生編輯器另由整合測試與隔離 Tauri UAT 驗。
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import en from '../../messages/en.json'
import zhTW from '../../messages/zh-TW.json'
import zh from '../../messages/zh.json'
import { buildResearchVaultFiles, writeResearchFixtureFile } from '../research-map-fixture'
import { setupTauriMock, type AiRequestInput, type TauriMockController } from './tauri-mock'

let mock: TauriMockController
let pageErrors: Error[] = []
let missingMessages: string[] = []

const vault = buildResearchVaultFiles()
const CHAPTER = vault.chapters[0]
const SEED = vault.notes[0]
const MOC_BODY = vault.files[vault.mocPath]
const QUESTION = '步行和心血管風險有什麼關係？'
const SUMMARY = '每天步行和較低的心血管風險相關。'
const CREATE_TITLE = '步行與心血管風險'
const APPEND = '## 研究補充\n\n配速以能交談為準。'

test.beforeEach(async ({ page }) => {
  pageErrors = []
  missingMessages = []
  page.on('pageerror', error => { pageErrors.push(error) })
  page.on('console', message => { if (/MISSING_MESSAGE|INSUFFICIENT_PATH/.test(message.text())) missingMessages.push(message.text()) })
  mock = await setupTauriMock(page)
  for (const [file, content] of Object.entries(vault.files)) mock.writeVaultFile(file, content)
})

test.afterEach(() => {
  mock?.dispose()
  expect(pageErrors, `Uncaught page errors: ${pageErrors.map(e => e.message).join('; ')}`).toHaveLength(0)
})

// ── 固定回覆的模型 ──

function completion(content: string) {
  return { id: 'e2e', object: 'chat.completion', created: 0, model: 'e2e-chat', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }
}
const promptOf = (body: unknown) => ((body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? [])
  .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
/** 提示裡的一個資料段落（<<<BEGIN name nonce>>> … <<<END name nonce>>>）。 */
const block = (prompt: string, name: string) => new RegExp(`<<<BEGIN ${name} ([^>]+)>>>\\n([\\s\\S]*?)\\n<<<END ${name} \\1>>>`).exec(prompt)?.[2]

type ResearchCall = 'answer' | 'proposal'

/** 回傳這次研究呼叫的固定結果；不是研究的呼叫回 null。 */
function researchReply(req: AiRequestInput): { call: ResearchCall, reply: unknown } | null {
  const prompt = promptOf(req.body)
  if (prompt.includes('<<<BEGIN material-index')) {
    const [material] = JSON.parse(block(prompt, 'material-index')!) as Array<{ evidenceId: string }>
    return { call: 'answer', reply: completion(JSON.stringify({
      summary: SUMMARY,
      claims: [
        { text: '步行有幫助。', stance: 'supports', evidenceIds: [material.evidenceId] },
        { text: '劑量關係還不確定。', stance: 'uncertain', evidenceIds: [] },
      ],
      gaps: ['缺少長期追蹤。'], sufficiency: 'sufficient',
    })) }
  }
  if (prompt.includes('<<<BEGIN existing-chapters')) {
    const [evidence] = JSON.parse(block(prompt, 'evidence')!) as Array<{ evidenceId: string }>
    const [note] = JSON.parse(block(prompt, 'existing-notes')!) as Array<{ noteId: string }>
    return { call: 'proposal', reply: completion(JSON.stringify({ steps: [
      { type: 'note.create', title: CREATE_TITLE, body: SUMMARY, evidenceIds: [evidence.evidenceId], chapter: { chapterId: CHAPTER.id, relation: '研究整理' } },
      { type: 'note.edit', noteId: note.noteId, append: APPEND, evidenceIds: [evidence.evidenceId] },
    ] })) }
  }
  return null
}

/**
 * 掛上固定模型。held 裡的呼叫先扣住，之後由測試放行——模擬「按了取消或換庫之後，模型的回覆才到」。
 * 取消指令在 mock 裡什麼都不做，所以放行後 invoke 一定帶著正常回覆回到 App。
 */
function installModel() {
  const calls: ResearchCall[] = []
  const held = new Set<ResearchCall>()
  const parked: Array<{ call: ResearchCall, release: () => void }> = []
  let released = 0
  mock.setAiHandler(req => {
    if (req.path === '/models') return { object: 'list', data: [{ id: 'e2e-chat', object: 'model', created: 0, owned_by: 'e2e' }] }
    const research = researchReply(req)
    if (!research) return completion('OK')
    calls.push(research.call)
    if (!held.has(research.call)) return research.reply
    return new Promise(resolve => {
      parked.push({ call: research.call, release: () => { released += 1; resolve(research.reply) } })
    })
  })
  return {
    calls,
    hold: (call: ResearchCall) => { held.add(call) },
    unhold: (call: ResearchCall) => { held.delete(call) },
    parked: (call: ResearchCall) => parked.filter(item => item.call === call).length,
    release(call: ResearchCall) {
      for (const item of parked.splice(0).filter(entry => entry.call === call)) item.release()
    },
    released: () => released,
  }
}

// ── 讀研究資料 ──

interface RunRow { id: string, status: string, payload: string }
const runs = () => mock.querySql<RunRow & Record<string, unknown>>('select id, status, payload from research_runs order by created_at')
const runAnswers = () => runs().map(row => Boolean((JSON.parse(row.payload) as { answer?: unknown }).answer))
const evidenceCount = (runId: string) => mock.querySql<{ n: number }>('select count(*) as n from research_evidence where run_id = ?', [runId])[0].n
const publications = () => mock.querySql<{ payload: string }>('select payload from research_publications order by created_at')
const journalSteps = () => publications()
  .flatMap(row => (JSON.parse(row.payload) as { steps: Array<{ type: string, status: string }> }).steps)
const stepStates = () => journalSteps().map(step => `${step.type}:${step.status}`)
// ALMNC-102：研究卡存在本機私有表；舊版同步讀的 store.json 一筆研究資料都不能有。
const RESEARCH_STORE_KEYS = ['collectItems', 'proposalTrail', 'workbenchAside', 'researchQuarantineV1']
const privateValue = <T,>(key: string) => {
  const [row] = mock.querySql<{ value: string }>('select value from device_local_research where key = ?', [key])
  return row ? JSON.parse(row.value) as T : undefined
}
const researchCards = () => [
  ...privateValue<Array<{ id: string }>>('collectItems') ?? [],
  ...(mock.getStoreKey<Array<{ id: string }>>('collectItems') ?? []).filter(item => item.id.startsWith('research:')),
]
const researchInSettingsStore = () => RESEARCH_STORE_KEYS.filter(key => JSON.stringify(mock.getStoreKey(key) ?? null).includes('research'))
const mdFiles = () => mock.listVaultFiles().filter(name => name.endsWith('.md'))
const publishedPath = () => mdFiles().find(name => name.includes(CREATE_TITLE))

// ── 畫面操作 ──

const workbench = (page: Page) => page.getByRole('region', { name: '工作台' })
const researchMap = (page: Page) => page.getByRole('region', { name: '研究圖' })
const mainNav = (page: Page) => page.getByRole('navigation', { name: '主要導覽' })

async function boot(page: Page) {
  await page.goto('/core/main')
  await expect(mainNav(page)).toBeVisible()
  await expect(page.getByRole('button', { name: '新增', exact: true }).first()).toBeVisible()
  // 啟動會自動開今天的日誌；在它開好之前切到全頁畫面會被收起。
  await expect(page.getByRole('textbox', { name: '標題' })).toBeVisible()
  await page.waitForTimeout(1500)
}

async function openDomain(page: Page) {
  await mainNav(page).getByRole('button', { name: '整理', exact: true }).click()
  await page.getByRole('tab', { name: '領域' }).or(page.getByRole('button', { name: '領域', exact: true })).first().click()
  // 整理頁會記得上次看的領域：直接停在該領域，或停在領域清單。
  const domain = page.getByRole('article', { name: '健康' })
  const row = page.getByRole('button', { name: /^健康/ }).first()
  await expect(domain.or(row).first()).toBeVisible()
  if (!await domain.isVisible()) await row.click()
  await expect(domain).toBeVisible()
}

/** 從設定的「常規設定」切換研究圖實驗開關。 */
async function setResearchFlag(page: Page, on: boolean) {
  await page.getByRole('button', { name: '設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '設定' })
  await settings.getByRole('tab', { name: '常規設定' }).click()
  const toggle = settings.getByRole('switch', { name: '研究圖（實驗）' })
  await expect(toggle).toHaveAttribute('aria-checked', String(!on))
  await toggle.click()
  await expect.poll(() => mock.getStoreKey('almanacResearchMapV1')).toBe(on)
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
}

async function openResearchMap(page: Page) {
  await openDomain(page)
  await page.getByRole('button', { name: '研究圖', exact: true }).click()
  await expect(researchMap(page).getByRole('list', { name: '研究大綱' })).toBeVisible()
}

async function addQuestionAndStart(page: Page) {
  const map = researchMap(page)
  const outline = map.getByRole('list', { name: '研究大綱' })
  await outline.getByRole('button', { name: `章節 ${CHAPTER.title}` }).click()
  await map.getByRole('button', { name: '新增子問題' }).click()
  await map.getByRole('textbox', { name: '子問題內容' }).fill(QUESTION)
  await map.getByRole('button', { name: '新增', exact: true }).click()
  await outline.getByRole('button', { name: `問題 ${QUESTION}` }).click()
  await map.getByRole('button', { name: '選擇來源' }).click()
  const sources = page.getByRole('dialog', { name: '選擇研究來源' })
  await sources.getByRole('checkbox', { name: new RegExp(SEED.title) }).check()
  await sources.getByRole('button', { name: '確認傳送範圍' }).click()
  await sources.getByRole('button', { name: '關閉' }).click()
  await map.getByRole('button', { name: '開始研究' }).click()
}

async function openReview(page: Page) {
  await mainNav(page).getByRole('button', { name: /^工作台/ }).click()
  await workbench(page).getByRole('tab', { name: /審核/ }).click()
}

async function expandCard(page: Page, name: RegExp) {
  const toggle = workbench(page).getByRole('button', { name }).first()
  await expect(toggle).toBeVisible({ timeout: 20_000 })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

const decide = (page: Page, action: '接受' | '放棄') => workbench(page).getByRole('button', { name: new RegExp(`^${action}`) }).first().click()
const undo = (page: Page) => workbench(page).getByRole('tab', { name: /審核/ }).press('z')

/** 狀態列的筆記庫選單 → 選資料夾（系統對話框由 mock 回傳 target）。target 是空字串時切回預設筆記庫。 */
async function switchVault(page: Page, target: string) {
  const trigger = page.getByRole('button', { name: /^工作區:|^目前工作區:|^筆記庫:|工作區/ }).first()
  await trigger.click()
  if (target) {
    mock.queueDialogResult('open', target)
    await page.getByRole('option', { name: /選擇工作區|選擇資料夾|選擇筆記庫/ }).first().click()
  } else {
    await page.getByRole('group', { name: /工作區|筆記庫/ }).getByRole('option', { name: /預設/ }).first().click()
  }
  await expect.poll(() => mock.getStoreKey('workspacePath')).toBe(target)
  await page.waitForTimeout(1500)
}

// ── 測試 ──

test('end_to_end_ui_accept_reject_with_mock_io：開實驗開關 → 研究 → 指揮官 → 工作台接受與放棄 → 復原', async ({ page }) => {
  test.setTimeout(150_000)
  const model = installModel()
  await boot(page)

  // MOC 重建會把領域寫回收錄筆記（App 原本的行為）；之後的比較以重建後的內容為準。
  await expect.poll(() => mock.readVaultFile(SEED.path)).toContain('domains:')
  const seed = mock.readVaultFile(SEED.path)
  // 開關預設關閉：領域頁沒有入口。
  await openDomain(page)
  await expect(page.getByRole('button', { name: '研究圖', exact: true })).toHaveCount(0)
  await setResearchFlag(page, true)
  await openResearchMap(page)

  await addQuestionAndStart(page)
  const map = researchMap(page)
  const result = map.getByRole('region', { name: '研究結果' })
  await expect(result).toContainText(SUMMARY)
  await expect(result).toContainText('步行有幫助。')
  await expect(result).toContainText('你選的筆記內容')
  await expect(result).toContainText('缺少長期追蹤。')
  expect(model.calls).toEqual(['answer'])

  await map.getByRole('button', { name: '交給指揮官' }).click()
  await expect(page.getByText('指揮官的提案已送到工作台。')).toBeVisible()
  expect(model.calls).toEqual(['answer', 'proposal'])
  // 提案階段不寫筆記庫。
  expect(publishedPath()).toBeUndefined()
  expect(mock.readVaultFile(vault.mocPath)).toBe(MOC_BODY)
  expect(mock.readVaultFile(SEED.path)).toBe(seed)
  expect(stepStates()).toEqual(['note.create:pending', 'note.edit:pending'])
  await expect.poll(() => researchCards().length).toBe(2)
  expect(researchInSettingsStore()).toEqual([])

  // 部分接受：新筆記接受；補充既有筆記放棄。
  await openReview(page)
  await expandCard(page, new RegExp(CREATE_TITLE))
  await decide(page, '接受')
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:pending', 'moc.entry.add:pending'])
  const notePath = publishedPath()!
  expect(mock.readVaultFile(notePath)).toContain(SUMMARY)
  expect(mock.readVaultFile(vault.mocPath)).toBe(MOC_BODY)

  await expandCard(page, new RegExp(`補充.*${SEED.title}|${SEED.title}.*補充`))
  await expect(workbench(page).getByRole('region', { name: '研究提案預覽' })).toContainText('配速以能交談為準')
  await decide(page, '放棄')
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:rejected', 'moc.entry.add:pending'])
  expect(mock.readVaultFile(SEED.path)).toBe(seed)

  // 收錄卡放棄：筆記保留，不收進領域。
  await expandCard(page, new RegExp(CREATE_TITLE))
  await expect(workbench(page).getByRole('region', { name: '研究提案預覽' })).toContainText(`的章節「${CHAPTER.title}」`)
  await decide(page, '放棄')
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:rejected', 'moc.entry.add:rejected'])
  expect(mock.readVaultFile(vault.mocPath)).toBe(MOC_BODY)
  expect(mock.fileExists(notePath)).toBe(true)

  // 復原：依相反順序，放棄的卡回到待審，最後撤回寫入的筆記。
  await undo(page)
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:rejected', 'moc.entry.add:pending'])
  await undo(page)
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:pending', 'moc.entry.add:pending'])
  await undo(page)
  await expect.poll(() => journalSteps().map(step => step.type + ':' + step.status))
    .toEqual(['note.create:undone', 'note.edit:pending', 'moc.entry.add:superseded'])
  expect(mock.fileExists(notePath)).toBe(false)
  expect(mock.readVaultFile(vault.mocPath)).toBe(MOC_BODY)
  expect(mock.readVaultFile(SEED.path)).toBe(seed)
  expect(model.calls).toEqual(['answer', 'proposal'])
  expect(researchInSettingsStore()).toEqual([])
})

test('legacy_research_in_settings_store_moves_to_private_storage_at_boot：升級前留在 store.json 的研究資料啟動就搬走', async ({ page }) => {
  // 沒有修正的研究版本把研究資料寫在 store.json；啟動就要搬走（不等打開工作台），一般資料原樣留著。
  const quarantine = [{ hash: 'h', reason: 'invalid-metadata', quarantinedAt: 1, itemId: 'research:x:s1:r0', raw: { title: '研究原文' } }]
  const key = 'collect:research:x:s1:r0:research:x:s1:r0:proposal'
  mock.setStoreKey('researchQuarantineV1', quarantine)
  mock.setStoreKey('proposalTrail', { [key]: { conversationId: 1 }, 'collect:capture-1:p1': { conversationId: 2 } })
  mock.setStoreKey('workbenchAside', { [key]: { at: 1, title: '研究卡標題' } })
  await boot(page)

  await expect.poll(() => researchInSettingsStore()).toEqual([])
  expect(privateValue('researchQuarantineV1')).toEqual(quarantine)
  expect(privateValue('proposalTrail')).toEqual({ [key]: { conversationId: 1 } })
  expect(privateValue('workbenchAside')).toEqual({ [key]: { at: 1, title: '研究卡標題' } })
  expect(mock.getStoreKey('proposalTrail')).toEqual({ 'collect:capture-1:p1': { conversationId: 2 } })
})

test('late_result_after_cancel_or_vault_switch_is_ignored：取消或換庫之後才到的模型回覆什麼都不寫', async ({ page }) => {
  test.setTimeout(150_000)
  const model = installModel()
  mock.setStoreKey('almanacResearchMapV1', true)
  await boot(page)
  await openResearchMap(page)
  const map = researchMap(page)

  // ① 研究中取消，回覆之後才到。
  model.hold('answer')
  await addQuestionAndStart(page)
  await expect.poll(() => model.parked('answer')).toBe(1)
  await map.getByRole('button', { name: `取消研究：${QUESTION}` }).click()
  await expect.poll(() => runs().map(row => row.status)).toEqual(['cancelled'])
  // 呼叫模型前已收集的證據（選取的筆記）照原本保留；取消之後整列不能再變。
  const cancelled = { payload: runs()[0].payload, evidence: evidenceCount(runs()[0].id) }
  model.release('answer')
  await expect.poll(() => model.released()).toBe(1)
  await page.waitForTimeout(2000)
  expect(runs().map(row => row.status)).toEqual(['cancelled'])
  expect(runAnswers()).toEqual([false])
  expect({ payload: runs()[0].payload, evidence: evidenceCount(runs()[0].id) }).toEqual(cancelled)
  await expect(map.getByRole('region', { name: '研究結果' })).toContainText('已取消：這次研究沒有結果。')
  await expect(map.getByText(SUMMARY)).toHaveCount(0)

  // ② 指揮官整理中取消，提案之後才到：不出現任何待審卡。
  model.unhold('answer')
  await map.getByRole('button', { name: `重新執行：${QUESTION}` }).click()
  await expect.poll(() => runs().map(row => row.status)).toEqual(['cancelled', 'ready'])
  model.hold('proposal')
  await map.getByRole('button', { name: '交給指揮官' }).click()
  await expect.poll(() => model.parked('proposal')).toBe(1)
  await map.getByRole('button', { name: '取消整理' }).click()
  model.release('proposal')
  await expect.poll(() => model.released()).toBe(2)
  await page.waitForTimeout(2000)
  expect(publications()).toHaveLength(0)
  expect(researchCards()).toHaveLength(0)
  await expect(page.getByText('指揮官的提案已送到工作台。')).toHaveCount(0)

  // ③ 研究中換庫，回覆在另一個筆記庫打開時才到。
  model.hold('answer')
  await map.getByRole('button', { name: `重新執行：${QUESTION}` }).first().click()
  await expect.poll(() => model.parked('answer')).toBe(1)
  const otherVault = path.join(mock.tempRoot, 'other-vault')
  writeResearchFixtureFile(otherVault, '另一個庫的筆記.md', '# 另一個庫的筆記\n')
  await switchVault(page, otherVault)
  await expect.poll(() => runs().map(row => row.status)).toEqual(['cancelled', 'ready', 'cancelled'])
  await expect(researchMap(page)).toHaveCount(0)
  const switched = { payload: runs()[2].payload, evidence: evidenceCount(runs()[2].id) }
  model.release('answer')
  await expect.poll(() => model.released()).toBe(3)
  await page.waitForTimeout(2000)
  expect(runs().map(row => row.status)).toEqual(['cancelled', 'ready', 'cancelled'])
  expect(runAnswers()).toEqual([false, true, false])
  expect({ payload: runs()[2].payload, evidence: evidenceCount(runs()[2].id) }).toEqual(switched)
  expect(mock.querySql('select 1 from research_runs where vault != (select vault from research_workspaces limit 1)')).toEqual([])
  expect(researchCards()).toHaveLength(0)
  const { readdirSync, readFileSync } = await import('node:fs')
  expect(readdirSync(otherVault).filter(name => name.endsWith('.md'))).toContain('另一個庫的筆記.md')
  expect(readFileSync(path.join(otherVault, '另一個庫的筆記.md'), 'utf8')).toBe('# 另一個庫的筆記\n')
  expect(readdirSync(otherVault, { recursive: true }).map(String).filter(name => name.includes(CREATE_TITLE))).toEqual([])
})

test('flag_off_preserves_accepted_notes_and_exportable_drafts：關掉實驗開關後筆記照常可讀、草稿仍可匯出', async ({ page }) => {
  test.setTimeout(150_000)
  const model = installModel()
  mock.setStoreKey('almanacResearchMapV1', true)
  await boot(page)
  await openResearchMap(page)
  await addQuestionAndStart(page)
  await researchMap(page).getByRole('button', { name: '交給指揮官' }).click()
  await expect(page.getByText('指揮官的提案已送到工作台。')).toBeVisible()
  await openReview(page)
  await expandCard(page, new RegExp(CREATE_TITLE))
  await decide(page, '接受')
  await expect.poll(() => stepStates()).toEqual(['note.create:applied', 'note.edit:pending', 'moc.entry.add:pending'])
  const notePath = publishedPath()!
  const accepted = mock.readVaultFile(notePath)
  const before = { moc: mock.readVaultFile(vault.mocPath), seed: mock.readVaultFile(SEED.path),
    runs: runs().map(row => row.payload), publications: publications().map(row => row.payload),
    workspaces: mock.querySql<{ payload: string }>('select payload from research_workspaces order by id') }

  await setResearchFlag(page, false)
  await openDomain(page)
  await expect(page.getByRole('button', { name: '研究圖', exact: true })).toHaveCount(0)
  // 關著的時候從活動紀錄復原研究變更：拒絕並說明要開啟研究功能，不退回一般復原（那會讓檔案和研究 journal 對不上）。
  await page.getByRole('button', { name: '設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '設定' })
  await settings.getByRole('tab', { name: '常規設定' }).click()
  const entry = settings.getByRole('list', { name: '活動紀錄' }).getByRole('listitem').filter({ hasText: CREATE_TITLE }).first()
  await entry.getByRole('button', { name: /復原|撤回/ }).click()
  await expect(page.getByText('這筆變更來自研究發表，請開啟研究功能並等待載入完成後再復原。')).toBeVisible()
  expect(mock.readVaultFile(notePath)).toBe(accepted)
  expect(mock.querySql('select 1 from ops where undone_at is not null')).toEqual([])
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()

  // 研究卡收起來（開著旗標才投影），但資料原封不動。
  await openReview(page)
  await expect(workbench(page).getByRole('button', { name: new RegExp(CREATE_TITLE) })).toHaveCount(0)

  // 已接受的筆記是普通 Markdown：重新載入後仍打得開、讀得到。
  await page.reload()
  await boot(page)
  await page.keyboard.press('Meta+k')
  const palette = page.getByRole('dialog').filter({ has: page.getByRole('combobox') })
  await palette.getByRole('combobox').fill(CREATE_TITLE)
  await palette.getByRole('option', { name: new RegExp(CREATE_TITLE) }).first().click()
  await expect(page.getByText(SUMMARY).first()).toBeVisible()
  expect(mock.readVaultFile(notePath)).toBe(accepted)
  expect(mock.readVaultFile(vault.mocPath)).toBe(before.moc)
  expect(mock.readVaultFile(SEED.path)).toBe(before.seed)
  expect(runs().map(row => row.payload)).toEqual(before.runs)
  expect(publications().map(row => row.payload)).toEqual(before.publications)
  expect(mock.querySql('select payload from research_workspaces order by id')).toEqual(before.workspaces)

  // 要匯出草稿時把開關打開（打開不會重跑研究），匯出檔含問題、研究紀錄與提案紀錄。
  const callsBefore = model.calls.length
  await setResearchFlag(page, true)
  await openResearchMap(page)
  const exportPath = path.join(mock.tempRoot, 'research-backup.json')
  mock.queueDialogResult('save', exportPath)
  await researchMap(page).getByRole('button', { name: '匯出備份' }).click()
  await expect(researchMap(page).getByText(`備份已匯出：${exportPath}`)).toBeVisible()
  const { readFileSync } = await import('node:fs')
  const bundle = JSON.parse(readFileSync(exportPath, 'utf8')) as {
    format: string, version: number, workspace: { questions: Array<{ text: string }> }, runs: unknown[], publications: unknown[]
  }
  expect(bundle).toMatchObject({ format: 'almanac-research', version: 1 })
  expect(bundle.workspace.questions.map(question => question.text)).toContain(QUESTION)
  expect(bundle.runs).toHaveLength(1)
  expect(bundle.publications).toHaveLength(1)
  expect(readFileSync(exportPath, 'utf8')).not.toContain('e2e-key')
  expect(model.calls).toHaveLength(callsBefore)
})

const LOCALES = [
  { locale: 'en', messages: en },
  { locale: 'zh', messages: zh },
  { locale: 'zh-TW', messages: zhTW },
] as const

for (const { locale, messages } of LOCALES) {
  test(`classic_and_three_locales_keep_existing_behavior：${locale} 的新介面開得起研究圖，沒有缺字`, async ({ page }) => {
    test.setTimeout(120_000)
    mock.setStoreKey('almanacResearchMapV1', true)
    await page.addInitScript(value => window.localStorage.setItem('app-language', value), locale)
    await page.goto('/core/main')
    const nav = page.getByRole('navigation', { name: messages.sidebarV3.navLabel })
    await expect(nav).toBeVisible()
    await expect(page.getByRole('textbox', { name: messages.editor.docTitle.label })).toBeVisible()
    await page.waitForTimeout(1500)
    await nav.getByRole('button', { name: messages.sidebarV3.nav.knowledge, exact: true }).click()
    await page.getByRole('tab', { name: messages.sidebarV3.tabs.domains }).click()
    const domain = page.getByRole('article', { name: '健康' })
    await expect(domain.or(page.getByRole('button', { name: /^健康/ }).first()).first()).toBeVisible()
    if (!await domain.isVisible()) await page.getByRole('button', { name: /^健康/ }).first().click()
    await page.getByRole('button', { name: messages.researchMap.actions.open, exact: true }).click()
    const map = page.getByRole('region', { name: messages.researchMap.page.title })
    await expect(map.getByRole('list', { name: messages.researchMap.outline.label })).toBeVisible()
    await expect(map.getByRole('button', { name: messages.researchMap.toolbar.export })).toBeVisible()
    await map.getByRole('button', { name: messages.researchMap.page.back }).click()
    await expect(domain).toBeVisible()
    expect(missingMessages).toEqual([])
  })
}

test('classic_and_three_locales_keep_existing_behavior：classic 照舊——沒有研究入口、不建研究表、既有筆記不變', async ({ page }) => {
  test.setTimeout(120_000)
  mock.setStoreKey('almanacResearchMapV1', true)
  mock.setStoreKey('almanacUiMode', 'classic')
  await page.addInitScript(() => window.localStorage.setItem('almanacUiMode', 'classic'))
  await page.goto('/core/main')
  await expect(page.getByRole('textbox', { name: '標題' }).or(page.getByRole('tree').first()).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(3000)
  await expect(page.getByRole('navigation', { name: '主要導覽' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '研究圖', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '研究圖' })).toHaveCount(0)
  expect(mock.querySql('select name from sqlite_master where name like ?', ['research_%'])).toEqual([])
  for (const note of vault.notes) expect(mock.readVaultFile(note.path)).toContain(note.id)
  expect(mock.readVaultFile(vault.mocPath)).toBe(MOC_BODY)
  expect(missingMessages).toEqual([])
})
