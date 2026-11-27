// ALMNC-96.5（P05-AC3）：研究收集證據不碰正式資料源。三層守門：
// 1. 所有來源寫入、判斷、會再搜尋或登錄來源的入口，一呼叫就丟錯並記下，最後斷言 0 次。
// 2. 真的 node:sqlite：預先放好的 S 與判斷一個位元都不變，只有 research_evidence 多列。
// 3. 原始碼掃描：三個新模組根本不 import 這些模組。
// 外部邊界只有 AI 設定與 plugin-http，兩者都是假的。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestResearchDb, type TestResearchDb } from '@/db/research-map.test-db'
import { researchRun } from '@/db/research-map.test-data'
import { saveSourceJudgement } from '@/db/v3-source-judgements'
import { addSource, addSourceOutput } from '@/db/v3-sources'
import { RESEARCH_POLICY } from './budget'
import { researchMocFixture } from './fixtures'
import { createResearchWorkspace } from './model'
import { createResearchRepository, type ResearchRepository } from './repository'
import { collectResearchEvidence, defaultSourceDeps, type SourceDeps } from './source-adapter'
import type { FrozenResearchInput, ResearchScope } from './types'

const harness = vi.hoisted(() => {
  const state = { armed: false, calls: [] as string[], db: null as null | { getDb(): Promise<unknown> } }
  const forbid = <T extends Record<string, unknown>>(names: readonly string[] | 'all', actual: T): T => Object.fromEntries(
    Object.entries(actual).map(([name, value]) => {
      if (typeof value !== 'function' || (names !== 'all' && !names.includes(name))) return [name, value]
      return [name, (...args: unknown[]) => {
        if (!state.armed) return (value as (...input: unknown[]) => unknown)(...args)
        state.calls.push(name)
        throw new Error(`FORBIDDEN_CALL ${name}`)
      }]
    })) as T
  const boundary = { getAISettings: vi.fn(), httpFetch: vi.fn() }
  return { state, forbid, boundary }
})

vi.mock('@/db', () => ({ getDb: () => harness.state.db!.getDb(), executeRecordTransaction: vi.fn() }))
vi.mock('@/db/v3-sources', async original => harness.forbid('all', await original()))
vi.mock('@/db/v3-source-judgements', async original => harness.forbid('all', await original()))
vi.mock('@/lib/v3-model/source', async original => harness.forbid(['createSource', 'createLegacyNoteSource'], await original()))
vi.mock('@/lib/web-search/service', async original => harness.forbid(['readWebPage'], await original()))
vi.mock('@/lib/link-capture', () => harness.forbid('all', { captureLink: () => undefined }))
vi.mock('@/lib/workbench/actions', () => harness.forbid('all', {
  requestJudgement: () => undefined, submitAutoSource: () => undefined, registerResearchFindings: () => undefined,
  addImportedSources: () => undefined, addNewSource: () => undefined, submitVersionedSource: () => undefined,
}))
vi.mock('@/lib/ai/utils', () => ({ getAISettings: harness.boundary.getAISettings }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: harness.boundary.httpFetch }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => { throw new Error('unexpected invoke') }), Channel: class {} }))

const scope: ResearchScope = { vaultIdentity: 'default:article' }
const EXISTING_URL = 'https://site1.test/page'
let db: TestResearchDb
let repo: ResearchRepository
let pageVersion = 1
/** 放好既有資料之後、任何收集之前的樣子。兩支測試都和它比，執行順序不會藏掉前一支的污染。 */
let seeded: Record<string, string>

const input = (runId: string, over: Partial<FrozenResearchInput> = {}): FrozenResearchInput => ({
  ...researchRun(scope, runId, 'w1').input, mode: 'public-web',
  materials: [{ ref: 'n:N-20261127-000000-CCCC', kind: 'note', versionHash: 'v-note', excerpt: '筆記\n\n內文' }], ...over,
})
const deps: SourceDeps = { ...defaultSourceDeps, now: () => 7000 }
const collect = (value: FrozenResearchInput, signal = new AbortController().signal, using = deps) =>
  collectResearchEvidence(value, RESEARCH_POLICY, using, signal)

/** 資料庫裡每一張表的完整內容。 */
const snapshot = () => Object.fromEntries(db.rows<{ name: string }>("select name from sqlite_master where type = 'table' order by name")
  .map(({ name }) => [name, JSON.stringify(db.rows(`select * from "${name}" order by rowid`))]))
const changedTables = (before: Record<string, string>) => {
  const after = snapshot()
  return Object.keys({ ...before, ...after }).filter(name => before[name] !== after[name])
}

/** 同一頁在結果裡出現三種寫法，而且就是既有 S 的網址。 */
const FOUND = [`${EXISTING_URL}#intro`, 'HTTPS://SITE1.test:443/page', EXISTING_URL, 'https://site2.test/page']
function network(options: { searchStatus?: number } = {}) {
  harness.boundary.httpFetch.mockImplementation(async (url: string) => {
    if (url.startsWith('https://api.tavily.com/')) {
      return new Response(JSON.stringify({ results: FOUND.map((found, index) => ({ title: `結果 ${index}`, url: found, content: `摘要 ${index}` })) }),
        { status: options.searchStatus ?? 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(`第 ${pageVersion} 版正文：${url}。${'很長的內容。'.repeat(20)}`, { headers: { 'content-type': 'text/plain' } })
  })
}

beforeAll(async () => {
  db = createTestResearchDb()
  harness.state.db = db.deps
  repo = createResearchRepository(db.deps)
  const existing = await addSource({ sourceType: 'external', kind: 'link', content: '既有的來源內容', origin: EXISTING_URL, collector: 'user' }, 1000)
  await addSourceOutput(existing.id, 'note', 'N-20261127-000000-DDDD', 1000)
  await saveSourceJudgement({ sourceId: existing.id, status: 'unavailable', followSuggestion: false, createdAt: 1000, updatedAt: 1000 })
  await repo.createWorkspace({ ...createResearchWorkspace(scope, researchMocFixture('M-20261127-000000-AAAA', 'C-20261127-000000-BBBB', '筆記'), 1000), id: 'w1' })
  for (const runId of ['run-dedup', 'run-guard']) await repo.saveRun(scope, researchRun(scope, runId, 'w1'), null)
  // 研究表先建好，之後的比對才看得出「只有列有變」。
  await repo.listEvidence(scope, 'run-dedup')
  seeded = snapshot()
})

beforeEach(() => {
  harness.state.calls.length = 0
  harness.state.armed = true
  pageVersion = 1
  harness.boundary.getAISettings.mockReset().mockResolvedValue({
    enableWebSearch: true, enableNativeWebSearch: false, enableThirdPartyWebSearch: true, enableBasicWebSearch: false,
    webSearchApiKeys: { tavily: 'key' },
  })
  harness.boundary.httpFetch.mockReset()
  network()
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  harness.state.armed = false
  vi.unstubAllGlobals()
})

describe('研究證據與既有資料源', () => {
  it('canonical_url_evidence_dedup_preserves_existing_sources', async () => {
    expect(seeded.sources).toContain(EXISTING_URL)
    // searchWeb 自己就會先整理一次網址；這裡直接給沒整理過的結果，驗的是 P05 自己的身分與去重。
    const unnormalized: SourceDeps = {
      ...deps,
      search: async query => ({ query, provider: 'tavily', sources: FOUND.map((url, index) => ({ title: `結果 ${index}`, url, snippet: `摘要 ${index}` })) }),
    }
    const run = () => collect(input('run-dedup'), undefined, unnormalized)
    const first = await run()
    if (first.status !== 'collected') throw new Error(`${first.status}/${first.reason}`)
    // 三種寫法是同一頁：只擷取一次、只有一則證據；和既有 S 同網址也照樣是獨立的研究證據，不冒用 S。
    expect(first.evidence.map(item => item.url)).toEqual([undefined, EXISTING_URL, 'https://site2.test/page'])
    expect(first.evidence.every(item => item.sourceId === undefined)).toBe(true)
    expect(harness.boundary.httpFetch.mock.calls.filter(call => call[0] === EXISTING_URL)).toHaveLength(1)
    await repo.saveEvidence(scope, first.evidence)
    const stored = await repo.listEvidence(scope, 'run-dedup')

    // 同一版本再收一次：id 相同，不會多一列。
    const again = await run()
    await repo.saveEvidence(scope, again.evidence)
    await expect(repo.listEvidence(scope, 'run-dedup')).resolves.toEqual(stored)

    // 頁面改版：同一個網址多一個版本，舊版本原封不動。
    pageVersion = 2
    const changed = await run()
    await repo.saveEvidence(scope, changed.evidence)
    const all = await repo.listEvidence(scope, 'run-dedup')
    expect(all.slice(0, stored.length)).toEqual(stored)
    const versions = all.filter(item => item.url === EXISTING_URL)
    expect(versions).toHaveLength(2)
    expect(new Set(versions.map(item => item.versionHash)).size).toBe(2)
    expect(new Set(versions.map(item => item.id)).size).toBe(2)
    expect(all).toHaveLength(5)

    expect(changedTables(seeded)).toEqual(['research_evidence'])
    expect(harness.state.calls).toEqual([])
  })

  it('research_never_registers_awaiting_sources_or_requests_judgement', async () => {
    const awaiting = () => db.rows("select id from sources where status = 'awaiting_decision'").length
    const waiting = awaiting()

    // 成功、只用材料、搜尋全失敗、擷取全失敗、中途取消：都走真的 searchWeb 與 capturePublicWebPage。
    const collected = await collect(input('run-guard'))
    expect(collected.status).toBe('collected')
    await repo.saveEvidence(scope, collected.evidence)
    await expect(collect(input('run-guard', { mode: 'selected' }))).resolves.toMatchObject({ status: 'collected' })
    network({ searchStatus: 500 })
    await expect(collect(input('run-guard'))).resolves.toMatchObject({ status: 'unavailable', reason: 'search-failed' })
    network()
    const answered = harness.boundary.httpFetch.getMockImplementation()!
    harness.boundary.httpFetch.mockImplementation(async (url: string) => (
      url.startsWith('https://api.') ? answered(url) : new Response('', { status: 403 })))
    await expect(collect(input('run-guard'))).resolves.toMatchObject({ status: 'collected' })
    const controller = new AbortController()
    harness.boundary.httpFetch.mockImplementation(async (url: string) => {
      if (url.startsWith('https://api.')) return answered(url)
      controller.abort()
      throw new Error('Request canceled')
    })
    await expect(collect(input('run-guard'), controller.signal)).resolves.toMatchObject({ status: 'cancelled' })

    expect(harness.state.calls).toEqual([])
    expect(awaiting()).toBe(waiting)
    expect(changedTables(seeded)).toEqual(['research_evidence'])
  })

  it('守門本身有效：被禁的入口一呼叫就丟錯並記下', () => {
    expect(() => addSource({ sourceType: 'external', kind: 'link', content: 'x', collector: 'user' })).toThrow('FORBIDDEN_CALL addSource')
    expect(harness.state.calls).toEqual(['addSource'])
  })
})

describe('原始碼：P05 的三個模組', () => {
  const code = (file: string) => readFileSync(path.join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  const imports = (source: string) => [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)].map(match => match[1])

  it.each<[string, string[]]>([
    ['budget.ts', ['./repository', './types']],
    ['evidence.ts', ['@/lib/ops/version', '@/lib/web-capture/types', './types']],
    ['source-adapter.ts', [
      '@/lib/web-capture/service', '@/lib/web-capture/types', '@/lib/web-search/settings', '@/lib/web-search/types',
      '@/lib/web-search/service', '@/lib/ai/utils', '@/app/core/setting/config', './evidence', './types',
    ]],
  ])('%s 只 import 清單內的模組（沒有來源寫入、工作台、例行探索、link-capture）', (file, allowed) => {
    const found = imports(code(file))
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter(specifier => !allowed.includes(specifier))).toEqual([])
  })

  it.each(['budget.ts', 'evidence.ts', 'source-adapter.ts'])('%s 不提到任何登錄來源、送判斷、再搜尋或寫證據的入口', file => {
    expect(code(file)).not.toMatch(
      /\b(readWebPage|captureLink|defaultLookup|insertSource|insertLegacyNoteSources|addSource|addSourceIfAbsent|createSource|requestJudgement|submitAutoSource|registerResearchFindings|addImportedSources|saveEvidence)\b/)
  })
})
