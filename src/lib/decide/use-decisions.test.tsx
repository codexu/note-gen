// ALMNC-96.8（P08）：useDecisions 用研究 store 的同步範圍快照。換庫時在任何非同步解析之前就失效；晚到的舊快照不能蓋回來。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { commanderPublication, researchCollectItem } from '@/lib/research-map/proposal.test-data'
import { watchResearchScope } from '@/lib/research-map/scope-watch'
import type { ResearchScope } from '@/lib/research-map/types'
import { applyUiMode, useUiModeStore } from '@/lib/fork-ui'
import useCollectStore from '@/stores/collect'
import { useResearchMapStore, type ResearchScopeDeps } from '@/stores/research-map'
import useSettingStore from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'
import { useDecisions, usePendingCounts } from './use-decisions'

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ get: async () => undefined, set: async () => {}, save: async () => {} }) },
}))

const scopeA = { vaultIdentity: 'custom:/a' }
const scopeB = { vaultIdentity: 'custom:/b' }
const cardFor = (scope: ResearchScope, id: string) => {
  const item = researchCollectItem(commanderPublication(scope, id, 'run'), 's1')
  item.proposals[0] = { ...item.proposals[0] }
  return item
}
const A = cardFor(scopeA, 'pub-a')
const B = cardFor(scopeB, 'pub-b')
const plain = {
  id: 'capture-1', createdAt: 1, state: 'ready' as const, input: { kind: 'text' as const, text: '原文' },
  proposals: [{ id: 'p1', kind: 'note' as const, title: '一般提案', body: '', due: '', time: '', tags: [], status: 'wait' as const }],
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0)) })

const deps = (over: Partial<ResearchScopeDeps> = {}): ResearchScopeDeps => ({
  available: () => true, scope: async () => scopeA, indexReady: async () => true, reconcile: async () => {}, ...over,
})
const refresh = (value: ResearchScopeDeps) => useResearchMapStore.getState().refreshResearchScope(value)
const decisions = () => {
  const hook = renderHook(() => ({ keys: useDecisions().map(item => item.ref.source === 'collect' ? item.ref.itemId : item.key), counts: usePendingCounts() }))
  return { keys: () => hook.result.current.keys.sort(), unmount: hook.unmount }
}

let stop: (() => void) | undefined
beforeEach(() => {
  useUiModeStore.setState({ mode: 'v3', loaded: true })
  applyUiMode('v3')
  useSettingStore.setState({ workspacePath: '/a', almanacResearchMapV1: true })
  useCollectStore.setState({ items: [plain, A, B] })
  useResearchMapStore.setState(useResearchMapStore.getInitialState())
})
afterEach(() => {
  stop?.()
  stop = undefined
})

describe('useDecisions 的研究範圍快照', () => {
  it('快照就緒且對帳完成才投影目前筆記庫的研究卡；沒有快照只藏研究卡', async () => {
    const view = decisions()
    expect(view.keys()).toEqual(['capture-1'])
    const reconciled = deferred<void>()
    await act(async () => { void refresh(deps({ reconcile: () => reconciled.promise })) })
    await flush()
    // 範圍確定了，送出對帳還沒完成。
    expect(useResearchMapStore.getState().scopeSnapshot).toMatchObject({ status: 'ready', scope: scopeA })
    expect(view.keys()).toEqual(['capture-1'])
    reconciled.resolve()
    await flush()
    expect(view.keys()).toEqual(['capture-1', A.id])
  })

  it('scope_snapshot_invalidates_before_async_workspace_resolution', async () => {
    const scope = vi.fn(async () => scopeA)
    stop = watchResearchScope(deps({ scope }))
    await flush()
    const view = decisions()
    expect(view.keys()).toEqual(['capture-1', A.id])

    // 換庫：新庫的身分還在解析（永遠不回），舊庫的研究卡在同一個同步步驟就已經看不到了。
    const never = deferred<ResearchScope>()
    scope.mockImplementation(() => never.promise)
    let duringChange: unknown
    const off = useSettingStore.subscribe(() => { duringChange = useResearchMapStore.getState().scopeSnapshot.status })
    act(() => { useSettingStore.setState({ workspacePath: '/b' }) })
    off()
    expect(duringChange).toBe('loading')
    expect(useResearchMapStore.getState().scopeSnapshot.status).toBe('loading')
    expect(view.keys()).toEqual(['capture-1'])
  })

  it('就算快照還沒被標成失效，設定鍵對不上就當沒有快照', async () => {
    await act(() => refresh(deps()))
    const view = decisions()
    expect(view.keys()).toEqual(['capture-1', A.id])
    // 沒有掛監看：快照仍是 ready、仍指著舊庫。
    act(() => { useSettingStore.setState({ workspacePath: '/b' }) })
    expect(useResearchMapStore.getState().scopeSnapshot.status).toBe('ready')
    expect(view.keys()).toEqual(['capture-1'])
  })

  it('late_scope_snapshot_cannot_reactivate_foreign_proposals', async () => {
    const first = deferred<ResearchScope>()
    const firstReconcile = deferred<void>()
    const view = decisions()
    // 舊庫的解析很慢。
    await act(async () => { void refresh(deps({ scope: () => first.promise })) })
    act(() => { useSettingStore.setState({ workspacePath: '/b' }) })
    await act(() => refresh(deps({ scope: async () => scopeB })))
    expect(view.keys()).toEqual(['capture-1', B.id])
    first.resolve(scopeA)
    await flush()
    expect(useResearchMapStore.getState().scopeSnapshot).toMatchObject({ status: 'ready', scope: scopeB })
    expect(view.keys()).toEqual(['capture-1', B.id])

    // 舊庫的對帳晚到完成，也不能讓現在的快照變成「已對帳」或換回舊庫。
    act(() => { useSettingStore.setState({ workspacePath: '/a' }) })
    await act(async () => { void refresh(deps({ reconcile: () => firstReconcile.promise })) })
    await flush()
    act(() => { useSettingStore.setState({ workspacePath: '/b' }) })
    const pending = deferred<void>()
    await act(async () => { void refresh(deps({ scope: async () => scopeB, reconcile: () => pending.promise })) })
    await flush()
    firstReconcile.resolve()
    await flush()
    expect(view.keys()).toEqual(['capture-1'])
    expect(useResearchMapStore.getState().scopeSnapshot).toMatchObject({ scope: scopeB })

    // 同一個路徑切走又切回來：舊的解析結果屬於舊的那一輪，也不採用。
    const stale = deferred<ResearchScope>()
    await act(async () => { void refresh(deps({ scope: () => stale.promise })) })
    await act(() => refresh(deps({ scope: async () => scopeB })))
    stale.resolve(scopeA)
    await flush()
    expect(view.keys()).toEqual(['capture-1', B.id])
  })

  it('功能關閉、classic、索引沒就緒、對帳失敗或被收起：研究卡都不出現', async () => {
    const view = decisions()
    for (const value of [
      deps({ available: () => false }), deps({ indexReady: async () => false }),
      deps({ scope: async () => { throw new Error('no workspace') } }), deps({ reconcile: async () => { throw new Error('db') } }),
    ]) {
      await act(() => refresh(value))
      expect(view.keys()).toEqual(['capture-1'])
    }
    expect(useResearchMapStore.getState().reconcileFailed).toBe(true)
    // 對帳途中有撤回沒做完（整批收起）：這次對帳完成也不能放出來。
    await act(() => refresh(deps({ reconcile: async () => { useResearchMapStore.getState().holdResearchCards() } })))
    expect(view.keys()).toEqual(['capture-1'])
    expect(useResearchMapStore.getState().reconcileFailed).toBe(true)
    // 重試成功後恢復；之後被收起又立刻看不到。
    await act(() => refresh(deps()))
    expect(view.keys()).toEqual(['capture-1', A.id])
    act(() => { useResearchMapStore.getState().holdResearchCards() })
    expect(view.keys()).toEqual(['capture-1'])
    await act(() => refresh(deps()))
    act(() => { useSettingStore.setState({ almanacResearchMapV1: false }) })
    expect(view.keys()).toEqual(['capture-1'])
  })

  it('監看：開關、介面模式改變重新解析；索引就緒後補上', async () => {
    let indexReady = false
    const reconcile = vi.fn(async () => {})
    stop = watchResearchScope(deps({ indexReady: async () => indexReady, reconcile }))
    await flush()
    const view = decisions()
    expect(view.keys()).toEqual(['capture-1'])
    indexReady = true
    act(() => { useVaultIndexStore.setState({ status: 'scanning' }) })
    act(() => { useVaultIndexStore.setState({ status: 'ready' }) })
    await flush()
    expect(view.keys()).toEqual(['capture-1', A.id])
    expect(reconcile).toHaveBeenCalledTimes(1)
    // 就緒之後的重新掃描不重跑對帳。
    act(() => { useVaultIndexStore.setState({ status: 'scanning' }) })
    act(() => { useVaultIndexStore.setState({ status: 'ready' }) })
    await flush()
    expect(reconcile).toHaveBeenCalledTimes(1)
    act(() => { useSettingStore.setState({ almanacResearchMapV1: false }) })
    act(() => { useSettingStore.setState({ almanacResearchMapV1: true }) })
    await flush()
    expect(reconcile).toHaveBeenCalledTimes(2)
    expect(view.keys()).toEqual(['capture-1', A.id])
  })
})
