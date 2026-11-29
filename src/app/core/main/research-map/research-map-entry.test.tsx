// ALMNC-96.3（P03）：領域頁的研究圖入口、覆蓋層互斥與返回。
// 用真的 HomeService 掛覆蓋層（無關的頁面換成空元件），接線漏掉任何一處這裡就會失敗。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { useUiModeStore } from '@/lib/fork-ui'
import { useDomainPage, showDomainPage } from '@/lib/sidebar-v3/domain-page'
import { useKnowledgeOverlay } from '@/lib/sidebar-v3/knowledge'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import useHomeStore from '@/stores/home'
import useArticleStore from '@/stores/article'
import { openResearchMap, useResearchMapStore } from '@/stores/research-map'
import { M1, M2, MOCS, NOTE_PATH, vaultNotes } from './research-map.test-setup'

const env = vi.hoisted(() => ({ tauri: true, mobile: false, db: undefined as unknown as TestResearchDb }))

// React Flow 需要真的版面；這裡驗的是大綱與面板，圖形另有 research-graph.test.tsx。
vi.mock('./research-graph-canvas', () => ({ ResearchGraphCanvas: () => null }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => env.tauri, isMobileDevice: () => env.mobile }))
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
    executeRecordTransaction: () => { throw new Error('研究圖只讀，不該寫入') },
  },
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => [{ id: 'N-20261127-100000-ABCD', kind: 'N', path: '30 筆記/舊名稱.md' }] }))
vi.mock('@/db/v3-domains', () => ({ listDomains: async () => [] }))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => path === '30 筆記/舊名稱.md' ? '---\nid: N-20261127-100000-ABCD\ntitle: 舊名稱\n---\n' : null,
  revealInFileTree: vi.fn(async () => {}),
}))
vi.mock('@/stores/article', async () => {
  const { create } = await import('zustand')
  return { default: create(set => ({ activeFilePath: '', activeTabId: '', setActiveFilePath: async (activeFilePath: string) => set({ activeFilePath }) })) }
})

// 整理頁與 HomeService 其他很重、和這裡無關的葉子元件。
vi.mock('../canvas/canvas-sidebar', () => ({ CanvasActions: () => null, CanvasSidebar: () => null }))
vi.mock('../editor/markdown/outline', () => ({ Outline: () => null }))
vi.mock('../note-tags/note-tags-sidebar', () => ({ default: () => null }))
vi.mock('../timeline/timeline-sidebar', () => ({ TimelineSidebar: () => null }))
vi.mock('@/components/plugins/plugin-view-surface', () => ({ PluginViewSurface: () => null }))
vi.mock('../sidebar-v3/use-vault-name', () => ({ useVaultName: () => 'MyVault' }))
vi.mock('../sidebar-v3/use-knowledge-tabs', () => ({
  useKnowledgeTabs: () => ['timeline', 'domains'].map(id => ({ id, kind: 'builtin' as const })),
}))
vi.mock('../sidebar-v3/section-tabs', () => ({ KnowledgeTabs: () => null }))
vi.mock('../week/slot-service', () => ({ SlotService: () => null }))
vi.mock('../review/review-service', () => ({ ReviewService: () => null }))
vi.mock('../week/week-screen', () => ({ WeekScreen: () => null }))
vi.mock('../collect/collect-screen', () => ({ CollectScreen: () => null }))
vi.mock('../decide/decide-screen', () => ({ DecideScreen: () => null }))
vi.mock('../inbox/inbox-screen', () => ({ InboxScreen: () => null }))
vi.mock('../prompt-library/prompt-library-screen', () => ({ PromptLibraryScreen: () => null }))
vi.mock('../threads/threads-screen', () => ({ ThreadsScreen: () => null }))
vi.mock('../home/home-cards', () => ({ HOME_CARDS: [] }))
vi.mock('../home/home-screen', () => ({ HomeScreen: () => null }))
vi.mock('../home/cards/footprint-card', () => ({ ActivityTracker: () => null }))
vi.mock('../home/cards/report-card', () => ({ ReportService: () => null }))
vi.mock('../home/cards/report-drawer', () => ({ ReportDrawer: () => null }))

const { HomeService } = await import('../home/home-service')
const { DomainsTab } = await import('../sidebar-v3/domains-tab')

// jsdom 沒有版面，scrollTop 永遠是 0；換成可以寫入的版本才驗得到閱讀位置。
const scrollTops = new WeakMap<Element, number>()
const originalScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) { return scrollTops.get(this) ?? 0 },
    set(this: Element, value: number) { scrollTops.set(this, value) },
  })
})
afterAll(() => { if (originalScrollTop) Object.defineProperty(Element.prototype, 'scrollTop', originalScrollTop) })

const initialHome = useHomeStore.getState()

beforeEach(() => {
  Object.assign(env, { tauri: true, mobile: false, db: createTestResearchDb() })
  useHomeStore.setState({ ...initialHome, visible: false, init: async () => {} })
  useDomainPage.setState({ domainId: null })
  useKnowledgeOverlay.setState({ visible: false, tab: 'timeline' })
  useResearchMapStore.setState(useResearchMapStore.getInitialState())
  useSettingStore.setState({ almanacResearchMapV1: true, workspacePath: '/vault' })
  useSettingsHydrationStore.setState({ status: 'ready' })
  useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: vaultNotes() })
  useMocStore.setState({ mocs: MOCS, overLimit: [], loaded: true })
})

afterEach(() => {
  act(() => {
    useResearchMapStore.getState().hide()
    useKnowledgeOverlay.getState().hide()
  })
})

const entry = () => screen.queryByRole('button', { name: '研究圖' })
const researchPage = () => screen.queryByRole('region', { name: '研究圖' })

async function renderDomain(domainId: string) {
  const view = renderV3(<HomeService />)
  act(() => showDomainPage(domainId))
  await screen.findByRole('article')
  return view
}

describe('研究圖入口', () => {
  it('research_entry_is_hidden_in_classic_or_flag_off', async () => {
    useDomainPage.setState({ domainId: M1 })
    const classic = renderV3(<DomainsTab />, { mode: 'classic' })
    await screen.findByRole('article', { name: '資料工程' })
    expect(entry()).not.toBeInTheDocument()
    classic.unmount()

    useSettingStore.setState({ almanacResearchMapV1: false })
    const off = renderV3(<DomainsTab />)
    await screen.findByRole('article', { name: '資料工程' })
    expect(entry()).not.toBeInTheDocument()
    await act(() => openResearchMap({ mocId: M1, originDomainId: M1 }))
    expect(useResearchMapStore.getState().visible).toBe(false)

    // 正向對照：同一頁只要旗標打開就出現。
    act(() => useSettingStore.setState({ almanacResearchMapV1: true }))
    expect(entry()).toBeInTheDocument()
    off.unmount()
  })

  it.each([
    ['行動裝置', { mobile: true }],
    ['純瀏覽器', { tauri: false }],
  ])('%s 不出現入口', async (_name, change) => {
    Object.assign(env, change)
    useDomainPage.setState({ domainId: M1 })
    renderV3(<DomainsTab />)
    await screen.findByRole('article', { name: '資料工程' })

    expect(entry()).not.toBeInTheDocument()
  })

  it.each([
    ['沒有 M 編號', { id: undefined }],
    ['沒有路徑', { path: undefined }],
    ['不是 MOC', { isMoc: false }],
  ])('MOC %s 的領域不出現入口', async (_name, change) => {
    useMocStore.setState({ mocs: [{ ...MOCS[0], ...change }] })
    showDomainPageDirectly()
    renderV3(<DomainsTab />)
    await screen.findByRole('article', { name: '資料工程' })

    expect(entry()).not.toBeInTheDocument()

    function showDomainPageDirectly() {
      useDomainPage.setState({ domainId: 'id' in change ? `moc:${MOCS[0].path}` : M1 })
    }
  })

  it('opens_selected_moc_and_returns_to_same_domain', async () => {
    const { user } = await renderDomain(M2)
    const scroller = screen.getByRole('article', { name: '工業工程' }).parentElement!
    scroller.scrollTop = 320

    await user.click(screen.getByRole('button', { name: '研究圖' }))

    const page = await screen.findByRole('region', { name: '研究圖' })
    expect(await within(page).findByRole('button', { name: '章節 工業工程的章節' })).toBeInTheDocument()
    expect(within(page).queryByRole('button', { name: '章節 資料工程的章節' })).not.toBeInTheDocument()
    // 覆蓋層一次只開一個：整理頁收起。
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(useResearchMapStore.getState()).toMatchObject({ mocId: M2, originDomainId: M2 })

    await user.click(within(page).getByRole('button', { name: '回到領域' }))

    const detail = await screen.findByRole('article', { name: '工業工程' })
    expect(researchPage()).not.toBeInTheDocument()
    expect(useDomainPage.getState().domainId).toBe(M2)
    await waitFor(() => expect(detail.parentElement!.scrollTop).toBe(320))
    expect(screen.getByRole('button', { name: '研究圖' })).toHaveFocus()
  })

  it('從研究圖開原筆記後回到編輯器，之後可再回領域頁', async () => {
    const { user } = await renderDomain(M1)
    await user.click(screen.getByRole('button', { name: '研究圖' }))
    const page = await screen.findByRole('region', { name: '研究圖' })

    await user.click(await within(page).findByRole('button', { name: /舊名稱/ }))

    await waitFor(() => expect(researchPage()).not.toBeInTheDocument())
    expect(useArticleStore.getState().activeFilePath).toBe(NOTE_PATH)
    act(() => showDomainPage(M1))
    expect(await screen.findByRole('article', { name: '資料工程' })).toBeInTheDocument()
  })

  it('按 Escape 也回到原領域', async () => {
    const { user } = await renderDomain(M1)
    await user.click(screen.getByRole('button', { name: '研究圖' }))
    await screen.findByRole('region', { name: '研究圖' })

    await user.keyboard('{Escape}')

    expect(await screen.findByRole('article', { name: '資料工程' })).toBeInTheDocument()
    expect(researchPage()).not.toBeInTheDocument()
  })

  it('改走別的路離開研究圖後，之後再看領域頁不套用舊的閱讀位置', async () => {
    const { user } = await renderDomain(M1)
    screen.getByRole('article').parentElement!.scrollTop = 200
    await user.click(screen.getByRole('button', { name: '研究圖' }))
    await screen.findByRole('region', { name: '研究圖' })

    act(() => useHomeStore.getState().show())
    expect(researchPage()).not.toBeInTheDocument()
    act(() => showDomainPage(M1))

    const detail = await screen.findByRole('article', { name: '資料工程' })
    expect(detail.parentElement!.scrollTop).toBe(0)
  })

  it.each([
    ['切回 classic', () => useUiModeStore.setState({ mode: 'classic' })],
    ['關閉旗標', () => useSettingStore.setState({ almanacResearchMapV1: false })],
    ['換筆記庫', () => useSettingStore.setState({ workspacePath: '/next' })],
  ])('%s 時收起已開的研究圖', async (_name, change) => {
    const { user } = await renderDomain(M1)
    await user.click(screen.getByRole('button', { name: '研究圖' }))
    await screen.findByRole('region', { name: '研究圖' })

    act(() => { change() })

    expect(researchPage()).not.toBeInTheDocument()
    expect(useResearchMapStore.getState().visible).toBe(false)
  })
})
