// ALMNC-96.2（P02）：研究工作稿的匯出、匯入預覽、rebind 與套用。資料一律經公開 API 寫入真的 node:sqlite。
import { describe, expect, it } from 'vitest'
import { createTestResearchDb } from '@/db/research-map.test-db'
import { researchEvidence, researchPublication, researchRun, researchStep } from '@/db/research-map.test-data'
import { contentVersion } from '@/lib/ops/version'
import { ResearchError } from './errors'
import { researchMocFixture } from './fixtures'
import { createResearchWorkspace } from './model'
import { commanderPublication, noteStep, reviewFixture } from './proposal.test-data'
import { without } from './without'
import {
  exportResearchWorkspace, importResearchWorkspace, previewResearchImport, researchBaseline, researchBaselineMismatches,
  type ImportOptions,
} from './portable'
import { createResearchRepository, type ResearchRepository } from './repository'
import type { ResearchBundle, ResearchPublication, ResearchScope, ResearchStepStatus, ResearchWorkspace } from './types'

const scopeA: ResearchScope = { vaultIdentity: 'default:article' }
const scopeB: ResearchScope = { vaultIdentity: '/vault-b' }
const MOC = 'M-20261127-000000-AAAA'
const CHAPTER = 'C-20261127-000000-BBBB'
const MATERIAL = 'N-20261127-000000-CCCC'
const CITED = 'N-20261127-000000-DDDD'
const mocText = `---\nid: ${MOC}\nkind: domain\n---\n# 領域`
const noteTexts: Record<string, string> = { [MATERIAL]: '素材內容', [CITED]: '被引用的筆記' }
const baseline = researchBaseline({ id: MOC, content: mocText }, Object.entries(noteTexts).map(([id, content]) => ({ id, content })))
const sameVersions = Object.fromEntries([baseline.moc, ...baseline.notes].map(item => [item.id, item.contentHash]))

const UNDECIDED: ResearchStepStatus[] = ['pending', 'applying', 'partial', 'conflict', 'interrupted']
const DECIDED: ResearchStepStatus[] = ['applied', 'rejected', 'superseded', 'undone', 'removed']

function sequence(prefix: string) {
  let next = 0
  return () => `${prefix}-${++next}`
}
const options = (over: Partial<ImportOptions> = {}): ImportOptions => ({ targetVersions: sameVersions, now: 9000, newId: sequence('new'), ...over })

/** 每個可選欄位都填上，匯出入若漏掉任何一欄，往返比對會抓到。 */
async function seedSource(repo: ResearchRepository, scope: ResearchScope = scopeA) {
  const workspace: ResearchWorkspace = {
    ...createResearchWorkspace(scope, researchMocFixture(MOC, CHAPTER, '筆記'), 1000),
    id: 'w1', revision: 3,
    questions: [
      { id: 'q:1', parentRef: `m:${MOC}`, text: '主要問題', origin: 'manual' },
      { id: 'q:2', parentRef: 'q:1', text: '建議的追問', origin: 'suggested' },
    ],
    layout: { 'q:1': { x: 10.5, y: -4, collapsed: true } },
    selectedMaterials: [
      { ref: `n:${MATERIAL}`, kind: 'note', versionHash: 'v-material', excerpt: '節錄' },
      { ref: 'S-20261127-000000-EEEE', kind: 'source', versionHash: 'v-source' },
    ],
  }
  await repo.createWorkspace(workspace)
  const base = researchRun(scope, 'r1', 'w1', {
    status: 'ready', taskId: 'task-runtime-only', stopReason: 'done', evidenceIds: ['e1', 'e2'],
    answer: { summary: '研究結果', claims: [{ text: '主張', stance: 'supports', evidenceIds: ['e1', 'e2'] }], gaps: ['缺口'], sufficiency: 'sufficient' },
  })
  const run = { ...base, input: { ...base.input, materials: workspace.selectedMaterials } }
  await repo.saveRun(scope, run, null)
  await repo.saveRun(scope, researchRun(scope, 'r2', 'w1', { status: 'queued', createdAt: 2000 }), null)
  const evidence = [
    researchEvidence('e1', 'r1', { sourceId: 'S-20261127-000000-EEEE', url: 'https://example.test/a', quote: '網頁引文' }),
    researchEvidence('e2', 'r1', { noteId: CITED, check: 'selected_note', quote: '筆記引文' }),
  ]
  await repo.saveEvidence(scope, evidence)
  const steps = [...UNDECIDED, ...DECIDED].map(status => researchStep('p2', status, {
    status, targetRef: `note:${status}`, before: `前 ${status}`, beforeHash: 'before', dependsOn: status === 'pending' ? [] : ['pending'],
    opIds: [`op-${status}`], outboxState: status === 'pending' ? 'pending' : 'submitted',
    submitReceipt: { collectItemId: `research:p2:${status}:r0`, proposalId: `research:p2:${status}:r0:proposal`, submittedAt: 1500 },
    ...(status === 'removed' ? { tombstone: { removedAt: 1600 } } : {}),
    ...(status === 'conflict' ? { repairState: 'needs_repair' as const, repairReason: '壞資料' } : {}),
  }))
  await repo.savePublication(scope, researchPublication(scope, 'p2', 'r1', { createdAt: 1000, sourceIds: ['S-20261127-000000-EEEE'], steps }), null)
  await repo.savePublication(scope, researchPublication(scope, 'p1', 'r1', { createdAt: 900, supersededBy: 'p2', steps: [researchStep('p1', 's1', { status: 'superseded' })] }), null)
  return { workspace, run, evidence }
}

async function source() {
  const db = createTestResearchDb()
  const repo = createResearchRepository(db.deps)
  const seeded = await seedSource(repo)
  const raw = exportResearchWorkspace(await repo.exportBundle(scopeA, 'w1', baseline))
  return { db, repo, raw, ...seeded }
}

async function snapshot(repo: ResearchRepository, scope: ResearchScope) {
  return {
    workspaces: await repo.listWorkspaces(scope),
    runs: await repo.listRuns(scope),
    publications: await repo.listPublications(scope),
  }
}

const codeOf = (action: () => unknown) => {
  try {
    action()
  } catch (error) {
    return error instanceof ResearchError ? error.code : error
  }
  return 'ok'
}

describe('匯出與匯入往返', () => {
  it('portable_roundtrip_preserves_pending_research', async () => {
    const { repo, raw, workspace, run, evidence } = await source()
    expect(JSON.parse(raw)).toMatchObject({ format: 'almanac-research', version: 1, baseline })
    const before = await snapshot(repo, scopeA)

    // 同一個庫、同一組 UUID：建新副本，不覆蓋。
    const bundle = importResearchWorkspace(raw, scopeA, options())
    await repo.importBundle(scopeA, bundle)
    expect(await repo.getWorkspace(scopeA, 'w1')).toEqual(before.workspaces[0])
    expect(await repo.listWorkspaces(scopeA)).toHaveLength(2)

    const id = bundle.workspace.id
    const copy = (await repo.getWorkspace(scopeA, id))!
    expect(id).not.toBe('w1')
    expect(copy).toMatchObject({ revision: 3, createdAt: 1000, updatedAt: 9000, mocId: MOC })
    expect(copy.questions).toEqual(workspace.questions)
    expect(copy.layout).toEqual(workspace.layout)
    expect(copy.selectedMaterials).toEqual(workspace.selectedMaterials)
    expect(copy).not.toHaveProperty('conflict')

    const runs = await repo.listRuns(scopeA, id)
    expect(runs.map(item => item.status)).toEqual(['ready', 'interrupted'])
    // 匯入當下版本一致：當場就算驗過（P06）。
    expect(copy.importOrigin).toEqual({ sourceWorkspaceId: 'w1', sourceVaultIdentity: scopeA.vaultIdentity, importedAt: 9000, runIds: runs.map(item => item.id), baseline, verifiedAt: 9000 })
    const [ready] = runs
    expect(ready.input).toMatchObject({ runId: ready.id, workspaceId: id, question: run.input.question, frozenText: run.input.frozenText, materials: run.input.materials })
    expect(ready.input.requestId).not.toBe(run.input.requestId)
    expect(ready).toMatchObject({ stopReason: 'done', answer: { summary: '研究結果', gaps: ['缺口'], sufficiency: 'sufficient' } })

    const copied = await repo.listEvidence(scopeA, ready.id)
    const unowned = (item: (typeof evidence)[number]) => without(item, 'id', 'runId')
    expect(copied.map(unowned)).toEqual(evidence.map(unowned))
    expect(ready.evidenceIds).toEqual(copied.map(item => item.id))
    expect(ready.answer!.claims[0].evidenceIds).toEqual(copied.map(item => item.id))
    expect(copied.map(item => item.id)).not.toContain('e1')

    const originals = await repo.listPublications(scopeA, 'r1')
    const [older, newer] = await repo.listPublications(scopeA, ready.id)
    expect(older.supersededBy).toBe(newer.id)
    expect(newer.sourceIds).toEqual(['S-20261127-000000-EEEE'])
    const content = ({ id: stepId, type, targetRef, before: old, after, beforeHash, afterHash, dependsOn, tombstone }: ResearchPublication['steps'][number]) =>
      ({ id: stepId, type, targetRef, before: old, after, beforeHash, afterHash, dependsOn, tombstone })
    expect(newer.steps.map(content)).toEqual(originals[1].steps.map(content))

    // 匯入的副本再匯出、匯入到另一個資料庫：內容仍在，原始狀態不遺失。
    const again = importResearchWorkspace(exportResearchWorkspace(await repo.exportBundle(scopeA, id, baseline)), scopeA, options({ newId: sequence('again') }))
    const other = createResearchRepository(createTestResearchDb().deps)
    await other.importBundle(scopeA, again)
    const [, second] = await other.listPublications(scopeA)
    expect(second.steps.map(step => [step.status, step.importedStatus])).toEqual(newer.steps.map(step => [step.status, step.importedStatus]))
    expect(second.historical).toEqual({ sourcePublicationId: newer.id, sourceVaultIdentity: scopeA.vaultIdentity, importedAt: 9000 })
    expect((await other.getWorkspace(scopeA, again.workspace.id))?.questions).toEqual(workspace.questions)
  })

  it('匯出只留格式裡的欄位：不帶 taskId、金鑰或其他執行期內容', async () => {
    const { repo } = await source()
    const bundle = await repo.exportBundle(scopeA, 'w1', baseline)
    const tainted = {
      ...bundle, apiKey: 'sk-secret',
      workspace: { ...bundle.workspace, token: 'sk-secret' },
      runs: bundle.runs.map(item => ({ ...item, approval: 'sk-secret', input: { ...item.input, apiKey: 'sk-secret' } })),
    }
    const raw = exportResearchWorkspace(tainted as ResearchBundle)
    expect(raw).not.toContain('sk-secret')
    expect(raw).not.toContain('task-runtime-only')
  })

  it('基準版本用 contentVersion；缺任何引用筆記的基準就不能匯出', async () => {
    const { repo } = await source()
    expect(baseline.moc).toEqual({ id: MOC, contentHash: contentVersion(mocText) })
    expect(researchBaseline({ id: MOC, content: mocText.replace(/\n/g, '\r\n') }, []).moc).toEqual(baseline.moc)
    for (const missing of [MATERIAL, CITED]) {
      const bundle = await repo.exportBundle(scopeA, 'w1', { ...baseline, notes: baseline.notes.filter(item => item.id !== missing) })
      expect(codeOf(() => exportResearchWorkspace(bundle))).toBe('INVALID_BUNDLE')
    }
    await expect(repo.exportBundle(scopeB, 'w1', baseline)).rejects.toThrow('NOT_FOUND')
  })

  it('未知版本與壞資料在解析時就拒絕', async () => {
    const { raw } = await source()
    const broken = (mutate: (value: any) => void) => {
      const value = JSON.parse(raw)
      mutate(value)
      return JSON.stringify(value)
    }
    const cases: Array<[string, string]> = [
      ['不是 JSON', 'INVALID_BUNDLE'],
      ['null', 'INVALID_BUNDLE'],
      [broken(value => { value.format = 'other' }), 'INVALID_BUNDLE'],
      [broken(value => { value.version = 2 }), 'UNSUPPORTED_VERSION'],
      [broken(value => { value.workspace.schemaVersion = 2 }), 'UNSUPPORTED_VERSION'],
      [broken(value => { value.runs[0].status = 'done' }), 'INVALID_BUNDLE'],
      [broken(value => { value.runs[0].input.scope = scopeB }), 'INVALID_BUNDLE'],
      [broken(value => { value.runs[0].input.workspaceId = 'other' }), 'INVALID_BUNDLE'],
      [broken(value => { value.runs[0].input.runId = 'other' }), 'INVALID_BUNDLE'],
      [broken(value => { value.runs.push(value.runs[0]) }), 'INVALID_BUNDLE'],
      [broken(value => { value.evidence[0].runId = 'other' }), 'INVALID_BUNDLE'],
      [broken(value => { value.evidence.push(value.evidence[0]) }), 'INVALID_BUNDLE'],
      [broken(value => { value.publications[0].runId = 'other' }), 'INVALID_BUNDLE'],
      [broken(value => { value.publications[0].scope = scopeB }), 'INVALID_BUNDLE'],
      [broken(value => { value.publications[1].steps.push(value.publications[1].steps[0]) }), 'INVALID_BUNDLE'],
      [broken(value => { value.baseline.moc.id = 'M-20261127-000000-ZZZZ' }), 'INVALID_BUNDLE'],
      [broken(value => { value.baseline.notes = [] }), 'INVALID_BUNDLE'],
      [broken(value => { delete value.evidence }), 'INVALID_BUNDLE'],
    ]
    for (const [input, code] of cases) {
      expect([input.slice(0, 40), codeOf(() => importResearchWorkspace(input, scopeA, options()))]).toEqual([input.slice(0, 40), code])
      expect(codeOf(() => previewResearchImport(input, scopeA))).toBe(code)
    }
  })
})

describe('沒有座標的布局紀錄（ALMNC-96.4）', () => {
  it('只因折疊寫下的紀錄匯出匯入後仍沒有座標', () => {
    const workspace = { ...createResearchWorkspace(scopeA, researchMocFixture(MOC, CHAPTER, MATERIAL), 1), layout: { 'q:1': { collapsed: true }, 'q:2': { x: 3, y: 4, collapsed: false } } }
    const raw = exportResearchWorkspace({
      format: 'almanac-research', version: 1, workspace, runs: [], evidence: [], publications: [],
      baseline: researchBaseline({ id: MOC, content: mocText }, []),
    })

    expect(importResearchWorkspace(raw, scopeA, options()).workspace.layout).toEqual(workspace.layout)
  })
})

describe('rebind 與唯讀歷史', () => {
  it('rebind_never_reactivates_foreign_publications', async () => {
    const { repo: sourceRepo, raw } = await source()
    const sourceBefore = await snapshot(sourceRepo, scopeA)

    const preview = previewResearchImport(raw, scopeB, sameVersions)
    expect(preview).toMatchObject({ sourceScope: scopeA, targetScope: scopeB, foreign: true, sourceWorkspaceId: 'w1', mocId: MOC,
      counts: { questions: 2, runs: 2, evidence: 2, publications: 2 }, unfinishedRunIds: ['r2'], mismatches: [] })
    expect(preview.undecidedSteps).toEqual(UNDECIDED.map(status => ({ publicationId: 'p2', stepId: status, status })))
    expect([...preview.requiredNoteIds].sort()).toEqual([MATERIAL, CITED])
    expect(previewResearchImport(raw, scopeA)).toMatchObject({ foreign: false, mismatches: null })

    expect(codeOf(() => importResearchWorkspace(raw, scopeB, options()))).toBe('SCOPE_MISMATCH')

    // 異庫（顯式 rebind）與同庫（預設庫各機同名）都只當唯讀歷史。
    for (const [target, rebind] of [[scopeB, true], [scopeA, false]] as const) {
      const db = createTestResearchDb()
      const repo = createResearchRepository(db.deps)
      const bundle = importResearchWorkspace(raw, target, options({ rebind }))
      await repo.importBundle(target, bundle)

      const publications = await repo.listPublications(target)
      expect(publications.map(item => item.id)).not.toContain('p2')
      for (const publication of publications) {
        expect(publication.scope).toEqual(target)
        expect(publication.historical?.sourceVaultIdentity).toBe(scopeA.vaultIdentity)
        for (const step of publication.steps) {
          expect(UNDECIDED).not.toContain(step.status)
          expect(step.outboxState).toBe('withdrawn')
          expect(step.opIds).toEqual([])
          for (const key of ['collectItemId', 'proposalId', 'submitReceipt', 'repairState', 'repairReason']) expect(step).not.toHaveProperty(key)
        }
      }
      const newer = publications.find(item => item.historical!.sourcePublicationId === 'p2')!
      expect(newer.steps.map(step => [step.id, step.status, step.importedStatus])).toEqual([
        ...UNDECIDED.map(status => [status, 'superseded', status]),
        ...DECIDED.map(status => [status, status, status]),
      ])

      const revived: ResearchPublication = {
        ...newer, revision: newer.revision + 1,
        steps: [researchStep(newer.id, 'pending')],
      }
      const live = without(revived, 'historical')
      await expect(repo.savePublication(target, revived, newer.revision)).rejects.toThrow('READONLY_HISTORY')
      await expect(repo.savePublication(target, live, newer.revision)).rejects.toThrow('READONLY_HISTORY')
      await expect(repo.setStepRepair(target, newer.id, 'pending', {}, newer.revision)).rejects.toThrow('READONLY_HISTORY')
      const [run] = await repo.listRuns(target)
      await expect(repo.saveRun(target, { ...run, status: 'queued', revision: run.revision + 1 }, run.revision)).rejects.toThrow('READONLY_HISTORY')
      await expect(repo.saveEvidence(target, [researchEvidence('added', run.id)])).rejects.toThrow('READONLY_HISTORY')
      await expect(repo.savePublication(target, researchPublication(target, 'fresh', run.id), null)).rejects.toThrow('READONLY_HISTORY')
      expect(await repo.markInterrupted(target, 9999)).toEqual([])
      expect(await repo.listPublications(target)).toEqual(publications)
      expect(await repo.listEvidence(target, run.id)).toHaveLength(2)
      expect(await repo.getPublication(target, 'fresh')).toBeNull()

      // 在匯入的工作稿上重新研究是新的 run，照常可寫。
      await repo.saveRun(target, researchRun(target, 'rerun', bundle.workspace.id, { status: 'ready' }), null)
      await repo.savePublication(target, researchPublication(target, 'fresh', 'rerun'), null)
    }
    expect(await snapshot(sourceRepo, scopeA)).toEqual(sourceBefore)
  })

  it('importBundle 只收匯入轉換過的資料', async () => {
    const { raw } = await source()
    const repo = createResearchRepository(createTestResearchDb().deps)
    const good = () => importResearchWorkspace(raw, scopeA, options())
    const tampered: Array<(bundle: any) => void> = [
      bundle => { delete bundle.workspace.importOrigin },
      bundle => { delete bundle.publications[0].historical },
      bundle => { bundle.publications[1].steps[0].status = 'pending' },
      bundle => { bundle.publications[1].steps[0].outboxState = 'pending' },
      bundle => { bundle.publications[1].steps[0].collectItemId = 'research:live' },
      bundle => { bundle.publications[1].steps[0].proposalId = 'research:live:proposal' },
      bundle => { bundle.publications[1].steps[0].submitReceipt = { collectItemId: 'a', proposalId: 'b', submittedAt: 1 } },
      bundle => { bundle.publications[1].steps[0].opIds = ['op'] },
      bundle => { bundle.runs[1].status = 'queued' },
      bundle => { bundle.runs[1].status = 'running' },
    ]
    for (const mutate of tampered) {
      const bundle = good()
      mutate(bundle)
      await expect(repo.importBundle(scopeA, bundle)).rejects.toThrow('INVALID_IMPORT')
    }
    // 沒轉換過的原始匯出檔不能直接套用。
    await expect(repo.importBundle(scopeA, JSON.parse(raw))).rejects.toThrow('INVALID_IMPORT')
    await expect(repo.importBundle(scopeB, good())).rejects.toThrow('SCOPE_MISMATCH')
    expect(await snapshot(repo, scopeA)).toEqual({ workspaces: [], runs: [], publications: [] })
  })

  it('importBundle 是單一交易：撞 id 或寫到一半失敗，什麼都不留', async () => {
    const { raw } = await source()
    const db = createTestResearchDb()
    const repo = createResearchRepository(db.deps)
    const first = importResearchWorkspace(raw, scopeA, options())
    await repo.importBundle(scopeA, first)
    const stored = await snapshot(repo, scopeA)
    await expect(repo.importBundle(scopeA, first)).rejects.toThrow('ID_CONFLICT')

    // 只有最後一筆 publication 撞號：前面的工作稿、run、證據都要還原。
    const collide = importResearchWorkspace(raw, scopeA, options({ newId: sequence('second') }))
    const taken = first.publications[0].id
    const last = collide.publications.at(-1)!
    const renamed = { ...collide, publications: [...collide.publications.slice(0, -1), { ...last, id: taken }] }
    await expect(repo.importBundle(scopeA, renamed)).rejects.toThrow('ID_CONFLICT')

    const statements = 1 + collide.runs.length + collide.evidence.length + collide.publications.length
    db.fail.statement = (_sql, index) => index === statements - 1 ? 'disk I/O error' : undefined
    await expect(repo.importBundle(scopeA, collide)).rejects.toMatchObject({ code: 'DB_ERROR' })
    db.fail.statement = undefined
    expect(await snapshot(repo, scopeA)).toEqual(stored)
    expect(db.rows('select count(*) as count from research_evidence')).toEqual([{ count: 2 }])
  })
})

describe('基準版本失配', () => {
  const changed = { ...sameVersions, [CITED]: contentVersion('改過了') }

  it('只和目標庫比對；缺少或讀不到的一律算失配', () => {
    expect(researchBaselineMismatches(baseline, sameVersions)).toEqual([])
    expect(researchBaselineMismatches(baseline, changed)).toEqual([{ id: CITED, expected: contentVersion(noteTexts[CITED]), actual: contentVersion('改過了') }])
    expect(researchBaselineMismatches(baseline, {}).map(item => item.id)).toEqual([MOC, MATERIAL, CITED])
    expect(researchBaselineMismatches(researchBaseline({ id: MOC, content: null }, []), { [MOC]: null })).toEqual([{ id: MOC, expected: null, actual: null }])
  })

  it('失配的匯入稿凍結為 conflict，且再匯出不能把基準洗成目前版本', async () => {
    const { raw } = await source()
    const repo = createResearchRepository(createTestResearchDb().deps)
    const bundle = importResearchWorkspace(raw, scopeB, options({ rebind: true, targetVersions: changed }))
    expect(bundle.workspace.conflict).toEqual({ reason: 'version-mismatch', detectedAt: 9000,
      mismatches: [{ id: CITED, expected: contentVersion(noteTexts[CITED]), actual: contentVersion('改過了') }] })
    await repo.importBundle(scopeB, bundle)
    const frozen = (await repo.getWorkspace(scopeB, bundle.workspace.id))!
    expect(frozen.conflict).toEqual(bundle.workspace.conflict)

    const thawed = without(frozen, 'conflict')
    await expect(repo.saveWorkspace(scopeB, { ...frozen, revision: 4 }, 3)).rejects.toThrow('WORKSPACE_FROZEN')
    await expect(repo.saveWorkspace(scopeB, { ...thawed, revision: 4 }, 3)).rejects.toThrow('WORKSPACE_FROZEN')
    await expect(repo.saveRun(scopeB, researchRun(scopeB, 'rerun', frozen.id), null)).rejects.toThrow('WORKSPACE_FROZEN')
    expect(await repo.getWorkspace(scopeB, frozen.id)).toEqual(frozen)
    expect(await repo.getRun(scopeB, 'rerun')).toBeNull()

    const targetBaseline = { ...baseline, notes: baseline.notes.map(item => item.id === CITED ? { ...item, contentHash: changed[CITED] } : item) }
    const exported = await repo.exportBundle(scopeB, frozen.id, targetBaseline)
    expect(exported.baseline).toEqual(baseline)
    const back = importResearchWorkspace(exportResearchWorkspace(exported), scopeB, options({ targetVersions: changed, newId: sequence('back') }))
    expect(back.workspace.conflict?.mismatches.map(item => item.id)).toEqual([CITED])
  })

  it('呼叫端沒附上失配項目的基準，再匯出仍保留，不會因此解凍', async () => {
    const repo = createResearchRepository(createTestResearchDb().deps)
    await seedSource(repo)
    const extra = 'N-20261127-000000-FFFF'
    await repo.freezeWorkspace(scopeA, 'w1', { reason: 'version-mismatch', detectedAt: 9500, mismatches: [{ id: extra, expected: 'old', actual: 'new' }] }, 3)
    const exported = await repo.exportBundle(scopeA, 'w1', baseline)
    expect(exported.baseline.notes).toEqual([...baseline.notes, { id: extra, contentHash: 'old' }])
    const back = importResearchWorkspace(exportResearchWorkspace(exported), scopeA, options({ targetVersions: { ...sameVersions, [extra]: 'new' } }))
    expect(back.workspace.conflict?.mismatches).toEqual([{ id: extra, expected: 'old', actual: 'new' }])
  })

  it('freezeWorkspace 供啟動時重驗使用；一般儲存不能加上或拿掉匯入資訊', async () => {
    const { raw } = await source()
    const db = createTestResearchDb()
    const repo = createResearchRepository(db.deps)
    const bundle = importResearchWorkspace(raw, scopeA, options())
    await repo.importBundle(scopeA, bundle)
    const imported = (await repo.getWorkspace(scopeA, bundle.workspace.id))!
    const conflict = { reason: 'version-mismatch' as const, detectedAt: 9500, mismatches: [{ id: MOC, expected: 'a', actual: 'b' }] }

    const plain = without(imported, 'importOrigin')
    await expect(repo.saveWorkspace(scopeA, { ...plain, revision: 4 }, 3)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.saveWorkspace(scopeA, { ...imported, conflict, revision: 4 }, 3)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.createWorkspace({ ...imported, id: 'forged' })).rejects.toThrow('INVALID_VALUE')
    await expect(repo.createWorkspace({ ...plain, id: 'forged', conflict })).rejects.toThrow('INVALID_VALUE')
    // 匯入稿的人工編輯照常保存。
    await repo.saveWorkspace(scopeA, { ...imported, revision: 4, questions: [] }, 3)

    await expect(repo.freezeWorkspace(scopeA, imported.id, conflict, 3)).rejects.toThrow('STALE_REVISION')
    await expect(repo.freezeWorkspace(scopeA, imported.id, { ...conflict, mismatches: [] }, 4)).rejects.toThrow('INVALID_VALUE')
    const frozen = await repo.freezeWorkspace(scopeA, imported.id, conflict, 4)
    expect(frozen).toMatchObject({ revision: 5, conflict, importOrigin: imported.importOrigin, updatedAt: 9500 })
    expect(await repo.getWorkspace(scopeA, imported.id)).toEqual(frozen)
    await expect(repo.freezeWorkspace(scopeA, imported.id, conflict, 5)).rejects.toThrow('WORKSPACE_FROZEN')
  })

  it('凍結後不能新增出版，既有的可寫 journal 仍可記錄決策', async () => {
    const db = createTestResearchDb()
    const repo = createResearchRepository(db.deps)
    await seedSource(repo)
    const live = (await repo.getPublication(scopeA, 'p2'))!
    await repo.freezeWorkspace(scopeA, 'w1', { reason: 'version-mismatch', detectedAt: 9500, mismatches: [{ id: MOC, expected: 'a', actual: 'b' }] }, 3)
    await expect(repo.savePublication(scopeA, researchPublication(scopeA, 'fresh', 'r1'), null)).rejects.toThrow('WORKSPACE_FROZEN')
    await repo.savePublication(scopeA, { ...live, revision: 1 }, 0)
    expect(await repo.markInterrupted(scopeA, 9600)).toEqual(['r2'])
  })
})

// ALMNC-96.8（P08）：指揮官提案的審核內容跟著備份走，匯入後證據換新 id、指向來源庫卡片的欄位拿掉。
describe('提案審核內容的匯出入', () => {
  it('審核內容保留，evidence id 改成匯入後的新 id，supersedes 不帶到別的庫', async () => {
    const { repo } = await source()
    const sources = [
      { evidenceId: 'e1', title: '網頁', url: 'https://example.test/a', check: 'page_match' as const },
      { evidenceId: 'e2', title: '筆記', noteId: CITED, check: 'selected_note' as const },
    ]
    const step = noteStep('p3', 's1', 'note.create', {
      itemRevision: 0, evidenceIds: ['e1', 'e2'], sources,
      supersedes: { publicationId: 'p2', stepId: 's1', proposalKey: 'collect:research:p2:s1:r0:research:p2:s1:r0:proposal' },
    })
    await repo.savePublication(scopeA, commanderPublication(scopeA, 'p3', 'r1', { createdAt: 1100, steps: [step] }), null)
    const raw = exportResearchWorkspace(await repo.exportBundle(scopeA, 'w1', baseline))
    const exported = (JSON.parse(raw) as ResearchBundle).publications.find(item => item.id === 'p3')!
    expect(exported.steps[0].review).toEqual(step.review)

    const imported = importResearchWorkspace(raw, scopeB, options({ rebind: true }))
    const copy = imported.publications.find(item => item.historical?.sourcePublicationId === 'p3')!
    const evidenceIds = imported.evidence.map(item => item.id)
    const review = copy.steps[0].review!
    expect(review.evidenceIds).toEqual(evidenceIds)
    expect(review.sources.map(item => item.evidenceId)).toEqual(evidenceIds)
    expect(review).not.toHaveProperty('supersedes')
    expect(review.body).toBe(step.review!.body)
    expect(() => exportResearchWorkspace(imported)).not.toThrow()
  })

  it('審核內容格式不對的備份整份拒絕', async () => {
    const { raw } = await source()
    const bundle = JSON.parse(raw) as ResearchBundle
    bundle.publications[0].steps[0].review = { ...reviewFixture(), approval: 'yes' } as never
    expect(codeOf(() => previewResearchImport(JSON.stringify(bundle), scopeA))).toBe('INVALID_BUNDLE')
  })
})
