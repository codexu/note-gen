// ALMNC-96.6（P06）：run 的兩個原子操作。真的 node:sqlite，一律經 repository。
import { beforeEach, describe, expect, it } from 'vitest'
import { researchSelectionHash } from '@/lib/research-map/freeze'
import { createResearchRepository, type ResearchRepository } from '@/lib/research-map/repository'
import type { ResearchRun, ResearchWorkspace } from '@/lib/research-map/types'
import { createTestResearchDb, type TestResearchDb } from './research-map.test-db'
import { researchEvidence, researchPublication, researchRun } from './research-map.test-data'

const scope = { vaultIdentity: 'default:article' }
const workspace = (id: string, over: Partial<ResearchWorkspace> = {}): ResearchWorkspace => ({
  id, schemaVersion: 1, scope, mocId: 'M-20261127-000000-AAAA', revision: 0, createdAt: 1, updatedAt: 1,
  questions: [{ id: 'q:1', parentRef: 'm:M-20261127-000000-AAAA', text: '研究問題', origin: 'manual' }],
  layout: {}, selectedMaterials: [], ...over,
})
const queued = (id: string, workspaceId = 'w1', over: Partial<ResearchRun> = {}) => {
  const run = researchRun(scope, id, workspaceId, { status: 'queued', ...over })
  run.input = { ...run.input, nodeId: 'q:1', selectionHash: researchSelectionHash([]) }
  return run
}

let db: TestResearchDb
let repo: ResearchRepository

beforeEach(async () => {
  db = createTestResearchDb()
  repo = createResearchRepository(db.deps)
  await repo.createWorkspace(workspace('w1'))
  await repo.createWorkspace(workspace('w2'))
})

const bump = async (id: string) => {
  const stored = (await repo.getWorkspace(scope, id))!
  await repo.saveWorkspace(scope, { ...stored, revision: stored.revision + 1 }, stored.revision)
}
const reword = async (id: string) => {
  const stored = (await repo.getWorkspace(scope, id))!
  const questions = stored.questions.map(question => ({ ...question, text: '改過的問題' }))
  await repo.saveWorkspace(scope, { ...stored, questions, revision: stored.revision + 1 }, stored.revision)
}
const runIds = async () => (await repo.listRuns(scope)).map(run => run.id)

describe('claimRun', () => {
  it('同一工作稿同時只能有一個活躍 run；別的工作稿不受影響，結束後可以再開', async () => {
    await repo.claimRun(scope, queued('r1'))
    await expect(repo.claimRun(scope, queued('r2'))).rejects.toMatchObject({ code: 'ACTIVE_RUN' })
    await repo.claimRun(scope, queued('r3', 'w2'))
    await repo.saveRun(scope, { ...queued('r1'), status: 'running', revision: 1 }, 0)
    await expect(repo.claimRun(scope, queued('r2'))).rejects.toMatchObject({ code: 'ACTIVE_RUN' })
    await repo.saveRun(scope, { ...queued('r1'), status: 'cancelled', revision: 2 }, 1)
    await repo.claimRun(scope, queued('r2'))
    expect(await runIds()).toEqual(['r1', 'r2', 'r3'])
  })

  it('同時兩個 claim 只有一個成功', async () => {
    const results = await Promise.allSettled([repo.claimRun(scope, queued('r1')), repo.claimRun(scope, queued('r2'))])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await runIds()).toHaveLength(1)
  })

  it('用過或扣過次數的 requestId 不能再開新 run；同 id 回 ID_CONFLICT', async () => {
    await repo.claimRun(scope, queued('r1'))
    await expect(repo.claimRun(scope, queued('r1'))).rejects.toMatchObject({ code: 'ID_CONFLICT' })
    const replay = queued('r2', 'w2')
    replay.input.requestId = 'request-r1'
    await expect(repo.claimRun(scope, replay)).rejects.toMatchObject({ code: 'DUPLICATE_REQUEST' })
    await repo.reserveBudget(scope, { requestId: 'charged', operation: 'propose' }, { day: '2026-11-27', limit: 10, now: 1 })
    const charged = queued('r3', 'w2')
    charged.input.requestId = 'charged'
    await expect(repo.claimRun(scope, charged)).rejects.toMatchObject({ code: 'DUPLICATE_REQUEST' })
    expect(await runIds()).toEqual(['r1'])
  })

  it('只是工作稿升版（版面）照樣建立；沒有材料指紋的舊格式輸入則要求同一版', async () => {
    await bump('w1')
    const legacy = queued('r1')
    delete legacy.input.selectionHash
    await expect(repo.claimRun(scope, legacy)).rejects.toMatchObject({ code: 'STALE_INPUT' })
    await repo.claimRun(scope, queued('r1'))
    expect(await runIds()).toEqual(['r1'])
  })

  it('問題改過或凍結就不建立；只收全新的 queued', async () => {
    await reword('w1')
    await expect(repo.claimRun(scope, queued('r1'))).rejects.toMatchObject({ code: 'STALE_INPUT' })
    const frozen = (await repo.getWorkspace(scope, 'w2'))!
    await repo.freezeWorkspace(scope, 'w2', { reason: 'version-mismatch', mismatches: [{ id: 'x', expected: 'a', actual: null }], detectedAt: 2 }, frozen.revision)
    const onFrozen = queued('r2', 'w2')
    onFrozen.input.inputRevision = frozen.revision + 1
    await expect(repo.claimRun(scope, onFrozen)).rejects.toMatchObject({ code: 'WORKSPACE_FROZEN' })
    await expect(repo.claimRun(scope, queued('r3', 'missing'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(repo.claimRun(scope, researchRun(scope, 'r4', 'w1'))).rejects.toMatchObject({ code: 'INVALID_VALUE' })
    await expect(repo.claimRun({ vaultIdentity: 'custom:/other' }, queued('r5'))).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
    expect(await runIds()).toEqual([])
  })
})

describe('commitRun', () => {
  const running = async () => {
    await repo.claimRun(scope, queued('r1'))
    const run: ResearchRun = { ...queued('r1'), status: 'running', revision: 1 }
    await repo.saveRun(scope, run, 0)
    return run
  }
  const finished = (run: ResearchRun): ResearchRun => ({
    ...run, revision: run.revision + 1, status: 'ready', evidenceIds: ['e1'],
    answer: { summary: '摘要', claims: [], gaps: [], sufficiency: 'sufficient' },
  })
  const evidence = () => [researchEvidence('e1', 'r1')]
  const untouched = async (revision: number, status: string) => {
    expect(await repo.getRun(scope, 'r1')).toMatchObject({ revision, status, evidenceIds: [] })
    expect(await repo.listEvidence(scope, 'r1')).toEqual([])
  }

  it('run 還在跑、工作稿沒變時，結果和證據同一個交易寫入', async () => {
    const run = await running()
    await repo.commitRun(scope, finished(run), run.revision, evidence())
    expect(await repo.getRun(scope, 'r1')).toMatchObject({ status: 'ready', revision: 2, evidenceIds: ['e1'] })
    expect(await repo.listEvidence(scope, 'r1')).toHaveLength(1)
  })

  it('取消先落地：版本對不上，結果和證據都不寫', async () => {
    const run = await running()
    await repo.saveRun(scope, { ...run, status: 'cancelled', revision: 2 }, 1)
    await expect(repo.commitRun(scope, finished(run), run.revision, evidence())).rejects.toMatchObject({ code: 'STALE_REVISION' })
    await untouched(2, 'cancelled')
    // 就算拿到取消後的版本號，非 running 的 run 也寫不進結果。
    await expect(repo.commitRun(scope, { ...finished(run), revision: 3 }, 2, evidence())).rejects.toMatchObject({ code: 'STALE_REVISION' })
    await untouched(2, 'cancelled')
  })

  it('工作稿只是升版（版面）照常寫入', async () => {
    const run = await running()
    await bump('w1')
    await repo.commitRun(scope, finished(run), run.revision, evidence())
    expect(await repo.getRun(scope, 'r1')).toMatchObject({ status: 'ready' })
  })

  it('問題改過回 STALE_INPUT，什麼都不寫', async () => {
    const run = await running()
    await reword('w1')
    await expect(repo.commitRun(scope, finished(run), run.revision, evidence())).rejects.toMatchObject({ code: 'STALE_INPUT' })
    await untouched(1, 'running')
  })

  it('凍結輸入被換掉回 STALE_INPUT', async () => {
    const run = await running()
    const swapped = finished(run)
    swapped.input = { ...swapped.input, inputHash: 'other' }
    await expect(repo.commitRun(scope, swapped, run.revision, evidence())).rejects.toMatchObject({ code: 'STALE_INPUT' })
    await untouched(1, 'running')
  })

  it('證據衝突或掛在別的 run：整筆還原', async () => {
    const run = await running()
    await repo.saveEvidence(scope, [researchEvidence('e1', 'r1', { quote: '舊引文' })])
    await expect(repo.commitRun(scope, finished(run), run.revision, evidence())).rejects.toMatchObject({ code: 'EVIDENCE_CONFLICT' })
    expect(await repo.getRun(scope, 'r1')).toMatchObject({ revision: 1, status: 'running' })
    await expect(repo.commitRun(scope, finished(run), run.revision, [researchEvidence('e2', 'other')])).rejects.toMatchObject({ code: 'INVALID_VALUE' })
  })
})

describe('取消或過期之後的提案', () => {
  it.each(['cancelled', 'stale'] as const)('%s 的 run 不能再寫出新的提案', async status => {
    await repo.claimRun(scope, queued('r1'))
    await repo.saveRun(scope, { ...queued('r1'), status, revision: 1 }, 0)
    await expect(repo.savePublication(scope, researchPublication(scope, 'p1', 'r1'), null)).rejects.toMatchObject({ code: 'RUN_CLOSED' })
    expect(await repo.listPublications(scope)).toEqual([])
  })

  it('停下來之前已經存在的提案保留，仍可更新（決策照常做）', async () => {
    await repo.claimRun(scope, queued('r1'))
    // ALMNC-96.8：只有完成的 run 能新增出版。
    await repo.saveRun(scope, { ...queued('r1'), status: 'ready', revision: 1 }, 0)
    await repo.savePublication(scope, researchPublication(scope, 'p1', 'r1'), null)
    await repo.saveRun(scope, { ...queued('r1'), status: 'cancelled', revision: 2 }, 1)
    await repo.savePublication(scope, researchPublication(scope, 'p1', 'r1', { revision: 1 }), 0)
    expect(await repo.listPublications(scope)).toHaveLength(1)
  })
})
