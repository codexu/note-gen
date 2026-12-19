import { fetch as httpFetch } from '@tauri-apps/plugin-http'
import type { AiConfig, WebSearchProvider } from '@/app/core/setting/config'
import { getAISettings } from '@/lib/ai/utils'
import { invokeAiJson, resolveAiRequestConfig } from '@/lib/ai/tauri-client'
import { capturePublicWebPage } from '@/lib/web-capture/service'
import type { WebPageResponse, WebSearchResponse, WebSearchSource } from './types'
import { normalizeWebSearchProviderOrder } from './settings'
import { normalizeWebSearchSourceUrl } from './source-url'
import { aggregateBasicSearchResults, MAX_BASIC_SEARCH_RESULTS } from './result-aggregation'
import {
  parseYouComMcpSearch,
  youComWebResults,
  YOUCOM_FREE_MCP_URL,
  YOUCOM_SEARCH_URL,
  YOUCOM_USER_AGENT,
} from './youcom'

const SEARCH_TIMEOUT_MS = 7_000
const MIN_LAYER_TIMEOUT_MS = 3_000
const TOTAL_SEARCH_TIMEOUT_MS = 20_000
const MAX_PAGE_CHARACTERS = 18_000
const MAX_SEARCH_RESULTS = 8
const MAX_BASIC_ENGINE_RESULTS = 10
const BASIC_SEARCH_CONCURRENCY = 3
const BASIC_SEARCH_TIMEOUT_MS = 8_000
// The You.com free tier is quota limited. Fail fast, and after a failure leave it out
// for a while so an unreachable or rate-limited endpoint does not slow every search.
const YOUCOM_FREE_TIMEOUT_MS = 3_500
const YOUCOM_FREE_COOLDOWN_MS = 5 * 60_000
let youComFreeCooldownUntil = 0
let youComFreeRequestId = 0
const unsupportedNativeSearch = new Set<string>()

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function firstString(record: UnknownRecord | undefined, keys: string[]): string {
  if (!record) return ''
  for (const key of keys) {
    const value = asString(record[key]).trim()
    if (value) return value
  }
  return ''
}

function getHostname(value: string): string {
  try {
    return new URL(value).hostname
  } catch {
    return value
  }
}

function normalizeSources(sources: WebSearchSource[], limit = MAX_SEARCH_RESULTS): WebSearchSource[] {
  const seen = new Set<string>()
  const normalized: WebSearchSource[] = []

  for (const source of sources) {
    const url = normalizeWebSearchSourceUrl(source.url)
    if (!url || seen.has(url)) continue
    seen.add(url)
    normalized.push({
      title: source.title.trim() || new URL(url).hostname,
      url,
      snippet: source.snippet?.replace(/\s+/g, ' ').trim() || undefined,
      publishedAt: source.publishedAt?.trim() || undefined,
    })
    if (normalized.length >= limit) break
  }

  return normalized
}

function createAbortError(signal: AbortSignal): unknown {
  return signal.reason || new DOMException('Web search aborted', 'AbortError')
}

export function computeUpstreamLayerTimeoutMs(
  remainingUpstreamBudgetMs: number,
  remainingAttempts: number
): number {
  if (remainingAttempts <= 0) return SEARCH_TIMEOUT_MS
  const fairShare = Math.floor(remainingUpstreamBudgetMs / remainingAttempts)
  return Math.max(MIN_LAYER_TIMEOUT_MS, Math.min(SEARCH_TIMEOUT_MS, fairShare))
}

function createTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs)
  const abort = () => controller.abort()
  if (parent?.aborted) abort()
  else parent?.addEventListener('abort', abort, { once: true })

  return {
    signal: controller.signal,
    abort,
    dispose: () => {
      globalThis.clearTimeout(timer)
      parent?.removeEventListener('abort', abort)
    },
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw createAbortError(signal)
}

// Tauri may finish a request after cancellation. Stop waiting even in that case.
async function raceWithAbort<T>(signal: AbortSignal | undefined, start: () => Promise<T>): Promise<T> {
  if (!signal) return start()
  throwIfAborted(signal)
  let onAbort: () => void = () => undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(createAbortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const result = await Promise.race([start(), aborted])
    throwIfAborted(signal)
    return result
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

type SearchAttempt = (signal: AbortSignal) => Promise<WebSearchResponse | null>

async function runSearchAttempt<T>(
  parent: AbortSignal | undefined,
  timeoutMs: number,
  start: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const timeout = createTimeoutSignal(parent, timeoutMs)
  try {
    return await raceWithAbort(timeout.signal, () => start(timeout.signal))
  } finally {
    timeout.dispose()
  }
}

async function fetchJson(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  const response = await httpFetch(url, { ...init, signal })
  throwIfAborted(signal)
  if (!response.ok) {
    throw new Error(`Search request failed with HTTP ${response.status}`)
  }
  return response.json()
}

function nativeSearchKey(config: AiConfig) {
  return `${config.baseURL || ''}::${config.model || ''}`
}

function parseNativeSearchResponse(payload: unknown, query: string): WebSearchResponse | null {
  const root = asRecord(payload)
  if (!root) return null

  const sources: WebSearchSource[] = []
  const textParts: string[] = []

  for (const outputItem of asArray(root.output)) {
    const output = asRecord(outputItem)
    if (!output) continue

    const action = asRecord(output.action)
    for (const rawSource of asArray(action?.sources)) {
      const source = asRecord(rawSource)
      const url = firstString(source, ['url'])
      if (url) {
        sources.push({
          title: firstString(source, ['title', 'name']) || getHostname(url),
          url,
        })
      }
    }

    for (const rawContent of asArray(output.content)) {
      const content = asRecord(rawContent)
      if (!content) continue
      const text = firstString(content, ['text'])
      if (text) textParts.push(text)

      for (const rawAnnotation of asArray(content.annotations)) {
        const annotation = asRecord(rawAnnotation)
        const citation = asRecord(annotation?.url_citation) || annotation
        const url = firstString(citation, ['url'])
        if (url) {
          sources.push({
            title: firstString(citation, ['title']) || getHostname(url),
            url,
          })
        }
      }
    }
  }

  const answer = firstString(root, ['output_text']) || textParts.join('\n').trim()
  const normalizedSources = normalizeSources(sources)
  if (!answer && normalizedSources.length === 0) return null

  return {
    query,
    provider: 'native',
    answer: answer || undefined,
    sources: normalizedSources,
  }
}

async function searchWithNativeModel(
  config: AiConfig,
  query: string,
  signal: AbortSignal
): Promise<WebSearchResponse | null> {
  const cacheKey = nativeSearchKey(config)
  try {
    const requestConfig = await resolveAiRequestConfig(config)
    throwIfAborted(signal)
    const payload = await invokeAiJson<unknown>({
      config: requestConfig,
      path: '/responses',
      method: 'POST',
      body: {
        model: config.model,
        input: query,
        tools: [{ type: 'web_search' }],
        tool_choice: 'auto',
      },
    }, signal)
    throwIfAborted(signal)
    const parsed = parseNativeSearchResponse(payload, query)
    if (parsed) return parsed
  } catch (error) {
    throwIfAborted(signal)
    const message = error instanceof Error ? error.message : String(error)
    if (/404|not found|unsupported|not support|unknown (?:endpoint|tool|parameter)|不支持|不存在/i.test(message)) {
      unsupportedNativeSearch.add(cacheKey)
      return null
    }
    throw error
  }

  unsupportedNativeSearch.add(cacheKey)
  return null
}

function sourceFromRecord(
  value: unknown,
  keys: {
    title: string[]
    url: string[]
    snippet: string[]
    publishedAt?: string[]
  }
): WebSearchSource | null {
  const record = asRecord(value)
  if (!record) return null
  const url = firstString(record, keys.url)
  if (!url) return null

  return {
    title: firstString(record, keys.title),
    url,
    snippet: firstString(record, keys.snippet) || undefined,
    publishedAt: keys.publishedAt ? firstString(record, keys.publishedAt) || undefined : undefined,
  }
}

function sourcesFromResults(rawSources: unknown[], limit = MAX_SEARCH_RESULTS): WebSearchSource[] {
  return normalizeSources(rawSources.flatMap((item) => {
    const source = sourceFromRecord(item, {
      title: ['title', 'name'],
      url: ['url', 'link'],
      snippet: ['content', 'description', 'snippet', 'text'],
      publishedAt: ['published_date', 'publishedDate', 'published_at', 'page_age', 'age'],
    })
    if (!source) return []

    const highlights = asArray(asRecord(item)?.highlights)
      .map(asString)
      .filter(Boolean)
      .join(' ')
    return [{ ...source, snippet: source.snippet || highlights || undefined }]
  }), limit)
}

async function searchWithConfiguredProvider(
  provider: Exclude<WebSearchProvider, 'auto'>,
  apiKey: string,
  query: string,
  signal: AbortSignal
): Promise<WebSearchResponse> {
  let payload: unknown
  let rawSources: unknown[] = []

  if (provider === 'zhipu') {
    payload = await fetchJson('https://open.bigmodel.cn/api/paas/v4/web_search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        search_engine: 'search_std',
        search_query: query,
      }),
    }, signal)
    rawSources = asArray(asRecord(payload)?.search_result)
  } else if (provider === 'tavily') {
    payload = await fetchJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'basic',
        max_results: MAX_SEARCH_RESULTS,
        include_answer: false,
        include_raw_content: false,
      }),
    }, signal)
    rawSources = asArray(asRecord(payload)?.results)
  } else if (provider === 'brave') {
    payload = await fetchJson(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${MAX_SEARCH_RESULTS}&search_lang=zh-hans`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': apiKey,
        },
      },
      signal
    )
    rawSources = asArray(asRecord(asRecord(payload)?.web)?.results)
  } else if (provider === 'keenable') {
    payload = await fetchJson('https://api.keenable.ai/v1/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'X-Keenable-Title': 'NoteGen',
      },
      body: JSON.stringify({
        query,
        max_results: MAX_SEARCH_RESULTS,
      }),
    }, signal)
    // `description` is often empty and `snippet` can hold a whole page: keep it short.
    rawSources = asArray(asRecord(payload)?.results).map((item) => {
      const record = asRecord(item)
      if (!record) return item
      const snippet = asString(record.snippet)
      return { ...record, snippet: snippet.length > 1_200 ? snippet.slice(0, 1_200) : snippet }
    })
  } else if (provider === 'you') {
    payload = await fetchJson(YOUCOM_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-Key': apiKey,
        'User-Agent': YOUCOM_USER_AGENT,
      },
      body: JSON.stringify({ query, count: MAX_SEARCH_RESULTS }),
    }, signal)
    rawSources = youComWebResults(payload)
  } else {
    payload = await fetchJson('https://api.exa.ai/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        query,
        numResults: MAX_SEARCH_RESULTS,
        contents: { highlights: { maxCharacters: 1_200 } },
      }),
    }, signal)
    rawSources = asArray(asRecord(payload)?.results)
  }

  const sources = sourcesFromResults(rawSources)

  if (sources.length === 0) {
    throw new Error(`${provider} returned no usable search results`)
  }

  return { query, provider, sources }
}

export async function checkWebSearchProvider(
  provider: Exclude<WebSearchProvider, 'auto'>,
  apiKey: string,
  signal?: AbortSignal
) {
  const normalizedApiKey = apiKey.trim()
  if (!normalizedApiKey) throw new Error('API Key is required')

  return runSearchAttempt(signal, SEARCH_TIMEOUT_MS, attemptSignal =>
    searchWithConfiguredProvider(provider, normalizedApiKey, 'NoteGen official website', attemptSignal)
  )
}

interface HtmlSearchEngine {
  provider: WebSearchResponse['provider']
  url: (query: string) => string
  selectors: {
    result: string
    link: string
    snippet: string
  }
}

const HTML_SEARCH_ENGINES: HtmlSearchEngine[] = [
  {
    provider: 'bing',
    url: query => `https://cn.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-cn`,
    selectors: {
      result: 'li.b_algo',
      link: 'h2 a',
      snippet: '.b_caption p, .b_snippet',
    },
  },
  {
    provider: 'bing',
    url: query => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
    selectors: {
      result: 'li.b_algo',
      link: 'h2 a',
      snippet: '.b_caption p, .b_snippet',
    },
  },
  {
    provider: 'duckduckgo',
    url: query => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    selectors: {
      result: '.result',
      link: '.result__a',
      snippet: '.result__snippet',
    },
  },
  {
    provider: 'sogou',
    url: query => `https://www.sogou.com/web?query=${encodeURIComponent(query)}`,
    selectors: {
      result: '.vrwrap, .rb',
      link: 'h3 a, h4 a',
      snippet: '.str_info, .space-txt, .text-layout',
    },
  },
  {
    provider: 'so',
    url: query => `https://www.so.com/s?q=${encodeURIComponent(query)}`,
    selectors: {
      result: '.res-list',
      link: '.res-title a, h3 a',
      snippet: '.res-desc, .summary',
    },
  },
  {
    provider: 'baidu',
    url: query => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
    selectors: {
      result: '.result, .c-container',
      link: 'h3 a',
      snippet: '.c-abstract, .content-right_8Zs40, .c-span-last',
    },
  },
]

const VERIFICATION_WALL_PATTERN = /请输入验证码|安全验证|unusual traffic|captcha/i

export function parseHtmlSearchPage(
  html: string,
  engine: Pick<HtmlSearchEngine, 'url' | 'selectors'>,
  query: string
): WebSearchSource[] {
  const document = new DOMParser().parseFromString(html, 'text/html')
  const sources = normalizeSources(
    Array.from(document.querySelectorAll(engine.selectors.result)).flatMap((element) => {
      const link = element.querySelector<HTMLAnchorElement>(engine.selectors.link)
      const href = link?.getAttribute('href') || link?.href || ''
      if (!href) return []
      const url = new URL(href, engine.url(query)).href
      return [{
        title: link?.textContent?.trim() || '',
        url,
        snippet: element.querySelector(engine.selectors.snippet)?.textContent?.trim(),
      }]
    }),
    MAX_BASIC_ENGINE_RESULTS
  )

  if (sources.length === 0) {
    if (VERIFICATION_WALL_PATTERN.test(html)) {
      throw new Error('Search engine requested verification')
    }
    throw new Error('Search result page could not be parsed')
  }
  return sources
}

async function searchHtmlEngine(
  engine: HtmlSearchEngine,
  query: string,
  signal?: AbortSignal
): Promise<WebSearchResponse> {
  const timeout = createTimeoutSignal(signal, SEARCH_TIMEOUT_MS)
  try {
    const response = await httpFetch(engine.url(query), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
        'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 Chrome/131 Safari/537.36',
      },
      signal: timeout.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const html = await response.text()
    const sources = parseHtmlSearchPage(html, engine, query)
    return { query, provider: engine.provider, sources }
  } finally {
    timeout.dispose()
  }
}

/** No-key You.com search through the free MCP server (`you-search` tool). */
async function searchYouComFree(
  query: string,
  signal: AbortSignal
): Promise<WebSearchResponse> {
  if (Date.now() < youComFreeCooldownUntil) {
    throw new Error('You.com free search is cooling down after a failure')
  }

  const request = async (attemptSignal: AbortSignal): Promise<WebSearchResponse> => {
    const requestId = ++youComFreeRequestId
    const response = await httpFetch(YOUCOM_FREE_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'User-Agent': YOUCOM_USER_AGENT,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: requestId,
        method: 'tools/call',
        params: {
          name: 'you-search',
          arguments: { query, count: MAX_BASIC_ENGINE_RESULTS, extraction: 'none' },
        },
      }),
      signal: attemptSignal,
    })
    throwIfAborted(attemptSignal)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const body = await response.text()
    throwIfAborted(attemptSignal)
    const sources = sourcesFromResults(
      youComWebResults(parseYouComMcpSearch(body, requestId)),
      MAX_BASIC_ENGINE_RESULTS
    )
    if (sources.length === 0) throw new Error('You.com returned no usable search results')
    return { query, provider: 'you-free', sources }
  }

  try {
    return await runSearchAttempt(signal, YOUCOM_FREE_TIMEOUT_MS, request)
  } catch (error) {
    // Cancelling the search or collecting enough results should not trigger a cooldown.
    if (!signal.aborted) youComFreeCooldownUntil = Date.now() + YOUCOM_FREE_COOLDOWN_MS
    throw error
  }
}

interface BasicSearchEngine {
  provider: WebSearchResponse['provider']
  search: (signal: AbortSignal) => Promise<WebSearchResponse>
}

async function searchBasicWeb(
  query: string,
  signal: AbortSignal | undefined,
  excludedProviders: ReadonlySet<WebSearchResponse['provider']>,
  youFreeEnabled: boolean
): Promise<WebSearchResponse> {
  const groups = new Map<WebSearchResponse['provider'], BasicSearchEngine[]>()
  const addEngine = (engine: BasicSearchEngine) => {
    if (excludedProviders.has(engine.provider)) return
    const group = groups.get(engine.provider) || []
    group.push(engine)
    groups.set(engine.provider, group)
  }
  for (const engine of HTML_SEARCH_ENGINES) {
    addEngine({
      provider: engine.provider,
      search: engineSignal => searchHtmlEngine(engine, query, engineSignal),
    })
  }
  // Opt-in: joins the same rank-interleaved aggregation as the other engines.
  if (youFreeEnabled) {
    addEngine({
      provider: 'you-free',
      search: engineSignal => searchYouComFree(query, engineSignal),
    })
  }
  const preferredOrder: WebSearchResponse['provider'][] = [
    'bing', 'you-free', 'sogou', 'so', 'baidu', 'duckduckgo',
  ]
  const engines = [...groups.values()].sort((left, right) =>
    preferredOrder.indexOf(left[0].provider) - preferredOrder.indexOf(right[0].provider)
  )
  if (engines.length === 0) {
    throw new Error('All basic web search providers have been excluded')
  }

  const timeout = createTimeoutSignal(signal, BASIC_SEARCH_TIMEOUT_MS)
  const results = new Map<number, WebSearchResponse>()
  const sourceUrls = new Set<string>()
  const errors: string[] = []
  let nextEngine = 0
  let acceptingResults = true
  let onAbort: () => void = () => undefined
  const aborted = new Promise<void>(resolve => {
    onAbort = () => resolve()
    timeout.signal.addEventListener('abort', onAbort, { once: true })
    if (timeout.signal.aborted) resolve()
  })

  const searchNextEngine = async () => {
    while (acceptingResults && !timeout.signal.aborted) {
      const index = nextEngine++
      const group = engines[index]
      if (!group) return

      // Alternate endpoints of the same engine are fallbacks, not separate providers.
      for (const engine of group) {
        if (!acceptingResults || timeout.signal.aborted) return
        try {
          const result = await engine.search(timeout.signal)
          if (!acceptingResults || timeout.signal.aborted) return
          results.set(index, result)
          result.sources.forEach(source => sourceUrls.add(source.url))
          if (sourceUrls.size >= MAX_BASIC_SEARCH_RESULTS) timeout.abort()
          break
        } catch (error) {
          if (timeout.signal.aborted) return
          errors.push(`${engine.provider}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(BASIC_SEARCH_CONCURRENCY, engines.length) },
    () => searchNextEngine()
  )
  try {
    // Stop waiting at the deadline even if an HTTP implementation is slow to cancel.
    await Promise.race([Promise.allSettled(workers), aborted])
    throwIfAborted(signal)
    const successful = [...results.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, result]) => result)
    if (successful.length === 0) {
      throw new Error(`Basic web search failed. ${timeout.signal.aborted ? 'Search deadline reached. ' : ''}${errors.join('; ')}`)
    }
    return aggregateBasicSearchResults(query, successful)
  } finally {
    acceptingResults = false
    timeout.signal.removeEventListener('abort', onAbort)
    timeout.abort()
    timeout.dispose()
  }
}

export interface WebSearchOptions {
  aiConfig?: AiConfig
  excludeProviders?: WebSearchResponse['provider'][]
}

export async function searchWeb(
  query: string,
  signal?: AbortSignal,
  options: WebSearchOptions = {}
): Promise<WebSearchResponse> {
  const normalizedQuery = query.replace(/\s+/g, ' ').trim()
  if (!normalizedQuery) throw new Error('Search query is required')
  if (normalizedQuery.length > 500) throw new Error('Search query is too long')
  const excludedProviders = new Set(options.excludeProviders)
  const config = options.aiConfig ?? await raceWithAbort(signal, () => getAISettings())
  throwIfAborted(signal)
  if (!config?.enableWebSearch) {
    throw new Error('Web search is not enabled for the current model')
  }

  const attempts: SearchAttempt[] = []
  if (
    config.enableNativeWebSearch !== false &&
    !excludedProviders.has('native') &&
    config.baseURL && config.model &&
    !unsupportedNativeSearch.has(nativeSearchKey(config))
  ) {
    attempts.push(attemptSignal => searchWithNativeModel(config, normalizedQuery, attemptSignal))
  }

  if (config.enableThirdPartyWebSearch !== false) {
    for (const provider of normalizeWebSearchProviderOrder(config.webSearchProviderOrder)) {
      if (excludedProviders.has(provider)) continue
      const apiKey = config.webSearchApiKeys?.[provider]?.trim()
        || (provider === config.webSearchProvider ? config.webSearchApiKey?.trim() : '')
      if (!apiKey) continue
      attempts.push(attemptSignal => {
        // Don't send the same query to the free endpoint if the keyed request times out or fails.
        if (provider === 'you') excludedProviders.add('you-free')
        return searchWithConfiguredProvider(provider, apiKey, normalizedQuery, attemptSignal)
      })
    }
  }

  const canRunBasic = config.enableBasicWebSearch !== false
  const upstreamBudget = TOTAL_SEARCH_TIMEOUT_MS - (canRunBasic ? BASIC_SEARCH_TIMEOUT_MS : 0)
  const deadline = Date.now() + Math.max(upstreamBudget, attempts.length * MIN_LAYER_TIMEOUT_MS)

  for (const [index, attempt] of attempts.entries()) {
    throwIfAborted(signal)
    const timeoutMs = computeUpstreamLayerTimeoutMs(deadline - Date.now(), attempts.length - index)
    const result = await runSearchAttempt(signal, timeoutMs, attempt).catch(() => null)
    // Only a failed or timed-out provider should trigger fallback, never caller cancellation.
    throwIfAborted(signal)
    if (result) return result
  }

  if (canRunBasic) {
    return searchBasicWeb(
      normalizedQuery,
      signal,
      excludedProviders,
      config.enableYouFreeWebSearch === true
    )
  }

  throw new Error('All enabled web search layers are unavailable')
}

export async function readWebPage(value: string, signal?: AbortSignal): Promise<WebPageResponse> {
  const result = await capturePublicWebPage(value, { signal })
  if (result.status === 'failed' || result.status === 'blocked') {
    throw new Error(result.errorMessage || 'The web page could not be read')
  }

  const content = (result.plainText || result.excerpt || '').slice(0, MAX_PAGE_CHARACTERS)
  if (!content) throw new Error('The web page did not contain readable text')

  return {
    title: result.title,
    url: result.canonicalUrl || result.finalUrl,
    publishedAt: result.publishedAt,
    content,
  }
}
