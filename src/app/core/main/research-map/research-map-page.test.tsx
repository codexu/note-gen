// ALMNC-96.3（P03）：研究圖頁面——文字大綱、問題清單、錯誤重試、依 N 開原筆記。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import emitter from '@/lib/emitter'
import { createResearchRepository } from '@/lib/research-map/repository'
import type { ResearchQuestion, ResearchWorkspace } from '@/lib/research-map/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { C1, M1, M2, MOCS, N1, NOTE_PATH, noteRaw, vaultNotes } from './research-map.test-setup'
import { ResearchMapScreen } from './research-map-service'

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  rows: [] as Array<{ id: string, kind: string, path: string }>,
  files: new Map<string, string>(),
  alias: false,
  active: '',
  reveal: vi.fn<(path: string) => Promise<void>>(async () => {}),
  setActiveFilePath: vi.fn(),
}))

// React Flow 需要真的版面；這裡驗的是大綱與面板，圖形另有 research-graph.test.tsx。
vi.mock('./research-graph-canvas', () => ({ ResearchGraphCanvas: () => null }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(async () => ({ canonicalPath: '/vault', isSymlinkAlias: env.alias })),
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
    executeRecordTransaction: () => { throw new Error('研究圖只讀，不該寫入') },
  },
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => env.rows }))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => env.files.get(path) ?? null,
  revealInFileTree: env.reveal,
}))
vi.mock('@/stores/article', () => ({
  default: { getState: () => ({ activeFilePath: env.active, setActiveFilePath: env.setActiveFilePath }) },
}))

const RENAMED = '30 筆記/新名稱.md'
const q = (id: string, parentRef: ResearchQuestion['parentRef'], text: string): ResearchQuestion => ({ id, parentRef, text, origin: 'manual' })
const QUESTIONS = [
  q('q:1', `c:${C1}`, '管線怎麼重跑'),
  q('q:2', 'q:1', '重跑會不會重複寫入'),
  q('q:3', 'q:gone', '上層被刪掉的問題'),
  q('q:4', 'q:5', '互為上層甲'),
  q('q:5', 'q:4', '互為上層乙'),
  q('q:6', 'q:6', '自己當上層'),
  q('q:7', 'q:3', '懸空問題的子問題'),
]

async function seedWorkspace(over: Partial<ResearchWorkspace> = {}) {
  await createResearchRepository(env.db.deps).createWorkspace({
    id: 'stored', schemaVersion: 1, scope: { vaultIdentity: 'custom:/vault' }, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
    questions: QUESTIONS, layout: {}, selectedMaterials: [], ...over,
  })
}

const showEditor = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  env.db = createTestResearchDb()
  env.rows = [{ id: N1, kind: 'N', path: NOTE_PATH }]
  env.files = new Map([[NOTE_PATH, noteRaw(N1, '舊名稱')]])
  env.alias = false
  env.active = ''
  env.setActiveFilePath.mockImplementation(async (path: string) => { env.active = path })
  emitter.on('show-editor', showEditor)
  useResearchMapStore.setState(useResearchMapStore.getInitialState())
  useSettingStore.setState({ almanacResearchMapV1: true, workspacePath: '/vault' })
  useSettingsHydrationStore.setState({ status: 'ready' })
  useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: vaultNotes() })
  useMocStore.setState({ mocs: MOCS, overLimit: [], loaded: true })
})

afterEach(() => {
  emitter.off('show-editor', showEditor)
  act(() => useResearchMapStore.getState().hide())
})

async function openPage() {
  const view = renderV3(<ResearchMapScreen />)
  await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
  return view
}

const outline = () => screen.getByRole('list', { name: '研究大綱' })
const noteButton = () => within(outline()).getByRole('button', { name: /舊名稱/ })

describe('研究圖文字大綱', () => {
  it('outline_exposes_the_same_questions_to_keyboard_users', async () => {
    await seedWorkspace()
    const { user } = await openPage()

    const view = useResearchMapStore.getState().view
    if (view.status !== 'ready') throw new Error('沒有載入成功')
    const questions = view.data.graph.nodes.filter(node => node.kind === 'question')
    expect(questions).toHaveLength(QUESTIONS.length)
    // 大綱和圖吃同一份 graph：每個問題剛好一個原生按鈕，循環與懸空的也在。
    for (const node of questions) {
      expect(within(outline()).getAllByRole('button', { name: `問題 ${node.title}` })).toHaveLength(1)
    }
    expect(screen.queryByRole('tree')).not.toBeInTheDocument()

    const reached = new Set<Element>()
    for (let step = 0; step < 40; step += 1) {
      await user.tab()
      if (document.activeElement) reached.add(document.activeElement)
    }
    for (const button of within(outline()).getAllByRole('button')) expect(reached).toContain(button)

    const child = within(outline()).getByRole('button', { name: '問題 重跑會不會重複寫入' })
    act(() => child.focus())
    await user.keyboard('{Enter}')
    expect(child).toHaveAttribute('aria-current', 'true')
    const parent = within(outline()).getByRole('button', { name: '問題 管線怎麼重跑' })
    act(() => parent.focus())
    await user.keyboard(' ')
    expect(parent).toHaveAttribute('aria-current', 'true')
    expect(child).not.toHaveAttribute('aria-current')
    expect(useResearchMapStore.getState().selectedId).toBe('q:1')
  })

  it('依父子關係巢狀排列，上層對不上的另列一組', async () => {
    await seedWorkspace()
    await openPage()

    const childrenOfFirst = screen.getByRole('list', { name: '「管線怎麼重跑」的下層' })
    expect(within(childrenOfFirst).getByRole('button', { name: '問題 重跑會不會重複寫入' })).toBeInTheDocument()
    const unplaced = screen.getByRole('list', { name: '上層對不上的項目' })
    for (const name of ['上層被刪掉的問題', '懸空問題的子問題', '互為上層甲', '互為上層乙', '自己當上層']) {
      expect(within(unplaced).getByRole('button', { name: `問題 ${name}` })).toBeInTheDocument()
    }
    expect(within(screen.getByRole('list', { name: '「上層被刪掉的問題」的下層' })).getByRole('button', { name: '問題 懸空問題的子問題' })).toBeInTheDocument()
  })

  it('問題清單列出 graph.problems', async () => {
    await seedWorkspace()
    await openPage()

    const problems = screen.getByRole('list', { name: '問題清單' })
    expect(within(problems).getByText('「上層被刪掉的問題」找不到上層')).toBeInTheDocument()
    expect(within(problems).getByText('「自己當上層」的上層繞成一圈')).toBeInTheDocument()
    const view = useResearchMapStore.getState().view
    if (view.status !== 'ready') throw new Error('沒有載入成功')
    expect(within(problems).getAllByRole('listitem')).toHaveLength(view.data.graph.problems.length)
  })

  it('連不到的收錄與沒有章節編號都列進問題清單', async () => {
    const { parseMoc } = await import('@/lib/moc/parse')
    useMocStore.setState({ mocs: [parseMoc(`---\nid: ${M1}\nkind: domain\ntitle: 資料工程\n---\n## ③ 章節\n### 沒編號\n- [[${N1}]] ── 有\n- [[不存在的筆記]] ── 無\n`, MOCS[0].path)] })
    await openPage()

    const problems = screen.getByRole('list', { name: '問題清單' })
    expect(within(problems).getByText('找不到筆記「不存在的筆記」')).toBeInTheDocument()
    expect(within(problems).getByText('章節「沒編號」沒有章節編號，改名後位置可能對不上')).toBeInTheDocument()
  })

  it('凍結稿顯示唯讀衝突提示', async () => {
    await seedWorkspace()
    env.db.sqlite.exec(`update research_workspaces set payload = json_set(payload, '$.conflict', json('{"reason":"version-mismatch","mismatches":[],"detectedAt":1}'))`)
    await openPage()

    expect(screen.getByRole('status')).toHaveTextContent('和目前的筆記版本對不上，只能唯讀檢視')
  })

  it('真的沒有章節、收錄與問題才顯示空狀態', async () => {
    const { parseMoc } = await import('@/lib/moc/parse')
    useMocStore.setState({ mocs: [parseMoc(`---\nid: ${M1}\nkind: domain\ntitle: 資料工程\n---\n## ③ 章節\n`, MOCS[0].path)] })
    await openPage()

    expect(screen.getByText('這個領域還沒有章節、收錄或問題。')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('研究圖載入失敗', () => {
  const expectFailure = (message: string) => {
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: '重試' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '研究大綱' })).not.toBeInTheDocument()
    expect(screen.queryByText('這個領域還沒有章節、收錄或問題。')).not.toBeInTheDocument()
  }

  it('loading_failure_shows_retry_not_empty_success', async () => {
    env.db.fail.select = () => 'database is locked'
    const { user } = await openPage()
    expectFailure('讀不到研究工作稿')

    env.db.fail.select = undefined
    await user.click(screen.getByRole('button', { name: '重試' }))

    await waitFor(() => expect(noteButton()).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['收錄一則都解不到', () => { env.rows = [] }, '收錄的筆記一則都定位不到'],
    ['MOC 重建失敗', () => useMocStore.setState({ mocs: [], loaded: true }), '讀不到這個領域的 MOC'],
    ['筆記庫路徑是 alias', () => { env.alias = true }, '筆記庫路徑是替身或符號連結'],
    ['索引還沒好', () => useVaultIndexStore.setState({ status: 'scanning' }), '筆記索引還沒準備好'],
  ])('%s 時分原因說明並可重試', async (_name, arrange, message) => {
    arrange()
    await openPage()

    expectFailure(message)
  })

  it('重試後焦點留在頁面裡，Escape 仍能返回', async () => {
    env.alias = true
    const { user } = await openPage()
    env.alias = false
    await user.click(screen.getByRole('button', { name: '重試' }))
    await waitFor(() => expect(noteButton()).toBeInTheDocument())

    expect(screen.getByRole('region', { name: '研究圖' })).toContainElement(document.activeElement as HTMLElement)
  })
})

describe('研究圖開原筆記', () => {
  it('linked_note_opens_by_identity_after_rename', async () => {
    const { user } = await openPage()
    // 載入之後筆記改名；原路徑被另一則筆記拿去用。
    env.rows = [{ id: N1, kind: 'N', path: RENAMED }, { id: 'N-20261127-100000-WXYZ', kind: 'N', path: NOTE_PATH }]
    env.files = new Map([[RENAMED, noteRaw(N1, '新名稱')], [NOTE_PATH, noteRaw('N-20261127-100000-WXYZ', '冒名者')]])

    await user.click(noteButton())

    await waitFor(() => expect(showEditor).toHaveBeenCalledOnce())
    expect(env.reveal).toHaveBeenCalledWith(RENAMED)
    expect(env.setActiveFilePath).toHaveBeenCalledExactlyOnceWith(RENAMED, true, { createIfMissing: false })
    expect(env.active).toBe(RENAMED)
  })

  it('定位不到時說明並可重試，不碰檔案樹', async () => {
    const { user } = await openPage()
    env.rows = []

    await user.click(noteButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('無法定位這則筆記')
    expect(env.reveal).not.toHaveBeenCalled()
    expect(env.setActiveFilePath).not.toHaveBeenCalled()
    expect(showEditor).not.toHaveBeenCalled()

    env.rows = [{ id: N1, kind: 'N', path: NOTE_PATH }]
    await user.click(screen.getByRole('button', { name: '重試' }))

    await waitFor(() => expect(showEditor).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('open_note_is_cancelled_when_the_domain_changes_while_revealing', async () => {
    let release!: () => void
    env.reveal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const { user } = await openPage()
    await user.click(noteButton())
    await waitFor(() => expect(env.reveal).toHaveBeenCalledOnce())

    // 研究圖仍然開著，但換成另一個領域。
    await act(() => openResearchMap({ mocId: M2, originDomainId: M2 }))
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 30)) })

    expect(env.setActiveFilePath).not.toHaveBeenCalled()
    expect(showEditor).not.toHaveBeenCalled()
  })

  it('編輯器沒有切過去時顯示打不開', async () => {
    env.setActiveFilePath.mockImplementation(async () => {})
    const { user } = await openPage()

    await user.click(noteButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('打不開這則筆記')
    expect(showEditor).not.toHaveBeenCalled()
  })
})
