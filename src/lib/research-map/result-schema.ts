// Fork（almanac ALMNC-96.7／P07）：模型回覆唯一的入口。回覆一律當資料：只收型別化的研究資料，
// 多任何一個欄位（含 tool／shell／write／mcp 之類的動作欄位）或引用本次沒收集到的 evidenceId 就整則拒絕。
// 不抽取、不修補 JSON，也沒有任何一條路會因為解析失敗而再問一次模型。
import { z } from 'zod'
import { RESEARCH_POLICY } from './budget'
import type { QuestionSuggestion, ResearchAnswer, ResearchQuestion } from './types'

/** 各欄位的上限；超過就是不合格的回覆（不截短）。prompts.ts 把同一組數字告訴模型。 */
export const RESEARCH_OUTPUT_LIMITS = {
  summary: 8_000, claims: 40, claim: 2_000, gaps: 30, gap: 1_000, evidencePerClaim: 40, suggestion: 500,
} as const

export type ResearchOutputCode = 'INVALID_JSON' | 'INVALID_SHAPE' | 'UNKNOWN_EVIDENCE'

/** raw 是模型回覆的原文，只供本機診斷；不能當成結果顯示、保存到 run 或匯出。 */
export class ResearchOutputError extends Error {
  constructor(readonly code: ResearchOutputCode, readonly raw: string) {
    super(`${code}: 模型回覆不是可接受的研究資料`)
    this.name = 'ResearchOutputError'
  }
}

const text = (limit: number) => z.string().trim().min(1).max(limit)

const answerSchema = z.strictObject({
  summary: text(RESEARCH_OUTPUT_LIMITS.summary),
  claims: z.array(z.strictObject({
    text: text(RESEARCH_OUTPUT_LIMITS.claim),
    stance: z.enum(['supports', 'contradicts', 'uncertain']),
    evidenceIds: z.array(z.string()).max(RESEARCH_OUTPUT_LIMITS.evidencePerClaim),
  })).max(RESEARCH_OUTPUT_LIMITS.claims),
  gaps: z.array(text(RESEARCH_OUTPUT_LIMITS.gap)).max(RESEARCH_OUTPUT_LIMITS.gaps),
  sufficiency: z.enum(['sufficient', 'insufficient']),
})

const expansionSchema = z.strictObject({
  // 問題是單行輸入。
  suggestions: z.array(z.strictObject({ text: text(RESEARCH_OUTPUT_LIMITS.suggestion).regex(/^[^\r\n]*$/) }))
    .max(RESEARCH_POLICY.maxQuestionSuggestions),
})

/** 整則回覆剛好包在一個 ```json 框裡時拆掉外框；框外有任何文字都不算。 */
const FENCED = /^```(?:json)?[ \t]*\n([\s\S]*)\n```$/

function parse<T>(raw: string, schema: z.ZodType<T>): T {
  const trimmed = raw.trim()
  let value: unknown
  try {
    value = JSON.parse(FENCED.exec(trimmed)?.[1] ?? trimmed)
  } catch {
    throw new ResearchOutputError('INVALID_JSON', raw)
  }
  const result = schema.safeParse(value)
  if (!result.success) throw new ResearchOutputError('INVALID_SHAPE', raw)
  return result.data
}

/** allowedEvidenceIds 是這個 run 本次收集到的證據；沒有別的來源可以讓一個 id 變成合法。 */
export function parseResearchAnswer(raw: string, allowedEvidenceIds: ReadonlySet<string>): ResearchAnswer {
  const answer = parse(raw, answerSchema)
  if (answer.claims.some(claim => claim.evidenceIds.some(id => !allowedEvidenceIds.has(id)))) {
    throw new ResearchOutputError('UNKNOWN_EVIDENCE', raw)
  }
  return answer
}

/** 子題掛在哪個問題底下由呼叫端決定，模型的回覆裡只有文字。 */
export function parseQuestionExpansion(raw: string, parentRef: ResearchQuestion['parentRef']): QuestionSuggestion[] {
  return parse(raw, expansionSchema).suggestions.map(({ text }) => ({ text, parentRef }))
}
