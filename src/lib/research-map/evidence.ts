// Fork（almanac ALMNC-96.5／P05）：研究證據的身分、分級與建立。純函式，只回傳資料。
// 這裡不寫任何正式資料：外部證據只能經 repository.saveEvidence 進 research_evidence（持久化是 P06），
// 永遠不登錄 S、不送判斷。
import { hashText } from '@/lib/ops/version'
import type { WebCaptureStatus } from '@/lib/web-capture/types'
import type { ResearchEvidence, SelectedMaterial } from './types'

/**
 * 每則網頁證據保存的字數上限（以字元計）。暫定值；和編輯器模型的 contextWindow 合不合，由 checkResearchModel
 * 在扣次數之前用這個上限估、呼叫模型之前用實際內容再估（P07），超過就拒絕。選取的筆記不受限、不截短。
 */
export const EVIDENCE_LIMITS = { pageExcerptCharacters: 4_000, snippetCharacters: 1_200 } as const

/** 本次 run 允許成為證據的一個網址，以及這次實際拿到的內容。只能由本次搜尋結果組出來。 */
export interface CapturedContent {
  /** canonicalEvidenceUrl 之後的搜尋結果網址。證據的身分只看它，不看頁面自報的 canonical。 */
  url: string
  /** 搜尋結果的標題。 */
  title: string
  /** 搜尋結果的摘要；不是頁面正文。 */
  snippet?: string
  /** 本次擷取結果；沒擷取就沒有。 */
  page?: { status: WebCaptureStatus; title: string; text: string }
}

export interface QuoteCandidate { url: string; quote: string }

/**
 * 引文比對的結果。level 只說「這段字在哪裡找得到」，不代表任何主張成立（P05 不輸出 stance／sufficiency）。
 *
 * - page_match：引文出現在本次擷取到的正文。擷取狀態是 success 或 partial 都算，partial 代表只拿到部分內容；
 *   ResearchEvidence 沒有保存擷取狀態，所以事後分不出兩者：UI 不得把 page_match 寫成「已查證」。
 * - metadata_only：沒拿到正文（只有搜尋摘要，或 metadata-only／blocked／failed）。摘要字串吻合也不升級。
 * - unverified：拿到正文了，但引文對不上。
 */
export type EvidenceCheck =
  | { level: Exclude<ResearchEvidence['check'], 'selected_note'> }
  | { level: 'rejected'; reason: 'unknown-url' | 'empty-quote' }

/** 開頭的 limit 個字元（Unicode code point），不切開代理對。 */
export function firstCharacters(text: string, limit: number): string {
  return Array.from(text).slice(0, limit).join('')
}

/**
 * 研究證據用的網址身分：去掉 fragment、正規化 host（小寫、去尾端的點）與預設 port，query 原樣保留。
 * 非 http(s) 或帶帳密回 null。這不是公開網址檢查（那是 assertPublicWebUrl），也沒有改例行探索的全域去重。
 */
export function canonicalEvidenceUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
  url.hostname = url.hostname.replace(/\.+$/, '')
  url.hash = ''
  return url.href
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()

/** 本次真的拿到的正文；擷取沒成功（或正文是空的）回 null。 */
export function readablePageText(content: Pick<CapturedContent, 'page'>): string | null {
  const page = content.page
  return page && (page.status === 'success' || page.status === 'partial') && page.text.trim() ? page.text : null
}

export function verifyResearchQuote(candidate: QuoteCandidate, content: CapturedContent): EvidenceCheck {
  if (canonicalEvidenceUrl(candidate.url) !== content.url) return { level: 'rejected', reason: 'unknown-url' }
  const quote = collapse(candidate.quote)
  if (!quote) return { level: 'rejected', reason: 'empty-quote' }
  const text = readablePageText(content)
  if (text === null) return { level: 'metadata_only' }
  return { level: collapse(text).includes(quote) ? 'page_match' : 'unverified' }
}

/** 同一個 run、同一個身分、同一個版本是同一則證據；版本不同就是另一則，兩個都留。 */
const evidenceId = (runId: string, identity: string, versionHash: string) => hashText(JSON.stringify([runId, identity, versionHash]))

/**
 * 唯一能把網頁引文變成證據的入口。allowed 以 canonical 網址為鍵、只收本次搜尋結果：
 * 不在裡面的網址（例如模型給的）回 null。沒拿到正文又沒有摘要也回 null。
 */
export function buildWebEvidence(
  runId: string, candidate: QuoteCandidate, allowed: ReadonlyMap<string, CapturedContent>, checkedAt: number,
): ResearchEvidence | null {
  const url = canonicalEvidenceUrl(candidate.url)
  const content = url === null ? undefined : allowed.get(url)
  if (!content) return null
  const check = verifyResearchQuote(candidate, content)
  if (check.level === 'rejected') return null
  const text = readablePageText(content)
  const version = text ?? content.snippet
  if (!version) return null
  const versionHash = hashText(version)
  return {
    id: evidenceId(runId, content.url, versionHash), runId, url: content.url, versionHash,
    title: (text !== null && content.page?.title) || content.title, quote: candidate.quote, checkedAt, check: check.level,
  }
}

/**
 * 使用者明確選取的筆記材料。引文就是凍結要傳送的那份內文，不重讀檔案、不截短。
 * P05 只收筆記：kind: 'source' 或形狀不對回 null。不填 sourceId，不替材料造 S。
 */
export function buildNoteEvidence(runId: string, material: SelectedMaterial, checkedAt: number): ResearchEvidence | null {
  const { ref, kind, versionHash, excerpt } = material
  const noteId = ref.startsWith('n:') ? ref.slice(2) : ''
  if (kind !== 'note' || !noteId || !versionHash || !excerpt) return null
  return {
    id: evidenceId(runId, ref, versionHash), runId, noteId, versionHash,
    // 凍結內文的第一行是筆記名稱（material-sources）。
    title: excerpt.split('\n', 1)[0].trim() || noteId, quote: excerpt, checkedAt, check: 'selected_note',
  }
}
