// ALMNC-96.3（P03）：研究圖的只讀載入。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { useSettingsHydrationStore } from '@/stores/setting'
import { loadResearchMap, type ResearchLoadFailure } from './load'
import { C, M, MOC, MOC_PATH, N, NOTE_PATH, SCOPE, loadDeps, mocWith, noteRaw, question, workspace } from './load.test-data'
import { createResearchRepository } from './repository'
import { ResearchError } from './errors'

const io = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  transaction: vi.fn(),
  readNote: vi.fn<(path: string) => Promise<string | null>>(),
  writeNote: vi.fn(),
  removeNote: vi.fn(),
  commitNoteWrites: vi.fn(),
  invoke: vi.fn(),
}))

vi.mock('@/db/research-map', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/research-map')>(),
  researchDbDeps: {
    getDb: () => io.db.deps.getDb(),
    executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) => {
      io.transaction(statements)
      return io.db.deps.executeRecordTransaction(statements)
    },
  },
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => [{ id: 'N-20261127-100000-ABCD', kind: 'N', path: '30 筆記/舊名稱.md' }] }))
vi.mock('@/lib/daily/note-io', () => ({ readNote: io.readNote, writeNote: io.writeNote, removeNote: io.removeNote }))
vi.mock('@/lib/daily/coordinated-write', () => ({ commitNoteWrites: io.commitNoteWrites }))
vi.mock('@/lib/workspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/workspace')>(),
  getWorkspacePath: async () => ({ path: '/vault', isCustom: true }),
  getWorkspaceAbsolutePath: async () => '/vault',
}))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: io.invoke,
}))

const ready = async (deps = loadDeps()) => {
  const result = await loadResearchMap(M, deps)
  if (result.status !== 'ready') throw new Error(`預期 ready，得到 ${result.reason}`)
  return result.data
}
const reasonOf = async (deps = loadDeps(), mocId = M): Promise<ResearchLoadFailure | 'ready'> => {
  const result = await loadResearchMap(mocId, deps)
  return result.status === 'error' ? result.reason : 'ready'
}

describe('loadResearchMap', () => {
  it('沒有工作稿時用記憶體空稿投影，workspaceId 保持 null', async () => {
    const data = await ready()
    expect(data.workspaceId).toBeNull()
    expect(data.conflict).toBe(false)
    expect(data.scope).toEqual(SCOPE)
    expect(data.graph.nodes.map(node => [node.kind, node.title])).toEqual([['moc', '測試領域'], ['chapter', '測試章節'], ['note', '舊名稱']])
    expect(data.graph.problems).toEqual([])
  })

  it('多份工作稿時選最新且非匯入、未凍結的那份，其他領域的不算', async () => {
    const imported = workspace('imported', { updatedAt: 30, importOrigin: { sourceWorkspaceId: 'x', sourceVaultIdentity: 'y', importedAt: 1, runIds: [], baseline: { moc: { id: M, contentHash: null }, notes: [] } } })
    const frozen = workspace('frozen', { updatedAt: 40, conflict: { reason: 'version-mismatch', mismatches: [], detectedAt: 1 } })
    const older = workspace('older', { updatedAt: 10 })
    const newer = workspace('newer', { updatedAt: 20, questions: [question('q:1', `c:${C}`, '最新的問題')] })
    const otherMoc = workspace('other', { updatedAt: 99, mocId: 'M-20261127-100000-WXYZ' })
    const data = await ready(loadDeps({ listWorkspaces: async () => [otherMoc, older, frozen, imported, newer] }))
    expect(data.workspaceId).toBe('newer')
    expect(data.graph.nodes.some(node => node.title === '最新的問題')).toBe(true)
  })

  it('只有匯入或凍結的工作稿時取第一份（最新），凍結稿標示唯讀衝突', async () => {
    const frozen = workspace('frozen', { updatedAt: 40, conflict: { reason: 'version-mismatch', mismatches: [], detectedAt: 1 } })
    const older = workspace('older-frozen', { updatedAt: 10, conflict: { reason: 'version-mismatch', mismatches: [], detectedAt: 1 } })
    const data = await ready(loadDeps({ listWorkspaces: async () => [older, frozen] }))
    expect(data.workspaceId).toBe('frozen')
    expect(data.conflict).toBe(true)
  })

  it.each<[string, ResearchLoadFailure, Parameters<typeof loadDeps>[0]]>([
    ['設定尚未載入', 'settings-not-ready', { settingsReady: () => false }],
    ['索引尚未就緒', 'index-not-ready', { vaultIndex: () => ({ ready: false, workspace: '/vault', hasNote: () => true }) }],
    ['MOC 尚未載入', 'mocs-not-ready', { mocs: () => ({ loaded: false, mocs: [MOC] }) }],
    ['root 是 alias', 'root-alias', { inspectRoot: async () => ({ status: 'alias' }) }],
    ['平台不支援', 'root-unsupported', { inspectRoot: async () => ({ status: 'unsupported' }) }],
    ['root 讀不到', 'root-unavailable', { inspectRoot: async () => ({ status: 'unavailable' }) }],
    ['索引屬於別的筆記庫', 'index-mismatch', { vaultIndex: () => ({ ready: true, workspace: '/other', hasNote: () => true }) }],
    ['MOC 重建失敗但標成 loaded', 'moc-unavailable', { mocs: () => ({ loaded: true, mocs: [] }) }],
    ['MOC 是別的筆記庫留下的', 'moc-unavailable', { vaultIndex: () => ({ ready: true, workspace: '/vault', hasNote: () => false }) }],
    ['資料庫錯誤', 'db-error', { listWorkspaces: async () => { throw new ResearchError('DB_ERROR') } }],
    ['工作稿格式太新', 'schema-unsupported', { listWorkspaces: async () => { throw new ResearchError('UNSUPPORTED_SCHEMA') } }],
    ['其他例外', 'unknown', { resolveNotes: async () => { throw new Error('boom') } }],
  ])('%s 回報 %s 而不是空白成功', async (_name, reason, over) => {
    expect(await reasonOf(loadDeps(over))).toBe(reason)
  })

  it('有正式收錄但 snapshot 全空時是錯誤', async () => {
    const empty = mocWith(`## ③ 章節\n### 測試章節\n<!-- ${C} -->\n- [[找不到的筆記]] ── 相關\n`)
    expect(await reasonOf(loadDeps({}, empty))).toBe('notes-unresolved')
  })

  it('真的沒有章節、收錄與問題時才算成功的空圖', async () => {
    const data = await ready(loadDeps({}, mocWith('## ③ 章節\n')))
    expect(data.graph.nodes.map(node => node.kind)).toEqual(['moc'])
    expect(data.graph.problems).toEqual([])
  })

  it('部分連結解析不到時仍顯示圖並列出問題', async () => {
    const partial = mocWith(`## ③ 章節\n### 測試章節\n<!-- ${C} -->\n- [[${N}]] ── 有\n- [[不存在]] ── 無\n`)
    const data = await ready(loadDeps({}, partial))
    expect(data.graph.problems).toEqual([{ reason: 'missing-note', id: '不存在' }])
  })

  it('載入途中換了筆記庫就丟棄結果', async () => {
    let calls = 0
    const scope = async () => ({ vaultIdentity: ++calls === 1 ? 'custom:/vault' : 'custom:/next' })
    expect(await reasonOf(loadDeps({ scope }))).toBe('scope-changed')
  })
})

describe('loadResearchMap 唯讀（預設依賴）', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    io.db = createTestResearchDb()
    io.readNote.mockImplementation(async path => path === NOTE_PATH ? noteRaw(N, '舊名稱') : null)
    io.invoke.mockResolvedValue({ canonicalPath: '/vault', isSymlinkAlias: false })
    useSettingsHydrationStore.setState({ status: 'ready' })
    useVaultIndexStore.setState({ status: 'ready', workspace: '/vault', notes: new Map([[MOC_PATH, { path: MOC_PATH } as never]]) })
    useMocStore.setState({ mocs: [MOC], loaded: true })
  })

  const snapshot = () => ['research_workspaces', 'research_runs', 'research_evidence', 'research_publications', 'research_budget']
    .map(table => io.db.rows(`select * from ${table} order by 1, 2`))

  const expectNoWrites = () => {
    expect(io.transaction).not.toHaveBeenCalled()
    expect(io.writeNote).not.toHaveBeenCalled()
    expect(io.removeNote).not.toHaveBeenCalled()
    expect(io.commitNoteWrites).not.toHaveBeenCalled()
    expect(io.invoke.mock.calls.map(call => call[0])).toEqual(['inspect_research_root', 'inspect_research_root'])
  }

  it('沒有工作稿時不建立、不儲存任何工作稿，也不寫筆記', async () => {
    const result = await loadResearchMap(M)
    expect(result).toMatchObject({ status: 'ready', data: { workspaceId: null } })
    expectNoWrites()
    expect(snapshot()).toEqual([[], [], [], [], []])
  })

  it('讀到既有工作稿時原封不動', async () => {
    const repo = createResearchRepository(io.db.deps)
    await repo.createWorkspace(workspace('stored', { questions: [question('q:1', `m:${M}`, '既有問題')] }))
    const before = snapshot()

    const result = await loadResearchMap(M)

    expect(result).toMatchObject({ status: 'ready', data: { workspaceId: 'stored' } })
    expectNoWrites()
    expect(snapshot()).toEqual(before)
  })
})
