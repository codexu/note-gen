// ALMNC-96.2（P02）：研究工作稿的保存、CAS、隔離與重啟恢復。業務資料一律走公開 API。
import { describe, expect, it } from 'vitest'
import { researchMocFixture } from '@/lib/research-map/fixtures'
import { applyQuestionEdit, createResearchWorkspace } from '@/lib/research-map/model'
import { createResearchRepository } from '@/lib/research-map/repository'
import type { ResearchScope, ResearchWorkspace } from '@/lib/research-map/types'
import { createTestResearchDb } from './research-map.test-db'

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
