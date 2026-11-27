// ALMNC-96.4（P03 S5＋P04 圖形）：研究圖圖形、右側面板與版面 A 的同步行為。
// React Flow 是葉子元件，jsdom 沒有版面可量，換成只記下 props 的替身；真的畫面由瀏覽器檢查。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps, ReactNode } from 'react'
import type { ReactFlow as RealReactFlow } from '@xyflow/react'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import emitter from '@/lib/emitter'
import { createResearchRepository } from '@/lib/research-map/repository'
import type { ResearchQuestion, ResearchWorkspace } from '@/lib/research-map/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { C1, M1, MOCS, N1, NOTE_PATH, noteRaw, vaultNotes } from './research-map.test-setup'
import { ResearchMapScreen } from './research-map-service'

type FlowProps = ComponentProps<typeof RealReactFlow>

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  flow: undefined as unknown,
  fitView: vi.fn(),
  active: '',
}))

vi.mock('@xyflow/react', async () => {
  const { useState } = await import('react')
  return {
    ReactFlow: (props: { children?: ReactNode }) => {
      env.flow = props
      return <div>{props.children}</div>
    },
    ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
    Background: () => null,
    Handle: () => null,
    Position: { Top: 'top', Bottom: 'bottom' },
    useNodesState: <T,>(initial: T[]) => {
      const [nodes, setNodes] = useState(initial)
      return [nodes, setNodes, () => {}]
    },
    useReactFlow: () => ({ fitView: env.fitView }),
  }
})
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(async () => ({ canonicalPath: '/vault', isSymlinkAlias: false })),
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
    executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) => env.db.deps.executeRecordTransaction(statements),
  },
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => [{ id: N1, kind: 'N', path: NOTE_PATH }] }))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => path === NOTE_PATH ? noteRaw(N1, '舊名稱') : null,
  revealInFileTree: async () => {},
}))
vi.mock('@/stores/article', () => ({
  default: { getState: () => ({ activeFilePath: env.active, setActiveFilePath: async (path: string) => { env.active = path } }) },
}))

const SCOPE = { vaultIdentity: 'custom:/vault' }
const NOTE_NODE = `c:${C1}/n:${N1}`
const q = (id: string, parentRef: ResearchQuestion['parentRef'], text: string): ResearchQuestion => ({ id, parentRef, text, origin: 'manual' })
const QUESTIONS = [q('q:1', `c:${C1}`, '管線怎麼重跑'), q('q:2', 'q:1', '重跑會不會重複寫入')]
const repo = () => createResearchRepository(env.db.deps)
const seed = (over: Partial<ResearchWorkspace> = {}) => repo().createWorkspace({
  id: 'stored', schemaVersion: 1, scope: SCOPE, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: QUESTIONS, layout: {}, selectedMaterials: [], ...over,
})
const stored = async () => (await repo().getWorkspace(SCOPE, 'stored'))!
const showEditor = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  env.db = createTestResearchDb()
  env.flow = undefined
  env.active = ''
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
  await waitFor(() => expect(env.flow).toBeDefined())
  return view
}

const flow = () => env.flow as FlowProps
const flowNode = (id: string) => {
  const found = flow().nodes?.find(node => node.id === id)
  if (!found) throw new Error(`圖上沒有 ${id}`)
  return found
}
const clickNode = (id: string) => act(() => { flow().onNodeClick!({} as never, flowNode(id) as never) })
const dragNode = (id: string, position: { x: number, y: number }) =>
  act(async () => { flow().onNodeDragStop!({} as never, { ...flowNode(id), position } as never, []) })

const inspector = () => screen.getByRole('region', { name: '選定節點' })
const outline = () => screen.getByRole('list', { name: '研究大綱' })
const item = (name: string) => within(outline()).getByRole('button', { name })
const action = (name: string) => within(within(inspector()).getByRole('group', { name: '研究編輯' })).getByRole('button', { name })
const saved = () => waitFor(() => {
  expect(screen.queryByText('儲存中…')).not.toBeInTheDocument()
  expect(screen.queryByText(/未儲存/)).not.toBeInTheDocument()
})

describe('研究圖圖形', () => {
  it('開啟時的視角由 initialViewport 決定，不縮到看不清', async () => {
    await seed()
    await openPage()
    const setViewport = vi.fn()

    act(() => { flow().onInit!({ setViewport } as never) })

    // jsdom 量不到畫布，退回原寸；實際尺寸下的縮放由 flow.test 與瀏覽器檢查。
    expect(setViewport).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, zoom: 1 })
    expect(flow().fitView).toBeUndefined()
  })

  it('唯讀的圖：不能連線、不能刪除、不進鍵盤停靠點；只能拖曳定位', async () => {
    await seed()
    await openPage()

    expect(flow()).toMatchObject({
      nodesDraggable: true, nodesConnectable: false, edgesReconnectable: false, elementsSelectable: false,
      nodesFocusable: false, edgesFocusable: false, deleteKeyCode: null,
    })
    expect(flow().onConnect).toBeUndefined()
    expect(flow().nodes?.map(node => node.id).sort()).toEqual([`c:${C1}`, NOTE_NODE, `m:${M1}`, 'q:1', 'q:2'].sort())
    const edges = flow().edges!
    expect(edges.find(edge => edge.target === NOTE_NODE)?.style?.strokeDasharray).toBeTruthy()
    expect(edges.find(edge => edge.target === 'q:2')?.style?.strokeDasharray).toBeFalsy()
    expect(screen.getByRole('region', { name: '問題與材料' })).toHaveTextContent('虛線卡是引用材料')
  })

  it('拖曳節點寫下使用者位置，重開後保留；沒有移動就不寫', async () => {
    await seed()
    await openPage()

    await dragNode('q:2', flowNode('q:2').position)
    await saved()
    expect((await stored()).revision).toBe(0)

    await dragNode('q:2', { x: 321.4, y: 654.6 })
    await saved()
    expect((await stored()).layout).toEqual({ 'q:2': { x: 321, y: 655, collapsed: false } })

    act(() => useResearchMapStore.getState().hide())
    act(() => useResearchMapStore.setState(useResearchMapStore.getInitialState()))
    env.flow = undefined
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    await waitFor(() => expect(flowNode('q:2').position).toEqual({ x: 321, y: 655 }))
  })

  it('折疊只寫 collapsed：沒拖過的節點不留座標，拖過的保留原座標', async () => {
    await seed()
    const { user } = await openPage()

    await user.click(item('收合「管線怎麼重跑」'))
    await saved()
    expect((await stored()).layout).toEqual({ 'q:1': { collapsed: true } })
    expect(flow().nodes?.some(node => node.id === 'q:2')).toBe(false)
    await user.click(item('展開「管線怎麼重跑」'))
    await saved()
    expect((await stored()).layout).toEqual({ 'q:1': { collapsed: false } })

    await dragNode('q:1', { x: 10, y: 20 })
    await user.click(item('收合「管線怎麼重跑」'))
    await saved()
    expect((await stored()).layout).toEqual({ 'q:1': { x: 10, y: 20, collapsed: true } })
    expect(flowNode('q:1').position).toEqual({ x: 10, y: 20 })
  })

  it('筆記節點也能定位', async () => {
    await seed()
    await openPage()

    await dragNode(NOTE_NODE, { x: 7, y: 8 })
    await saved()

    expect((await stored()).layout[NOTE_NODE]).toEqual({ x: 7, y: 8, collapsed: false })
  })

  it('拖曳存檔失敗時位置留在畫面上，並顯示未儲存', async () => {
    await seed()
    await openPage()
    env.db.fail.statement = () => 'disk I/O error'

    await dragNode('q:2', { x: 100, y: 100 })

    expect(await screen.findByRole('alert')).toHaveTextContent('未儲存')
    expect(flowNode('q:2').position).toEqual({ x: 100, y: 100 })
    expect((await stored()).layout).toEqual({})
  })

  it('唯讀稿不能拖曳，展開收合只改畫面', async () => {
    await seed({ layout: { 'q:1': { collapsed: true } } })
    await repo().freezeWorkspace(SCOPE, 'stored', { reason: 'version-mismatch', mismatches: [{ id: M1, expected: 'a', actual: 'b' }], detectedAt: 2 }, 0)
    const { user } = await openPage()

    expect(flow().nodesDraggable).toBe(false)
    await dragNode('q:1', { x: 1, y: 1 })
    await user.click(item('展開「管線怎麼重跑」'))

    expect(flow().nodes?.some(node => node.id === 'q:2')).toBe(true)
    expect((await stored()).layout).toEqual({ 'q:1': { collapsed: true } })
  })

  it('顯示全部與定位選取', async () => {
    await seed()
    const { user } = await openPage()
    const pane = screen.getByRole('region', { name: '問題與材料' })
    expect(within(pane).getByRole('button', { name: '定位選取' })).toBeDisabled()

    await user.click(within(pane).getByRole('button', { name: '顯示全部' }))
    expect(env.fitView).toHaveBeenLastCalledWith(expect.not.objectContaining({ nodes: expect.anything() }))
    clickNode('q:2')
    await user.click(within(pane).getByRole('button', { name: '定位選取' }))
    expect(env.fitView).toHaveBeenLastCalledWith(expect.objectContaining({ nodes: [{ id: 'q:2' }] }))
  })
})

describe('重設位置', () => {
  const reset = () => within(inspector()).queryByRole('button', { name: '重設位置' })
  // 要點的時候用 get：找不到就直接報錯（userEvent.click(null) 不會報錯，會點在上一次的位置）。
  const resetButton = () => within(inspector()).getByRole('button', { name: '重設位置' })

  it('只有拖曳過的節點才有「重設位置」', async () => {
    await seed({ layout: { 'q:1': { collapsed: true } } })
    await openPage()
    expect(reset()).not.toBeInTheDocument()

    clickNode('q:1')
    expect(reset()).not.toBeInTheDocument()
    clickNode(`c:${C1}`)
    expect(reset()).not.toBeInTheDocument()

    await dragNode(`c:${C1}`, { x: 40, y: 50 })
    await saved()
    expect(reset()).toBeEnabled()
    clickNode('q:1')
    expect(reset()).not.toBeInTheDocument()
  })

  it('清掉座標、保留折疊狀態，節點回到自動位置，重開後仍是如此', async () => {
    await seed()
    const { user } = await openPage()
    const auto = flowNode('q:1').position
    await dragNode('q:1', { x: 900, y: 700 })
    await user.click(item('收合「管線怎麼重跑」'))
    await saved()
    expect((await stored()).layout['q:1']).toEqual({ x: 900, y: 700, collapsed: true })
    clickNode('q:1')

    await user.click(resetButton())
    await saved()

    expect((await stored()).layout['q:1']).toStrictEqual({ collapsed: true })
    // 折疊中只有自己，沒有下層可以置中，所以和展開時的自動位置同一列即可。
    expect(flowNode('q:1').position.y).toBe(auto.y)
    expect(flowNode('q:1').position).not.toEqual({ x: 900, y: 700 })
    expect(reset()).not.toBeInTheDocument()
    expect(flow().nodes?.some(node => node.id === 'q:2')).toBe(false)

    act(() => useResearchMapStore.getState().hide())
    act(() => useResearchMapStore.setState(useResearchMapStore.getInitialState()))
    env.flow = undefined
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    await waitFor(() => expect(flowNode('q:1').position.y).toBe(auto.y))
    expect((await stored()).layout['q:1']).toStrictEqual({ collapsed: true })
  })

  it('只用鍵盤可以重設，焦點留在動作列', async () => {
    await seed({ layout: { 'q:2': { x: 12, y: 34, collapsed: false } } })
    const { user } = await openPage()
    act(() => item('問題 重跑會不會重複寫入').focus())
    await user.keyboard('{Enter}')
    const reached = new Set<Element>()
    for (let step = 0; step < 60; step += 1) {
      await user.tab()
      if (document.activeElement) reached.add(document.activeElement)
    }
    expect(reached).toContain(reset())

    act(() => resetButton().focus())
    await user.keyboard('{Enter}')
    await saved()

    expect((await stored()).layout['q:2']).toStrictEqual({ collapsed: false })
    expect(within(inspector()).getByRole('group', { name: '研究編輯' })).toHaveFocus()
  })

  it('唯讀稿的「重設位置」停用，不寫入', async () => {
    await seed({ layout: { 'q:1': { x: 1, y: 2, collapsed: false } } })
    await repo().freezeWorkspace(SCOPE, 'stored', { reason: 'version-mismatch', mismatches: [{ id: M1, expected: 'a', actual: 'b' }], detectedAt: 2 }, 0)
    const { user } = await openPage()
    clickNode('q:1')

    expect(reset()).toBeDisabled()
    await user.click(resetButton())

    expect((await stored()).layout['q:1']).toEqual({ x: 1, y: 2, collapsed: false })
  })
})

describe('右側面板與選取同步', () => {
  it('圖、大綱、右側面板共用同一個選取', async () => {
    await seed()
    const { user } = await openPage()
    expect(inspector()).toHaveTextContent('在圖上或大綱選一個節點')

    clickNode('q:2')

    expect(within(inspector()).getByRole('heading', { name: '重跑會不會重複寫入' })).toBeInTheDocument()
    expect(inspector()).toHaveTextContent('問題')
    expect(item('問題 重跑會不會重複寫入')).toHaveAttribute('aria-current', 'true')
    expect(flowNode('q:2').data).toMatchObject({ selected: true })

    await user.click(item('章節 資料工程的章節'))
    expect(within(inspector()).getByRole('heading', { name: '資料工程的章節' })).toBeInTheDocument()
    expect(inspector()).toHaveTextContent('章節')
    expect(flowNode(`c:${C1}`).data).toMatchObject({ selected: true })
    expect(flowNode('q:2').data).toMatchObject({ selected: false })
  })

  it('點圖上的筆記只選取，不離開研究圖；「開原筆記」才開', async () => {
    await seed()
    const { user } = await openPage()

    clickNode(NOTE_NODE)

    expect(showEditor).not.toHaveBeenCalled()
    expect(env.active).toBe('')
    expect(inspector()).toHaveTextContent('筆記')
    await user.click(action('開原筆記'))
    await waitFor(() => expect(showEditor).toHaveBeenCalledOnce())
    expect(env.active).toBe(NOTE_PATH)
  })

  it('只有筆記有「開原筆記」；各類節點的可用動作不同', async () => {
    await seed()
    await openPage()

    clickNode('q:1')
    expect(within(inspector()).queryByRole('button', { name: '開原筆記' })).not.toBeInTheDocument()
    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(action(name)).toBeEnabled()

    clickNode(NOTE_NODE)
    expect(action('開原筆記')).toBeEnabled()
    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(action(name)).toBeDisabled()
  })

  it('在右側面板新增子問題與改名，圖和大綱一起更新', async () => {
    await seed()
    const { user } = await openPage()
    clickNode('q:2')

    await user.click(action('新增子問題'))
    await user.type(screen.getByRole('textbox', { name: '子問題內容' }), '從面板加的{Enter}')
    await saved()

    expect(item('問題 從面板加的')).toBeInTheDocument()
    expect(flow().nodes?.map(node => (node.data as { title: string }).title)).toContain('從面板加的')

    await user.click(action('改名'))
    await user.clear(screen.getByRole('textbox', { name: '問題內容' }))
    await user.type(screen.getByRole('textbox', { name: '問題內容' }), '改過名的{Enter}')
    await saved()
    expect(within(inspector()).getByRole('heading', { name: '改過名的' })).toBeInTheDocument()
    expect(flowNode('q:2').data).toMatchObject({ title: '改過名的' })
  })

  it('來源選取從右側面板進入', async () => {
    await seed()
    const { user } = await openPage()
    clickNode('q:1')

    await user.click(action('選擇來源'))

    expect(await screen.findByRole('dialog', { name: '選擇研究來源' })).toBeInTheDocument()
  })

  it('圖形不是唯一入口：只用鍵盤和大綱就能選取、看到面板、操作', async () => {
    await seed()
    const { user } = await openPage()

    act(() => item('問題 管線怎麼重跑').focus())
    await user.keyboard('{Enter}')

    expect(within(inspector()).getByRole('heading', { name: '管線怎麼重跑' })).toBeInTheDocument()
    const reached = new Set<Element>()
    for (let step = 0; step < 60; step += 1) {
      await user.tab()
      if (document.activeElement) reached.add(document.activeElement)
    }
    for (const name of ['新增子問題', '改名', '移動', '刪除分支', '選擇來源']) expect(reached).toContain(action(name))
  })

  it('版面 A：圖形區和右側面板各自獨立，大綱在右側面板裡', async () => {
    await seed()
    await openPage()

    const side = screen.getByRole('complementary', { name: '節點與大綱' })
    expect(side).toContainElement(inspector())
    expect(side).toContainElement(outline())
    expect(side).not.toContainElement(screen.getByRole('region', { name: '問題與材料' }))
    const draftBar = screen.getByRole('group', { name: '研究工作稿' })
    expect(within(draftBar).getAllByRole('button').map(button => button.textContent)).toEqual(['匯出備份', '匯入備份'])
  })
})
