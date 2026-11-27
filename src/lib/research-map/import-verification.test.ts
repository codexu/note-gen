// ALMNC-96.6（P06 接線 P02-AC5）：啟動時重驗匯入稿的基準版本。
// 走 App 的啟動對帳接線（createAppRecovery）、真的匯入流程、研究庫（node:sqlite）、設定與索引 store；
// 只在 Tauri 視窗、工作區路徑、讀寫筆記和身分登記表放替身。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { researchRun } from '@/db/research-map.test-data'
import { contentVersion } from '@/lib/ops/version'
import { indexNote } from '@/lib/vault-index/index-note'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'
import { researchSelectionHash } from './freeze'
import { exportResearchWorkspace, importResearchWorkspace, researchBaseline } from './portable'
import { createResearchRepository, type ResearchRepository } from './repository'
import { createAppRecovery } from './runtime'
import type { ResearchWorkspace } from './types'

const env = vi.hoisted(() => ({
  db: undefined as unknown as TestResearchDb,
  window: 'main',
  vaultPath: '/vault',
  files: new Map<string, string>(),
  /** 讀這些路徑會丟錯（檔案在、讀不出來）。 */
  unreadable: new Set<string>(),
  registry: [] as Array<{ id: string; kind: string; path: string }>,
  onRead: undefined as undefined | (() => void),
  reads: [] as string[],
  write: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), isTauri: () => true,
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: env.window }) }))
vi.mock('@/lib/agent-tasks', () => ({ agentTaskCenter: { list: () => [], cancel: async () => {} }, startAgentTaskCenter: async () => {} }))
vi.mock('@/lib/workspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/workspace')>(),
  getWorkspacePath: async () => ({ path: env.vaultPath, isCustom: true }),
  getWorkspaceAbsolutePath: async () => env.vaultPath,
}))
vi.mock('@/db/id-index', () => ({ listIdIndex: async () => env.registry }))
vi.mock('@/lib/daily/note-io', () => ({
  readNote: async (path: string) => {
    env.reads.push(path)
    env.onRead?.()
    if (env.unreadable.has(path)) throw new Error('EIO')
    return env.files.get(path) ?? null
  },
  writeNote: env.write,
  removeNote: env.write,
}))
vi.mock('@/db/research-map', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/research-map')>(),
  researchDbDeps: {
    getDb: () => env.db.deps.getDb(),
    executeRecordTransaction: (statements: Parameters<TestResearchDb['deps']['executeRecordTransaction']>[0]) =>
      env.db.deps.executeRecordTransaction(statements),
  },
}))

const SCOPE = { vaultIdentity: 'custom:/vault' }
const OTHER = { vaultIdentity: 'custom:/other' }
const M1 = 'M-20261127-100000-AAAA'
const N1 = 'N-20261127-100000-ABCD'
const MOC_PATH = '20 領域/資料工程.md'
const NOTE_PATH = '30 筆記/管線.md'
const MOC = `---\nid: ${M1}\nkind: domain\ntitle: 資料工程\n---\n# 資料工程\n`
const NOTE = `---\nid: ${N1}\ntitle: 管線\n---\n內文\n`

let repo: ResearchRepository

/** 目前筆記庫的檔案換成這些，索引照樣重建。 */
const vaultHas = (files: Record<string, string>, status: 'ready' | 'scanning' = 'ready') => {
  env.files = new Map(Object.entries(files))
  useVaultIndexStore.setState({
    status, workspace: env.vaultPath,
    notes: new Map(Object.entries(files).map(([path, content]) => [path, indexNote(path, content, 0)])),
  })
}
const ORIGINAL = { [MOC_PATH]: MOC, [NOTE_PATH]: NOTE }

beforeEach(() => {
  vi.clearAllMocks()
  env.db = createTestResearchDb()
  repo = createResearchRepository(env.db.deps)
  env.window = 'main'
  env.vaultPath = '/vault'
  env.unreadable = new Set()
  env.registry = [{ id: N1, kind: 'N', path: NOTE_PATH }]
  env.onRead = undefined
  env.reads = []
  useSettingsHydrationStore.setState({ status: 'ready' })
  useSettingStore.setState({ workspacePath: '/vault' })
  vaultHas(ORIGINAL)
})

const sourceDraft: ResearchWorkspace = {
  id: 'source-draft', schemaVersion: 1, scope: { vaultIdentity: 'custom:/source' }, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: [{ id: 'q:1', parentRef: `m:${M1}`, text: '管線怎麼重跑', origin: 'manual' }], layout: {},
  selectedMaterials: [{ ref: `n:${N1}`, kind: 'note', versionHash: contentVersion(NOTE)! }],
}

/** 照真的匯入流程匯進目標庫；匯入當下版本一致，所以是可編輯的稿。 */
async function importDraft(scope = SCOPE) {
  const baseline = researchBaseline({ id: M1, content: MOC }, [{ id: N1, content: NOTE }])
  const raw = exportResearchWorkspace({
    format: 'almanac-research', version: 1, workspace: sourceDraft, runs: [], evidence: [], publications: [], baseline,
  })
  const bundle = importResearchWorkspace(raw, scope, {
    rebind: true, now: 1, targetVersions: { [M1]: contentVersion(MOC), [N1]: contentVersion(NOTE) },
  })
  expect(bundle.workspace.conflict).toBeUndefined()
  await repo.importBundle(scope, bundle)
  return bundle.workspace.id
}
const draft = async (id: string, scope = SCOPE) => (await repo.getWorkspace(scope, id))!
const startup = () => createAppRecovery().run()
const flush = async () => { for (let i = 0; i < 25; i++) await new Promise(resolve => setTimeout(resolve, 0)) }

describe('啟動重驗匯入稿', () => {
  it('startup_freezes_imported_draft_when_baseline_mismatches', async () => {
    const id = await importDraft()
    const before = await draft(id)
    const changed = NOTE.replace('內文', '匯入之後改過的內文')
    vaultHas({ ...ORIGINAL, [NOTE_PATH]: changed })
    await startup()
    const frozen = await draft(id)
    expect(frozen.conflict).toEqual({
      reason: 'version-mismatch', detectedAt: expect.any(Number),
      mismatches: [{ id: N1, expected: contentVersion(NOTE), actual: contentVersion(changed) }],
    })
    expect(frozen).toEqual({ ...before, conflict: frozen.conflict, revision: before.revision + 1, updatedAt: frozen.conflict!.detectedAt })
    await expect(repo.saveWorkspace(SCOPE, { ...frozen, revision: frozen.revision + 1 }, frozen.revision))
      .rejects.toMatchObject({ code: 'WORKSPACE_FROZEN' })
    // 只寫研究庫：正式筆記和 MOC 一個位元都沒動。
    expect(env.write).not.toHaveBeenCalled()
    expect(Object.fromEntries(env.files)).toEqual({ ...ORIGINAL, [NOTE_PATH]: changed })
  })

  it('startup_leaves_matching_imported_draft_editable', async () => {
    const id = await importDraft()
    const before = await draft(id)
    // 系統自己依 MOC 重建的 domains 欄位不算版本變更。
    vaultHas({ ...ORIGINAL, [NOTE_PATH]: NOTE.replace('title: 管線\n', 'title: 管線\ndomains:\n  - 資料工程\n') })
    await startup()
    expect(env.reads).toEqual(expect.arrayContaining([MOC_PATH, NOTE_PATH]))
    expect(await draft(id)).toEqual(before)
    await repo.saveWorkspace(SCOPE, { ...before, revision: before.revision + 1 }, before.revision)
    expect(env.write).not.toHaveBeenCalled()
  })

  it.each([
    ['MOC 改過', { [MOC_PATH]: `${MOC}\n## 新章節\n`, [NOTE_PATH]: NOTE }, M1],
    ['引用的筆記不見了', { [MOC_PATH]: MOC }, N1],
    ['MOC 不見了', { [NOTE_PATH]: NOTE }, M1],
  ])('%s：凍結並記下是哪一個', async (_name, files, failing) => {
    const id = await importDraft()
    vaultHas(files)
    await startup()
    expect((await draft(id)).conflict).toMatchObject({ reason: 'version-mismatch', mismatches: [{ id: failing }] })
  })

  it('檔案讀不出來：保守凍結，原因記成讀不到，之後仍匯得出去', async () => {
    const id = await importDraft()
    env.unreadable.add(NOTE_PATH)
    await startup()
    const frozen = await draft(id)
    expect(frozen.conflict).toEqual({
      reason: 'version-unreadable', detectedAt: expect.any(Number),
      mismatches: [{ id: N1, expected: contentVersion(NOTE), actual: null }],
    })
    const bundle = await repo.exportBundle(SCOPE, id, researchBaseline({ id: M1, content: MOC }, [{ id: N1, content: NOTE }]))
    expect(JSON.parse(exportResearchWorkspace(bundle)).workspace.conflict.reason).toBe('version-unreadable')
  })

  it('同一個編號有兩個檔：以身分登記表指的那個為準；登記表指不出來就保守凍結', async () => {
    const id = await importDraft()
    const copy = '30 筆記/管線（衝突副本）.md'
    vaultHas({ ...ORIGINAL, [copy]: NOTE.replace('內文', '另一份') })
    await startup()
    expect((await draft(id)).conflict).toBeUndefined()
    env.registry = []
    await startup()
    expect((await draft(id)).conflict).toMatchObject({ reason: 'version-unreadable', mismatches: [{ id: N1, actual: null }] })
  })

  it.each([
    ['索引還在掃描', () => vaultHas({}, 'scanning'), () => vaultHas(ORIGINAL)],
    ['索引還是別的筆記庫的', () => useVaultIndexStore.setState({ status: 'ready', workspace: '/previous', notes: new Map() }), () => vaultHas(ORIGINAL)],
    ['設定還沒載入', () => useSettingsHydrationStore.setState({ status: 'loading' }), () => useSettingsHydrationStore.setState({ status: 'ready' })],
  ])('%s：先等，不讀、不凍結，啟動對帳也還沒完成', async (_name, notReady, becomeReady) => {
    const id = await importDraft()
    notReady()
    let finished = false
    const running = startup().then(() => { finished = true })
    await flush()
    expect(finished).toBe(false)
    expect(env.reads).toEqual([])
    expect((await draft(id)).conflict).toBeUndefined()
    becomeReady()
    await running
    expect(env.reads.length).toBeGreaterThan(0)
    expect((await draft(id)).conflict).toBeUndefined()
  })

  it('讀到一半換了筆記庫：不能拿別庫的內容凍結原本的稿', async () => {
    const id = await importDraft()
    env.onRead = () => {
      env.onRead = undefined
      env.vaultPath = '/other'
      vaultHas({})
    }
    await startup()
    expect((await draft(id)).conflict).toBeUndefined()
  })

  it('只驗目前筆記庫裡帶匯入來源、還沒凍結的稿', async () => {
    const mine = await importDraft()
    const foreign = await importDraft(OTHER)
    const local: ResearchWorkspace = { ...sourceDraft, id: 'local', scope: SCOPE }
    await repo.createWorkspace(local)
    const already = await importDraft()
    await repo.freezeWorkspace(SCOPE, already, { reason: 'version-mismatch', detectedAt: 5, mismatches: [{ id: N1, expected: 'a', actual: null }] }, 0)
    const frozenBefore = await draft(already)
    vaultHas({})
    await startup()
    expect((await draft(mine)).conflict).toBeDefined()
    expect((await draft(foreign, OTHER)).conflict).toBeUndefined()
    expect(await draft('local')).toEqual(local)
    expect(await draft(already)).toEqual(frozenBefore)
  })

  it('沒有任何匯入稿：不等索引；從沒用過研究的 App 也不建表', async () => {
    useVaultIndexStore.setState({ status: 'scanning' })
    await startup()
    expect(env.db.rows('select name from sqlite_master')).toEqual([])
    await repo.createWorkspace({ ...sourceDraft, id: 'local', scope: SCOPE })
    await startup()
    expect(env.reads).toEqual([])
  })

  it('獨立視窗不驗', async () => {
    const id = await importDraft()
    vaultHas({})
    env.window = 'editor-1'
    await startup()
    expect((await draft(id)).conflict).toBeUndefined()
    expect(env.reads).toEqual([])
  })

  it('每個程序只驗一次', async () => {
    const id = await importDraft()
    const recovery = createAppRecovery()
    await recovery.run()
    vaultHas({})
    await recovery.run()
    await recovery.reconcile(SCOPE)
    expect((await draft(id)).conflict).toBeUndefined()
  })

  it('凍結寫不進去：整個啟動對帳算失敗，重試時只重驗、不再標一次中斷', async () => {
    const id = await importDraft()
    vaultHas({})
    env.db.fail.statement = sql => sql.includes("json_extract(payload, '$.conflict') is null") ? 'disk I/O error' : undefined
    const recovery = createAppRecovery()
    await expect(recovery.run()).rejects.toMatchObject({ code: 'DB_ERROR' })
    env.db.fail.statement = undefined
    // 模擬失敗後才出現的 run：重試不能把它標成中斷。
    await repo.createWorkspace({ ...sourceDraft, id: 'local', scope: SCOPE })
    const later = researchRun(SCOPE, 'later', 'local', { status: 'queued' })
    later.input = { ...later.input, nodeId: 'q:1', question: '管線怎麼重跑', selectionHash: researchSelectionHash(sourceDraft.selectedMaterials) }
    await repo.claimRun(SCOPE, later)
    await recovery.run()
    expect((await draft(id)).conflict).toBeDefined()
    expect(await repo.getRun(SCOPE, 'later')).toMatchObject({ status: 'queued' })
  })

  it('凍結撞上使用者同時編輯：用最新版本再凍結', async () => {
    const id = await importDraft()
    vaultHas({})
    let edited = false
    const execute = env.db.deps.executeRecordTransaction
    env.db.deps.executeRecordTransaction = async statements => {
      if (!edited && statements[0].sql.includes("json_extract(payload, '$.conflict') is null")) {
        edited = true
        const stored = await draft(id)
        await repo.saveWorkspace(SCOPE, { ...stored, layout: { 'q:1': { collapsed: true } }, revision: 1 }, 0)
      }
      return execute(statements)
    }
    await startup()
    expect(await draft(id)).toMatchObject({ revision: 2, layout: { 'q:1': { collapsed: true } }, conflict: { reason: 'version-mismatch' } })
  })
})
