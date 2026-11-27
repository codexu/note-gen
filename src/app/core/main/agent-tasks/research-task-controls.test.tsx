// ALMNC-96.6（P06）：任務清單、首頁與研究頁對 research 的控制。
// 研究頁這組走真的預設接線（runtime、任務中心、執行器、研究庫 node:sqlite）；
// 只在 Tauri I/O、角色資料表和回答模型放替身。不呼叫任何真實模型或搜尋。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { agentTaskCenter, useAgentTaskStore } from '@/lib/agent-tasks'
import type { AgentTask, AgentTaskStatus } from '@/lib/agent-tasks/types'
import { freezeResearchInput } from '@/lib/research-map/freeze'
import { createResearchRepository } from '@/lib/research-map/repository'
import { researchRuntimeDeps } from '@/lib/research-map/runtime'
import type { ResearchAnswer, ResearchRun, ResearchStatus, ResearchWorkspace } from '@/lib/research-map/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { C1, M1, MOCS, N1, NOTE_PATH, noteRaw, vaultNotes } from '../research-map/research-map.test-setup'
import { ResearchMapScreen } from '../research-map/research-map-service'
import { useTaskNeeds } from '../home/cards/tasks-card'
import { AgentTasksSheet } from './agent-tasks-sheet'

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  chat: vi.fn(),
}))

vi.mock('../research-map/research-graph-canvas', () => ({ ResearchGraphCanvas: () => null }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke: async (command: string) => {
    if (command === 'inspect_research_root') return { canonicalPath: '/vault', isSymlinkAlias: false }
    throw new Error(`不該呼叫 ${command}`)
  },
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: async () => ({ get: async () => undefined }) } }))
vi.mock('@/lib/agent/runtime', () => ({ AgentRuntime: class { run = env.chat; stop() {} } }))
vi.mock('@/db/agent-tasks', () => ({ listAgentTasks: async () => [], saveAgentTask: async () => {}, deleteAgentTask: async () => {} }))
vi.mock('@/db/agents', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/agents')>(),
  listAgentSettings: async () => [{ id: 'nora', name: 'Nora', role: 'researcher', enabled: true, allowedTools: [], createdAt: 1, updatedAt: 1 }],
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
vi.mock('@/stores/article', () => ({ default: { getState: () => ({ activeFilePath: '', setActiveFilePath: vi.fn() }) } }))

const task = (id: string, kind: AgentTask['kind'], status: AgentTaskStatus): AgentTask => ({
  id, kind, title: `任務 ${id}`, prompt: id, status, drafts: [], tokens: 0, createdAt: 1, updatedAt: 1,
  ...(kind === 'research' ? { research: { vaultIdentity: 'custom:/vault', runId: id } } : {}),
})

function HomeNeeds() {
  const needs = useTaskNeeds()
  return <ul aria-label="需要你處理">{needs.map(need => <li key={need.key}>{need.text}<button type="button" onClick={need.onAction}>{need.action}</button></li>)}</ul>
}

const row = (title: string) => screen.getByText(title).parentElement!.parentElement!
const buttonsIn = (element: HTMLElement) => within(element).queryAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)

describe('任務清單與首頁', () => {
  beforeEach(() => {
    useAgentTaskStore.setState({
      sheetOpen: true, reviewTaskId: null,
      tasks: [
        task('r-interrupted', 'research', 'interrupted'),
        task('r-failed', 'research', 'failed'),
        task('r-review', 'research', 'awaiting_review'),
        task('r-running', 'research', 'running'),
        task('chat', 'chat', 'interrupted'),
      ],
    })
  })
  afterEach(() => useAgentTaskStore.setState({ tasks: [], sheetOpen: false, reviewTaskId: null }))

  it('task_sheet_and_home_resume_are_hidden_for_research：任務清單', async () => {
    renderV3(<AgentTasksSheet />)
    expect(screen.getAllByRole('button', { name: '繼續' })).toHaveLength(1)
    expect(buttonsIn(row('任務 chat'))).toEqual(['繼續', '移除'])
    expect(buttonsIn(row('任務 r-interrupted'))).toEqual(['移除'])
    expect(buttonsIn(row('任務 r-failed'))).toEqual(['移除'])
    expect(buttonsIn(row('任務 r-running'))).toEqual(['取消'])
    expect(screen.queryByRole('button', { name: '審核' })).not.toBeInTheDocument()
  })

  it('task_sheet_and_home_resume_are_hidden_for_research：指定要審 research 任務也打不開草稿審核', () => {
    useAgentTaskStore.setState({ reviewTaskId: 'r-review' })
    renderV3(<AgentTasksSheet />)
    expect(screen.queryByRole('button', { name: /收下/ })).not.toBeInTheDocument()
    expect(screen.getByText('任務 r-review')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '繼續' })).toBeInTheDocument()
  })

  it.each(['v3', 'classic'] as const)('task_sheet_and_home_resume_are_hidden_for_research：首頁（%s）', async mode => {
    const resume = vi.spyOn(agentTaskCenter, 'resume')
    const { user } = renderV3(<HomeNeeds />, { mode })
    const items = within(screen.getByRole('list', { name: '需要你處理' })).getAllByRole('listitem')
    expect(items.map(item => item.textContent)).toEqual(['任務 r-interrupted查看', '任務 r-failed查看', '任務 chat繼續'])
    useAgentTaskStore.setState({ sheetOpen: false })
    await user.click(within(items[0]).getByRole('button', { name: '查看' }))
    expect(useAgentTaskStore.getState().sheetOpen).toBe(true)
    expect(useAgentTaskStore.getState().reviewTaskId).toBeNull()
    expect(resume).not.toHaveBeenCalled()
    resume.mockRestore()
  })
})

const SCOPE = { vaultIdentity: 'custom:/vault' }
const WORKSPACE: ResearchWorkspace = {
  id: 'stored', schemaVersion: 1, scope: SCOPE, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: [{ id: 'q:1', parentRef: `c:${C1}`, text: '管線怎麼重跑', origin: 'manual' }], layout: {}, selectedMaterials: [],
}
const ANSWER: ResearchAnswer = { summary: '摘要', claims: [], gaps: [], sufficiency: 'sufficient' }
const repo = () => createResearchRepository(env.db.deps)

async function seedRun(status: ResearchStatus): Promise<ResearchRun> {
  const input = freezeResearchInput(WORKSPACE, 'q:1', [])
  const run: ResearchRun = { id: input.runId, revision: 0, input, status, evidenceIds: [], createdAt: 1, updatedAt: 1 }
  await repo().saveRun(SCOPE, run, null)
  await repo().reserveBudget(SCOPE, { requestId: input.requestId, operation: 'research' }, { day: '2026-11-27', limit: 10, now: 1 })
  return run
}
const budget = () => env.db.rows<{ request_id: string }>('select request_id from research_budget order by rowid').map(item => item.request_id)

describe('研究頁的研究紀錄', () => {
  const answer = vi.fn(async () => ANSWER)

  beforeEach(async () => {
    vi.clearAllMocks()
    env.db = createTestResearchDb()
    useResearchMapStore.setState(useResearchMapStore.getInitialState())
    useSettingStore.setState({ almanacResearchMapV1: true, workspacePath: '/vault' })
    useSettingsHydrationStore.setState({ status: 'ready' })
    useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: vaultNotes() })
    useMocStore.setState({ mocs: MOCS, overLimit: [], loaded: true })
    useAgentTaskStore.setState({ tasks: [], sheetOpen: false })
    // 正式接線用編輯器模型；這裡把回答與模型檢查換成假的。
    Object.assign(researchRuntimeDeps(), {
      answer, checkModel: async () => ({ ok: true, model: { provider: '供應者甲', model: 'writer-1' }, estimatedTokens: 1, budgetTokens: 2 }),
    })
    await repo().createWorkspace(WORKSPACE)
    await import('@/lib/agent-tasks').then(module => module.startAgentTaskCenter())
  })
  const wired = { answer: researchRuntimeDeps().answer, checkModel: researchRuntimeDeps().checkModel }
  afterEach(() => {
    Object.assign(researchRuntimeDeps(), wired)
    act(() => useResearchMapStore.getState().hide())
  })

  async function openPage() {
    const view = renderV3(<ResearchMapScreen />)
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    return view
  }
  const records = () => screen.findByRole('list', { name: '研究紀錄' })

  it('沒有研究紀錄時不顯示這一區', async () => {
    await openPage()
    await screen.findByRole('heading', { name: '文字大綱' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('list', { name: '研究紀錄' })).not.toBeInTheDocument()
  })

  it('retry_from_research_page_uses_new_run_and_budget', async () => {
    const old = await seedRun('interrupted')
    const { user } = await openPage()
    expect(within(await records()).getByText('已中斷')).toBeInTheDocument()
    // 重開研究頁本身不重跑、不扣次。
    expect(answer).not.toHaveBeenCalled()
    expect(budget()).toEqual([old.input.requestId])

    await user.click(screen.getByRole('button', { name: '重新執行：管線怎麼重跑' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: '研究紀錄' })).getByText('研究完成')).toBeInTheDocument())

    const runs = await repo().listRuns(SCOPE)
    expect(runs).toHaveLength(2)
    const next = runs.find(run => run.id !== old.id)!
    expect(next.status).toBe('ready')
    expect(next.input.requestId).not.toBe(old.input.requestId)
    expect(budget()).toEqual([old.input.requestId, next.input.requestId])
    expect(runs.find(run => run.id === old.id)).toEqual(old)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(env.chat).not.toHaveBeenCalled()
    expect(within(await records()).getAllByRole('listitem')).toHaveLength(2)
  })

  it('研究模型還沒接上時說明原因，不建 run、不扣次', async () => {
    const old = await seedRun('failed')
    researchRuntimeDeps().answer = undefined
    const { user } = await openPage()
    await user.click(await screen.findByRole('button', { name: '重新執行：管線怎麼重跑' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('研究模型還沒接上')
    expect(await repo().listRuns(SCOPE)).toHaveLength(1)
    expect(budget()).toEqual([old.input.requestId])
  })

  it('執行中的研究可以取消；取消後改成可以重新執行', async () => {
    await seedRun('cancelled')
    answer.mockImplementationOnce(() => new Promise<ResearchAnswer>(() => {}))
    const { user } = await openPage()
    await user.click(await screen.findByRole('button', { name: '重新執行：管線怎麼重跑' }))
    const cancel = await screen.findByRole('button', { name: '取消研究：管線怎麼重跑' })
    await waitFor(() => expect(within(screen.getByRole('list', { name: '研究紀錄' })).getByText('研究中')).toBeInTheDocument())
    await user.click(cancel)
    await waitFor(() => expect(screen.queryByRole('button', { name: '取消研究：管線怎麼重跑' })).not.toBeInTheDocument())
    expect(within(await records()).getAllByText('已取消')).toHaveLength(2)
    expect((await repo().listRuns(SCOPE)).map(run => run.status)).toEqual(['cancelled', 'cancelled'])
    expect(agentTaskCenter.list().find(item => item.status === 'cancelled')).toBeDefined()
  })

  it('三種語系都有研究紀錄的文字', async () => {
    await seedRun('stale')
    renderV3(<ResearchMapScreen />, { locale: 'en' })
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    expect(within(await screen.findByRole('list', { name: 'Research runs' })).getByText('Outdated (question changed)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run again: 管線怎麼重跑' })).toBeInTheDocument()
  })
})
