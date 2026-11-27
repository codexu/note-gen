// Fork（almanac ALMNC-96.5／P05）：研究的來源接點：能力預檢、一次邏輯搜尋、把結果變成證據。
// 只回傳資料：持久化、任務排程、取消對帳是 P06；模型與結果畫面是 P07。
// 這裡刻意不用會登錄正式來源、送判斷或自己再搜尋一次的既有流程：只呼叫 searchWeb 與 capturePublicWebPage。
import { normalizeWebSearchProviderOrder } from '@/lib/web-search/settings'
import type { WebSearchResponse, WebSearchSource } from '@/lib/web-search/types'
import type { WebCaptureResult } from '@/lib/web-capture/types'
import type { WebSearchApiProvider } from '@/app/core/setting/config'
import {
  buildNoteEvidence, buildWebEvidence, canonicalEvidenceUrl, EVIDENCE_LIMITS, firstCharacters, type CapturedContent,
} from './evidence'
import type { FrozenResearchInput, ResearchEvidence, ResearchPolicy } from './types'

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
  | 'cancelled'
  | 'empty-question' | 'question-too-long' | 'unsupported-material' | 'invalid-material' | 'collection-error'
  | 'no-search-capability' | 'search-failed' | 'no-results' | 'no-usable-sources'

export interface CollectionStop { status: 'unavailable' | 'failed' | 'cancelled'; reason: CollectionReason }

export interface SourceFailure {
  url: string
  stage: 'url' | 'capture'
  code: string
}

export type EvidenceCollection = { searchCalls: 0 | 1; failures: SourceFailure[] } & (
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

interface Target { url: string; title: string; snippet?: string }

/** 本次結果依序做網址檢查與正規化去重，取前 limit 個。這份清單就是本次唯一允許成為網頁證據的網址。 */
function selectTargets(sources: readonly WebSearchSource[], limit: number): Target[] {
  const targets = new Map<string, Target>()
  for (const source of sources) {
    const url = canonicalEvidenceUrl(source.url)
    if (url === null || targets.has(url)) continue
    targets.set(url, { url, title: source.title.trim() || new URL(url).hostname, snippet: source.snippet?.trim() || undefined })
  }
  return [...targets.values()].slice(0, limit)
}

export async function collectResearchEvidence(
  input: FrozenResearchInput, policy: ResearchPolicy, deps: SourceDeps, signal: AbortSignal,
): Promise<EvidenceCollection> {
  let searchCalls: 0 | 1 = 0
  const failures: SourceFailure[] = []
  const stopped = ({ status, reason }: CollectionStop): EvidenceCollection => ({ status, reason, evidence: [], failures, searchCalls })

  const preflight = await preflightResearch(input, deps, signal)
  if (!preflight.ok) return stopped(preflight)
  const notes = input.materials.map(material => buildNoteEvidence(input.runId, material, deps.now())!)
  // 只有「公開研究」會碰網路。
  if (input.mode !== 'public-web') return { status: 'collected', evidence: notes, failures, searchCalls }

  searchCalls = 1
  let response: WebSearchResponse
  try {
    response = await deps.search(input.question, signal)
  } catch {
    return stopped({ status: 'unavailable', reason: 'search-failed' })
  }
  // 只讀 sources。response.answer 是模型寫的文字，不能當證據。
  const targets = selectTargets(response.sources, policy.maxNewSources)
  if (!targets.length) return stopped({ status: 'unavailable', reason: 'no-results' })

  const allowed = new Map<string, CapturedContent>(targets.map(target => [target.url, target]))
  const web = targets.flatMap(target => {
    const quote = firstCharacters(target.snippet ?? '', EVIDENCE_LIMITS.snippetCharacters)
    return buildWebEvidence(input.runId, { url: target.url, quote }, allowed, deps.now()) ?? []
  })
  // 一則網路證據都沒有，就不能讓公開研究退成只用選取材料。
  if (!web.length) return stopped({ status: 'unavailable', reason: 'no-usable-sources' })
  return { status: 'collected', evidence: [...notes, ...web], failures, searchCalls }
}
