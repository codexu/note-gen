// ALMNC-96.4（P04 AC1–AC4）：研究圖的編輯、儲存狀態、來源選取、匯出入。
// 資料庫是真的 node:sqlite；只在 Tauri I/O 邊界（invoke、fs、dialog、讀寫筆記）放替身。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { exportResearchWorkspace, researchBaseline } from '@/lib/research-map/portable'
import { createResearchRepository } from '@/lib/research-map/repository'
import type { ResearchBundle, ResearchQuestion, ResearchWorkspace } from '@/lib/research-map/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { C1, indexed, M1, M2, MOCS, N1, NOTE_PATH, noteRaw, vaultNotes } from './research-map.test-setup'
import { ResearchMapScreen } from './research-map-service'

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  rows: [] as Array<{ id: string, kind: string, path: string }>,
  /** 筆記庫裡的檔案。 */
  vault: new Map<string, string>(),
  /** 筆記庫外、使用者在系統對話框裡選的檔案。 */
  disk: new Map<string, string>(),
  statements: [] as string[],
  save: vi.fn<(options?: unknown) => Promise<string | null>>(),
  open: vi.fn<(options?: unknown) => Promise<string | null>>(),
  writeTextFile: vi.fn(),
  /** 任何刪除筆記的途徑。 */
  onDeleteNote: vi.fn(),
  /** 任何寫筆記的途徑。 */
  onWriteNote: vi.fn(),
  invoke: vi.fn(),
  /** 筆記索引和研究工作稿在同一個資料庫。 */
  indexFailure: false,
  /** 目前的筆記庫路徑；null＝讀不到。 */
  vaultPath: '/vault' as string | null,
  /** 下一次讀筆記先等它（只擋一次），用來在非同步讀取途中改變狀態。 */
  holdRead: null as Promise<void> | null,
}))

// React Flow 需要真的版面；這裡驗的是大綱與面板，圖形另有 research-graph.test.tsx。
vi.mock('./research-graph-canvas', () => ({ ResearchGraphCanvas: () => null }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: env.invoke,
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: env.save, open: env.open }))
vi.mock('@tauri-apps/plugin-fs', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/plugin-fs')>(),
  readTextFile: async (path: string) => {
    const text = env.disk.get(path)
    if (text === undefined) throw new Error('ENOENT')
    return text
  },
  writeTextFile: async (path: string, text: string) => {
    env.writeTextFile(path, text)
    env.disk.set(path, text)
  },
  remove: env.onDeleteNote,
  rename: env.onDeleteNote,
}))
vi.mock('@/lib/workspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/workspace')>(),
  getWorkspacePath: async () => {
    if (env.vaultPath === null) throw new Error('settings unavailable')
    return { path: env.vaultPath, isCustom: true }
  },
  getWorkspaceAbsolutePath: async () => env.vaultPath ?? '/vault',
}))
vi.mock('@/db/research-map', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/research-map')>(),
  researchDbDeps: {
    getDb: () => env.db.deps.getDb(),
    executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) => {
      env.statements.push(...statements.map(statement => statement.sql))
      return env.db.deps.executeRecordTransaction(statements)
    },
  },
}))
vi.mock('@/db/id-index', () => ({
  listIdIndex: async () => {
    if (env.indexFailure) throw 'database is locked'
    return env.rows
  },
}))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => {
    const hold = env.holdRead
    env.holdRead = null
    if (hold) await hold
    return env.vault.get(path) ?? null
  },
  writeNote: env.onWriteNote,
  removeNote: env.onDeleteNote,
  revealInFileTree: async () => {},
}))
vi.mock('@/stores/article', () => ({
  default: { getState: () => ({ activeFilePath: '', setActiveFilePath: vi.fn() }) },
}))

const SCOPE = { vaultIdentity: 'custom:/vault' }
const N2 = 'N-20261127-100000-EFGH'
const SECOND_PATH = '30 筆記/第二則.md'
const TAIL = '尾端標記不可遺失'

const q = (id: string, parentRef: ResearchQuestion['parentRef'], text: string): ResearchQuestion => ({ id, parentRef, text, origin: 'manual' })
const QUESTIONS = [
  q('q:1', `c:${C1}`, '管線怎麼重跑'),
  q('q:2', 'q:1', '重跑會不會重複寫入'),
  q('q:3', `m:${M1}`, '怎麼監控延遲'),
]
const baseWorkspace = (over: Partial<ResearchWorkspace> = {}): ResearchWorkspace => ({
  id: 'stored', schemaVersion: 1, scope: SCOPE, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: QUESTIONS, layout: {}, selectedMaterials: [], ...over,
})
const repo = () => createResearchRepository(env.db.deps)
const seed = (over: Partial<ResearchWorkspace> = {}) => repo().createWorkspace(baseWorkspace(over))
const stored = () => repo().listWorkspaces(SCOPE)
const only = async () => {
  const all = await stored()
  expect(all).toHaveLength(1)
  return all[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  env.db = createTestResearchDb()
  env.statements = []
  env.rows = [{ id: N1, kind: 'N', path: NOTE_PATH }]
  env.vault = new Map([
    [NOTE_PATH, noteRaw(N1, '舊名稱')],
    [MOCS[0].path!, '---\nid: ' + M1 + '\n---\nMOC 內文\n'],
  ])
  env.disk = new Map()
  env.indexFailure = false
  env.vaultPath = '/vault'
  env.holdRead = null
  env.invoke.mockImplementation(async (command: string) => {
    if (command === 'inspect_research_root') return { canonicalPath: '/vault', isSymlinkAlias: false }
    if (command === 'move_paths_to_trash') return env.onDeleteNote(command)
    throw new Error(`研究編輯不該呼叫 ${command}`)
  })
  env.save.mockResolvedValue('/Users/me/Desktop/backup.json')
  env.open.mockResolvedValue('/Users/me/Downloads/backup.json')
  useResearchMapStore.setState(useResearchMapStore.getInitialState())
  useSettingStore.setState({ almanacResearchMapV1: true, workspacePath: '/vault' })
  useSettingsHydrationStore.setState({ status: 'ready' })
  useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: vaultNotes() })
  useMocStore.setState({ mocs: MOCS, overLimit: [], loaded: true })
})

afterEach(() => act(() => useResearchMapStore.getState().hide()))

async function openPage(theme: 'light' | 'dark' = 'light') {
  const view = renderV3(<ResearchMapScreen />, { theme })
  await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
  return view
}

/** 模擬關掉 App 再開：畫面狀態與記憶體草稿全部清掉，只剩資料庫。 */
async function restartApp() {
  act(() => useResearchMapStore.getState().hide())
  act(() => useResearchMapStore.setState(useResearchMapStore.getInitialState()))
  await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
}

/** 關掉研究圖再開（App 沒有重啟）。 */
async function reopenPage() {
  act(() => useResearchMapStore.getState().hide())
  await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
}

type User = ReturnType<typeof renderV3>['user']
const outline = () => screen.getByRole('list', { name: '研究大綱' })
const item = (name: string) => within(outline()).getByRole('button', { name })
const queryItem = (name: string) => within(outline()).queryByRole('button', { name })
const page = () => screen.getByRole('region', { name: '研究圖' })
/** 節點動作在右側面板、匯出入在工作稿工具列；兩邊的按鈕名稱不重複。 */
const tool = (name: string) => within(page()).getByRole('button', { name })
const groupButtons = (name: string) => within(screen.getByRole('group', { name })).getAllByRole('button')

async function addChild(user: User, parent: string, text: string) {
  await user.click(item(parent))
  await user.click(tool('新增子問題'))
  await user.type(screen.getByRole('textbox', { name: '子問題內容' }), text)
  await user.click(screen.getByRole('button', { name: '新增' }))
}

async function removeBranch(user: User, name: string) {
  await user.click(item(name))
  await user.click(tool('刪除分支'))
  const confirm = await screen.findByRole('alertdialog', { name: '刪除研究問題分支？' })
  await user.click(within(confirm).getByRole('button', { name: '確定刪除' }))
}

const saved = () => waitFor(() => {
  expect(screen.queryByText('儲存中…')).not.toBeInTheDocument()
  expect(screen.queryByText(/未儲存/)).not.toBeInTheDocument()
})

describe('研究圖編輯（AC1）', () => {
  it('第一次編輯才建立工作稿；新增與改名重開後保留', async () => {
    const { user } = await openPage()
    expect(await stored()).toEqual([])

    await addChild(user, '領域 資料工程', '第一個問題')
    await saved()
    expect((await only()).questions.map(question => question.text)).toEqual(['第一個問題'])

    await user.click(item('問題 第一個問題'))
    await user.click(tool('改名'))
    const field = screen.getByRole('textbox', { name: '問題內容' })
    expect(field).toHaveValue('第一個問題')
    await user.clear(field)
    await user.type(field, '改過的問題{Enter}')
    await saved()
    await restartApp()

    expect(item('問題 改過的問題')).toBeInTheDocument()
    expect(queryItem('問題 第一個問題')).not.toBeInTheDocument()
    expect((await only()).revision).toBe(2)
  })

  it('空白的問題內容不能送出', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('新增子問題'))
    await user.type(screen.getByRole('textbox', { name: '子問題內容' }), '   ')

    expect(screen.getByRole('button', { name: '新增' })).toBeDisabled()
  })

  it('改名成空白時在欄位下說明原因，按 Return 也不儲存', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('改名'))
    const field = screen.getByRole('textbox', { name: '問題內容' })
    expect(field).not.toHaveAccessibleDescription()

    for (const blank of ['', ' \u3000 ']) {
      await user.clear(field)
      if (blank) await user.type(field, blank)

      expect(field).toHaveAccessibleDescription('問題內容不能空白')
      expect(screen.getByText('問題內容不能空白')).toBeVisible()
      expect(screen.getByRole('button', { name: '儲存名稱' })).toBeDisabled()

      await user.type(field, '{Enter}')

      expect(screen.getByRole('textbox', { name: '問題內容' })).toBe(field)
      expect(await only()).toMatchObject({ revision: 0, questions: QUESTIONS })
    }

    await user.type(field, '新的問法')
    expect(field).not.toHaveAccessibleDescription()
    expect(screen.queryByText('問題內容不能空白')).not.toBeInTheDocument()
  })

  it('新增子問題內容空白時同樣說明原因，按 Return 也不新增', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('新增子問題'))
    const field = screen.getByRole('textbox', { name: '子問題內容' })
    expect(field).toHaveAccessibleDescription('問題內容不能空白')

    await user.type(field, '   {Enter}')

    expect(screen.getByRole('textbox', { name: '子問題內容' })).toBe(field)
    expect(field).toHaveAccessibleDescription('問題內容不能空白')
    expect(screen.getByRole('button', { name: '新增' })).toBeDisabled()
    expect(await only()).toMatchObject({ revision: 0, questions: QUESTIONS })

    await user.type(field, '新的子問題')
    expect(field).not.toHaveAccessibleDescription()
    expect(screen.queryByText('問題內容不能空白')).not.toBeInTheDocument()
  })

  it('新增到收合中的上層會展開，焦點留在研究圖裡', async () => {
    await seed({ layout: { 'q:1': { x: 0, y: 0, collapsed: true } } })
    const { user } = await openPage()

    await addChild(user, '問題 管線怎麼重跑', '收合時加的')
    await saved()

    expect(item('問題 收合時加的')).toBeInTheDocument()
    expect((await only()).layout['q:1']).toMatchObject({ collapsed: false })
    expect(tool('新增子問題')).toHaveFocus()

    await removeBranch(user, '問題 收合時加的')
    await waitFor(() => expect(screen.getByRole('region', { name: '研究圖' })).toContainElement(document.activeElement as HTMLElement))
  })

  it('只有領域、章節、問題能新增子問題；只有問題能改名、移動、刪除', async () => {
    await seed()
    const { user } = await openPage()
    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(tool(name)).toBeDisabled()

    await user.click(item('章節 資料工程的章節'))
    expect(tool('新增子問題')).toBeEnabled()
    for (const name of ['改名', '移動', '刪除分支', '選擇來源']) expect(tool(name)).toBeDisabled()

    await user.click(item('問題 管線怎麼重跑'))
    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(tool(name)).toBeEnabled()
  })

  it('移動的新上層不含自己和自己的下層', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('移動'))

    const options = within(screen.getByRole('combobox', { name: '新的上層' })).getAllByRole('option').map(option => option.textContent)
    expect(options).toEqual(expect.arrayContaining(['領域 資料工程', '章節 資料工程的章節', '問題 怎麼監控延遲']))
    expect(options).not.toContain('問題 管線怎麼重跑')
    expect(options).not.toContain('問題 重跑會不會重複寫入')
  })

  it('collapse_or_move_survives_reload', async () => {
    await seed()
    const { user } = await openPage()

    await user.click(item('問題 怎麼監控延遲'))
    await user.click(tool('移動'))
    await user.selectOptions(screen.getByRole('combobox', { name: '新的上層' }), '章節 資料工程的章節')
    await user.click(screen.getByRole('button', { name: '確認移動' }))
    await saved()
    await user.click(item('收合「管線怎麼重跑」'))
    await saved()
    expect(queryItem('問題 重跑會不會重複寫入')).not.toBeInTheDocument()

    await restartApp()

    expect(queryItem('問題 重跑會不會重複寫入')).not.toBeInTheDocument()
    expect(item('展開「管線怎麼重跑」')).toHaveAttribute('aria-expanded', 'false')
    const chapterChildren = screen.getByRole('list', { name: '「資料工程的章節」的下層' })
    expect(within(chapterChildren).getByRole('button', { name: '問題 怎麼監控延遲' })).toBeInTheDocument()
    const value = await only()
    // 只折疊沒拖過：不能留下座標（自動位置不算使用者位置）。
    expect(value.layout['q:1']).toEqual({ collapsed: true })
    expect(value.questions.find(question => question.id === 'q:3')?.parentRef).toBe(`c:${C1}`)

    await user.click(item('展開「管線怎麼重跑」'))
    await saved()
    await restartApp()
    expect(item('問題 重跑會不會重複寫入')).toBeInTheDocument()
  })

  it('remove_question_branch_keeps_vault_unchanged', async () => {
    await seed()
    const vaultBefore = new Map(env.vault)
    const mocsBefore = useMocStore.getState().mocs
    const { user } = await openPage()

    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('刪除分支'))
    const confirm = await screen.findByRole('alertdialog', { name: '刪除研究問題分支？' })
    expect(confirm).toHaveTextContent('「管線怎麼重跑」和底下 1 個子問題')
    expect(confirm).toHaveTextContent('正式筆記、來源與 MOC 收錄不受影響')
    await user.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(item('問題 管線怎麼重跑')).toBeInTheDocument()

    await removeBranch(user, '問題 管線怎麼重跑')
    await saved()
    await restartApp()

    expect(queryItem('問題 管線怎麼重跑')).not.toBeInTheDocument()
    expect(queryItem('問題 重跑會不會重複寫入')).not.toBeInTheDocument()
    expect(item('筆記 舊名稱')).toBeInTheDocument()
    expect((await only()).questions.map(question => question.id)).toEqual(['q:3'])
    expect(env.onDeleteNote).not.toHaveBeenCalled()
    expect(env.onWriteNote).not.toHaveBeenCalled()
    expect(env.writeTextFile).not.toHaveBeenCalled()
    expect(env.vault).toEqual(vaultBefore)
    expect(useMocStore.getState().mocs).toBe(mocsBefore)
    expect(env.statements.every(sql => /research_/.test(sql))).toBe(true)
  })

  it('只用鍵盤可以新增、改名、折疊、刪除', async () => {
    await seed()
    const { user } = await openPage()
    const press = async (element: HTMLElement) => {
      act(() => element.focus())
      await user.keyboard('{Enter}')
    }

    await press(item('問題 怎麼監控延遲'))
    await press(tool('新增子問題'))
    expect(screen.getByRole('textbox', { name: '子問題內容' })).toHaveFocus()
    await user.keyboard('用鍵盤加的{Enter}')
    await saved()
    await press(item('問題 用鍵盤加的'))
    await press(tool('改名'))
    await user.keyboard('{Control>}a{/Control}用鍵盤改的{Enter}')
    await saved()
    await press(item('收合「怎麼監控延遲」'))
    expect(queryItem('問題 用鍵盤改的')).not.toBeInTheDocument()
    await press(item('展開「怎麼監控延遲」'))
    await press(item('問題 用鍵盤改的'))
    await press(tool('刪除分支'))
    await press(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '確定刪除' }))
    await saved()

    expect((await only()).questions.map(question => question.id)).toEqual(['q:1', 'q:2', 'q:3'])
  })

  it('表單與確認視窗裡按 Escape 只關掉它自己，不離開研究圖', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 怎麼監控延遲'))
    await user.click(tool('改名'))
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('textbox', { name: '問題內容' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '研究圖' })).toBeInTheDocument()

    await user.click(tool('刪除分支'))
    await screen.findByRole('alertdialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByRole('region', { name: '研究圖' })).toBeInTheDocument()
  })

  it('版本失配的凍結稿不能編輯，但仍可展開收合且不寫入', async () => {
    await seed({ layout: { 'q:1': { x: 0, y: 0, collapsed: true } } })
    await repo().freezeWorkspace(SCOPE, 'stored', { reason: 'version-mismatch', mismatches: [{ id: M1, expected: 'a', actual: 'b' }], detectedAt: 2 }, 0)
    const { user } = await openPage()
    env.statements = []

    await user.click(item('展開「管線怎麼重跑」'))
    expect(item('問題 重跑會不會重複寫入')).toBeInTheDocument()
    await user.click(item('問題 管線怎麼重跑'))

    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(tool(name)).toBeDisabled()
    expect(tool('匯出備份')).toBeEnabled()
    expect(env.statements).toEqual([])
  })
})

describe('儲存失敗（AC1）', () => {
  const failWrites = () => { env.db.fail.statement = () => 'disk I/O error' }

  it('save_error_keeps_unsaved_indicator_and_exportable_draft', async () => {
    await seed()
    const { user } = await openPage()
    failWrites()

    await addChild(user, '問題 怎麼監控延遲', '還沒存進去的問題')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('未儲存')
    expect(alert).toHaveTextContent('本機資料庫寫入失敗')
    expect(item('問題 還沒存進去的問題')).toBeInTheDocument()
    expect((await only()).questions).toHaveLength(QUESTIONS.length)

    await user.click(tool('匯出備份'))
    expect(await screen.findByText('備份已匯出：/Users/me/Desktop/backup.json')).toBeInTheDocument()
    const exported = JSON.parse(env.disk.get('/Users/me/Desktop/backup.json')!) as ResearchBundle
    expect(exported.workspace.questions.map(question => question.text)).toContain('還沒存進去的問題')
    expect(screen.getByRole('alert')).toHaveTextContent('未儲存')

    // 關掉研究圖再開：草稿還在，不能被資料庫的舊版本蓋掉。
    await reopenPage()
    expect(item('問題 還沒存進去的問題')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('未儲存')

    env.db.fail.statement = undefined
    await user.click(screen.getByRole('button', { name: '重試儲存' }))
    await saved()
    await restartApp()
    expect(item('問題 還沒存進去的問題')).toBeInTheDocument()
  })

  it('第一次建立工作稿就失敗，仍可匯出草稿，重試後只建一份', async () => {
    const { user } = await openPage()
    failWrites()
    await addChild(user, '領域 資料工程', '第一個問題')
    await addChild(user, '問題 第一個問題', '失敗期間又加一個')
    await screen.findByRole('alert')

    await user.click(tool('匯出備份'))
    await screen.findByText(/備份已匯出/)
    const exported = JSON.parse(env.disk.get('/Users/me/Desktop/backup.json')!) as ResearchBundle
    expect(exported.workspace.questions.map(question => question.text)).toEqual(['第一個問題', '失敗期間又加一個'])

    env.db.fail.statement = undefined
    await user.click(screen.getByRole('button', { name: '重試儲存' }))
    await saved()
    expect((await only()).questions).toHaveLength(2)
  })

  it('資料庫整個讀不到時，錯誤畫面仍能匯出未儲存的草稿', async () => {
    await seed()
    const { user } = await openPage()
    failWrites()
    await addChild(user, '問題 怎麼監控延遲', '資料庫壞掉前加的')
    await screen.findByRole('alert')
    env.db.fail.select = () => 'database is locked'
    env.indexFailure = true

    await reopenPage()
    await user.click(screen.getByRole('button', { name: '匯出未儲存的草稿' }))

    await screen.findByText(/備份已匯出/)
    expect(env.disk.get('/Users/me/Desktop/backup.json')).toContain('資料庫壞掉前加的')
    expect(screen.getByText('這份備份只含工作稿，讀不到研究紀錄。')).toBeInTheDocument()
  })

  it('版本衝突：不覆蓋資料庫，可匯出草稿，放棄前要確認', async () => {
    await seed()
    const { user } = await openPage()
    await repo().saveWorkspace(SCOPE, baseWorkspace({ revision: 1, questions: [q('q:9', `m:${M1}`, '別處存的版本')] }), 0)

    await addChild(user, '問題 怎麼監控延遲', '我的修改')

    expect(await screen.findByRole('alert')).toHaveTextContent('資料庫裡的版本已經變了')
    expect((await only()).questions.map(question => question.text)).toEqual(['別處存的版本'])
    expect(tool('匯出備份')).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '放棄變更並重新載入' }))
    const confirm = await screen.findByRole('alertdialog', { name: '放棄未儲存的變更？' })
    await user.click(within(confirm).getByRole('button', { name: '放棄變更' }))

    await waitFor(() => expect(item('問題 別處存的版本')).toBeInTheDocument())
    expect(queryItem('問題 我的修改')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('使用者在存檔對話框按取消：不寫任何檔案', async () => {
    await seed()
    env.save.mockResolvedValue(null)
    const { user } = await openPage()

    await user.click(tool('匯出備份'))

    expect(env.save).toHaveBeenCalledOnce()
    expect(env.writeTextFile).not.toHaveBeenCalled()
    expect(screen.queryByText(/備份已匯出/)).not.toBeInTheDocument()
  })
})

describe('來源選取（AC2）', () => {
  it('重開對話框時帶回版本沒變的選取', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('選擇來源'))
    let dialog = await screen.findByRole('dialog', { name: '選擇研究來源' })
    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    await user.click(within(dialog).getByRole('button', { name: '確認傳送範圍' }))
    await within(dialog).findByText(/已確認傳送範圍/)
    await user.click(within(dialog).getByRole('button', { name: '關閉' }))
    await restartApp()

    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('選擇來源'))
    dialog = await screen.findByRole('dialog', { name: '選擇研究來源' })
    expect(await within(dialog).findByRole('checkbox', { name: '舊名稱' })).toBeChecked()
    expect(useResearchMapStore.getState().frozenInput).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: '關閉' }))
    env.vault.set(NOTE_PATH, noteRaw(N1, '舊名稱') + '改過了\n')
    await user.click(tool('選擇來源'))
    dialog = await screen.findByRole('dialog', { name: '選擇研究來源' })
    expect(await within(dialog).findByRole('checkbox', { name: '舊名稱' })).not.toBeChecked()
  })

  const longNote = `---\nid: ${N1}\ntitle: 舊名稱\ntype: knowledge\n---\n${'長內容'.repeat(10_000)}\n${TAIL}\n`

  async function openSources(user: User) {
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('選擇來源'))
    return screen.findByRole('dialog', { name: '選擇研究來源' })
  }
  const preview = (dialog: HTMLElement) => within(dialog).getByRole('region', { name: '將傳送的完整內容' })
  const confirmScope = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '確認傳送範圍' })

  it('列出將傳送的筆記與完整內容；確認後只凍結、不呼叫任何研究功能', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)
    expect(preview(dialog)).toHaveTextContent('管線怎麼重跑')
    expect(preview(dialog)).not.toHaveTextContent('內文')

    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    expect(preview(dialog)).toHaveTextContent('內文')
    expect(preview(dialog)).not.toHaveTextContent('type: knowledge')
    await user.click(confirmScope(dialog))

    expect(await within(dialog).findByText(/已確認傳送範圍：1 則筆記/)).toHaveTextContent('尚未傳送')
    const frozen = useResearchMapStore.getState().frozenInput!
    expect(frozen).toMatchObject({ nodeId: 'q:1', workspaceId: 'stored', question: '管線怎麼重跑' })
    expect(frozen.inputRevision).toBe((await only()).revision)
    expect(preview(dialog)).toHaveTextContent('內文')
    expect((await only()).selectedMaterials).toEqual([{ ref: `n:${N1}`, kind: 'note', versionHash: frozen.materials[0].versionHash }])
    expect(env.invoke.mock.calls.map(([command]) => command).filter(command => command !== 'inspect_research_root')).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(env.onWriteNote).not.toHaveBeenCalled()
    fetch.mockRestore()
  })

  it('預覽用筆記名稱標示材料，不露出內部編號；凍結內容仍保留可追溯的引用', async () => {
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)

    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))

    expect(preview(dialog)).toHaveTextContent('## 材料 舊名稱')
    expect(preview(dialog)).not.toHaveTextContent(N1)
    await user.click(confirmScope(dialog))
    await within(dialog).findByText(/已確認傳送範圍/)
    expect(preview(dialog)).not.toHaveTextContent(N1)
    const frozen = useResearchMapStore.getState().frozenInput!
    expect(frozen.frozenText).toContain(`## 材料 n:${N1}\n`)
    expect(frozen.materials.map(material => material.ref)).toEqual([`n:${N1}`])
    // 畫面上的字數是實際傳送內容的字數，不是預覽的。
    expect(dialog).toHaveTextContent(`共 ${Array.from(frozen.frozenText).length}／`)
  })

  it('oversize_scope_requires_explicit_excerpt_confirmation', async () => {
    env.vault.set(NOTE_PATH, longNote)
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)

    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))

    // 超過上限：整份內容照樣列出（沒有偷偷截短），而且不能確認。
    expect(within(dialog).getByRole('alert')).toHaveTextContent('超過上限')
    expect(preview(dialog)).toHaveTextContent(TAIL)
    expect(confirmScope(dialog)).toBeDisabled()
    await user.click(confirmScope(dialog))
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
    expect((await only()).selectedMaterials).toEqual([])

    // 提出節錄還不算數：要看過再按確認。
    await user.click(within(dialog).getByRole('button', { name: '改用節錄：舊名稱' }))
    const length = within(dialog).getByRole('spinbutton', { name: '節錄字數：舊名稱' })
    await user.clear(length)
    await user.type(length, '500')
    const proposal = within(dialog).getByRole('region', { name: '節錄預覽：舊名稱' })
    expect(proposal).toHaveTextContent('節錄：以上是前 500 字')
    expect(proposal).not.toHaveTextContent(TAIL)
    expect(preview(dialog)).toHaveTextContent(TAIL)
    expect(confirmScope(dialog)).toBeDisabled()

    await user.click(within(dialog).getByRole('button', { name: '確認節錄：舊名稱' }))
    expect(preview(dialog)).not.toHaveTextContent(TAIL)
    expect(preview(dialog)).toHaveTextContent('節錄：以上是前 500 字')
    expect(confirmScope(dialog)).toBeEnabled()
    await user.click(confirmScope(dialog))

    await within(dialog).findByText(/已確認傳送範圍/)
    const frozen = useResearchMapStore.getState().frozenInput!
    expect(frozen.materials[0].excerpt).toContain('節錄：以上是前 500 字')
    expect(frozen.frozenText).not.toContain(TAIL)
    expect((await only()).selectedMaterials[0].excerpt).toBe(frozen.materials[0].excerpt)
  })

  it('超過上限時也可以改成縮小範圍', async () => {
    env.vault.set(SECOND_PATH, `---\nid: ${N2}\ntitle: 第二則\ntype: knowledge\n---\n${'字'.repeat(30_000)}\n`)
    env.rows.push({ id: N2, kind: 'N', path: SECOND_PATH })
    const { parseMoc } = await import('@/lib/moc/parse')
    useMocStore.setState({ mocs: [parseMoc(`---\nid: ${M1}\nkind: domain\ntitle: 資料工程\n---\n## ③ 章節\n### 資料工程的章節\n<!-- ${C1} -->\n- [[${N1}]] ── 短\n- [[${N2}]] ── 長\n`, MOCS[0].path)] })
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)
    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    await user.click(within(dialog).getByRole('checkbox', { name: '第二則' }))
    expect(confirmScope(dialog)).toBeDisabled()

    await user.click(within(dialog).getByRole('checkbox', { name: '第二則' }))

    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(confirmScope(dialog)).toBeEnabled()
  })

  it('列出後筆記內容變了：不凍結，要重新檢視', async () => {
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)
    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    env.vault.set(NOTE_PATH, noteRaw(N1, '舊名稱') + '剛剛多寫的一行\n')

    await user.click(confirmScope(dialog))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('筆記內容剛剛有變')
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
    expect(preview(dialog)).not.toHaveTextContent('剛剛多寫的一行')
    expect(within(dialog).getByRole('checkbox', { name: '舊名稱' })).not.toBeChecked()
  })

  it('存不進資料庫就不凍結', async () => {
    await seed()
    const { user } = await openPage()
    const dialog = await openSources(user)
    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    env.db.fail.statement = () => 'disk I/O error'

    await user.click(confirmScope(dialog))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('沒有存進工作稿')
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
  })
})

describe('來源選取不能寫進別的筆記庫或工作稿（審查 1，P02-AC1）', () => {
  async function selectNote(user: User) {
    await user.click(item('問題 管線怎麼重跑'))
    await user.click(tool('選擇來源'))
    const dialog = await screen.findByRole('dialog', { name: '選擇研究來源' })
    await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
    return dialog
  }
  const confirmButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '確認傳送範圍' })
  function holdNextRead() {
    let release!: () => void
    env.holdRead = new Promise<void>(resolve => { release = resolve })
    return () => release()
  }
  const materialsOf = async (id: string) => (await repo().getWorkspace(SCOPE, id))!.selectedMaterials

  it('source_scope_rejects_save_after_workspace_revision_changes', async () => {
    await seed()
    const { user } = await openPage()
    const dialog = await selectNote(user)
    await act(async () => { await useResearchMapStore.getState().edit({ type: 'rename', id: 'q:3', text: '對話框開著時被改了' }) })

    await user.click(confirmButton(dialog))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('請關閉後重新選取')
    expect(await materialsOf('stored')).toEqual([])
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
    expect(confirmButton(dialog)).toBeDisabled()
    expect(within(dialog).getByRole('checkbox', { name: '舊名稱' })).not.toBeChecked()
  })

  it('source_scope_never_writes_old_selection_into_a_switched_workspace', async () => {
    await seed({ updatedAt: 5 })
    await seed({ id: 'other', updatedAt: 1 })
    const { user } = await openPage()
    const dialog = await selectNote(user)
    const release = holdNextRead()
    await user.click(confirmButton(dialog))

    await act(async () => { await useResearchMapStore.getState().chooseWorkspace('other') })
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 30)) })

    expect(await materialsOf('other')).toEqual([])
    expect(await materialsOf('stored')).toEqual([])
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
  })

  it('source_scope_store_refuses_unexpected_vault_workspace_or_revision', async () => {
    await seed()
    await openPage()
    const material = [{ ref: `n:${N1}`, kind: 'note' as const, versionHash: 'v' }]
    const current = { vaultIdentity: SCOPE.vaultIdentity, workspaceId: 'stored', revision: 0 }
    const save = (expected: typeof current) => useResearchMapStore.getState().saveSelectedMaterials(material, expected)

    for (const wrong of [{ vaultIdentity: 'custom:/other' }, { workspaceId: 'other' }, { revision: 7 }]) {
      await expect(save({ ...current, ...wrong })).resolves.toEqual({ status: 'stale' })
    }
    // 畫面資料還是舊庫的，但目前的筆記庫已經換了。
    env.vaultPath = '/other'
    await expect(save(current)).resolves.toEqual({ status: 'stale' })
    env.vaultPath = null
    await expect(save(current)).resolves.toEqual({ status: 'stale' })
    expect(await materialsOf('stored')).toEqual([])

    env.vaultPath = '/vault'
    await act(async () => { await expect(save(current)).resolves.toMatchObject({ status: 'saved' }) })
    expect(await materialsOf('stored')).toEqual(material)
  })
})

describe('讀取失敗時只能匯出目前筆記庫的草稿（審查 3，P02-AC1）', () => {
  const rescue = () => screen.queryByRole('button', { name: '匯出未儲存的草稿' })
  async function unsavedDraftInVaultA() {
    await seed()
    const view = await openPage()
    env.db.fail.statement = () => 'disk I/O error'
    await addChild(view.user, '問題 怎麼監控延遲', 'A 庫的草稿')
    await screen.findByRole('alert')
    env.db.fail.select = () => 'database is locked'
    env.indexFailure = true
    return view
  }

  it('draft_rescue_is_scoped_to_the_current_vault', async () => {
    await unsavedDraftInVaultA()
    // 另一個筆記庫裡有同一個 MOC 編號。
    env.vaultPath = '/other'

    await reopenPage()

    expect(screen.getByRole('alert')).toBeInTheDocument()
    await act(() => new Promise(resolve => setTimeout(resolve, 30)))
    expect(rescue()).not.toBeInTheDocument()

    env.vaultPath = '/vault'
    await reopenPage()
    expect(await screen.findByRole('button', { name: '匯出未儲存的草稿' })).toBeInTheDocument()
  })

  it('draft_rescue_is_hidden_when_the_scope_is_unknown', async () => {
    await unsavedDraftInVaultA()
    env.vaultPath = null

    await reopenPage()

    await act(() => new Promise(resolve => setTimeout(resolve, 30)))
    expect(rescue()).not.toBeInTheDocument()
  })

  it('draft_rescue_rechecks_the_vault_when_clicked', async () => {
    const { user } = await unsavedDraftInVaultA()
    await reopenPage()
    const button = await screen.findByRole('button', { name: '匯出未儲存的草稿' })
    env.vaultPath = '/other'

    await user.click(button)

    await act(() => new Promise(resolve => setTimeout(resolve, 30)))
    expect(env.save).not.toHaveBeenCalled()
    expect(env.writeTextFile).not.toHaveBeenCalled()
    expect(rescue()).not.toBeInTheDocument()
  })
})

describe('匯入備份（AC3）', () => {
  const IMPORT_PATH = '/Users/me/Downloads/backup.json'
  function bundleText(over: Partial<ResearchWorkspace> = {}, baselineContent: string | null = null) {
    const workspace = baseWorkspace({ id: 'source', questions: [q('q:7', `m:${M1}`, '備份裡的問題')], ...over })
    return exportResearchWorkspace({
      format: 'almanac-research', version: 1, workspace, runs: [], evidence: [], publications: [],
      baseline: researchBaseline(
        { id: workspace.mocId, content: baselineContent ?? env.vault.get(MOCS[0].path!)! },
        workspace.selectedMaterials.map(material => ({ id: material.ref.slice(2), content: env.vault.get(NOTE_PATH)! })),
      ),
    })
  }
  async function openImport(user: User, raw: string) {
    env.disk.set(IMPORT_PATH, raw)
    await user.click(tool('匯入備份'))
    return screen.findByRole('dialog', { name: '匯入研究備份' })
  }
  const importButton = (dialog: HTMLElement) => within(dialog).queryByRole('button', { name: '匯入為新的工作稿' })

  it('import_unknown_version_keeps_original_and_writes_nothing', async () => {
    await seed()
    const { user } = await openPage()
    env.statements = []
    const raw = JSON.stringify({ ...JSON.parse(bundleText()), version: 2 })

    const dialog = await openImport(user, raw)

    expect(dialog).toHaveTextContent('backup.json')
    expect(dialog).toHaveTextContent('看不懂這個版本')
    expect(dialog).toHaveTextContent('原檔沒有被修改，也沒有匯入任何資料')
    expect(importButton(dialog)).not.toBeInTheDocument()
    expect(env.statements).toEqual([])
    expect(await only()).toEqual(baseWorkspace())
    expect(env.disk.get(IMPORT_PATH)).toBe(raw)
    expect(env.writeTextFile).not.toHaveBeenCalled()
    expect(env.onDeleteNote).not.toHaveBeenCalled()
    expect(env.onWriteNote).not.toHaveBeenCalled()
  })

  it('壞掉的檔案只顯示原因，不寫入', async () => {
    const { user } = await openPage()

    const dialog = await openImport(user, '{ 不是 JSON')

    expect(dialog).toHaveTextContent('這不是可以讀的研究備份')
    expect(importButton(dialog)).not.toBeInTheDocument()
    expect(env.statements).toEqual([])
  })

  it('先預覽再匯入；匯入後切到新稿，不研究也不寫筆記', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    await seed()
    const vaultBefore = new Map(env.vault)
    const { user } = await openPage()
    env.statements = []

    const dialog = await openImport(user, bundleText())

    expect(dialog).toHaveTextContent('問題 1')
    expect(dialog).toHaveTextContent('研究紀錄 0')
    expect(env.statements).toEqual([])
    await user.click(importButton(dialog)!)

    await waitFor(() => expect(item('問題 備份裡的問題')).toBeInTheDocument())
    expect(await stored()).toHaveLength(2)
    expect(screen.getByRole('combobox', { name: '工作稿版本' })).toHaveDisplayValue(/匯入的工作稿/)
    expect(env.statements.every(sql => /research_/.test(sql))).toBe(true)
    expect(env.invoke.mock.calls.map(([command]) => command).filter(command => command !== 'inspect_research_root')).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(env.onWriteNote).not.toHaveBeenCalled()
    expect(env.writeTextFile).not.toHaveBeenCalled()
    expect(env.vault).toEqual(vaultBefore)
    fetch.mockRestore()

    await user.selectOptions(screen.getByRole('combobox', { name: '工作稿版本' }), within(screen.getByRole('combobox', { name: '工作稿版本' })).getByRole('option', { name: /本機工作稿/ }))
    await waitFor(() => expect(item('問題 管線怎麼重跑')).toBeInTheDocument())
  })

  it('別的筆記庫的備份：預覽不寫入，明確同意改綁才能匯入', async () => {
    const { user } = await openPage()
    const dialog = await openImport(user, bundleText({ scope: { vaultIdentity: 'custom:/other-vault' } }))

    expect(dialog).toHaveTextContent('來自另一個筆記庫')
    expect(dialog).toHaveTextContent('custom:/other-vault')
    expect(importButton(dialog)).toBeDisabled()
    await user.click(importButton(dialog)!)
    expect(env.statements).toEqual([])

    await user.click(within(dialog).getByRole('checkbox', { name: '我確認把這份備份改綁到目前的筆記庫' }))
    await user.click(importButton(dialog)!)

    await waitFor(() => expect(item('問題 備份裡的問題')).toBeInTheDocument())
    expect((await only()).scope).toEqual(SCOPE)
  })

  it('失聯引用與未綁定的問題先列出來；版本不同的匯入後是唯讀', async () => {
    const raw = bundleText({
      questions: [q('q:7', 'c:C-20261127-100000-ZZZZ', '章節不見了的問題'), q('q:8', `m:${M1}`, '正常的問題')],
      selectedMaterials: [{ ref: `n:${N1}`, kind: 'note', versionHash: 'old' }],
    }, '來源庫當時的 MOC 內容')
    env.rows = []
    env.vault.delete(NOTE_PATH)
    useVaultIndexStore.setState({ notes: new Map([...vaultNotes()].filter(([path]) => path !== NOTE_PATH)) })
    useMocStore.setState({ mocs: MOCS })
    const { parseMoc } = await import('@/lib/moc/parse')
    useMocStore.setState({ mocs: [parseMoc(`---\nid: ${M1}\nkind: domain\ntitle: 資料工程\n---\n## ③ 章節\n`, MOCS[0].path)] })
    const { user } = await openPage()

    const dialog = await openImport(user, raw)

    const missing = within(dialog).getByRole('list', { name: '找不到或版本不同的引用' })
    expect(missing).toHaveTextContent(`筆記 ${N1}：這個筆記庫找不到`)
    expect(missing).toHaveTextContent('領域 MOC：版本和備份不同')
    expect(within(dialog).getByRole('list', { name: '未綁定的問題' })).toHaveTextContent('章節不見了的問題')
    expect(within(dialog).getByRole('list', { name: '未綁定的問題' })).not.toHaveTextContent('正常的問題')
    expect(dialog).toHaveTextContent('匯入後只能唯讀檢視')
    expect(env.statements).toEqual([])

    await user.click(importButton(dialog)!)
    await waitFor(() => expect(item('問題 章節不見了的問題')).toBeInTheDocument())
    expect((await only()).conflict).toBeDefined()
    await user.click(item('問題 正常的問題'))
    expect(tool('改名')).toBeDisabled()
    // 只有匯入的凍結稿時，仍能回到依 MOC 的新工作稿。
    await user.selectOptions(screen.getByRole('combobox', { name: '工作稿版本' }), within(screen.getByRole('combobox', { name: '工作稿版本' })).getByRole('option', { name: '依 MOC 的新工作稿（尚未儲存）' }))
    await waitFor(() => expect(queryItem('問題 正常的問題')).not.toBeInTheDocument())
    await user.click(item('領域 資料工程'))
    expect(tool('新增子問題')).toBeEnabled()
  })

  it('引用現在讀不到：預覽說明下次啟動再比對、不說會唯讀；匯入後仍可編輯', async () => {
    const raw = bundleText({ selectedMaterials: [{ ref: `n:${N2}`, kind: 'note', versionHash: 'v' }] })
    // 索引裡有這則引用的筆記（沒收錄在 MOC），但身分登記表和內容都還讀不到。
    useVaultIndexStore.setState({ notes: new Map([...vaultNotes(), [SECOND_PATH, indexed(SECOND_PATH, { id: N2 })]]) })
    const { user } = await openPage()

    const dialog = await openImport(user, raw)

    expect(within(dialog).getByRole('list', { name: '找不到或版本不同的引用' })).toHaveTextContent(`筆記 ${N2}：現在讀不到`)
    expect(dialog).toHaveTextContent('匯入後仍可編輯，下次啟動時再比對')
    expect(dialog).not.toHaveTextContent('匯入後只能唯讀檢視')

    await user.click(importButton(dialog)!)
    await waitFor(() => expect(item('問題 備份裡的問題')).toBeInTheDocument())
    const imported = await only()
    expect(imported.conflict).toBeUndefined()
    expect(imported.importOrigin).not.toHaveProperty('verifiedAt')
    await user.click(item('問題 備份裡的問題'))
    expect(tool('改名')).toBeEnabled()
  })

  it('屬於別的領域的備份：說明匯入到哪裡，目前畫面不換', async () => {
    await seed()
    const { user } = await openPage()
    const raw = bundleText({ mocId: M2, questions: [q('q:7', `m:${M2}`, '別領域的問題')] }, 'x')

    const dialog = await openImport(user, raw)
    expect(dialog).toHaveTextContent('這份備份屬於另一個領域「工業工程」')
    await user.click(importButton(dialog)!)

    expect(await screen.findByText('已匯入到領域「工業工程」，請到那個領域的研究圖查看。')).toBeInTheDocument()
    expect(item('問題 管線怎麼重跑')).toBeInTheDocument()
    expect(queryItem('問題 別領域的問題')).not.toBeInTheDocument()
  })
})

describe('版面與可及性（AC4）', () => {
  it.each(['light', 'dark'] as const)('%s 主題下編輯控制項都有名稱', async theme => {
    await seed()
    await openPage(theme)

    expect(groupButtons('研究編輯').map(button => button.textContent)).toEqual(['新增子問題', '改名', '移動', '刪除分支', '選擇來源'])
    expect(groupButtons('研究工作稿').map(button => button.textContent)).toEqual(['匯出備份', '匯入備份'])
  })

  it('只用 Tab 可以走到所有編輯控制項與折疊鈕', async () => {
    await seed()
    const { user } = await openPage()
    await user.click(item('問題 管線怎麼重跑'))
    const wanted = [...groupButtons('研究編輯'), ...groupButtons('研究工作稿'), item('收合「管線怎麼重跑」')]

    const reached = new Set<Element>()
    for (let step = 0; step < 60; step += 1) {
      await user.tab()
      if (document.activeElement) reached.add(document.activeElement)
    }

    for (const control of wanted) expect(reached).toContain(control)
  })
})
