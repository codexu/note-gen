// ALMNC-96.3（P03）：研究圖畫面狀態——晚到的載入結果不能蓋掉目前畫面。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { M, loadDeps, mocWith } from '@/lib/research-map/load.test-data'
import type { ResearchWorkspace } from '@/lib/research-map/types'
import { openResearchMap, useResearchMapStore } from './research-map'

const env = vi.hoisted(() => ({ available: true }))
vi.mock('@/lib/research-map/availability', () => ({ isResearchMapAvailableNow: () => env.available }))

const OTHER = 'M-20261127-100000-WXYZ'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const store = () => useResearchMapStore.getState()
const emptyDeps = (over: Parameters<typeof loadDeps>[0] = {}) => loadDeps(over, mocWith('## ③ 章節\n'))

describe('useResearchMapStore', () => {
  beforeEach(() => {
    env.available = true
    store().hide()
    useResearchMapStore.setState(useResearchMapStore.getInitialState())
  })

  it('不可用時 openResearchMap 什麼都不做', async () => {
    env.available = false
    const listWorkspaces = vi.fn(async () => [])
    await openResearchMap({ mocId: M, originDomainId: 'd1' }, emptyDeps({ listWorkspaces }))
    expect(store()).toMatchObject({ visible: false, mocId: null })
    expect(listWorkspaces).not.toHaveBeenCalled()
  })

  it('開啟後記住來源領域並載入', async () => {
    await openResearchMap({ mocId: M, originDomainId: 'd1' }, emptyDeps())
    expect(store()).toMatchObject({ visible: true, mocId: M, originDomainId: 'd1', view: { status: 'ready' } })
  })

  it('失敗後重試可以成功', async () => {
    let fail = true
    const deps = emptyDeps({ listWorkspaces: async () => { if (fail) throw new Error('boom'); return [] } })
    await openResearchMap({ mocId: M, originDomainId: 'd1' }, deps)
    expect(store().view).toEqual({ status: 'error', reason: 'unknown' })
    fail = false
    await store().load(deps)
    expect(store().view.status).toBe('ready')
  })

  it('較早的載入晚到時丟棄', async () => {
    const slow = deferred<ResearchWorkspace[]>()
    const first = openResearchMap({ mocId: M, originDomainId: 'd1' }, emptyDeps({ listWorkspaces: () => slow.promise }))
    await openResearchMap({ mocId: OTHER, originDomainId: 'd2' }, emptyDeps())
    const current = store().view
    expect(current).toEqual({ status: 'error', reason: 'moc-unavailable' })
    slow.resolve([])
    await first
    expect(store().view).toBe(current)
    expect(store().mocId).toBe(OTHER)
  })

  it('關閉畫面後晚到的結果不套用', async () => {
    const slow = deferred<ResearchWorkspace[]>()
    const pending = openResearchMap({ mocId: M, originDomainId: 'd1' }, emptyDeps({ listWorkspaces: () => slow.promise }))
    store().hide()
    slow.resolve([])
    await pending
    expect(store()).toMatchObject({ visible: false, view: { status: 'loading' } })
  })

  it('套用前筆記庫已換就不顯示舊庫的圖', async () => {
    let calls = 0
    // 載入內的兩次檢查都還是舊庫，套用前的那一次才換掉。
    const scope = async () => ({ vaultIdentity: ++calls <= 2 ? 'custom:/vault' : 'custom:/next' })
    await openResearchMap({ mocId: M, originDomainId: 'd1' }, emptyDeps({ scope }))
    expect(store().view).toEqual({ status: 'error', reason: 'scope-changed' })
  })
})
