// ALMNC-96.2（P02）：研究工作稿的保存、CAS、隔離與重啟恢復。業務資料一律走公開 API。
import { describe, expect, it, vi } from 'vitest'
import { DECIDED_KEEP_MS, loadItems, saveItems, type CollectStorage } from '@/lib/collect/persist'
import { researchMocFixture } from '@/lib/research-map/fixtures'
import { applyQuestionEdit, createResearchWorkspace } from '@/lib/research-map/model'
import { createResearchRepository } from '@/lib/research-map/repository'
import type { ResearchEvidence, ResearchPublication, ResearchPublicationStep, ResearchRun, ResearchScope, ResearchStatus, ResearchStepStatus, ResearchWorkspace } from '@/lib/research-map/types'
import { createTestResearchDb } from './research-map.test-db'
import { researchEvidence, researchPublication, researchRun, researchStep } from './research-map.test-data'

const scopeA: ResearchScope = { vaultIdentity: '/vault-a' }
const scopeB: ResearchScope = { vaultIdentity: '/vault-b' }
const MOC = 'M-20261127-000000-AAAA'
const moc = researchMocFixture(MOC, 'C-20261127-000000-BBBB', '筆記')

function workspace(scope: ResearchScope, id: string, now = 1000): ResearchWorkspace {
  return { ...createResearchWorkspace(scope, moc, now), id }
}
const edit = (value: ResearchWorkspace, text: string, now = 2000) => applyQuestionEdit(
  value, { type: 'add', question: { id: `q:${text}`, parentRef: `m:${MOC}`, text, origin: 'manual' } }, value.revision, now, moc,
)

function setup() {
  const db = createTestResearchDb()
  return { db, repo: createResearchRepository(db.deps) }
}

describe('研究表的初始化', () => {
  it('第一次使用才建五張表，可重入且不改既有資料', async () => {
    const { db, repo } = setup()
    db.sqlite.exec("create table notes (id integer primary key, title text); insert into notes values (1, '原有資料')")
    const tables = () => db.rows<{ name: string }>("select name from sqlite_master where type = 'table' and name like 'research_%' order by name").map(row => row.name)
    expect(tables()).toEqual([])
    await repo.createWorkspace(workspace(scopeA, 'w1'))
    expect(tables()).toEqual(['research_budget', 'research_evidence', 'research_publications', 'research_runs', 'research_workspaces'])
    // 重開（新的 repository）再初始化一次。
    const reopened = createResearchRepository(db.deps)
    expect(await reopened.getWorkspace(scopeA, 'w1')).toMatchObject({ id: 'w1', revision: 0 })
    expect(db.rows('select * from notes')).toEqual([{ id: 1, title: '原有資料' }])
  })

  it('初始化失敗會回 DB_ERROR，下次呼叫可重試', async () => {
    const { db } = setup()
    let broken = true
    const repo = createResearchRepository({
      ...db.deps,
      getDb: async () => {
        if (broken) throw 'disk I/O error'
        return db.deps.getDb()
      },
    })
    await expect(repo.listWorkspaces(scopeA)).rejects.toMatchObject({ code: 'DB_ERROR', cause: 'disk I/O error' })
    broken = false
    expect(await repo.listWorkspaces(scopeA)).toEqual([])
  })
})

describe('工作稿', () => {
  it('same_uuid_in_two_vaults_stays_isolated', async () => {
    const { repo } = setup()
    const a = workspace(scopeA, 'same')
    const b = { ...workspace(scopeB, 'same'), createdAt: 5, updatedAt: 5 }
    await repo.createWorkspace(a)
    await repo.createWorkspace(b)
    await repo.saveWorkspace(scopeA, edit(a, 'A 的問題'), 0)
    expect((await repo.getWorkspace(scopeA, 'same'))?.questions.map(q => q.text)).toEqual(['A 的問題'])
    expect(await repo.getWorkspace(scopeB, 'same')).toEqual(b)
    expect((await repo.listWorkspaces(scopeA)).map(item => item.scope)).toEqual([scopeA])
    expect(await repo.listWorkspaces(scopeB)).toEqual([b])
    expect(await repo.getWorkspace({ vaultIdentity: '/vault-c' }, 'same')).toBeNull()
    // 拿 A 的內容寫進 B：scope 不符，直接拒絕。
    await expect(repo.saveWorkspace(scopeB, edit(a, '串庫'), 0)).rejects.toThrow('SCOPE_MISMATCH')

    // run／證據／publication 在兩庫用同一組 id。
    for (const scope of [scopeA, scopeB]) {
      const label = scope.vaultIdentity
      await repo.saveRun(scope, researchRun(scope, 'r1', 'same', { stopReason: label }), null)
      await repo.saveEvidence(scope, [researchEvidence('e1', 'r1', { quote: label })])
      await repo.savePublication(scope, researchPublication(scope, 'p1', 'r1', { authorAgentId: label }), null)
    }
    const stored = (await repo.getRun(scopeA, 'r1'))!
    await repo.saveRun(scopeA, { ...stored, revision: 1, status: 'failed' }, 0)
    await repo.markInterrupted(scopeA, 9000)
    for (const scope of [scopeA, scopeB]) {
      const label = scope.vaultIdentity
      expect((await repo.listRuns(scope)).map(run => [run.id, run.stopReason])).toEqual([['r1', label]])
      expect((await repo.listRuns(scope, 'same')).length).toBe(1)
      expect((await repo.listEvidence(scope, 'r1')).map(item => item.quote)).toEqual([label])
      expect((await repo.listPublications(scope)).map(item => item.authorAgentId)).toEqual([label])
      expect((await repo.getPublication(scope, 'p1'))?.scope).toEqual(scope)
    }
    expect((await repo.getRun(scopeB, 'r1'))?.status).toBe('running')
    await expect(repo.saveRun(scopeB, researchRun(scopeA, 'r2', 'same'), null)).rejects.toThrow('SCOPE_MISMATCH')
    await expect(repo.savePublication(scopeB, researchPublication(scopeA, 'p2', 'r1'), null)).rejects.toThrow('SCOPE_MISMATCH')
  })

  it('cas_and_transaction_failure_preserve_previous_revision', async () => {
    const { db, repo } = setup()
    const original = workspace(scopeA, 'w1')
    await repo.createWorkspace(original)
    const first = edit(original, '第一版')
    await repo.saveWorkspace(scopeA, first, 0)

    const stale = edit(original, '舊視窗')
    await expect(repo.saveWorkspace(scopeA, stale, 0)).rejects.toThrow('STALE_REVISION')
    expect(await repo.getWorkspace(scopeA, 'w1')).toEqual(first)

    db.fail.statement = () => 'disk I/O error'
    await expect(repo.saveWorkspace(scopeA, edit(first, '寫到一半'), 1)).rejects.toMatchObject({ code: 'DB_ERROR' })
    db.fail.statement = undefined
    expect(await repo.getWorkspace(scopeA, 'w1')).toEqual(first)

    await expect(repo.createWorkspace(original)).rejects.toThrow('STALE_REVISION')
    expect(await repo.getWorkspace(scopeA, 'w1')).toEqual(first)
  })

  it('新版本號必須大於 expectedRevision，MOC 不可換', async () => {
    const { repo } = setup()
    const original = workspace(scopeA, 'w1')
    await repo.createWorkspace(original)
    await expect(repo.saveWorkspace(scopeA, { ...original, updatedAt: 9 }, 0)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.saveWorkspace(scopeA, { ...original, revision: 1, mocId: 'M-20261127-000000-ZZZZ' }, 0)).rejects.toThrow('INVALID_VALUE')
    expect(await repo.getWorkspace(scopeA, 'w1')).toEqual(original)
  })

  it('不認得的 schema_version 不當成可讀資料', async () => {
    const { db, repo } = setup()
    await repo.createWorkspace(workspace(scopeA, 'w1'))
    db.sqlite.exec('update research_workspaces set schema_version = 2')
    await expect(repo.getWorkspace(scopeA, 'w1')).rejects.toThrow('UNSUPPORTED_SCHEMA')
  })
})

async function seeded() {
  const context = setup()
  await context.repo.createWorkspace(workspace(scopeA, 'w1'))
  await context.repo.createWorkspace(workspace(scopeB, 'w1'))
  return context
}

describe('run 與證據', () => {
  it('reopen_marks_interrupted_without_enqueue', async () => {
    const { db, repo } = await seeded()
    const statuses: ResearchStatus[] = ['queued', 'running', 'ready', 'insufficient', 'unavailable', 'failed', 'cancelled', 'interrupted', 'stale']
    for (const status of statuses) await repo.saveRun(scopeA, researchRun(scopeA, status, 'w1', { status, taskId: `task-${status}` }), null)
    await repo.saveRun(scopeB, researchRun(scopeB, 'queued', 'w1', { status: 'queued' }), null)
    const before = await repo.listRuns(scopeA)

    const fetch = vi.spyOn(globalThis, 'fetch')
    // 重開：新的 repository，只拿得到資料庫（沒有模型、搜尋或佇列的接點可以注入）。
    const reopened = createResearchRepository({ getDb: db.deps.getDb, executeRecordTransaction: db.deps.executeRecordTransaction })
    expect((await reopened.markInterrupted(scopeA, 5000)).sort()).toEqual(['queued', 'running'])
    expect(await reopened.markInterrupted(scopeA, 6000)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()

    expect(await reopened.listRuns(scopeA)).toEqual(before.map(run => run.status === 'queued' || run.status === 'running'
      ? { ...run, status: 'interrupted', revision: run.revision + 1, updatedAt: 5000 } : run))
    expect((await reopened.getRun(scopeB, 'queued'))?.status).toBe('queued')
    // 重開前那個程序晚到的結果，用舊版本寫不進來。
    const late = { ...before.find(run => run.id === 'running')!, status: 'ready' as const, revision: 1 }
    await expect(reopened.saveRun(scopeA, late, 0)).rejects.toThrow('STALE_REVISION')
    expect((await reopened.getRun(scopeA, 'running'))?.status).toBe('interrupted')
  })

  it('run 的新增與更新都走 CAS，不能搬到別的工作稿', async () => {
    const { repo } = await seeded()
    const run = researchRun(scopeA, 'r1', 'w1', { status: 'queued' })
    await repo.saveRun(scopeA, run, null)
    await expect(repo.saveRun(scopeA, { ...run, status: 'failed' }, null)).rejects.toThrow('STALE_REVISION')
    await expect(repo.saveRun(scopeA, { ...run, revision: 5, status: 'failed' }, 4)).rejects.toThrow('STALE_REVISION')
    await expect(repo.saveRun(scopeA, { ...run, revision: 0, status: 'failed' }, 0)).rejects.toThrow('INVALID_VALUE')
    await repo.createWorkspace(workspace(scopeA, 'w2'))
    await expect(repo.saveRun(scopeA, { ...run, revision: 1, input: { ...run.input, workspaceId: 'w2' } }, 0)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.saveRun(scopeA, { ...run, id: 'other' }, null)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.saveRun(scopeA, researchRun(scopeA, 'orphan', 'missing'), null)).rejects.toMatchObject({ code: 'DB_ERROR' })
    expect(await repo.listRuns(scopeA)).toEqual([run])
  })

  it('expected_rows_zero_rolls_back_all_payload_updates', async () => {
    const { db, repo } = await seeded()
    await repo.saveRun(scopeA, researchRun(scopeA, 'r1', 'w1'), null)
    const first = researchEvidence('e1', 'r1', { quote: '原始引文' })
    await repo.saveEvidence(scopeA, [first])
    await repo.saveEvidence(scopeA, [first]) // 同內容重送不算衝突

    await expect(repo.saveEvidence(scopeA, [researchEvidence('e2', 'r1'), { ...first, quote: '被改過' }, researchEvidence('e3', 'r1')]))
      .rejects.toThrow('EVIDENCE_CONFLICT')
    expect(await repo.listEvidence(scopeA, 'r1')).toEqual([first])

    // 第三句 I/O 失敗：前兩句寫入的也要還原，且不能說成衝突。
    db.fail.statement = (_sql, index) => index === 2 ? 'disk I/O error' : undefined
    await expect(repo.saveEvidence(scopeA, [researchEvidence('e2', 'r1'), researchEvidence('e3', 'r1')])).rejects.toMatchObject({ code: 'DB_ERROR' })
    db.fail.statement = undefined
    expect(await repo.listEvidence(scopeA, 'r1')).toEqual([first])
    await expect(repo.saveEvidence(scopeA, [researchEvidence('e4', 'missing-run')])).rejects.toMatchObject({ code: 'DB_ERROR' })
  })
})

describe('publication journal', () => {
  async function withPublication(steps: ResearchPublicationStep[]) {
    const context = await seeded()
    await context.repo.saveRun(scopeA, researchRun(scopeA, 'r1', 'w1'), null)
    const publication = researchPublication(scopeA, 'p1', 'r1', { steps })
    await context.repo.savePublication(scopeA, publication, null)
    return { ...context, publication }
  }

  it('新增與更新走 CAS；可寫的步驟必須有穩定的收集 id', async () => {
    const { repo, publication } = await withPublication([researchStep('p1', 's1')])
    const applying: ResearchPublication = { ...publication, revision: 1, steps: [{ ...publication.steps[0], status: 'applying' }] }
    await repo.savePublication(scopeA, applying, 0)
    await expect(repo.savePublication(scopeA, { ...applying, revision: 1, steps: publication.steps }, 0)).rejects.toThrow('STALE_REVISION')
    await expect(repo.savePublication(scopeA, publication, null)).rejects.toThrow('STALE_REVISION')
    await expect(repo.savePublication(scopeA, { ...applying, revision: 2, runId: 'other' }, 1)).rejects.toThrow('INVALID_VALUE')
    const noCard = { ...researchStep('p1', 's2'), collectItemId: undefined }
    await expect(repo.savePublication(scopeA, { ...applying, revision: 2, steps: [noCard] }, 1)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.savePublication(scopeA, { ...applying, revision: 2, steps: [applying.steps[0], applying.steps[0]] }, 1)).rejects.toThrow('INVALID_VALUE')
    expect(await repo.getPublication(scopeA, 'p1')).toEqual(applying)
  })

  it('repair_state_does_not_change_step_status', async () => {
    const statuses: ResearchStepStatus[] = ['pending', 'applying', 'applied', 'partial', 'conflict', 'rejected', 'interrupted', 'superseded', 'undone', 'removed']
    const { repo, publication } = await withPublication(statuses.map(status => researchStep('p1', status, { status })))
    let revision = 0
    for (const status of statuses) {
      const marked = await repo.setStepRepair(scopeA, 'p1', status, { reason: `壞資料：${status}` }, revision)
      revision += 1
      expect(marked.revision).toBe(revision)
    }
    const marked = (await repo.getPublication(scopeA, 'p1'))!
    expect(marked.steps).toEqual(publication.steps.map(step => ({ ...step, repairState: 'needs_repair', repairReason: `壞資料：${step.id}` })))
    expect({ ...marked, revision: 0, steps: publication.steps }).toEqual(publication)

    await expect(repo.setStepRepair(scopeA, 'p1', 'pending', null, 0)).rejects.toThrow('STALE_REVISION')
    await expect(repo.setStepRepair(scopeA, 'p1', 'nope', null, revision)).rejects.toThrow('INVALID_VALUE')
    await expect(repo.setStepRepair(scopeB, 'p1', 'pending', null, revision)).rejects.toThrow('STALE_REVISION')
    await repo.setStepRepair(scopeA, 'p1', 'pending', {}, revision)
    expect((await repo.getPublication(scopeA, 'p1'))!.steps[0]).not.toHaveProperty('repairReason')
    for (const status of statuses) await repo.setStepRepair(scopeA, 'p1', status, null, ++revision)
    expect((await repo.getPublication(scopeA, 'p1'))!.steps).toEqual(publication.steps)
  })

  it('terminal_journal_survives_collect_retention_cleanup', async () => {
    const receipt = (step: string) => ({ collectItemId: `research:p1:${step}:r0`, proposalId: `research:p1:${step}:r0:proposal`, submittedAt: 1000 })
    const steps = (['applied', 'rejected', 'removed'] as const).map(status => researchStep('p1', status, {
      status, outboxState: 'submitted', submitReceipt: receipt(status), ...(status === 'removed' ? { tombstone: { removedAt: 2000 } } : {}),
    }))
    const { db, repo, publication } = await withPublication(steps)
    const values = new Map<string, unknown>()
    const storage: CollectStorage = { get: async key => values.get(key), set: async (key, value) => { values.set(key, value) }, save: async () => {} }
    const now = Date.UTC(2026, 10, 27)
    await saveItems(steps.map(step => ({
      id: step.collectItemId!, createdAt: now, state: 'ready' as const, input: { kind: 'text' as const, text: '研究提案' },
      proposals: [{ id: step.proposalId!, kind: 'note' as const, title: step.id, body: '', due: '', time: '', tags: [], status: step.status === 'applied' ? 'ok' as const : 'no' as const }],
    })), storage)
    expect(await loadItems(now + DECIDED_KEEP_MS, storage)).toHaveLength(3)

    const kept = await loadItems(now + DECIDED_KEEP_MS + 1, storage)
    expect(kept).toEqual([])
    await saveItems(kept, storage)
    const reopened = createResearchRepository(db.deps)
    expect(await reopened.getPublication(scopeA, 'p1')).toEqual(publication)
    expect(await repo.listPublications(scopeA, 'r1')).toEqual([publication])
  })
})
