// ALMNC-96.2（P02）：研究工作稿的保存、CAS、隔離與重啟恢復。業務資料一律走公開 API。
import { describe, expect, it, vi } from 'vitest'
import { DECIDED_KEEP_MS, loadItems, saveItems, type CollectStorage } from '@/lib/collect/persist'
import { researchMocFixture } from '@/lib/research-map/fixtures'
import { applyQuestionEdit, createResearchWorkspace } from '@/lib/research-map/model'
import { ResearchError } from '@/lib/research-map/errors'
import { createResearchRepository } from '@/lib/research-map/repository'
import { without } from '@/lib/research-map/without'
import type { ResearchPublication, ResearchPublicationStep, ResearchScope, ResearchStatus, ResearchStepStatus, ResearchWorkspace } from '@/lib/research-map/types'
import { createTestResearchDb, NATIVE_MISMATCH } from './research-map.test-db'
import { researchEvidence, researchPublication, researchRun, researchStep } from './research-map.test-data'
import { toResearchProposal } from '@/lib/research-map/proposal-adapter'
import { commanderPublication, noteStep } from '@/lib/research-map/proposal.test-data'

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
  it('第一次使用才建研究表（P02 的五張，加上 P07 只供本機診斷的一張），可重入且不改既有資料', async () => {
    const { db, repo } = setup()
    db.sqlite.exec("create table notes (id integer primary key, title text); insert into notes values (1, '原有資料')")
    const tables = () => db.rows<{ name: string }>("select name from sqlite_master where type = 'table' and name like 'research_%' order by name").map(row => row.name)
    expect(tables()).toEqual([])
    await repo.createWorkspace(workspace(scopeA, 'w1'))
    expect(tables()).toEqual([
      'research_budget', 'research_diagnostics', 'research_evidence', 'research_publications', 'research_runs', 'research_workspaces',
    ])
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
      await repo.saveRun(scope, researchRun(scope, 'r1', 'same', { status: 'ready', stopReason: label }), null)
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
    expect((await repo.getRun(scopeB, 'r1'))?.status).toBe('ready')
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

  it('資料本身沒帶 scope 時不放行', async () => {
    const { db, repo } = setup()
    await repo.createWorkspace(workspace(scopeA, 'w1'))
    const unscoped = without(workspace(scopeA, 'w1'), 'scope')
    await expect(repo.saveWorkspace(scopeA, { ...unscoped, revision: 1 } as ResearchWorkspace, 0)).rejects.toThrow('SCOPE_MISMATCH')
    const run = researchRun(scopeA, 'r1', 'w1')
    await expect(repo.saveRun(scopeA, { ...run, input: { ...run.input, scope: undefined as never } }, null)).rejects.toThrow('SCOPE_MISMATCH')
    await expect(repo.savePublication(scopeA, { ...researchPublication(scopeA, 'p1', 'r1'), scope: undefined as never }, null)).rejects.toThrow('SCOPE_MISMATCH')
    expect(db.rows('select count(*) as count from research_runs')).toEqual([{ count: 0 }])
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
    // ALMNC-96.8：只有完成的 run 能新增出版。
    await context.repo.saveRun(scopeA, researchRun(scopeA, 'r1', 'w1', { status: 'ready' }), null)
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
    const steps: ResearchPublicationStep[] = (['applied', 'rejected', 'removed'] as const).map(status => ({
      ...noteStep('p1', status), status, outboxState: 'submitted', submitReceipt: receipt(status),
      ...(status === 'removed' ? { tombstone: { removedAt: 2000 } } : {}),
    }))
    const { db, repo, publication } = await withPublication(steps)
    const values = new Map<string, unknown>()
    const storage: CollectStorage = { get: async key => values.get(key), set: async (key, value) => { values.set(key, value) }, save: async () => {} }
    const now = Date.UTC(2026, 10, 27)
    // ALMNC-96.8：research: 命名空間的項目一定要是完整的研究卡，否則讀回時會被隔離。
    const cards = commanderPublication(scopeA, 'p1', 'r1', { steps })
    await saveItems(steps.map(step => ({
      id: step.collectItemId!, createdAt: now, state: 'ready' as const, input: { kind: 'text' as const, text: '研究提案' },
      proposals: [{ ...toResearchProposal(cards, step.id), status: step.status === 'applied' ? 'ok' as const : 'no' as const }],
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

describe('額度帳本', () => {
  const policy = (over: Partial<{ day: string, limit: number, now: number }> = {}) => ({ day: '2026-11-27', limit: 10, now: 1000, ...over })

  it('budget_reservation_without_run_has_valid_schema', async () => {
    const { db, repo } = setup()
    // 沒有任何工作稿或 run：展開、指揮官、再討論一樣能預留。
    for (const operation of ['research', 'expand', 'propose', 'revise'] as const) {
      expect(await repo.reserveBudget(scopeA, { requestId: operation, operation }, policy()))
        .toEqual({ requestId: operation, scope: scopeA, day: '2026-11-27', operation, reservedAt: 1000 })
    }
    expect(db.rows('select count(*) as count from research_runs')).toEqual([{ count: 0 }])
    expect(db.rows("select name from pragma_table_info('research_budget') order by cid").map(row => row.name))
      .toEqual(['vault', 'request_id', 'day', 'operation', 'reserved_at', 'schema_version'])
    expect(db.rows("select name from pragma_table_info('research_budget') where pk > 0 order by pk").map(row => row.name))
      .toEqual(['vault', 'request_id'])
    expect(db.rows("select * from pragma_foreign_key_list('research_budget')")).toEqual([])
    expect(db.rows('pragma foreign_key_check')).toEqual([])
  })

  it('同 requestId 回原預留；第 11 次回 BUDGET_EXHAUSTED；每庫、每日分開計', async () => {
    const { repo } = setup()
    const first = await repo.reserveBudget(scopeA, { requestId: 'r1', operation: 'research' }, policy())
    expect(await repo.reserveBudget(scopeA, { requestId: 'r1', operation: 'expand' }, policy({ now: 9999 }))).toEqual(first)
    for (let index = 2; index <= 10; index++) await repo.reserveBudget(scopeA, { requestId: `r${index}`, operation: 'research' }, policy())
    await expect(repo.reserveBudget(scopeA, { requestId: 'r11', operation: 'research' }, policy())).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' })
    // 已滿之後重送舊的 requestId 仍回原預留；隔天重送也不重新計次。
    expect(await repo.reserveBudget(scopeA, { requestId: 'r1', operation: 'research' }, policy({ day: '2026-11-28' }))).toEqual(first)
    await repo.reserveBudget(scopeB, { requestId: 'r11', operation: 'research' }, policy())
    await repo.reserveBudget(scopeA, { requestId: 'r11', operation: 'research' }, policy({ day: '2026-11-28' }))
  })

  it('同時送出也不超過上限', async () => {
    const { db, repo } = setup()
    const results = await Promise.allSettled(Array.from({ length: 15 }, (_, index) =>
      repo.reserveBudget(scopeA, { requestId: `r${index}`, operation: 'research' }, policy())))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(10)
    expect(db.rows('select count(*) as count from research_budget')).toEqual([{ count: 10 }])
  })

  it('cas_budget_and_io_errors_are_distinguishable', async () => {
    const { db, repo } = setup()
    const original = workspace(scopeA, 'w1')
    await repo.createWorkspace(original)
    const code = async (action: Promise<unknown>) => action.then(() => 'ok', error => error instanceof ResearchError ? error.code : error)
    const reserve = (requestId: string, limit = 1) => repo.reserveBudget(scopeA, { requestId, operation: 'research' }, policy({ limit }))
    await reserve('kept')

    expect(await code(repo.saveWorkspace(scopeA, { ...edit(original, '舊'), revision: 8 }, 7))).toBe('STALE_REVISION')
    expect(await code(reserve('full'))).toBe('BUDGET_EXHAUSTED')

    // 交易本身 I/O 失敗：不管額度滿不滿都是 DB_ERROR。
    db.fail.statement = () => 'disk I/O error'
    for (const action of [reserve('kept'), reserve('full'), reserve('room', 5), repo.saveWorkspace(scopeA, edit(original, '新'), 0)]) {
      expect(await code(action)).toBe('DB_ERROR')
    }
    // 訊息裡有舊原句、但沒有開頭代碼：不當成列數不符。
    db.fail.statement = () => 'wrapped: Record tags changed. Reopen the tag editor and try again.'
    expect(await code(reserve('full'))).toBe('DB_ERROR')
    // 回報列數不符，但沒有同 requestId、當日也還沒滿：不是額度問題。
    db.fail.statement = () => NATIVE_MISMATCH
    expect(await code(reserve('room', 5))).toBe('DB_ERROR')
    db.fail.statement = undefined

    // 列數不符後重讀失敗（兩段重讀各一次）：不能猜成額度用完或版本衝突。
    for (const broken of ['select request_id', 'select count']) {
      db.fail.select = statement => statement.trimStart().startsWith(broken) ? 'disk I/O error' : undefined
      expect(await code(reserve('full'))).toBe('DB_ERROR')
    }
    db.fail.select = statement => statement.includes('from research_workspaces') ? 'disk I/O error' : undefined
    expect(await code(repo.saveWorkspace(scopeA, { ...edit(original, '舊'), revision: 8 }, 7))).toBe('DB_ERROR')
    db.fail.select = undefined
    expect(await code(reserve('full'))).toBe('BUDGET_EXHAUSTED')
    expect(db.rows('select request_id from research_budget')).toEqual([{ request_id: 'kept' }])
  })

  it('日期、上限、requestId 不合法就不寫帳本', async () => {
    const { db, repo } = setup()
    await expect(repo.reserveBudget(scopeA, { requestId: '', operation: 'research' }, policy())).rejects.toThrow('INVALID_VALUE')
    await expect(repo.reserveBudget(scopeA, { requestId: 'r', operation: 'research' }, policy({ day: '11/27' }))).rejects.toThrow('INVALID_VALUE')
    await expect(repo.reserveBudget(scopeA, { requestId: 'r', operation: 'research' }, policy({ limit: Number.NaN }))).rejects.toThrow('INVALID_VALUE')
    await expect(repo.reserveBudget(scopeA, { requestId: 'r', operation: 'other' as never }, policy())).rejects.toMatchObject({ code: 'DB_ERROR' })
    await repo.listWorkspaces(scopeA)
    expect(db.rows('select * from research_budget')).toEqual([])
  })
})
