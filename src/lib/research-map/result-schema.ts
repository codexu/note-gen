// Fork（almanac ALMNC-96.7／P07）：模型回覆唯一的入口。回覆一律當資料：只收型別化的研究資料，
// 多任何一個欄位（含 tool／shell／write／mcp 之類的動作欄位）或引用本次沒收集到的 evidenceId 就整則拒絕。
// 不抽取、不修補 JSON，也沒有任何一條路會因為解析失敗而再問一次模型。
import { z } from 'zod'
import { RESEARCH_POLICY } from './budget'
import type { PublicationPlan, QuestionSuggestion, ResearchAnswer, ResearchPlanStep, ResearchQuestion } from './types'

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

// ── P08（ALMNC-96.8）：指揮官的提案。 ──

export const RESEARCH_PROPOSAL_LIMITS = { steps: 5, title: 200, body: 20_000, relation: 200, evidencePerStep: 40 } as const

// 標題會當成檔名：單行、不能有路徑分隔，免得「新增」變成寫到別的資料夾。
const proposalTitle = text(RESEARCH_PROPOSAL_LIMITS.title).regex(/^[^\r\n/\\]*$/)
const chapterIntent = z.strictObject({ chapterId: text(80), relation: text(RESEARCH_PROPOSAL_LIMITS.relation).regex(/^[^\r\n]*$/) })
const stepEvidence = z.array(z.string()).max(RESEARCH_PROPOSAL_LIMITS.evidencePerStep)

/**
 * 只有兩種步驟：新增筆記、在既有筆記後面補充。補充只能給要接上的段落，沒有欄位能表達改寫、刪除、搬移、合併、新領域或行程；
 * 章節收錄是步驟上的意圖。多任何一個欄位或出現其他種類，整份拒絕。
 */
const planSchema = z.strictObject({
  steps: z.array(z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('note.create'), title: proposalTitle, body: text(RESEARCH_PROPOSAL_LIMITS.body),
      evidenceIds: stepEvidence, chapter: chapterIntent.optional(),
    }),
    z.strictObject({
      type: z.literal('note.edit'), noteId: text(80), append: text(RESEARCH_PROPOSAL_LIMITS.body),
      evidenceIds: stepEvidence, chapter: chapterIntent.optional(),
    }),
  ])).min(1).max(RESEARCH_PROPOSAL_LIMITS.steps),
})

const revisionSchemas = {
  'note.create': z.strictObject({ title: proposalTitle, body: text(RESEARCH_PROPOSAL_LIMITS.body) }),
  'note.edit': z.strictObject({ append: text(RESEARCH_PROPOSAL_LIMITS.body) }),
}

/** 這次提案允許碰的東西：本次證據、研究看過且使用者列入範圍的筆記、現有章節。 */
export interface PublicationTargets {
  evidenceIds: ReadonlySet<string>
  noteIds: ReadonlySet<string>
  chapterIds: ReadonlySet<string>
}

function assertAllowedPlan(plan: PublicationPlan, allowed: PublicationTargets, raw: string): PublicationPlan {
  const edited = plan.steps.flatMap(step => step.type === 'note.edit' ? [step.noteId] : [])
  if (plan.steps.some(step => step.evidenceIds.some(id => !allowed.evidenceIds.has(id)))) throw new ResearchOutputError('UNKNOWN_EVIDENCE', raw)
  if (edited.some(id => !allowed.noteIds.has(id)) || new Set(edited).size !== edited.length
    || plan.steps.some(step => step.chapter && !allowed.chapterIds.has(step.chapter.chapterId))) {
    throw new ResearchOutputError('INVALID_SHAPE', raw)
  }
  return plan
}

export function parsePublicationPlan(raw: string, allowed: PublicationTargets): PublicationPlan {
  return assertAllowedPlan(parse(raw, planSchema), allowed, raw)
}

/** 接點回傳的物件在寫入前再驗一次（接點可以換掉）。 */
export function validatePublicationPlan(plan: unknown, allowed: PublicationTargets): PublicationPlan {
  const raw = JSON.stringify(plan) ?? ''
  const result = planSchema.safeParse(plan)
  if (!result.success) throw new ResearchOutputError('INVALID_SHAPE', raw)
  return assertAllowedPlan(result.data, allowed, raw)
}

/** 再次討論：只能改內容。種類、目標筆記、章節與證據沿用上一版。 */
export function parseRevisionPlan(raw: string, previous: ResearchPlanStep): PublicationPlan {
  if (previous.type === 'note.create') return { steps: [{ ...previous, ...parse(raw, revisionSchemas['note.create']) }] }
  return { steps: [{ ...previous, ...parse(raw, revisionSchemas['note.edit']) }] }
}
