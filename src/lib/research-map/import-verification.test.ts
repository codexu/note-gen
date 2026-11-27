// ALMNC-96.6（P06 接線 P02-AC5）：啟動時重驗匯入稿的基準版本。
// 走 App 的啟動對帳接線（createAppRecovery）、真的匯入流程、研究庫（node:sqlite）、設定與索引 store；
// 只在 Tauri 視窗、工作區路徑、讀寫筆記和身分登記表放替身。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { researchRun } from '@/db/research-map.test-data'
import { contentVersion } from '@/lib/ops/version'
import { parseMoc } from '@/lib/moc/parse'
import { indexNote } from '@/lib/vault-index/index-note'
import useMocStore from '@/stores/moc'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'
import { applyResearchImport, defaultResearchBackupDeps, exportResearchDraft, readResearchImport, type ResearchBackupDeps } from './backup'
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
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke: async (command: string) => {
    if (command === 'inspect_research_root') return { canonicalPath: env.vaultPath, isSymlinkAlias: false }
    throw new Error(`不該呼叫 ${command}`)
  },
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
const CHANGED = { ...ORIGINAL, [NOTE_PATH]: NOTE.replace('內文', '匯入之後改過的內文') }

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
  useMocStore.setState({ mocs: [parseMoc(MOC, MOC_PATH)], loaded: true })
  vaultHas(ORIGINAL)
})

const sourceDraft: ResearchWorkspace = {
  id: 'source-draft', schemaVersion: 1, scope: { vaultIdentity: 'custom:/source' }, mocId: M1, revision: 0, createdAt: 1, updatedAt: 1,
  questions: [{ id: 'q:1', parentRef: `m:${M1}`, text: '管線怎麼重跑', origin: 'manual' }], layout: {},
  selectedMaterials: [{ ref: `n:${N1}`, kind: 'note', versionHash: contentVersion(NOTE)! }],
}

/** 一份別的筆記庫匯出的備份；基準是匯出當時的 MOC 與引用筆記。 */
const backupText = () => exportResearchWorkspace({
  format: 'almanac-research', version: 1, workspace: sourceDraft, runs: [], evidence: [], publications: [],
  baseline: researchBaseline({ id: M1, content: MOC }, [{ id: N1, content: NOTE }]),
})

/** 匯入當下讀不到目標庫版本的稿：沒凍結、也沒記成驗過，要靠啟動重驗。 */
async function importDraft(scope = SCOPE) {
  const bundle = importResearchWorkspace(backupText(), scope, {
    rebind: true, now: 1, targetVersions: {}, undetermined: new Set([M1, N1]),
  })
  expect(bundle.workspace.conflict).toBeUndefined()
  await repo.importBundle(scope, bundle)
  return bundle.workspace.id
}

/** 照 App 的匯入流程（預覽 → 確認）匯進目前筆記庫；只有挑檔案和讀備份檔是假的。 */
async function importThroughApp(over: Partial<ResearchBackupDeps> = {}) {
  const raw = backupText()
  const deps: ResearchBackupDeps = {
    ...defaultResearchBackupDeps, pickOpenPath: async () => '/Users/me/backup.json', readFile: async () => raw, ...over,
  }
  const review = await readResearchImport(deps)
  if (review.status !== 'preview') throw new Error(review.status)
  const apply = () => applyResearchImport(review, { rebind: true }, deps)
  return { review, apply }
}
const draft = async (id: string, scope = SCOPE) => (await repo.getWorkspace(scope, id))!
const startup = () => createAppRecovery().run()
/** 無法判定：沒凍結、也沒記成驗過，下次啟動還會再試。 */
const expectDeferred = async (id: string) => {
  const stored = await draft(id)
  expect(stored.conflict).toBeUndefined()
  expect(stored.importOrigin!.verifiedAt).toBeUndefined()
  expect(await repo.listImportedScopes()).toEqual([SCOPE])
}
const expectVerified = async (id: string) => {
  const stored = await draft(id)
  expect(stored.conflict).toBeUndefined()
  expect(stored.importOrigin!.verifiedAt).toEqual(expect.any(Number))
}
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
    // 只多了驗過的時間；版本不動，研究圖上開著的稿照常能存。
    expect(await draft(id)).toEqual({ ...before, importOrigin: { ...before.importOrigin, verifiedAt: expect.any(Number) } })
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

  it('imported_draft_verified_once_then_edits_do_not_freeze', async () => {
    const id = await importDraft()
    const imported = await draft(id)
    const startedAt = Date.now()
    await startup()
    const verified = await draft(id)
    expect(verified.importOrigin!.verifiedAt).toBeGreaterThanOrEqual(startedAt)
    expect(verified).toEqual({ ...imported, importOrigin: { ...imported.importOrigin, verifiedAt: verified.importOrigin!.verifiedAt } })

    // 驗過之後正常改筆記、改 MOC、甚至刪掉引用的筆記：之後的啟動完全不比、不讀。
    vaultHas({ [MOC_PATH]: `${MOC}\n## 研究後加的章節\n` })
    env.reads = []
    await startup()
    expect(env.reads).toEqual([])
    expect(await draft(id)).toEqual(verified)
    expect(await repo.listImportedScopes()).toEqual([])

    // 驗證之前就載入、手上沒有 verifiedAt 的副本照常能存，驗過的紀錄不會被它蓋掉。
    await repo.saveWorkspace(SCOPE, { ...imported, layout: { 'q:1': { collapsed: true } }, revision: 1 }, 0)
    expect((await draft(id)).importOrigin!.verifiedAt).toBe(verified.importOrigin!.verifiedAt)
    // 一般儲存不能自己寫或改「驗過」。
    const current = await draft(id)
    await expect(repo.saveWorkspace(SCOPE, { ...current, importOrigin: { ...current.importOrigin!, verifiedAt: 1 }, revision: 2 }, 1))
      .rejects.toMatchObject({ code: 'INVALID_VALUE' })

    // 同一庫又匯入一份還沒驗過的：只驗新的那份，驗過的照舊跳過。
    const fresh = await importDraft()
    const untouched = await draft(id)
    await startup()
    expect((await draft(fresh)).conflict).toBeDefined()
    expect(await draft(id)).toEqual(untouched)

    // 「驗過」是這一庫的本機紀錄：不跟著備份走，匯到別處要重新驗。
    const bundle = await repo.exportBundle(SCOPE, id, researchBaseline({ id: M1, content: MOC }, [{ id: N1, content: NOTE }]))
    const text = exportResearchWorkspace(bundle)
    expect(text).not.toContain('verifiedAt')
    const again = importResearchWorkspace(text, OTHER, { rebind: true, now: 2, targetVersions: {} })
    expect(again.workspace.importOrigin).not.toHaveProperty('verifiedAt')
  })

  it('一般儲存不能替還沒驗過的匯入稿蓋上「驗過」', async () => {
    const id = await importDraft()
    const current = await draft(id)
    await expect(repo.saveWorkspace(SCOPE, { ...current, importOrigin: { ...current.importOrigin!, verifiedAt: 1 }, revision: 1 }, 0))
      .rejects.toMatchObject({ code: 'INVALID_VALUE' })
    await expectDeferred(id)
  })

  it('unready_vault_defers_verification_without_freezing', async () => {
    const id = await importDraft()
    // 啟動當下索引還在掃描：先等。最後掃描失敗 → 這次放棄，不擋住研究，也不凍結。
    vaultHas({}, 'scanning')
    let finished = false
    const first = startup().then(() => { finished = true })
    await flush()
    expect(finished).toBe(false)
    await expectDeferred(id)
    useVaultIndexStore.getState().setStatus('error', 'scan failed')
    await first
    await expectDeferred(id)

    // 下一次啟動：索引說好了卻一個檔案都沒有（資料夾還沒掛上之類），當成沒就緒。
    vaultHas({})
    await startup()
    await expectDeferred(id)

    // 再下一次：設定載入失敗。
    useSettingsHydrationStore.setState({ status: 'error' })
    vaultHas(CHANGED)
    await startup()
    await expectDeferred(id)
    expect(env.reads).toEqual([])

    // 第一次真的讀得到的啟動才算數。
    useSettingsHydrationStore.setState({ status: 'ready' })
    vaultHas(ORIGINAL)
    await startup()
    await expectVerified(id)
  })

  it.each<[string, () => () => void]>([
    ['讀取丟錯', () => {
      env.unreadable.add(NOTE_PATH)
      return () => env.unreadable.delete(NOTE_PATH)
    }],
    ['索引裡有、讀的時候檔案不在', () => {
      env.files.delete(NOTE_PATH)
      return () => vaultHas(ORIGINAL)
    }],
    ['讀到的內容沒有編號（可能寫到一半）', () => {
      env.files.set(NOTE_PATH, '')
      return () => vaultHas(ORIGINAL)
    }],
    ['同一個編號兩個檔、身分登記表指不出是哪一個', () => {
      vaultHas({ ...ORIGINAL, '30 筆記/管線（衝突副本）.md': NOTE.replace('內文', '另一份') })
      env.registry = []
      return () => vaultHas(ORIGINAL)
    }],
  ])('無法判定（%s）：不凍結、不記成驗過，下次啟動再試', async (_name, breakIt) => {
    const id = await importDraft()
    const repair = breakIt()
    await startup()
    await expectDeferred(id)
    repair()
    await startup()
    await expectVerified(id)
  })

  it('同一個編號有兩個檔：身分登記表指得出來就以它為準', async () => {
    const id = await importDraft()
    vaultHas({ ...ORIGINAL, '30 筆記/管線（衝突副本）.md': NOTE.replace('內文', '另一份') })
    await startup()
    await expectVerified(id)
  })

  it('確定讀到內容、但那個檔已經是另一個身分：凍結成讀不到對應版本，之後仍匯得出去', async () => {
    const id = await importDraft()
    // 索引還記著舊的，讀出來卻是別則筆記。
    env.files.set(NOTE_PATH, NOTE.replace(N1, 'N-20261127-100000-ZZZZ'))
    await startup()
    const frozen = await draft(id)
    expect(frozen.conflict).toEqual({
      reason: 'version-unreadable', detectedAt: expect.any(Number),
      mismatches: [{ id: N1, expected: contentVersion(NOTE), actual: null }],
    })
    expect(frozen.importOrigin!.verifiedAt).toBeUndefined()
    const bundle = await repo.exportBundle(SCOPE, id, researchBaseline({ id: M1, content: MOC }, [{ id: N1, content: NOTE }]))
    expect(JSON.parse(exportResearchWorkspace(bundle)).workspace.conflict.reason).toBe('version-unreadable')
  })

  it('確定有一項失配、另一項讀不到：照樣凍結，讀不到的也列進去（再匯出不能把它的基準換掉）', async () => {
    const id = await importDraft()
    vaultHas({ ...ORIGINAL, [MOC_PATH]: `${MOC}\n## 改過\n` })
    env.unreadable.add(NOTE_PATH)
    await startup()
    expect((await draft(id)).conflict).toMatchObject({
      reason: 'version-mismatch', mismatches: [{ id: M1 }, { id: N1, expected: contentVersion(NOTE), actual: null }],
    })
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
    await expectVerified(id)
  })

  it.each([['別庫內容對不上', CHANGED], ['別庫內容剛好一樣', ORIGINAL]])('讀到一半換了筆記庫（%s）：不凍結、也不記成驗過', async (_name, files) => {
    const id = await importDraft()
    env.onRead = () => {
      env.onRead = undefined
      env.vaultPath = '/other'
      vaultHas(files)
    }
    await startup()
    await expectDeferred(id)
  })

  it('只驗目前筆記庫裡帶匯入來源、還沒凍結的稿', async () => {
    const mine = await importDraft()
    const foreign = await importDraft(OTHER)
    const local: ResearchWorkspace = { ...sourceDraft, id: 'local', scope: SCOPE }
    await repo.createWorkspace(local)
    const already = await importDraft()
    await repo.freezeWorkspace(SCOPE, already, { reason: 'version-mismatch', detectedAt: 5, mismatches: [{ id: N1, expected: 'a', actual: null }] }, 0)
    const frozenBefore = await draft(already)
    vaultHas(CHANGED)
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
    vaultHas(CHANGED)
    env.window = 'editor-1'
    await startup()
    expect((await draft(id)).conflict).toBeUndefined()
    expect(env.reads).toEqual([])
  })

  it('每個程序只驗一次', async () => {
    const id = await importDraft()
    const recovery = createAppRecovery()
    await recovery.run()
    vaultHas(CHANGED)
    await recovery.run()
    await recovery.reconcile(SCOPE)
    expect((await draft(id)).conflict).toBeUndefined()
  })

  it('凍結寫不進去：整個啟動對帳算失敗，重試時只重驗、不再標一次中斷', async () => {
    const id = await importDraft()
    vaultHas(CHANGED)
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
    vaultHas(CHANGED)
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

  it('記「驗過」撞上使用者同時編輯：用最新版本再記，編輯保留', async () => {
    const id = await importDraft()
    let edited = false
    const execute = env.db.deps.executeRecordTransaction
    env.db.deps.executeRecordTransaction = async statements => {
      if (!edited && statements[0].sql.includes("'$.importOrigin.verifiedAt', $1")) {
        edited = true
        const stored = await draft(id)
        await repo.saveWorkspace(SCOPE, { ...stored, layout: { 'q:1': { collapsed: true } }, revision: 1 }, 0)
      }
      return execute(statements)
    }
    await startup()
    expect(edited).toBe(true)
    expect(await draft(id)).toMatchObject({ revision: 1, layout: { 'q:1': { collapsed: true } } })
    await expectVerified(id)
  })
})

describe('匯入當下的比對', () => {
  it('matching_import_records_verified_at_immediately', async () => {
    const startedAt = Date.now()
    const { review, apply } = await importThroughApp()
    expect(review.references).toEqual([])
    const { id } = await apply()
    const imported = await draft(id)
    expect(imported.conflict).toBeUndefined()
    expect(imported.importOrigin!.verifiedAt).toBeGreaterThanOrEqual(startedAt)

    // 匯入後立刻正常編輯引用筆記和 MOC，然後重開 App：不比、不讀、不凍結。
    vaultHas({ [MOC_PATH]: `${MOC}\n## 匯入後加的章節\n`, [NOTE_PATH]: CHANGED[NOTE_PATH] })
    env.reads = []
    await startup()
    expect(env.reads).toEqual([])
    expect(await draft(id)).toEqual(imported)
    await repo.saveWorkspace(SCOPE, { ...imported, revision: imported.revision + 1 }, imported.revision)
    expect(env.write).not.toHaveBeenCalled()
  })

  it.each([
    ['引用筆記版本不同', () => vaultHas(CHANGED), 'changed'],
    ['引用筆記確定不在這個庫', () => vaultHas({ [MOC_PATH]: MOC }), 'missing'],
  ])('%s：匯入就凍結，不記成驗過', async (_name, arrange, problem) => {
    arrange()
    const { review, apply } = await importThroughApp()
    expect(review.references).toEqual([{ kind: 'note', id: N1, problem }])
    const { id } = await apply()
    const imported = await draft(id)
    expect(imported.conflict).toMatchObject({ reason: 'version-mismatch', mismatches: [{ id: N1 }] })
    expect(imported.importOrigin).not.toHaveProperty('verifiedAt')
  })

  it.each<[string, 'moc' | 'note', () => void]>([
    ['讀取丟錯', 'note', () => env.unreadable.add(NOTE_PATH)],
    ['索引裡有、讀的時候檔案不在', 'note', () => env.files.delete(NOTE_PATH)],
    ['身分登記表還沒有這則筆記', 'note', () => { env.registry = [] }],
    ['MOC 快取還沒有這個領域', 'moc', () => useMocStore.setState({ mocs: [] })],
  ])('匯入當下無法判定（%s）：不凍結、不記，留給啟動重驗', async (_name, kind, arrange) => {
    arrange()
    const { review, apply } = await importThroughApp()
    expect(review.references).toEqual([{ kind, id: kind === 'moc' ? M1 : N1, problem: 'unreadable' }])
    const { id } = await apply()
    await expectDeferred(id)
    // 之後的啟動讀得到了才算數；內容確實變了就照樣凍結。
    env.unreadable.clear()
    env.registry = [{ id: N1, kind: 'N', path: NOTE_PATH }]
    vaultHas(kind === 'moc' ? { ...ORIGINAL, [MOC_PATH]: `${MOC}\n## 改過\n` } : CHANGED)
    await startup()
    expect((await draft(id)).conflict).toBeDefined()
  })

  it.each([
    ['索引還在掃描', () => useVaultIndexStore.setState({ status: 'scanning' })],
    ['索引裡一個檔案都沒有', () => vaultHas({})],
  ])('匯入當下筆記庫沒就緒（%s）：不凍結、不記', async (_name, arrange) => {
    arrange()
    const { review, apply } = await importThroughApp()
    expect(review.references.length).toBeGreaterThan(0)
    expect(review.references.every(item => item.problem === 'unreadable')).toBe(true)
    const { id } = await apply()
    await expectDeferred(id)
    vaultHas(ORIGINAL)
    await startup()
    await expectVerified(id)
  })

  it('確定失配和讀不到同時存在：匯入就凍結，兩項都記下', async () => {
    vaultHas({ ...ORIGINAL, [MOC_PATH]: `${MOC}\n## 改過\n` })
    env.unreadable.add(NOTE_PATH)
    const { review, apply } = await importThroughApp()
    expect(review.references).toEqual([{ kind: 'moc', id: M1, problem: 'changed' }, { kind: 'note', id: N1, problem: 'unreadable' }])
    const { id } = await apply()
    expect((await draft(id)).conflict).toMatchObject({ mismatches: [{ id: M1 }, { id: N1, actual: null }] })
    expect((await draft(id)).importOrigin).not.toHaveProperty('verifiedAt')
  })

  it('確認匯入時讀到一半換了筆記庫：什麼都不匯入', async () => {
    const { apply } = await importThroughApp()
    env.onRead = () => {
      env.onRead = undefined
      env.vaultPath = '/other'
      vaultHas(CHANGED)
    }
    await expect(apply()).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
    env.vaultPath = '/vault'
    expect(await repo.listWorkspaces(SCOPE)).toEqual([])
    expect(await repo.listWorkspaces(OTHER)).toEqual([])
  })

  it('匯出備份讀不到引用筆記時照舊失敗，不會默默寫出空的基準', async () => {
    const { apply } = await importThroughApp()
    const imported = await apply()
    env.unreadable.add(NOTE_PATH)
    const written: string[] = []
    await expect(exportResearchDraft(imported, false, {
      ...defaultResearchBackupDeps, pickSavePath: async () => '/Users/me/out.json',
      writeFile: async (_path, text) => { written.push(text) },
    })).rejects.toThrow('EIO')
    expect(written).toEqual([])
  })
})
