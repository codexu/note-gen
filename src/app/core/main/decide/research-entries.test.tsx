// ALMNC-96.8／P09：研究卡在畫面上的樣子。工作台有完整預覽與逐步決策；其他頁面只有「前往工作台」。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderV3, screen, waitFor, within } from '@/test/render-v3'
import { projectDecisions } from '@/lib/decide/project'
import { commanderPublication, noteStep, researchCollectItem } from '@/lib/research-map/proposal.test-data'
import { buildReviewCards } from '@/lib/workbench/cards'
import useCollectStore from '@/stores/collect'
import useDecideStore from '@/stores/decide'
import { useResearchMapStore } from '@/stores/research-map'
import useSettingStore from '@/stores/setting'
import useWorkbenchStore from '@/stores/workbench'
import { CollectScreen } from '../collect/collect-screen'
import { CollectLoadNotice } from './collect-load-notice'
import { DecideNeeds } from './decide-needs'
import { ReviewCard } from './review-card'

const env = vi.hoisted(() => ({ values: new Map<string, string>(), failSave: false, reconcile: vi.fn(async () => {}) }))
vi.mock('@/lib/research-map/proposal-runtime', async original => ({
  ...await original<typeof import('@/lib/research-map/proposal-runtime')>(), retryResearchReconcile: env.reconcile,
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => env.values.has(key) ? JSON.parse(env.values.get(key)!) : undefined,
      set: async (key: string, value: unknown) => { env.values.set(key, JSON.stringify(value)) },
      delete: async (key: string) => env.values.delete(key),
      save: async () => { if (env.failSave) throw new Error('disk full') },
    }),
  },
}))
// ALMNC-102：研究資料存本機私有表（note.db），不在 store.json。
const privateDb = await vi.hoisted(async () => (await import('@/lib/research-map/local-storage.test-db')).createDeviceLocalTestDb())
vi.mock('@/db', () => ({ getDb: async () => privateDb.db, executeRecordTransaction: async () => { throw new Error('not used') } }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true, isMobileDevice: () => false }))

const scope = { vaultIdentity: 'custom:/vault' }
const publication = commanderPublication(scope, 'pub', 'run-1', {
  steps: [
    noteStep('pub', 's1', 'note.create', {
      chapter: { mocId: 'M-20261127-000000-AAAA', mocTitle: '健康', chapterId: 'C-20261127-000000-BBBB', chapterTitle: '運動', relation: '研究整理' },
    }),
    noteStep('pub', 's2', 'note.edit'),
  ],
})
const create = () => researchCollectItem(publication, 's1', Date.now())
const edit = () => researchCollectItem(publication, 's2', Date.now())
const keyOf = (item: ReturnType<typeof create>) => `collect:${item.id}:${item.proposals[0].id}`
const cardsFor = (items: ReturnType<typeof create>[]) => buildReviewCards({
  proposals: projectDecisions({ items, tasks: [], journal: null, currentResearchScope: scope, reconciliationReady: true }),
  now: Date.now(),
})

beforeEach(() => {
  env.values.clear()
  privateDb.clear()
  env.failSave = false
  env.reconcile.mockClear()
  useSettingStore.setState({ workspacePath: '/vault', almanacResearchMapV1: true })
  useResearchMapStore.setState({
    ...useResearchMapStore.getInitialState(),
    scopeSnapshot: { status: 'ready', scope, settingsKey: JSON.stringify(['/vault', true, 'v3']), epoch: 1 }, reconciledEpoch: 1,
  })
  useCollectStore.setState({ items: [], loadError: null, visible: false })
  useDecideStore.setState({ visible: false, selected: null })
  useWorkbenchStore.setState({ tab: 'sources', cursor: null, expanded: null, filter: 'all' })
})

const reviewCard = (item: ReturnType<typeof create>, onAction = vi.fn()) => {
  const [card] = cardsFor([item])
  return {
    onAction, card,
    ...renderV3(
      <ReviewCard card={card} now={Date.now()} current expanded leaving={false} onDesk={false} commanderName="Mia"
        onToggle={() => {}} onAction={onAction} onPutAside={() => {}} />,
    ),
  }
}

describe('工作台的研究卡', () => {
  it('預覽列出指揮官、研究員、研究問題、影響筆記、完整差異與每則來源的核對等級', () => {
    reviewCard(create())
    const preview = screen.getByRole('region', { name: '研究提案預覽' })
    expect(preview).toHaveTextContent('提出者：指揮官 Mia')
    expect(preview).toHaveTextContent('研究員：Nora')
    expect(preview).toHaveTextContent('研究問題：步行和心血管風險有什麼關係？')
    expect(preview).toHaveTextContent('回答模型：供應者甲／writer-1')
    const affected = within(preview).getByRole('list', { name: '影響筆記' })
    expect(affected).toHaveTextContent('新增筆記「步行與心血管風險」')
    expect(affected).toHaveTextContent('接受後另外提出收錄到「健康」的章節「運動」：研究整理')
    const diff = within(preview).getByRole('region', { name: '完整差異' })
    expect(diff).toHaveTextContent('+ # 步行與心血管風險')
    expect(diff).toHaveTextContent('+ 每天步行和較低的心血管風險相關。')
    const sources = within(preview).getByRole('list', { name: '引用來源' })
    expect(sources).toHaveTextContent('你選的筆記內容')
    expect(sources).toHaveTextContent('只有搜尋摘要，沒有取得頁面內容')
    expect(sources).toHaveTextContent('https://blocked.test/b')
    expect(preview).toHaveTextContent('有些來源沒有核對過')
    expect(preview).not.toHaveTextContent(/已查證|查證通過/)
    // 網址只是文字。
    expect(within(preview).queryByRole('link')).not.toBeInTheDocument()
  })

  it('補充：原文一行不少地列出來，只有新增的行標成加號', () => {
    reviewCard(edit())
    const preview = screen.getByRole('region', { name: '研究提案預覽' })
    expect(within(preview).getByRole('list', { name: '影響筆記' })).toHaveTextContent('在「筆記/步行筆記.md」後面補充')
    const diff = within(preview).getByRole('region', { name: '完整差異' })
    expect(diff).toHaveTextContent('原本的內文。')
    expect(diff).toHaveTextContent('+ 補充：步數越多風險越低。')
    expect(diff).not.toHaveTextContent('+ 原本的內文。')
  })

  it('工作台可接受或放棄；再次討論照常送出', async () => {
    const { user, onAction } = reviewCard(create())
    expect(screen.getByRole('button', { name: /^接受/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^放棄/ })).toBeEnabled()
    expect(screen.getByText('接受後會逐步發表；要改內容請用「再次討論」提出新版。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^接受/ }))
    expect(onAction).toHaveBeenCalledWith('accept')
    onAction.mockClear()
    await user.click(screen.getByRole('button', { name: /^再次討論/ }))
    await user.type(screen.getByRole('textbox', { name: /.+/ }), '寫保守一點')
    await user.keyboard('{Meta>}{Enter}{/Meta}')
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('discuss', { note: '寫保守一點' }))
  })
})

describe('其他頁面只導向工作台', () => {
  const expectWorkbench = (item: ReturnType<typeof create>) => {
    expect(useDecideStore.getState()).toMatchObject({ visible: true, selected: keyOf(item) })
    expect(useWorkbenchStore.getState()).toMatchObject({ tab: 'review', expanded: keyOf(item) })
  }

  it('首頁「需要你處理」的研究卡沒有接受和放棄', async () => {
    const item = create()
    useCollectStore.setState({ items: [item] })
    const { user } = renderV3(<ul><DecideNeeds /></ul>)
    expect(screen.queryByRole('button', { name: '接受' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '放棄' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '前往工作台' }))
    expectWorkbench(item)
    expect(useCollectStore.getState().items[0].proposals[0].status).toBe('wait')
  })

  it('收集頁的研究卡沒有接受、修改、放棄、全部接受、移除', async () => {
    const item = create()
    useCollectStore.setState({ items: [item], visible: true })
    const { user } = renderV3(<CollectScreen />)
    const entry = screen.getByRole('article', { name: '指揮官研究提案' })
    expect(entry).toHaveTextContent('步行與心血管風險')
    expect(entry).toHaveTextContent('研究提案只能在工作台處理。')
    expect(within(entry).getAllByRole('button')).toHaveLength(1)
    await user.click(within(entry).getByRole('button', { name: '前往工作台' }))
    expectWorkbench(item)
    expect(useCollectStore.getState().items).toHaveLength(1)
  })

  it('收集頁：別的筆記庫、研究範圍沒就緒、扣住中的研究卡不顯示', () => {
    const foreign = researchCollectItem(commanderPublication({ vaultIdentity: 'custom:/other' }, 'far', 'run-9'), 's1', Date.now())
    useCollectStore.setState({ items: [foreign, { ...create(), held: true }], visible: true })
    const first = renderV3(<CollectScreen />)
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    first.unmount()
    useCollectStore.setState({ items: [create()] })
    useResearchMapStore.setState({ reconciledEpoch: null })
    renderV3(<CollectScreen />)
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })
})

describe('收集沒有就緒時的提示（R5）', () => {
  const bad = () => {
    const item = create()
    return JSON.stringify([{ ...item, proposals: [{ ...item.proposals[0], research: { version: 9 } }] }])
  }

  it('顯示可重試的錯誤；重試成功後消失，原本的資料先收進隔離區', async () => {
    env.values.set('collectItems', bad())
    env.failSave = true
    await useCollectStore.getState().hydrate()
    const { user } = renderV3(<CollectLoadNotice />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('讀不懂的研究提案沒有存進隔離區')
    expect(alert).toHaveTextContent('原本的資料沒有改動')
    await user.click(within(alert).getByRole('button', { name: '重試' }))
    // 按鈕重新可按＝這次重試整個跑完了。
    await waitFor(() => expect(screen.getByRole('button', { name: '重試' })).toBeEnabled())
    expect(env.reconcile).not.toHaveBeenCalled()
    env.failSave = false
    await user.click(screen.getByRole('button', { name: '重試' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    // 提示消失時重試還沒做完：等到收集恢復後的那次對帳也結束，測試才能收工。
    await waitFor(() => expect(env.reconcile).toHaveBeenCalledOnce())
    await act(async () => { await env.reconcile.mock.results[0].value })
    expect(privateDb.stored('researchQuarantineV1')).toHaveLength(1)
  })

  it('收集頁在這個狀態下不能送出新的內容，打到一半的字還在', async () => {
    useCollectStore.setState({ visible: true, loadError: 'quarantine' })
    const { user } = renderV3(<CollectScreen />)
    expect(screen.getByRole('alert')).toHaveTextContent('收集先暫停')
    const box = screen.getByRole('textbox', { name: /.+/ })
    await user.type(box, '先記一筆')
    await user.keyboard('{Meta>}{Enter}{/Meta}')
    expect(box).toHaveValue('先記一筆')
    expect(useCollectStore.getState().items).toEqual([])
    expect(screen.getByRole('button', { name: /^新增資料源/ })).toBeDisabled()
  })

  it('研究送出紀錄沒有對完時，工作台說明研究提案暫時不顯示', () => {
    useResearchMapStore.setState({ reconcileFailed: true, reconciledEpoch: null })
    renderV3(<CollectLoadNotice />)
    expect(screen.getByRole('alert')).toHaveTextContent('研究提案暫時不顯示')
  })
})
