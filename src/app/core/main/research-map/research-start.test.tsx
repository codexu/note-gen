// ALMNC-96.7（P07）：研究頁從確認來源到看到結果。走正式接線：runtime、任務中心、執行器、模型接點、parser、
// 模型與網搜設定、研究庫（node:sqlite）。只有 Tauri I/O（模型的 HTTP 就在 invoke）、角色表與筆記索引是替身。
// 不呼叫任何真實模型或搜尋。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { useAgentTaskStore } from '@/lib/agent-tasks'
import { freezeResearchInput } from '@/lib/research-map/freeze'
import { createResearchRepository } from '@/lib/research-map/repository'
import { researchRuntimeDeps } from '@/lib/research-map/runtime'
import type { ResearchWorkspace, SelectedMaterial } from '@/lib/research-map/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useCollectStore from '@/stores/collect'
import useDecideStore from '@/stores/decide'
import useVaultIndexStore from '@/stores/vault-index'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { C1, M1, MOCS, N1, NOTE_PATH, noteRaw, vaultNotes } from './research-map.test-setup'
import { ResearchMapScreen } from './research-map-service'

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  settings: new Map<string, unknown>(),
  invoke: vi.fn(),
  chat: vi.fn(),
  /** 模型這次回什麼；可以回 Promise 讓測試控制時機。 */
  reply: undefined as unknown as (prompt: string) => string | Promise<string>,
  search: vi.fn(),
  commander: true,
}))

vi.mock('./research-graph-canvas', () => ({ ResearchGraphCanvas: () => null }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'macos' }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke: env.invoke,
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))
vi.mock('@tauri-apps/plugin-store', () => {
  const store = {
    get: async (key: string) => env.settings.get(key), set: async (key: string, value: unknown) => { env.settings.set(key, value) },
    delete: async (key: string) => env.settings.delete(key),
    save: async () => {},
  }
  return { Store: { load: async () => store } }
})
// ALMNC-102：收集的研究卡也存在 note.db（和研究表同一個庫），所以 @/db 指到同一個測試研究庫。
vi.mock('@/db', () => ({
  getDb: () => env.db.deps.getDb(),
  executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) =>
    env.db.deps.executeRecordTransaction(statements),
}))
vi.mock('@/lib/web-search/service', () => ({ searchWeb: env.search }))
vi.mock('@/lib/agent/runtime', () => ({ AgentRuntime: class { run = env.chat; stop() {} } }))
vi.mock('@/db/agent-tasks', () => ({ listAgentTasks: async () => [], saveAgentTask: async () => {}, deleteAgentTask: async () => {} }))
vi.mock('@/db/agents', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/agents')>(),
  listAgentSettings: async () => [
    { id: 'nora', name: 'Nora', role: 'researcher', enabled: true, allowedTools: [], createdAt: 1, updatedAt: 1 },
    { id: 'mia', name: 'Mia', role: 'commander', enabled: env.commander, allowedTools: [], createdAt: 1, updatedAt: 1 },
  ],
}))
vi.mock('@/lib/workspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/workspace')>(),
  getWorkspacePath: async () => ({ path: '/vault', isCustom: true }),
  getWorkspaceAbsolutePath: async () => '/vault',
}))
vi.mock('@/db/research-map', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/research-map')>(),
  researchDbDeps: {
    getDb: () => env.db.deps.getDb(),
    executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) =>
      env.db.deps.executeRecordTransaction(statements),
  },
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => [{ id: N1, kind: 'N', path: NOTE_PATH }] }))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => path === NOTE_PATH ? noteRaw(N1, '舊名稱') : `---\nid: ${M1}\n---\nMOC 內文\n`,
  revealInFileTree: async () => {},
}))
vi.mock('@/db/agent-memory', () => ({ loadAgentMemoryPrompt: async () => '指揮官記憶' }))
vi.mock('@/stores/article', () => ({ default: { getState: () => ({ activeFilePath: '', setActiveFilePath: vi.fn() }) } }))

const SCOPE = { vaultIdentity: 'custom:/vault' }
const WORKSPACE: ResearchWorkspace = {
  id: 'stored', schemaVersion: 1, scope: SCOPE, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: [{ id: 'q:1', parentRef: `c:${C1}`, text: '管線怎麼重跑', origin: 'manual' }], layout: {}, selectedMaterials: [],
}
const repo = () => createResearchRepository(env.db.deps)
const budget = () => env.db.rows<{ operation: string }>('select operation from research_budget order by rowid').map(item => item.operation)
const modelRequests = () => env.invoke.mock.calls.filter(([command]) => command === 'ai_json_request').map(([, args]) => args.request)

/** 照 prompt 裡的材料索引引用證據。 */
const answering = (summary: string) => (prompt: string) => {
  const index = /<<<BEGIN material-index \S+>>>\n(.*)\n/.exec(prompt)
  const ids = index ? (JSON.parse(index[1]) as Array<{ evidenceId: string }>).map(item => item.evidenceId) : []
  return JSON.stringify({
    summary, claims: [{ text: `${summary}的主張`, stance: 'supports', evidenceIds: ids }], gaps: ['還缺一份資料'], sufficiency: 'sufficient',
  })
}

const SEARCH_MODEL = { key: 's', title: '搜尋供應者', baseURL: 'https://search.test/v1', apiKey: 'k', models: [{ id: 'search-model', model: 'searcher-9', modelType: 'chat' }] }
const writer = (contextWindow = 128_000) => ({ key: 'p', title: '供應者甲', baseURL: 'https://model.test/v1', apiKey: 'k', models: [{ id: 'editor-model', model: 'writer-1', modelType: 'chat', contextWindow }] })

beforeEach(async () => {
  vi.clearAllMocks()
  env.commander = true
  useCollectStore.setState({ items: [], loadError: null })
  useDecideStore.setState({ visible: false, selected: null })
  env.db = createTestResearchDb()
  env.settings.clear()
  env.settings.set('aiModelList', [writer(), SEARCH_MODEL])
  env.settings.set('editorModel', 'editor-model')
  env.settings.set('primaryModel', 'search-model')
  env.settings.set('webSearch.enabled', true)
  env.settings.set('webSearch.nativeEnabled', true)
  env.settings.set('webSearch.thirdPartyEnabled', true)
  env.settings.set('webSearch.basicEnabled', true)
  env.settings.set('webSearch.provider', 'auto')
  env.settings.set('webSearch.apiKeys', { tavily: 'key' })
  env.settings.set('webSearch.providerOrder', ['tavily'])
  env.reply = answering('舊結果')
  vi.stubGlobal('window', globalThis.window)
  env.invoke.mockImplementation(async (command: string, args?: { request: { body: { messages: Array<{ content: string }> } } }) => {
    if (command === 'inspect_research_root') return { canonicalPath: '/vault', isSymlinkAlias: false }
    if (command === 'get_app_storefront_country_code') return null
    if (command === 'cancel_ai_request') return true
    if (command === 'ai_json_request') {
      return { choices: [{ message: { content: await env.reply(args!.request.body.messages[0].content) }, finish_reason: 'stop' }] }
    }
    throw new Error(`不該呼叫 ${command}`)
  })
  useResearchMapStore.setState(useResearchMapStore.getInitialState())
  useSettingStore.setState({ almanacResearchMapV1: true, workspacePath: '/vault' })
  useSettingsHydrationStore.setState({ status: 'ready' })
  useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: vaultNotes() })
  useMocStore.setState({ mocs: MOCS, overLimit: [], loaded: true })
  useAgentTaskStore.setState({ tasks: [], sheetOpen: false })
  await repo().createWorkspace(WORKSPACE)
  await import('@/lib/agent-tasks').then(module => module.startAgentTaskCenter())
})
const wired = { publicWebEnabled: researchRuntimeDeps().publicWebEnabled }
afterEach(() => {
  Object.assign(researchRuntimeDeps(), wired)
  act(() => useResearchMapStore.getState().hide())
})

async function openPage() {
  const view = renderV3(<ResearchMapScreen />)
  await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
  return view
}
type User = Awaited<ReturnType<typeof openPage>>['user']
const startPanel = () => screen.getByRole('region', { name: '準備研究' })
const findStartPanel = () => screen.findByRole('region', { name: '準備研究' })
const result = () => screen.getByRole('region', { name: '研究結果' })
const records = () => screen.getByRole('list', { name: '研究紀錄' })
const outline = () => screen.getByRole('list', { name: '研究大綱' })
const button = (name: string) => within(startPanel()).getByRole('button', { name })
const enabled = async (name: string) => waitFor(() => expect(button(name)).toBeEnabled())

/** 走真的來源視窗：選問題 → 選擇來源 → 勾筆記 → 確認 → 關閉。 */
async function confirmScope(user: User) {
  await user.click(within(outline()).getByRole('button', { name: '問題 管線怎麼重跑' }))
  await user.click(screen.getByRole('button', { name: '選擇來源' }))
  const dialog = await screen.findByRole('dialog', { name: '選擇研究來源' })
  await user.click(await within(dialog).findByRole('checkbox', { name: '舊名稱' }))
  await user.click(within(dialog).getByRole('button', { name: '確認傳送範圍' }))
  await within(dialog).findByText(/已確認傳送範圍/)
  await user.click(within(dialog).getByRole('button', { name: '關閉' }))
  return findStartPanel()
}

/** 直接放一份確認過的輸入（來源視窗的行為另有測試）。 */
async function freeze(materials: SelectedMaterial[] = []) {
  const workspace = (await repo().getWorkspace(SCOPE, 'stored'))!
  const input = freezeResearchInput(workspace, 'q:1', materials)
  act(() => { expect(useResearchMapStore.getState().setFrozenInput(input)).toBe(true) })
  await findStartPanel()
  return input
}

describe('開始研究', () => {
  it('確認來源後先顯示編輯器模型與供應者；開始後清掉確認內容並看得到結果與引用', async () => {
    const { user } = await openPage()
    const panel = await confirmScope(user)
    expect(panel).toHaveTextContent('研究問題：管線怎麼重跑')
    expect(within(panel).getByRole('list', { name: '材料清單' })).toHaveTextContent('舊名稱')
    const answerModel = await within(panel).findByRole('group', { name: '回答模型（編輯器模型）' })
    expect(answerModel).toHaveTextContent('供應者甲／writer-1')
    expect(panel).not.toHaveTextContent('searcher-9')
    expect(panel).not.toHaveTextContent(/角色模型|角色專屬模型已/)
    expect(within(panel).getByRole('radio', { name: '只用已選資料與模型知識' })).toBeChecked()
    expect(budget()).toEqual([])
    expect(modelRequests()).toEqual([])

    await enabled('開始研究')
    await user.click(button('開始研究'))

    await waitFor(() => expect(result()).toHaveTextContent('研究完成'))
    expect(result()).toHaveTextContent('舊結果的主張')
    expect(within(within(result()).getByRole('region', { name: '支持' })).getByRole('list', { name: '引用證據' }))
      .toHaveTextContent('你選的筆記內容')
    expect(result()).toHaveTextContent('回答模型：供應者甲／writer-1')
    expect(screen.queryByRole('region', { name: '準備研究' })).not.toBeInTheDocument()
    expect(useResearchMapStore.getState().frozenInput).toBeNull()
    expect(budget()).toEqual(['research'])
    expect(modelRequests()).toHaveLength(1)
    expect(Object.keys(modelRequests()[0].body).sort()).toEqual(['messages', 'model', 'temperature'])
    expect(env.chat).not.toHaveBeenCalled()
    expect(env.search).not.toHaveBeenCalled()
  })

  it('同一份確認內容重送拿回原本的任務，只扣一次', async () => {
    env.reply = () => new Promise<string>(() => {})
    await openPage()
    const input = await freeze()
    const { startResearch } = await import('@/lib/research-map/runtime')
    await act(async () => {
      const [first, , third] = await Promise.all([
        useResearchMapStore.getState().startFrozenResearch('selected'),
        useResearchMapStore.getState().startFrozenResearch('selected'),
        startResearch(input),
      ])
      expect(first).toBeNull()
      expect(third.runId).toBe(input.runId)
    })
    expect(await repo().listRuns(SCOPE)).toHaveLength(1)
    expect(budget()).toEqual(['research'])
    await act(() => import('@/lib/research-map/runtime').then(api => api.cancelResearch(SCOPE, input.runId)))
  })

  it.each([
    ['沒有編輯器模型', () => { env.settings.set('aiModelList', []) }, '尚未設定編輯器模型'],
    ['內容放不進編輯器模型', () => { env.settings.set('aiModelList', [writer(1_100)]) }, '內容超過目前編輯器模型可處理的長度'],
  ])('%s：開始前就說明，兩個按鈕都不能按，不扣次', async (_name, arrange, message) => {
    await openPage()
    arrange()
    await freeze()
    expect(await within(startPanel()).findByRole('alert')).toHaveTextContent(message)
    expect(button('開始研究')).toBeDisabled()
    expect(button('建議子問題')).toBeDisabled()
    expect(budget()).toEqual([])
    expect(modelRequests()).toEqual([])
  })

  it('開始時被拒絕：顯示原因、沒有呼叫模型；次數用完要重新確認', async () => {
    const { user } = await openPage()
    await freeze()
    await enabled('開始研究')
    for (let i = 0; i < 10; i++) {
      await repo().reserveBudget(SCOPE, { requestId: `used-${i}`, operation: 'research' },
        { day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date()), limit: 10, now: 1 })
    }
    await user.click(button('開始研究'))
    expect(await screen.findByText('今天的手動研究次數已用完。')).toBeInTheDocument()
    await waitFor(() => expect(useResearchMapStore.getState().frozenInput).toBeNull())
    expect(modelRequests()).toEqual([])
  })

  it('放棄這次確認就收起面板，不扣次', async () => {
    const { user } = await openPage()
    await freeze()
    await user.click(button('放棄這次確認'))
    expect(screen.queryByRole('region', { name: '準備研究' })).not.toBeInTheDocument()
    expect(budget()).toEqual([])
  })
})

describe('公開研究', () => {
  it('原生驗證前不開放：選項停用並說明', async () => {
    await openPage()
    await freeze()
    expect(await within(startPanel()).findByRole('radio', { name: '搜尋公開資料' })).toBeDisabled()
    expect(startPanel()).toHaveTextContent('公開網路研究尚未開放')
    expect(within(startPanel()).queryByRole('group', { name: '搜尋（主模型）' })).not.toBeInTheDocument()
  })

  it('public_mode_displays_search_and_answer_config_separately', async () => {
    researchRuntimeDeps().publicWebEnabled = () => true
    const { user } = await openPage()
    await freeze()
    await user.click(await within(startPanel()).findByRole('radio', { name: '搜尋公開資料' }))

    const search = await within(startPanel()).findByRole('group', { name: '搜尋（主模型）' })
    const answer = within(startPanel()).getByRole('group', { name: '回答模型（編輯器模型）' })
    expect(search).toHaveTextContent('搜尋供應者／searcher-9')
    expect(search).not.toHaveTextContent('writer-1')
    expect(answer).toHaveTextContent('供應者甲／writer-1')
    expect(answer).not.toHaveTextContent('searcher-9')
    const layers = within(search).getByRole('list', { name: '可能使用的搜尋方式' })
    expect(within(layers).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      '主模型原生網搜（searcher-9）', '第三方搜尋服務（可能依序使用：tavily）', '基本搜尋（可能同時查多個搜尋引擎）',
    ])
    expect(search).toHaveTextContent('不代表只有一次請求或一次計費')
    expect(search).toHaveTextContent('最多擷取 3 個網頁')
    await enabled('開始研究')
    // 只看設定：還沒按開始之前沒有搜尋、沒有模型呼叫、沒有扣次。
    expect(env.search).not.toHaveBeenCalled()
    expect(modelRequests()).toEqual([])
    expect(budget()).toEqual([])
  })

  it.each([
    ['沒有主模型（編輯器模型正常）', () => { env.settings.delete('primaryModel') }],
    ['網搜全部關閉', () => {
      for (const key of ['webSearch.enabled', 'webSearch.nativeEnabled', 'webSearch.thirdPartyEnabled', 'webSearch.basicEnabled']) {
        env.settings.set(key, false)
      }
    }],
  ])('%s：依主模型能力判定為 unavailable，不自動改成不搜尋', async (_name, arrange) => {
    researchRuntimeDeps().publicWebEnabled = () => true
    const { user } = await openPage()
    arrange()
    await freeze()
    await user.click(await within(startPanel()).findByRole('radio', { name: '搜尋公開資料' }))
    expect(await within(startPanel()).findByRole('alert')).toHaveTextContent('目前主模型不能網搜（unavailable）')
    expect(button('開始研究')).toBeDisabled()
    expect(within(startPanel()).getByRole('radio', { name: '搜尋公開資料' })).toBeChecked()
    expect(within(startPanel()).getByRole('group', { name: '回答模型（編輯器模型）' })).toHaveTextContent('writer-1')
    // 子題建議不搜尋網路，不受網搜能力影響。
    expect(button('建議子問題')).toBeEnabled()
    expect(budget()).toEqual([])
  })
})

describe('子題建議', () => {
  const SUGGESTIONS = ['要重跑哪些步驟', '怎麼避免重複寫入', '失敗要通知誰']
  const suggest = () => JSON.stringify({ suggestions: SUGGESTIONS.map(text => ({ text })) })
  const panel = () => screen.getByRole('region', { name: '子問題建議' })
  const stored = async () => (await repo().getWorkspace(SCOPE, 'stored'))!
  const ask = async (user: User) => {
    await freeze()
    await enabled('建議子問題')
    await user.click(button('建議子問題'))
  }

  it('expansion_needs_confirmation_before_changing_questions', async () => {
    env.reply = suggest
    const { user } = await openPage()
    await ask(user)
    const list = await screen.findByRole('list', { name: '建議的子問題' })
    expect(within(list).getAllByRole('checkbox')).toHaveLength(3)
    expect(budget()).toEqual(['expand'])

    // 確認之前：資料庫、版本與圖上都沒有這些問題。
    expect(await stored()).toEqual(WORKSPACE)
    for (const text of SUGGESTIONS) {
      expect(within(outline()).queryByRole('button', { name: `問題 ${text}` })).not.toBeInTheDocument()
    }
    expect(await repo().listRuns(SCOPE)).toEqual([])

    await user.click(within(list).getByRole('checkbox', { name: SUGGESTIONS[2] }))
    await user.click(within(panel()).getByRole('button', { name: '加入工作稿' }))

    await waitFor(() => expect(screen.queryByRole('region', { name: '子問題建議' })).not.toBeInTheDocument())
    expect(within(outline()).getByRole('button', { name: `問題 ${SUGGESTIONS[0]}` })).toBeInTheDocument()
    expect(within(outline()).getByRole('button', { name: `問題 ${SUGGESTIONS[1]}` })).toBeInTheDocument()
    expect(within(outline()).queryByRole('button', { name: `問題 ${SUGGESTIONS[2]}` })).not.toBeInTheDocument()
    await waitFor(async () => expect((await stored()).questions).toHaveLength(3))
    expect((await stored()).questions.slice(1)).toEqual(SUGGESTIONS.slice(0, 2).map(text => (
      { id: expect.stringMatching(/^q:/), parentRef: 'q:1', text, origin: 'suggested' })))
    expect(budget()).toEqual(['expand'])
  })

  it('捨棄建議或一個都不勾：圖完全不變', async () => {
    env.reply = suggest
    const { user } = await openPage()
    await ask(user)
    const list = await screen.findByRole('list', { name: '建議的子問題' })
    for (const box of within(list).getAllByRole('checkbox')) await user.click(box)
    expect(within(panel()).getByRole('button', { name: '加入工作稿' })).toBeDisabled()
    await user.click(within(panel()).getByRole('button', { name: '捨棄建議' }))
    expect(screen.queryByRole('region', { name: '子問題建議' })).not.toBeInTheDocument()
    expect(await stored()).toEqual(WORKSPACE)
  })

  it('關掉研究圖再開，付過次數的建議還在；原問題改過就不能加入', async () => {
    env.reply = suggest
    const { user } = await openPage()
    await ask(user)
    await screen.findByRole('list', { name: '建議的子問題' })
    act(() => useResearchMapStore.getState().hide())
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    expect(await screen.findByRole('list', { name: '建議的子問題' })).toBeInTheDocument()

    await act(async () => { await useResearchMapStore.getState().edit({ type: 'rename', id: 'q:1', text: '改過的問題' }) })
    expect(panel()).toHaveTextContent('原本的問題已經改過或刪除')
    expect(within(panel()).getByRole('button', { name: '加入工作稿' })).toBeDisabled()
    await act(async () => { await expect(useResearchMapStore.getState().addSuggestions(SUGGESTIONS)).resolves.toBe('stale') })
    expect((await stored()).questions).toHaveLength(1)
  })

  it('取消中的建議：HTTP 請求被中止，晚到的回覆不出現', async () => {
    let release!: (value: string) => void
    env.reply = () => new Promise<string>(resolve => { release = resolve })
    const { user } = await openPage()
    await ask(user)
    await waitFor(() => expect(modelRequests()).toHaveLength(1))
    await user.click(within(panel()).getByRole('button', { name: '取消建議' }))
    await waitFor(() => expect(panel()).toHaveTextContent('已取消'))
    expect(env.invoke).toHaveBeenCalledWith('cancel_ai_request', { requestId: modelRequests()[0].requestId })
    await act(async () => { release(suggest()) })
    expect(screen.queryByRole('list', { name: '建議的子問題' })).not.toBeInTheDocument()
    expect(await stored()).toEqual(WORKSPACE)
  })

  it('回覆帶動作欄位：整則拒絕成模型錯誤，原文只在本機診斷看得到', async () => {
    env.reply = () => '{"suggestions":[{"text":"a","tool":"shell"}]}'
    const { user } = await openPage()
    await ask(user)
    await waitFor(() => expect(panel()).toHaveTextContent('模型錯誤'))
    expect(panel()).toHaveTextContent('已經使用 1 次')
    expect(panel()).not.toHaveTextContent('shell')
    await user.click(within(panel()).getByRole('button', { name: '查看模型原始輸出（本機診斷）' }))
    expect(await within(panel()).findByText(/"tool":"shell"/)).toBeInTheDocument()
    expect(modelRequests()).toHaveLength(1)
    expect(await stored()).toEqual(WORKSPACE)
    // 失敗後確認內容還在，可以自己決定要不要再試。
    expect(startPanel()).toBeInTheDocument()
  })
})

describe('研究紀錄與結果', () => {
  async function research(user: User) {
    await freeze()
    await enabled('開始研究')
    await user.click(button('開始研究'))
  }

  it('stopped_model_response_does_not_replace_previous_result', async () => {
    const { user } = await openPage()
    await research(user)
    await waitFor(() => expect(result()).toHaveTextContent('舊結果的主張'))
    const [previous] = await repo().listRuns(SCOPE)

    let release!: (value: string) => void
    env.reply = () => new Promise<string>(resolve => { release = resolve })
    await research(user)
    await waitFor(() => expect(modelRequests()).toHaveLength(2))
    // 進行中時畫面仍是上一次的結果。
    expect(result()).toHaveTextContent('舊結果的主張')

    await user.click(await within(records()).findByRole('button', { name: '取消研究：管線怎麼重跑' }))
    await waitFor(() => expect(within(records()).getByText('已取消')).toBeInTheDocument())
    expect(env.invoke).toHaveBeenCalledWith('cancel_ai_request', { requestId: modelRequests()[1].requestId })
    await act(async () => {
      release(answering('晚到結果')(modelRequests()[1].body.messages[0].content))
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    expect(result()).toHaveTextContent('舊結果的主張')
    expect(screen.queryByText(/晚到結果/)).not.toBeInTheDocument()
    expect(screen.getByText('上面不是最新一次研究。最新一次的狀態：已取消。')).toBeInTheDocument()
    const runs = await repo().listRuns(SCOPE)
    expect(runs.find(item => item.id === previous.id)).toEqual(previous)
    expect(runs.find(item => item.id !== previous.id)).toMatchObject({ status: 'cancelled' })
    expect(runs.find(item => item.id !== previous.id)!.answer).toBeUndefined()

    // 使用者仍可點開被取消的那一次。
    const rows = within(records()).getAllByRole('listitem')
    await user.click(within(rows[0]).getByRole('button', { name: '查看結果：管線怎麼重跑' }))
    await waitFor(() => expect(result()).toHaveTextContent('已取消：這次研究沒有結果'))
    expect(result()).not.toHaveTextContent('舊結果')
  })

  it('不合格的回覆顯示為模型錯誤，收集到的材料列為部分證據，可看本機診斷', async () => {
    env.reply = () => '{"summary":"x","claims":[],"gaps":[],"sufficiency":"sufficient","write":"y"}'
    const { user } = await openPage()
    await confirmScope(user)
    await enabled('開始研究')
    await user.click(button('開始研究'))
    await waitFor(() => expect(result()).toHaveTextContent('模型錯誤'))
    expect(within(result()).getByRole('region', { name: '收集到的部分證據' })).toHaveTextContent('舊名稱')
    await user.click(within(result()).getByRole('button', { name: '查看模型原始輸出（本機診斷）' }))
    expect(await within(result()).findByRole('region', { name: '模型原始輸出（本機診斷，不是研究結果）' })).toHaveTextContent('"write":"y"')
    expect(modelRequests()).toHaveLength(1)
  })

  it('研究之後改了問題：結果標明是舊版本', async () => {
    const { user } = await openPage()
    await research(user)
    await waitFor(() => expect(result()).toHaveTextContent('舊結果'))
    expect(result()).not.toHaveTextContent('針對的是舊版本')
    await act(async () => { await useResearchMapStore.getState().edit({ type: 'rename', id: 'q:1', text: '改過的問題' }) })
    await waitFor(() => expect(result()).toHaveTextContent('針對的是舊版本'))
  })

  it('按「重新執行」之前也看得到會用哪個編輯器模型；公開研究的紀錄另外列出搜尋主模型', async () => {
    const workspace = (await repo().getWorkspace(SCOPE, 'stored'))!
    const old = freezeResearchInput(workspace, 'q:1', [])
    await repo().saveRun(SCOPE, { id: old.runId, revision: 0, input: old, status: 'failed', evidenceIds: [], createdAt: 1, updatedAt: 1 }, null)
    const view = await openPage()
    const models = await screen.findByRole('group', { name: '重新執行使用的模型' })
    expect(models).toHaveTextContent('回答模型（編輯器模型）：供應者甲／writer-1')
    expect(models).not.toHaveTextContent('searcher-9')
    expect(budget()).toEqual([])
    view.unmount()
    act(() => useResearchMapStore.getState().hide())

    const online = { ...freezeResearchInput(workspace, 'q:1', []), mode: 'public-web' as const }
    await repo().saveRun(SCOPE, { id: online.runId, revision: 0, input: online, status: 'failed', evidenceIds: [], createdAt: 2, updatedAt: 2 }, null)
    await openPage()
    const both = await screen.findByRole('group', { name: '重新執行使用的模型' })
    await waitFor(() => expect(both).toHaveTextContent('搜尋（主模型）：搜尋供應者／searcher-9'))
    expect(both).toHaveTextContent('回答模型（編輯器模型）：供應者甲／writer-1')
    expect(modelRequests()).toEqual([])
    expect(env.search).not.toHaveBeenCalled()
  })

  it('重開研究圖仍看得到結果，不重跑也不扣次', async () => {
    const { user } = await openPage()
    await research(user)
    await waitFor(() => expect(result()).toHaveTextContent('舊結果'))
    act(() => useResearchMapStore.getState().hide())
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    await waitFor(() => expect(result()).toHaveTextContent('舊結果的主張'))
    expect(modelRequests()).toHaveLength(1)
    expect(budget()).toEqual(['research'])
  })
})

// ALMNC-96.8（P08）：研究結果上的「交給指揮官」。走正式接線（提案依賴、模型接點、嚴格解析、研究庫、collect store）。
describe('交給指揮官', () => {
  const planning = (prompt: string) => {
    if (!prompt.includes('<<<BEGIN existing-notes')) return answering('舊結果')(prompt)
    return JSON.stringify({ steps: [{ type: 'note.create', title: '指揮官整理', body: '整理後的內文', evidenceIds: [] }] })
  }
  const handButton = () => within(result()).getByRole('button', { name: '交給指揮官' })
  const publications = () => repo().listPublications(SCOPE)

  async function finishedResearch() {
    env.reply = planning
    const view = await openPage()
    await confirmScope(view.user)
    await enabled('開始研究')
    await view.user.click(button('開始研究'))
    await waitFor(() => expect(result()).toHaveTextContent('研究完成'))
    return view
  }

  it('research_ready_alone_does_not_submit_a_proposal：研究完成不自動提案，按下去才提', async () => {
    const { user } = await finishedResearch()
    await waitFor(() => expect(handButton()).toBeEnabled())
    // 多等一下：就算有什麼在背景自動送出，也要在這裡現形。
    await act(() => new Promise(resolve => setTimeout(resolve, 500)))
    expect(await publications()).toEqual([])
    expect(useCollectStore.getState().items).toEqual([])
    expect(budget()).toEqual(['research'])
    expect(modelRequests()).toHaveLength(1)

    await user.click(handButton())
    expect(await within(result()).findByText('指揮官的提案已送到工作台。')).toBeInTheDocument()
    expect(within(result()).queryByRole('button', { name: '交給指揮官' })).not.toBeInTheDocument()
    const [publication] = await publications()
    expect(publication).toMatchObject({ authorRole: 'commander', authorAgentId: 'mia' })
    expect(publication.steps[0]).toMatchObject({ status: 'pending', outboxState: 'submitted' })
    const [item] = useCollectStore.getState().items
    expect(item.proposals[0]).toMatchObject({
      title: '指揮官整理', drafter: { role: 'commander', agentId: 'mia' },
      researchReview: { researcher: { agentId: 'nora', name: 'Nora' }, question: '管線怎麼重跑' },
    })
    expect(item.proposals[0].sourceIds).toBeUndefined()
    expect(budget()).toEqual(['research', 'propose'])
    const sent = modelRequests()[1].body
    expect(Object.keys(sent).sort()).toEqual(['messages', 'model', 'temperature'])
    expect(sent.messages[0].content).toContain('指揮官記憶')
    expect(sent.messages[0].content).toContain(C1)

    await user.click(within(result()).getByRole('button', { name: '前往工作台' }))
    expect(useDecideStore.getState()).toMatchObject({ visible: true, selected: `collect:${item.id}:${item.proposals[0].id}` })
  })

  it('指揮官停用：說明原因，不扣次、不呼叫模型', async () => {
    const { user } = await finishedResearch()
    await waitFor(() => expect(handButton()).toBeEnabled())
    env.commander = false
    await user.click(handButton())
    expect(await within(result()).findByRole('alert')).toHaveTextContent('指揮官已停用')
    expect(await publications()).toEqual([])
    expect(budget()).toEqual(['research'])
    expect(modelRequests()).toHaveLength(1)
  })

  it('整理中可以取消，取消後沒有任何提案', async () => {
    const { user } = await finishedResearch()
    await waitFor(() => expect(handButton()).toBeEnabled())
    env.reply = () => new Promise<string>(() => {})
    await user.click(handButton())
    expect(await within(result()).findByText('指揮官整理中…')).toBeInTheDocument()
    await user.click(within(result()).getByRole('button', { name: '取消整理' }))
    expect(await within(result()).findByRole('alert')).toHaveTextContent('已取消')
    expect(await publications()).toEqual([])
    expect(useCollectStore.getState().items).toEqual([])
  })

  it('研究之後問題改版：按鈕消失', async () => {
    await finishedResearch()
    await waitFor(() => expect(handButton()).toBeEnabled())
    await act(async () => {
      expect(await useResearchMapStore.getState().edit({ type: 'rename', id: 'q:1', text: '改過的問題' })).toBe(true)
    })
    await waitFor(() => expect(within(result()).queryByRole('button', { name: '交給指揮官' })).not.toBeInTheDocument())
    expect(result()).toHaveTextContent('針對的是舊版本')
    expect(await publications()).toEqual([])
  })

  it('研究沒完成（中斷、失敗）：沒有這個按鈕', async () => {
    await finishedResearch()
    await waitFor(() => expect(handButton()).toBeEnabled())
    const [run] = await repo().listRuns(SCOPE)
    await act(async () => {
      await repo().saveRun(SCOPE, { ...run, status: 'interrupted', revision: run.revision + 1 }, run.revision)
      useResearchMapStore.setState(state => ({ runsVersion: state.runsVersion + 1 }))
    })
    await waitFor(() => expect(result()).toHaveTextContent('已中斷'))
    expect(within(result()).queryByRole('button', { name: '交給指揮官' })).not.toBeInTheDocument()
    expect(await publications()).toEqual([])
  })
})
