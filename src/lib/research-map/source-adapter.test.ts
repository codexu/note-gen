// ALMNC-96.5（P05）：研究的來源接點。外部邊界只有 AI 設定與 plugin-http，兩者都是假的：不打任何真實搜尋或付費 API。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiConfig } from '@/app/core/setting/config'
import { hashText } from '@/lib/ops/version'
import type { WebSearchResponse, WebSearchSource } from '@/lib/web-search/types'
import { RESEARCH_POLICY } from './budget'
import {
  checkSearchAvailability, collectResearchEvidence, defaultSourceDeps, preflightResearch, type EvidenceCollection, type SourceDeps,
} from './source-adapter'
import type { FrozenResearchInput, SelectedMaterial } from './types'

const boundary = vi.hoisted(() => ({ getAISettings: vi.fn(), httpFetch: vi.fn(), invoke: vi.fn() }))
vi.mock('@/lib/ai/utils', () => ({ getAISettings: boundary.getAISettings }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: boundary.httpFetch }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: boundary.invoke, Channel: class {} }))

const QUESTION = '步行和心血管風險有什麼關係？'
const FROZEN_SECRET = '這是只能留在本機的凍結材料內文'
const NOTE: SelectedMaterial = { ref: 'n:N-20261127-000000-CCCC', kind: 'note', versionHash: 'v-note', excerpt: `步行筆記\n\n${FROZEN_SECRET}` }

const input = (over: Partial<FrozenResearchInput> = {}): FrozenResearchInput => ({
  runId: 'run-1', requestId: 'request-1', workspaceId: 'w1', scope: { vaultIdentity: 'default:article' }, nodeId: 'q:1',
  inputRevision: 0, inputHash: 'hash', mode: 'public-web', intent: 'research', question: QUESTION, materials: [NOTE],
  frozenText: `## 研究問題\n${QUESTION}\n\n## 材料 ${NOTE.ref}\n${NOTE.excerpt}`, ...over,
})

const result = (index: number, over: Partial<WebSearchSource> = {}): WebSearchSource => ({
  title: `結果 ${index}`, url: `https://site${index}.test/page`, snippet: `摘要 ${index}`, ...over,
})
const response = (sources: WebSearchSource[], over: Partial<WebSearchResponse> = {}): WebSearchResponse => (
  { query: QUESTION, provider: 'bing', sources, ...over }
)
const bodyOf = (url: string) => `這是 ${url} 的正文。${'內容很長的一段話。'.repeat(20)}`
const captured = (url: string, over: Record<string, unknown> = {}) => ({
  requestedUrl: url, finalUrl: url, title: `頁面 ${url}`, contentMarkdown: bodyOf(url), plainText: bodyOf(url),
  method: 'http' as const, status: 'success' as const, qualityScore: 80, capturedAt: 1, ...over,
})

function fakeDeps<Over extends Partial<SourceDeps>>(over?: Over) {
  const base = {
    checkAvailability: vi.fn<SourceDeps['checkAvailability']>(async () => ({ available: true, layers: [{ kind: 'basic' }] })),
    search: vi.fn<SourceDeps['search']>(async () => response([result(1), result(2)])),
    capture: vi.fn<SourceDeps['capture']>(async url => captured(url)),
    now: () => 4242,
  }
  return { ...base, ...over } as typeof base & Over
}

const settings = (over: Partial<AiConfig> = {}): AiConfig => ({
  key: 'k', title: 't', enableWebSearch: true, enableNativeWebSearch: false, enableThirdPartyWebSearch: false,
  enableBasicWebSearch: false, ...over,
} as AiConfig)

const jsonResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const textResponse = (text: string) => new Response(text, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
const requestedUrls = () => boundary.httpFetch.mock.calls.map(call => String(call[0]))

beforeEach(() => {
  boundary.getAISettings.mockReset().mockResolvedValue(settings())
  boundary.httpFetch.mockReset().mockRejectedValue(new Error('unexpected network'))
  boundary.invoke.mockReset().mockRejectedValue(new Error('unexpected invoke'))
  // searchWeb／capturePublicWebPage 在 App 裡用 window 的計時器。
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('checkSearchAvailability', () => {
  it.each<[string, AiConfig | undefined, unknown]>([
    ['沒有主模型', undefined, []],
    ['網搜總開關關閉', settings({ enableWebSearch: false, enableBasicWebSearch: true }), []],
    ['三層全關', settings(), []],
    ['原生開但沒有 baseURL', settings({ enableNativeWebSearch: true, model: 'm' }), []],
    ['原生開但沒有 model', settings({ enableNativeWebSearch: true, baseURL: 'https://ai.test/v1' }), []],
    ['原生可用', settings({ enableNativeWebSearch: true, baseURL: 'https://ai.test/v1', model: 'm' }), [{ kind: 'native', model: 'm' }]],
    ['第三方開但沒有金鑰', settings({ enableThirdPartyWebSearch: true, webSearchApiKeys: { tavily: '  ' } }), []],
    ['第三方關閉但有金鑰', settings({ webSearchApiKeys: { tavily: 'key' } }), []],
    ['第三方有金鑰，照設定順序', settings({
      enableThirdPartyWebSearch: true, webSearchApiKeys: { tavily: 'a', brave: 'b' }, webSearchProviderOrder: ['brave', 'tavily'],
    }), [{ kind: 'third-party', providers: ['brave', 'tavily'] }]],
    ['只有舊的單一金鑰', settings({ enableThirdPartyWebSearch: true, webSearchProvider: 'exa', webSearchApiKey: 'legacy' }),
      [{ kind: 'third-party', providers: ['exa'] }]],
    ['只開基本搜尋', settings({ enableBasicWebSearch: true }), [{ kind: 'basic' }]],
    ['三層都可能用到', settings({
      enableNativeWebSearch: true, baseURL: 'https://ai.test/v1', model: 'm', enableThirdPartyWebSearch: true,
      webSearchApiKeys: { tavily: 'a' }, enableBasicWebSearch: true,
    }), [{ kind: 'native', model: 'm' }, { kind: 'third-party', providers: ['tavily'] }, { kind: 'basic' }]],
  ])('%s', async (_label, config, layers) => {
    boundary.getAISettings.mockResolvedValue(config)
    const availability = await checkSearchAvailability()
    expect(availability).toEqual({ available: (layers as unknown[]).length > 0, layers })
    expect(JSON.stringify(availability)).not.toContain('legacy')
    expect(boundary.httpFetch).not.toHaveBeenCalled()
    expect(boundary.invoke).not.toHaveBeenCalled()
  })
})

describe('preflightResearch', () => {
  it('問題超過搜尋上限就在預留前擋下，不截短、也不去查能力', async () => {
    const deps = fakeDeps()
    await expect(preflightResearch(input({ question: '問'.repeat(501) }), deps)).resolves.toEqual(
      { ok: false, status: 'failed', reason: 'question-too-long' })
    await expect(preflightResearch(input({ question: ' \n ' }), deps)).resolves.toEqual(
      { ok: false, status: 'failed', reason: 'empty-question' })
    expect(deps.checkAvailability).not.toHaveBeenCalled()
    // 算法和 searchWeb 一樣：連續空白算一個字、頭尾不算。
    await expect(preflightResearch(input({ question: `  ${'問'.repeat(498)}   ！  ` }), deps)).resolves.toMatchObject({ ok: true })
    // 只用選取材料時不送搜尋，不受搜尋字數限制。
    await expect(preflightResearch(input({ mode: 'selected', question: '問'.repeat(600) }), deps)).resolves.toEqual({ ok: true, layers: [] })
  })

  it.each(['selected', 'public-web'] as const)('%s：source 材料與不完整的材料明確拒絕', async mode => {
    const deps = fakeDeps()
    const source: SelectedMaterial = { ref: 'S-20261127-000000-EEEE', kind: 'source', versionHash: 'v', excerpt: '內容' }
    await expect(preflightResearch(input({ mode, materials: [NOTE, source] }), deps)).resolves.toEqual(
      { ok: false, status: 'failed', reason: 'unsupported-material' })
    await expect(preflightResearch(input({ mode, materials: [{ ...NOTE, excerpt: undefined }] }), deps)).resolves.toEqual(
      { ok: false, status: 'failed', reason: 'invalid-material' })
    await expect(collectResearchEvidence(input({ mode, materials: [source] }), RESEARCH_POLICY, deps, new AbortController().signal))
      .resolves.toEqual({ status: 'failed', reason: 'unsupported-material', evidence: [], failures: [], searchCalls: 0 })
    expect(deps.search).not.toHaveBeenCalled()
    expect(deps.capture).not.toHaveBeenCalled()
  })

  it('公開研究回報可能用到哪幾層，供開始前明示', async () => {
    const layers = [{ kind: 'native' as const, model: 'm' }, { kind: 'basic' as const }]
    await expect(preflightResearch(input(), fakeDeps({ checkAvailability: async () => ({ available: true, layers }) })))
      .resolves.toEqual({ ok: true, layers })
  })
})

describe('collectResearchEvidence：模式與能力', () => {
  const run = (value: FrozenResearchInput, deps: SourceDeps) => collectResearchEvidence(value, RESEARCH_POLICY, deps, new AbortController().signal)

  it('quick_mode_makes_zero_search_calls', async () => {
    const deps = fakeDeps()
    const collected = await run(input({ mode: 'selected' }), deps)
    expect(collected).toEqual({
      status: 'collected', searchCalls: 0, failures: [],
      evidence: [expect.objectContaining({ runId: 'run-1', noteId: 'N-20261127-000000-CCCC', check: 'selected_note', quote: NOTE.excerpt })],
    })
    expect(deps.checkAvailability).not.toHaveBeenCalled()
    expect(deps.search).not.toHaveBeenCalled()
    expect(deps.capture).not.toHaveBeenCalled()
    // 接上正式依賴也一樣：不讀搜尋設定、沒有任何 HTTP。
    await expect(run(input({ mode: 'selected' }), defaultSourceDeps)).resolves.toMatchObject({ status: 'collected', searchCalls: 0 })
    expect(boundary.getAISettings).not.toHaveBeenCalled()
    expect(boundary.httpFetch).not.toHaveBeenCalled()
  })

  it('search_disabled_returns_unavailable_without_model_fallback', async () => {
    boundary.getAISettings.mockResolvedValue(settings({ enableWebSearch: false }))
    const deps = { ...defaultSourceDeps, search: vi.fn(defaultSourceDeps.search), capture: vi.fn(defaultSourceDeps.capture) }
    const request = input()
    // 就算有選取筆記，也不拿筆記頂替、不降成「只用材料」：沒有任何證據可以交給模型。
    await expect(run(request, deps)).resolves.toEqual(
      { status: 'unavailable', reason: 'no-search-capability', evidence: [], failures: [], searchCalls: 0 })
    expect(request.mode).toBe('public-web')
    expect(deps.search).not.toHaveBeenCalled()
    expect(deps.capture).not.toHaveBeenCalled()
    expect(boundary.httpFetch).not.toHaveBeenCalled()
    expect(boundary.invoke).not.toHaveBeenCalled()
  })

  it('能力預檢通過但所有搜尋層都失敗：unavailable，協調器不重試', async () => {
    const deps = fakeDeps({ search: vi.fn(async () => { throw new Error('All enabled web search layers are unavailable') }) })
    await expect(run(input(), deps)).resolves.toEqual(
      { status: 'unavailable', reason: 'search-failed', evidence: [], failures: [], searchCalls: 1 })
    expect(deps.search).toHaveBeenCalledTimes(1)
    expect(deps.capture).not.toHaveBeenCalled()
  })

  it('搜尋沒有任何可用結果是 unavailable；原生搜尋的 answer 是模型文字，永遠不是證據', async () => {
    const answerOnly = fakeDeps({ search: vi.fn(async () => response([], { provider: 'native', answer: '模型自己寫的答案 https://made-up.test/a' })) })
    await expect(run(input(), answerOnly)).resolves.toEqual(
      { status: 'unavailable', reason: 'no-results', evidence: [], failures: [], searchCalls: 1, searchProvider: 'native' })
    expect(answerOnly.capture).not.toHaveBeenCalled()

    const withSources = fakeDeps({
      search: vi.fn(async () => response([result(1)], { provider: 'native', answer: '模型自己寫的答案 https://made-up.test/a' })),
    })
    const collected = await run(input(), withSources)
    expect(collected.status).toBe('collected')
    expect(JSON.stringify(collected)).not.toContain('模型自己寫的答案')
    expect(JSON.stringify(collected)).not.toContain('made-up.test')
  })

  it('搜尋只送 question，不送凍結的材料內文', async () => {
    const deps = fakeDeps()
    await run(input(), deps)
    expect(deps.search).toHaveBeenCalledTimes(1)
    expect(deps.search.mock.calls[0]).toEqual([QUESTION, expect.any(AbortSignal)])
  })

  it('one_logical_search_allows_documented_internal_fallback', async () => {
    boundary.getAISettings.mockResolvedValue(settings({
      enableThirdPartyWebSearch: true, webSearchApiKeys: { tavily: 'tavily-key', brave: 'brave-key' }, webSearchProviderOrder: ['tavily', 'brave'],
    }))
    const found = [1, 2, 3, 4, 5].map(index => ({ title: `結果 ${index}`, url: `https://site${index}.test/page`, description: `摘要 ${index}` }))
    boundary.httpFetch.mockImplementation(async (url: string) => {
      if (url.startsWith('https://api.tavily.com/')) return jsonResponse({}, 500)
      if (url.startsWith('https://api.search.brave.com/')) return jsonResponse({ web: { results: found } })
      return textResponse(bodyOf(url))
    })
    const deps = { ...defaultSourceDeps, search: vi.fn(defaultSourceDeps.search) }

    const collected = await run(input(), deps)

    // 邏輯上只搜尋一次；既有服務內部換供應者打了兩次 HTTP，不能說成只有一次請求或一次計費。
    expect(collected).toMatchObject({ status: 'collected', searchCalls: 1 })
    expect(deps.search).toHaveBeenCalledTimes(1)
    const searches = requestedUrls().filter(url => url.includes('api.'))
    expect(searches).toHaveLength(2)
    expect(searches[0]).toContain('api.tavily.com')
    expect(searches[1]).toContain('api.search.brave.com')
    const sent = boundary.httpFetch.mock.calls.map(call => `${decodeURIComponent(String(call[0]))} ${String(call[1]?.body ?? '')}`).join('\n')
    expect(sent).toContain(QUESTION)
    expect(sent).not.toContain(FROZEN_SECRET)
    // 五筆結果只讀前三頁，各一次；沒有任何一步又回頭搜尋。
    expect(requestedUrls().filter(url => !url.includes('api.')).sort()).toEqual(
      [1, 2, 3].map(index => `https://site${index}.test/page`))
    if (collected.status !== 'collected') throw new Error('expected collected')
    expect(collected.evidence.map(item => item.check)).toEqual(['selected_note', 'page_match', 'page_match', 'page_match'])
  })
})

describe('collectResearchEvidence：擷取', () => {
  const run = (deps: SourceDeps, value = input({ materials: [] })) => collectResearchEvidence(value, RESEARCH_POLICY, deps, new AbortController().signal)
  const evidenceOf = (collected: EvidenceCollection) => {
    if (collected.status !== 'collected') throw new Error(`expected collected, got ${collected.status}/${collected.reason}`)
    return collected.evidence
  }

  it('新頁面是本次結果經網址檢查與正規化去重後的前三個，各擷取一次', async () => {
    const deps = fakeDeps({
      search: vi.fn(async () => response([
        result(1, { url: 'https://site1.test/page#intro' }),
        result(9, { url: 'HTTPS://SITE1.test:443/page#other' }),
        result(8, { url: 'ftp://site8.test/file' }),
        result(7, { url: 'http://127.0.0.1/admin' }),
        result(2, { url: 'https://site2.test/page?ref=1' }),
        result(3), result(4),
      ])),
    })
    const collected = await run(deps)
    const expected = ['https://site1.test/page', 'https://site2.test/page?ref=1', 'https://site3.test/page']
    expect(deps.capture.mock.calls.map(call => call[0])).toEqual(expected)
    expect(evidenceOf(collected).map(item => item.url)).toEqual(expected)
    expect(collected.failures).toEqual([
      { url: 'ftp://site8.test/file', stage: 'url', code: 'invalid-url' },
      { url: 'http://127.0.0.1/admin', stage: 'url', code: 'invalid-url' },
    ])
  })

  it('上限跟著 policy，不看以前研究過哪些網址', async () => {
    const deps = fakeDeps({ search: vi.fn(async () => response([1, 2, 3, 4, 5].map(index => result(index)))) })
    for (const runId of ['run-a', 'run-b']) await run(deps, input({ runId, materials: [] }))
    expect(RESEARCH_POLICY.maxNewSources).toBe(3)
    expect(deps.capture.mock.calls.map(call => call[0])).toEqual(
      [1, 2, 3, 1, 2, 3].map(index => `https://site${index}.test/page`))
  })

  it('擷取失敗不重試、不遞補：有摘要的降為 metadata_only，沒摘要的只留失敗紀錄', async () => {
    const deps = fakeDeps({
      search: vi.fn(async () => response([result(1, { snippet: undefined }), result(2), result(3), result(4)])),
      capture: vi.fn(async url => {
        if (url.includes('site1')) throw new Error('socket closed')
        if (url.includes('site2')) return captured(url, { status: 'blocked', errorCode: 'captcha', plainText: '', contentMarkdown: '', title: '安全驗證' })
        return captured(url, { status: 'failed', errorCode: 'http-error', plainText: '', contentMarkdown: '' })
      }),
    })
    const collected = await run(deps)
    expect(deps.capture).toHaveBeenCalledTimes(3)
    expect(deps.search).toHaveBeenCalledTimes(1)
    expect(evidenceOf(collected).map(({ url, check, quote, title }) => ({ url, check, quote, title }))).toEqual([
      { url: 'https://site2.test/page', check: 'metadata_only', quote: '摘要 2', title: '結果 2' },
      { url: 'https://site3.test/page', check: 'metadata_only', quote: '摘要 3', title: '結果 3' },
    ])
    expect(collected.failures).toEqual([
      { url: 'https://site1.test/page', stage: 'capture', code: 'network' },
      { url: 'https://site2.test/page', stage: 'capture', code: 'captcha', status: 'blocked' },
      { url: 'https://site3.test/page', stage: 'capture', code: 'http-error', status: 'failed' },
    ])
  })

  it('節錄取正文開頭 4,000 字、摘要最多 1,200 字；partial 照樣比對，metadata-only 不升級', async () => {
    const body = `開頭${'😀'.repeat(5_000)}結尾`
    const longSnippet = '摘'.repeat(1_500)
    const deps = fakeDeps({
      search: vi.fn(async () => response([result(1), result(2, { snippet: longSnippet })])),
      capture: vi.fn(async url => url.includes('site1')
        ? captured(url, { status: 'partial', plainText: body, canonicalUrl: 'https://elsewhere.test/canonical', finalUrl: 'https://moved.test/' })
        : captured(url, { status: 'metadata-only', errorCode: 'dynamic-content', plainText: longSnippet })),
    })
    const [first, second] = evidenceOf(await run(deps))
    // 頁面自報的 canonical 不能變成身分。
    expect(first).toMatchObject({ url: 'https://site1.test/page', check: 'page_match', versionHash: hashText(body), checkedAt: 4242 })
    expect(Array.from(first.quote)).toHaveLength(4_000)
    expect(body.startsWith(first.quote)).toBe(true)
    expect(second).toMatchObject({ check: 'metadata_only', quote: '摘'.repeat(1_200), versionHash: hashText(longSnippet) })
  })

  it('一則網路證據都沒有：unavailable，不退成只用選取材料', async () => {
    const deps = fakeDeps({
      search: vi.fn(async () => response([result(1, { snippet: undefined }), result(2, { snippet: '  ' })])),
      capture: vi.fn(async url => captured(url, { status: 'failed', errorCode: 'timeout', plainText: '' })),
    })
    const collected = await run(deps, input())
    expect(collected).toMatchObject({ status: 'unavailable', reason: 'no-usable-sources', evidence: [], searchCalls: 1 })
    expect(collected.failures).toHaveLength(2)
  })
})

describe('collectResearchEvidence：取消與總時限', () => {
  const never = () => new Promise<never>(() => {})
  const start = (deps: SourceDeps, signal: AbortSignal, value = input()) => collectResearchEvidence(value, RESEARCH_POLICY, deps, signal)
  const cancelled = (searchCalls: 0 | 1) => ({ status: 'cancelled', reason: 'cancelled', evidence: [], failures: [], searchCalls })

  it('已經取消的 run 什麼都不呼叫', async () => {
    const controller = new AbortController()
    controller.abort()
    const deps = fakeDeps()
    const now = vi.fn(() => 1)
    await expect(start({ ...deps, now }, controller.signal)).resolves.toEqual(cancelled(0))
    await expect(preflightResearch(input(), deps, controller.signal)).resolves.toEqual({ ok: false, status: 'cancelled', reason: 'cancelled' })
    for (const call of [deps.checkAvailability, deps.search, deps.capture, now]) expect(call).not.toHaveBeenCalled()
  })

  it('能力檢查途中取消：不搜尋', async () => {
    const controller = new AbortController()
    const deps = fakeDeps({ checkAvailability: vi.fn(async () => { controller.abort(); return { available: false, layers: [] } }) })
    await expect(start(deps, controller.signal)).resolves.toEqual(cancelled(0))
    expect(deps.search).not.toHaveBeenCalled()
  })

  it.each([
    ['搜尋吞掉取消照樣回結果', async () => response([result(1)])],
    ['搜尋因取消丟錯', async (): Promise<WebSearchResponse> => { throw new Error('All enabled web search layers are unavailable') }],
  ])('%s：是 cancelled，不是 unavailable，也不再擷取', async (_label, outcome) => {
    const controller = new AbortController()
    const deps = fakeDeps({ search: vi.fn(async () => { controller.abort(); return outcome() }) })
    await expect(start(deps, controller.signal)).resolves.toEqual(cancelled(1))
    expect(deps.capture).not.toHaveBeenCalled()
  })

  it('真的 searchWeb 在換供應者途中被取消：cancelled，不擷取任何頁面', async () => {
    boundary.getAISettings.mockResolvedValue(settings({
      enableThirdPartyWebSearch: true, webSearchApiKeys: { tavily: 'a', brave: 'b' }, webSearchProviderOrder: ['tavily', 'brave'],
    }))
    const controller = new AbortController()
    const signals: boolean[] = []
    boundary.httpFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      controller.abort()
      signals.push(Boolean(init.signal?.aborted))
      throw new Error('Request canceled')
    })
    const deps = { ...defaultSourceDeps, capture: vi.fn(defaultSourceDeps.capture) }
    await expect(start(deps, controller.signal)).resolves.toEqual(cancelled(1))
    await new Promise(resolve => setTimeout(resolve, 0))
    // searchWeb 吞掉取消、會繼續換下一家，但拿到的是已取消的 signal（plugin-http 看到就不送出）。
    expect(signals.every(Boolean)).toBe(true)
    expect(deps.capture).not.toHaveBeenCalled()
  })

  it.each(['checkAvailability', 'search', 'capture'] as const)('%s 不理會取消：取消後馬上結束，取消訊號有傳下去', async stage => {
    const controller = new AbortController()
    let passed: AbortSignal | undefined
    const hang = vi.fn((_argument?: string, signal?: AbortSignal) => { passed = signal; return never() })
    const deps = fakeDeps({ [stage]: hang })
    const running = start(deps, controller.signal)
    await vi.waitFor(() => expect(hang).toHaveBeenCalled())
    controller.abort()
    await expect(running).resolves.toMatchObject({ status: 'cancelled', evidence: [] })
    if (stage !== 'checkAvailability') expect(passed?.aborted).toBe(true)
  })

  it.each(['checkAvailability', 'search', 'capture'] as const)('%s 卡住：120 秒到就以 timeout 結束，依賴不理會 abort 也一樣', async stage => {
    vi.useFakeTimers()
    const hang = vi.fn(never)
    const deps = fakeDeps({ [stage]: hang })
    let settled: EvidenceCollection | undefined
    void start(deps, new AbortController().signal).then(value => { settled = value })
    await vi.advanceTimersByTimeAsync(119_999)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toMatchObject({ status: 'failed', reason: 'timeout', evidence: [], searchCalls: stage === 'checkAvailability' ? 0 : 1 })
  })

  it('逾時之後才回來的搜尋結果不會再觸發擷取', async () => {
    vi.useFakeTimers()
    let deliver!: (value: WebSearchResponse) => void
    const deps = fakeDeps({ search: vi.fn(() => new Promise<WebSearchResponse>(resolve => { deliver = resolve })) })
    const running = start(deps, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(120_000)
    await expect(running).resolves.toMatchObject({ status: 'failed', reason: 'timeout' })
    deliver(response([result(1)]))
    await vi.advanceTimersByTimeAsync(1)
    expect(deps.capture).not.toHaveBeenCalled()
  })

  it('正常結束後不留計時器，也不再聽呼叫端的 signal', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const added = vi.spyOn(controller.signal, 'addEventListener')
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    await expect(start(fakeDeps(), controller.signal)).resolves.toMatchObject({ status: 'collected' })
    expect(vi.getTimerCount()).toBe(0)
    expect(removed.mock.calls.map(call => call[1])).toEqual(added.mock.calls.map(call => call[1]))
  })

  it('依賴丟出非預期錯誤：failed，不是 unavailable', async () => {
    const deps = fakeDeps({ search: vi.fn(async () => ({ query: QUESTION, provider: 'bing' }) as unknown as WebSearchResponse) })
    await expect(start(deps, new AbortController().signal)).resolves.toMatchObject({ status: 'failed', reason: 'collection-error', evidence: [] })
  })
})
