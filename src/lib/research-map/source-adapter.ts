// Fork（almanac ALMNC-96.5／P05）：研究的來源接點：能力預檢、一次邏輯搜尋、把結果變成證據。
// 只回傳資料：持久化、任務排程、取消對帳是 P06；模型與結果畫面是 P07。
// 這裡刻意不用會登錄正式來源、送判斷或自己再搜尋一次的既有流程：只呼叫 searchWeb 與 capturePublicWebPage。
import { normalizeWebSearchProviderOrder } from '@/lib/web-search/settings'
import type { WebSearchResponse, WebSearchSource } from '@/lib/web-search/types'
import { assertPublicWebUrl } from '@/lib/web-capture/service'
import type { WebCaptureResult, WebCaptureStatus } from '@/lib/web-capture/types'
import type { WebSearchApiProvider } from '@/app/core/setting/config'
import {
  buildNoteEvidence, buildWebEvidence, canonicalEvidenceUrl, EVIDENCE_LIMITS, firstCharacters, readablePageText,
  type CapturedContent,
} from './evidence'
import type { FrozenResearchInput, ResearchEvidence, ResearchPolicy, ResearchSourceFailure } from './types'

/** searchWeb 的查詢上限；超過它會直接丟錯，所以要在扣次數之前擋下。算法相同（連續空白算一個、頭尾不算）。 */
const SEARCH_QUERY_LIMIT = 500

/**
 * 一次邏輯搜尋裡，既有搜尋服務可能用到的層。服務自己會依序換層、換供應者，基本搜尋層還會同時打多個引擎，
 * 所以一次邏輯搜尋不等於一次 HTTP、也不等於一次計費。開始公開研究前要把這份清單明示給使用者（P07）。
 */
export type SearchLayer =
  | { kind: 'native'; model: string }
  | { kind: 'third-party'; providers: WebSearchApiProvider[] }
  | { kind: 'basic' }

export interface SearchAvailability { available: boolean; layers: SearchLayer[] }

export interface SourceDeps {
  checkAvailability(): Promise<SearchAvailability>
  search(query: string, signal: AbortSignal): Promise<WebSearchResponse>
  capture(url: string, signal: AbortSignal): Promise<WebCaptureResult>
  now(): number
}

/** 只看設定，零網路。判斷條件跟著 searchWeb 的三層走；通過不代表實際搜得到（例如端點不支援原生搜尋）。 */
export async function checkSearchAvailability(): Promise<SearchAvailability> {
  const { getAISettings } = await import('@/lib/ai/utils')
  const config = await getAISettings()
  const layers: SearchLayer[] = []
  if (config?.enableWebSearch) {
    if (config.enableNativeWebSearch !== false && config.baseURL && config.model) {
      layers.push({ kind: 'native', model: config.model })
    }
    if (config.enableThirdPartyWebSearch !== false) {
      const providers = normalizeWebSearchProviderOrder(config.webSearchProviderOrder).filter(provider => Boolean(
        config.webSearchApiKeys?.[provider]?.trim() || (provider === config.webSearchProvider && config.webSearchApiKey?.trim())))
      if (providers.length) layers.push({ kind: 'third-party', providers })
    }
    if (config.enableBasicWebSearch !== false) layers.push({ kind: 'basic' })
  }
  return { available: layers.length > 0, layers }
}

export const defaultSourceDeps: SourceDeps = {
  checkAvailability: checkSearchAvailability,
  search: async (query, signal) => (await import('@/lib/web-search/service')).searchWeb(query, signal),
  capture: async (url, signal) => (await import('@/lib/web-capture/service')).capturePublicWebPage(url, { signal }),
  now: () => Date.now(),
}

export type CollectionReason =
  | 'cancelled' | 'timeout'
  | 'empty-question' | 'question-too-long' | 'unsupported-material' | 'invalid-material' | 'collection-error'
  | 'no-search-capability' | 'search-failed' | 'no-results' | 'no-usable-sources'

export interface CollectionStop { status: 'unavailable' | 'failed' | 'cancelled'; reason: CollectionReason }

/**
 * stage url：沒通過網址檢查、沒有擷取；capture：擷取了但沒拿到正文（有摘要時仍會留一則 metadata_only 證據）。
 * code：WebCaptureErrorCode；擷取沒有回結果時是 network。
 */
export interface SourceFailure extends ResearchSourceFailure {
  status?: WebCaptureStatus
}

export type EvidenceCollection = {
  searchCalls: 0 | 1; failures: SourceFailure[]
  /** 這次搜尋實際回應的供應者（P07 記在結果上）；沒搜尋或搜尋失敗就沒有。 */
  searchProvider?: string
} & (
  | { status: 'collected'; evidence: ResearchEvidence[] }
  // 沒收集成功就不交出任何證據：呼叫端沒有「拿剩下的材料繼續」這條路。
  | (CollectionStop & { evidence: [] })
)

export type ResearchPreflight = { ok: true; layers: SearchLayer[] } | ({ ok: false } & CollectionStop)

const refused = (status: CollectionStop['status'], reason: CollectionReason): ResearchPreflight => ({ ok: false, status, reason })

/**
 * 扣次數之前的檢查（零網路）：沒過就不算發起。P06 的順序是 preflightResearch → reserveResearchBudget →
 * collectResearchEvidence；collect 自己也會再跑一次，不靠呼叫端守規矩。
 */
export async function preflightResearch(input: FrozenResearchInput, deps: SourceDeps, signal?: AbortSignal): Promise<ResearchPreflight> {
  if (signal?.aborted) return refused('cancelled', 'cancelled')
  if (input.materials.some(material => material.kind !== 'note')) return refused('failed', 'unsupported-material')
  if (input.materials.some(material => !buildNoteEvidence(input.runId, material, 0))) return refused('failed', 'invalid-material')
  if (input.mode !== 'public-web') return { ok: true, layers: [] }
  const query = input.question.replace(/\s+/g, ' ').trim()
  if (!query) return refused('failed', 'empty-question')
  if (query.length > SEARCH_QUERY_LIMIT) return refused('failed', 'question-too-long')
  try {
    const availability = await deps.checkAvailability()
    if (signal?.aborted) return refused('cancelled', 'cancelled')
    return availability.available ? { ok: true, layers: availability.layers } : refused('unavailable', 'no-search-capability')
  } catch {
    return signal?.aborted ? refused('cancelled', 'cancelled') : refused('failed', 'collection-error')
  }
}

type Target = Pick<CapturedContent, 'url' | 'title' | 'snippet'>

/**
 * 本次結果依序做公開網址檢查與正規化去重，取前 limit 個；不比對以前的研究。
 * 回傳的清單就是本次唯一允許成為網頁證據的網址。
 */
function selectTargets(sources: readonly WebSearchSource[], limit: number): { targets: Target[]; rejected: SourceFailure[] } {
  const targets = new Map<string, Target>()
  const rejected: SourceFailure[] = []
  for (const source of sources) {
    const url = canonicalEvidenceUrl(source.url)
    if (url === null || !isPublic(url)) rejected.push({ url: source.url, stage: 'url', code: 'invalid-url' })
    else if (!targets.has(url)) {
      targets.set(url, { url, title: source.title.trim() || new URL(url).hostname, snippet: source.snippet?.trim() || undefined })
    }
  }
  return { targets: [...targets.values()].slice(0, limit), rejected }
}

function isPublic(url: string): boolean {
  try {
    assertPublicWebUrl(url)
    return true
  } catch {
    return false
  }
}

/** 一個網址只擷取一次；失敗就記下來，不重試、不換下一個網址。 */
async function captureTarget(target: Target, deps: SourceDeps, signal: AbortSignal): Promise<{ content: CapturedContent; failure?: SourceFailure }> {
  const failed = { url: target.url, stage: 'capture' as const }
  try {
    const result = await deps.capture(target.url, signal)
    const content: CapturedContent = { ...target, page: { status: result.status, title: result.title.trim(), text: result.plainText } }
    return readablePageText(content) !== null
      ? { content }
      : { content, failure: { ...failed, code: result.errorCode ?? 'empty-content', status: result.status } }
  } catch {
    return { content: target, failure: { ...failed, code: 'network' } }
  }
}

interface Progress { searchCalls: 0 | 1; failures: SourceFailure[]; searchProvider?: string }

type Gathered = { status: 'collected'; evidence: ResearchEvidence[] } | CollectionStop

/** 實際的收集步驟。每次要發出新的呼叫前都先看 signal，取消或逾時之後不會再開始任何事。 */
async function gather(
  input: FrozenResearchInput, policy: ResearchPolicy, deps: SourceDeps, signal: AbortSignal, progress: Progress,
): Promise<Gathered> {
  const preflight = await preflightResearch(input, deps, signal)
  if (!preflight.ok) return preflight
  const notes = input.materials.map(material => buildNoteEvidence(input.runId, material, deps.now())!)
  // 只有「公開研究」會碰網路。
  if (input.mode !== 'public-web') return { status: 'collected', evidence: notes }
  if (signal.aborted) return CANCELLED

  progress.searchCalls = 1
  let response: WebSearchResponse
  try {
    // 只送問題本身：frozenText 裡有使用者的材料，不能送給搜尋服務。
    response = await deps.search(input.question, signal)
  } catch {
    return { status: 'unavailable', reason: 'search-failed' }
  }
  if (signal.aborted) return CANCELLED
  progress.searchProvider = response.provider

  // 只讀 sources。response.answer 是模型寫的文字，不能當證據。
  const { targets, rejected } = selectTargets(response.sources, policy.maxNewSources)
  progress.failures.push(...rejected)
  if (!targets.length) return { status: 'unavailable', reason: 'no-results' }

  const captures = await Promise.all(targets.map(target => captureTarget(target, deps, signal)))
  progress.failures.push(...captures.flatMap(capture => capture.failure ?? []))
  const allowed = new Map(captures.map(({ content }) => [content.url, content]))
  const web = captures.flatMap(({ content }) => {
    const text = readablePageText(content)
    const quote = text !== null
      ? firstCharacters(text, EVIDENCE_LIMITS.pageExcerptCharacters)
      : firstCharacters(content.snippet ?? '', EVIDENCE_LIMITS.snippetCharacters)
    return buildWebEvidence(input.runId, { url: content.url, quote }, allowed, deps.now()) ?? []
  })
  // 一則網路證據都沒有，就不能讓公開研究退成只用選取材料。
  if (!web.length) return { status: 'unavailable', reason: 'no-usable-sources' }
  return { status: 'collected', evidence: [...notes, ...web] }
}

const CANCELLED: CollectionStop = { status: 'cancelled', reason: 'cancelled' }
const TIMED_OUT: CollectionStop = { status: 'failed', reason: 'timeout' }

/**
 * 收集一個 run 的證據。最多一次邏輯 searchWeb、不重試；新頁面最多 policy.maxNewSources 個、各擷取一次。
 * 取消或超過 policy.timeoutMs 時立刻回傳，就算依賴不理會 abort 也一樣（晚到的結果直接丟掉）。
 * 只回傳資料：呼叫端寫入前要自己再確認 run 還沒取消（saveEvidence 不看取消狀態）。
 */
export async function collectResearchEvidence(
  input: FrozenResearchInput, policy: ResearchPolicy, deps: SourceDeps, signal: AbortSignal,
): Promise<EvidenceCollection> {
  const progress: Progress = { searchCalls: 0, failures: [] }
  const observed = () => ({
    failures: [...progress.failures], searchCalls: progress.searchCalls,
    ...(progress.searchProvider ? { searchProvider: progress.searchProvider } : {}),
  })
  const stopped = ({ status, reason }: CollectionStop): EvidenceCollection => ({ status, reason, evidence: [], ...observed() })
  if (signal.aborted) return stopped(CANCELLED)

  const controller = new AbortController()
  let halt: CollectionStop | undefined
  let release!: () => void
  const halted = new Promise<undefined>(resolve => { release = () => resolve(undefined) })
  const stop = (why: CollectionStop) => {
    halt ??= why
    release()
    controller.abort()
  }
  const onAbort = () => stop(CANCELLED)
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => stop(TIMED_OUT), policy.timeoutMs)
  try {
    const work = gather(input, policy, deps, controller.signal, progress)
      .catch((): Gathered => ({ status: 'failed', reason: 'collection-error' }))
    const outcome = await Promise.race([work, halted])
    // 依賴可能吞掉取消照樣回結果，所以結果出來後仍以 signal 為準。
    if (signal.aborted) return stopped(CANCELLED)
    if (halt || !outcome) return stopped(halt ?? CANCELLED)
    return outcome.status === 'collected' ? { ...outcome, ...observed() } : stopped(outcome)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}
