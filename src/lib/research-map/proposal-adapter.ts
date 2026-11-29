// Fork（almanac ALMNC-96.8／P08）：研究出版 journal 和收集提案之間的轉換與形狀檢查。純函式、無 I/O。
// 一張研究卡有三個互相對得上的記號：命名空間的項目／提案 id、Proposal.research、Proposal.researchReview。
// 只要帶任一個記號就是研究提案；對不齊就是壞資料，整則隔離，絕不剝掉記號當一般提案。
import { z } from 'zod'
import type { Proposal } from '@/lib/collect/types'
import { ResearchError } from './errors'
import type { ResearchProposalRef, ResearchProposalReview, ResearchPublication, ResearchScope, ResearchStepReview } from './types'
import { without } from './without'

export const RESEARCH_ID_PREFIX = 'research:'

/** 每個步驟的每個版本各自一個收集項目。 */
export const researchItemId = (publicationId: string, stepId: string, revision: number) =>
  `${RESEARCH_ID_PREFIX}${publicationId}:${stepId}:r${revision}`
export const researchProposalId = (itemId: string) => `${itemId}:proposal`
/** 工作台項目的 key（collect:<itemId>:<proposalId>）。 */
export const researchProposalKey = (itemId: string) => `collect:${itemId}:${researchProposalId(itemId)}`

const ITEM_ID = /^research:([^:]+):([^:]+):r(\d+)$/

export function parseResearchItemId(itemId: string): { publicationId: string; stepId: string; revision: number } | null {
  const match = ITEM_ID.exec(itemId)
  return match ? { publicationId: match[1], stepId: match[2], revision: Number(match[3]) } : null
}

export const isResearchId = (id: unknown): boolean => typeof id === 'string' && id.startsWith(RESEARCH_ID_PREFIX)

/** 帶任何研究記號。決定「能不能走一般流程」一律用這個，不看內容對不對。 */
export function isResearchProposal(
  proposal: { id?: unknown; research?: unknown; researchReview?: unknown }, itemId?: string,
): boolean {
  return proposal.research !== undefined || proposal.researchReview !== undefined || isResearchId(proposal.id) || isResearchId(itemId)
}

/** 一般的接受、放棄、修改、寫入入口遇到研究提案一律丟這個：研究決策只走研究自己的流程（接受在 P09 開放）。 */
export class ResearchDecisionUnavailable extends Error {
  constructor() {
    super('RESEARCH_DECISION_UNAVAILABLE')
    this.name = 'ResearchDecisionUnavailable'
  }
}

/** 同一個研究卡 id 已經有內容不同的卡。 */
export const RESEARCH_CARD_CONFLICT = 'RESEARCH_CARD_CONFLICT'

const id = z.string().min(1)
const count = z.number().int().nonnegative()
const modelInfo = z.strictObject({ provider: z.string(), model: z.string() })
const agent = z.strictObject({ agentId: id, name: z.string() })
const source = z.strictObject({
  evidenceId: id, title: z.string(), url: z.string().optional(), noteId: z.string().optional(),
  check: z.enum(['selected_note', 'page_match', 'metadata_only', 'unverified']),
})
const reviewShape = {
  version: z.literal(1), itemRevision: count, title: id, body: id, noteId: id.optional(), notePath: id.optional(), mocPath: id.optional(),
  chapter: z.strictObject({ mocId: id, mocTitle: z.string(), chapterId: id, chapterTitle: z.string(), relation: z.string() }).optional(),
  evidenceIds: z.array(id), sources: z.array(source), question: z.string(), sufficiency: z.enum(['sufficient', 'insufficient']),
  commander: agent, researcher: agent.optional(), answerModel: modelInfo.optional(), searchProvider: z.string().optional(),
  requestId: id, conversationId: z.number().int().optional(),
  supersedes: z.strictObject({ publicationId: id, stepId: id, proposalKey: id }).optional(),
}
/** journal 步驟上的審核內容。 */
export const researchStepReviewSchema = z.strictObject(reviewShape)
const proposalReviewSchema = z.strictObject({
  ...reviewShape, action: z.enum(['note.create', 'note.edit', 'moc.entry.add']), before: z.string().nullable(), after: id,
})
const refSchema = z.strictObject({
  version: z.literal(1), scope: z.strictObject({ vaultIdentity: id }), publicationId: id, stepId: id, publicationRevision: count,
  evidenceIds: z.array(id), dependsOnStepId: id.optional(),
})

/** 研究卡只准有這些欄位：多一個（資料源、檔案變更、多則變更、領域、時段…）都可能讓它走到一般的寫入流程。 */
const ALLOWED_FIELDS = new Set([
  'id', 'kind', 'title', 'body', 'due', 'time', 'tags', 'conversationId', 'previousProposalId', 'drafter', 'research', 'researchReview',
  'status', 'result',
])

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index])

/** 新增沒有原文；補充一定保留整份原文、只在後面接上新段落。 */
function contentMatchesAction({ action, before, after, noteId, notePath, mocPath }: ResearchProposalReview): boolean {
  if (action === 'note.create') return before === null && noteId === undefined
  if (action === 'moc.entry.add') return before !== null && noteId !== undefined && notePath !== undefined && mocPath !== undefined && after !== before
  return before !== null && noteId !== undefined && notePath !== undefined && after.startsWith(before.trimEnd()) && after.length > before.length
}

/** 讀不懂的原因；null＝一張完整、自我一致的研究卡。 */
export function researchProposalProblem(proposal: Proposal | Record<string, unknown>): string | null {
  const value = proposal as Record<string, unknown>
  const parsedRef = refSchema.safeParse(value.research)
  if (!parsedRef.success) return value.research === undefined ? 'missing-metadata' : 'invalid-metadata'
  const parsedReview = proposalReviewSchema.safeParse(value.researchReview)
  if (!parsedReview.success) return 'invalid-review'
  const ref = parsedRef.data
  const review = parsedReview.data
  if (Object.keys(value).some(key => value[key] !== undefined && !ALLOWED_FIELDS.has(key))) return 'unexpected-field'
  if (value.id !== researchProposalId(researchItemId(ref.publicationId, ref.stepId, ref.publicationRevision))) return 'id-mismatch'
  const drafter = value.drafter as { role?: unknown; agentId?: unknown } | undefined
  if (drafter?.role !== 'commander' || drafter.agentId !== review.commander.agentId) return 'author-mismatch'
  const consistent = value.kind === 'note' && value.title === review.title && value.body === review.body
    && value.due === '' && value.time === '' && Array.isArray(value.tags) && value.tags.length === 0
    && ref.publicationRevision === review.itemRevision && sameList(ref.evidenceIds, review.evidenceIds)
    && value.previousProposalId === review.supersedes?.proposalKey && value.conversationId === review.conversationId
    && contentMatchesAction(review)
  return consistent ? null : 'content-mismatch'
}

/** 讀出研究參照。任何一項對不上就是 null——呼叫端不能把它當一般提案處理（先用 isResearchProposal 分流）。 */
export function readResearchProposal(proposal: Proposal): ResearchProposalRef | null {
  return researchProposalProblem(proposal) === null ? structuredClone(proposal.research!) : null
}

/**
 * 同步投影用的研究狀態。currentResearchScope 沒給（或 null）、或這次啟動的送出對帳還沒完成，研究卡一律不顯示——
 * 不是「全部顯示」。同步投影不讀研究資料庫；journal 版本在動作當下才比對。
 */
export interface ResearchProjectionContext {
  currentResearchScope?: ResearchScope | null
  reconciliationReady?: boolean
}

export function isResearchCardVisible(proposal: Proposal, itemId: string, context: ResearchProjectionContext): boolean {
  const ref = readResearchProposal(proposal)
  return Boolean(ref && context.reconciliationReady && context.currentResearchScope
    && ref.scope.vaultIdentity === context.currentResearchScope.vaultIdentity && proposal.id === researchProposalId(itemId))
}

/** 由 journal 組出收集卡。只認指揮官寫、還能寫入的 journal 裡帶審核內容的筆記步驟。 */
export function toResearchProposal(publication: ResearchPublication, stepId: string): Proposal {
  const step = publication.steps.find(item => item.id === stepId)
  const review: ResearchStepReview | undefined = step?.review
  if (publication.historical || publication.authorRole !== 'commander' || !publication.authorAgentId || !step || !review
    || (step.type !== 'note.create' && step.type !== 'note.edit' && step.type !== 'moc.entry.add') || step.after === null
    || review.commander.agentId !== publication.authorAgentId) throw new ResearchError('INVALID_VALUE')
  const itemId = researchItemId(publication.id, step.id, review.itemRevision)
  if (step.collectItemId !== itemId || step.proposalId !== researchProposalId(itemId)) throw new ResearchError('INVALID_VALUE')
  const proposal: Proposal = {
    id: step.proposalId, kind: 'note', title: review.title, body: review.body, due: '', time: '', tags: [],
    ...(review.conversationId !== undefined ? { conversationId: review.conversationId } : {}),
    ...(review.supersedes ? { previousProposalId: review.supersedes.proposalKey } : {}),
    drafter: { role: 'commander', agentId: publication.authorAgentId },
    research: {
      version: 1, scope: { ...publication.scope }, publicationId: publication.id, stepId: step.id,
      publicationRevision: review.itemRevision, evidenceIds: [...review.evidenceIds],
      ...(step.dependsOn[0] ? { dependsOnStepId: step.dependsOn[0] } : {}),
    },
    researchReview: structuredClone({ ...review, action: step.type,
      before: step.reviewedBefore !== undefined ? step.reviewedBefore : step.before, after: step.reviewedAfter ?? step.after }),
  }
  if (researchProposalProblem(proposal) !== null) throw new ResearchError('INVALID_VALUE')
  return proposal
}

/** 鍵排序後的 JSON：內容相同就得到相同字串，和存檔讀回後的欄位順序無關。 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => item === undefined ? 'null' : stableStringify(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 提案內容（不含決定結果）的指紋：同一個 id 重送時，一樣才算同一張卡。 */
export function researchContentHash(proposal: Proposal): string {
  return stableStringify(without(proposal as Proposal & { status?: unknown; result?: unknown }, 'status', 'result'))
}
