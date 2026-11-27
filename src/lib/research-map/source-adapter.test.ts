// ALMNC-96.5（P05）：研究的來源接點。外部邊界只有 AI 設定與 plugin-http，兩者都是假的：不打任何真實搜尋或付費 API。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiConfig } from '@/app/core/setting/config'
import type { WebSearchResponse, WebSearchSource } from '@/lib/web-search/types'
import { RESEARCH_POLICY } from './budget'
import {
  checkSearchAvailability, collectResearchEvidence, defaultSourceDeps, preflightResearch, type SourceDeps,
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

function fakeDeps(over: Partial<SourceDeps> = {}) {
  return {
    checkAvailability: vi.fn<SourceDeps['checkAvailability']>(async () => ({ available: true, layers: [{ kind: 'basic' }] })),
    search: vi.fn<SourceDeps['search']>(async () => response([result(1), result(2)])),
    capture: vi.fn<SourceDeps['capture']>(async url => captured(url)),
    now: () => 4242,
    ...over,
  }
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
      { status: 'unavailable', reason: 'no-results', evidence: [], failures: [], searchCalls: 1 })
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
  })
})
