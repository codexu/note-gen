// Fork（almanac ALMNC-96.7／P07）：回答與子題建議的模型接點。一律用編輯器模型（getEditorAISettings），
// 研究員角色只提供工作指示與啟停，沒有角色專屬模型。請求就是一段文字（askCollectModel）：沒有工具、函式或 MCP，
// 回覆只經 result-schema 解析；不重試、不要求模型修正。持久化、額度與取消的判斷在 coordinator／task-runner。
import type { AiConfig } from '@/app/core/setting/config'
import { estimateTokens } from '@/lib/ai/token-counter'
import { RESEARCH_POLICY } from './budget'
import { buildNoteEvidence, EVIDENCE_LIMITS } from './evidence'
import { buildExpansionPrompt, buildProposalPrompt, buildResearchAnswerPrompt } from './prompts'
import { parsePublicationPlan, parseQuestionExpansion, parseResearchAnswer, parseRevisionPlan } from './result-schema'
import type {
  FrozenResearchInput, ResearchEvidence, ResearchModelCheck, ResearchModelInfo, ResearchModelPort, ResearchProposalContext, ResearchQuestion,
} from './types'

export interface ResearchModelDeps {
  /** 編輯器模型目前的設定。 */
  settings(): Promise<AiConfig | undefined>
  contextWindow(config: AiConfig): Promise<number>
  ask(prompt: string, signal: AbortSignal): Promise<string>
}

export const defaultResearchModelDeps: ResearchModelDeps = {
  settings: async () => (await import('@/lib/ai/utils')).getEditorAISettings(),
  contextWindow: async config => (await (await import('@/lib/ai/model-capacity')).resolveModelCapacity(config)).contextWindow,
  ask: async (prompt, signal) => (await import('@/lib/collect/ai')).askCollectModel(prompt, undefined, { silent: true, signal }),
}

export type ResearchModelErrorCode = 'MODEL_UNAVAILABLE' | 'INPUT_TOO_LARGE'

/** 沒有呼叫模型就停下來的原因。 */
export class ResearchModelError extends Error {
  constructor(readonly code: ResearchModelErrorCode) {
    super(code)
    this.name = 'ResearchModelError'
  }
}

const usable = (config: AiConfig | undefined): config is AiConfig => Boolean(config?.model?.trim() && config.baseURL?.trim())

export const researchModelInfo = (config: AiConfig): ResearchModelInfo =>
  ({ provider: config.title || config.key, model: config.model! })

/** 現在會用哪個編輯器模型回答；沒有可用的就是 null。 */
export async function currentAnswerModel(deps: ResearchModelDeps = defaultResearchModelDeps): Promise<ResearchModelInfo | null> {
  const config = await deps.settings()
  return usable(config) ? researchModelInfo(config) : null
}

/** 給對話格式與估計誤差留的餘裕（和 wiki 的算法相同）。 */
const SAFETY_TOKENS = 768

/** 回覆要保留的量：使用者設了輸出上限就照它（請求會帶出去），但最多讓到一半；沒設時留 1/4、最多 4,096。 */
function outputReserve(contextWindow: number, maxTokens: number | undefined): number {
  return maxTokens && maxTokens > 0
    ? Math.min(maxTokens, Math.floor(contextWindow / 2))
    : Math.max(256, Math.min(4_096, Math.floor(contextWindow / 4)))
}

/**
 * 公開研究在扣次數之前還沒有網頁內容，用上限估：最多 3 頁、每頁節錄上限（比搜尋摘要上限大），
 * 內容以較佔 token 的中文計。名稱與網址另外保留。
 */
function plannedEvidence(input: FrozenResearchInput): ResearchEvidence[] {
  const notes = input.materials.flatMap(material => buildNoteEvidence(input.runId, material, 0) ?? [])
  if (input.mode !== 'public-web') return notes
  const planned = Array.from({ length: RESEARCH_POLICY.maxNewSources }, (_, index): ResearchEvidence => ({
    id: `planned-${index}-${'0'.repeat(16)}`, runId: input.runId, versionHash: '', checkedAt: 0, check: 'metadata_only',
    title: '題'.repeat(200), url: `https://${'x'.repeat(300)}`, quote: '字'.repeat(EVIDENCE_LIMITS.pageExcerptCharacters),
  }))
  return [...notes, ...planned]
}

async function measure(prompt: string, config: AiConfig, deps: ResearchModelDeps): Promise<ResearchModelCheck> {
  const contextWindow = await deps.contextWindow(config)
  const size = {
    model: researchModelInfo(config),
    estimatedTokens: estimateTokens(prompt),
    budgetTokens: Math.max(0, contextWindow - outputReserve(contextWindow, config.maxTokens) - SAFETY_TOKENS),
  }
  return size.estimatedTokens <= size.budgetTokens ? { ok: true, ...size } : { ok: false, reason: 'input-too-large', ...size }
}

/**
 * 零網路：只看模型設定與要送出的文字有多長。evidence 沒給就是還沒收集（用 plannedEvidence 估最大值）。
 * 超過就是超過，這裡和呼叫端都不會截短內容。
 */
export async function checkResearchModel(
  input: FrozenResearchInput, evidence?: readonly ResearchEvidence[], deps: ResearchModelDeps = defaultResearchModelDeps,
): Promise<ResearchModelCheck> {
  const config = await deps.settings()
  if (!usable(config)) return { ok: false, reason: 'model-unavailable' }
  const prompt = input.intent === 'expand' ? buildExpansionPrompt(input) : buildResearchAnswerPrompt(input, evidence ?? plannedEvidence(input))
  return measure(prompt, config, deps)
}

export function createResearchModelAdapter(deps: ResearchModelDeps = defaultResearchModelDeps):
  ResearchModelPort & { checkProposal(context: ResearchProposalContext): Promise<ResearchModelCheck> } {
  /** 呼叫前再用實際要送的文字檢查一次：排隊期間模型設定可能換過。 */
  const request = async (prompt: string, signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted()
    const config = await deps.settings()
    if (!usable(config)) throw new ResearchModelError('MODEL_UNAVAILABLE')
    if (!(await measure(prompt, config, deps)).ok) throw new ResearchModelError('INPUT_TOO_LARGE')
    signal.throwIfAborted()
    return deps.ask(prompt, signal)
  }
  return {
    /** 零網路：指揮官要送出的內容放不放得進編輯器模型（扣次數之前問）。 */
    checkProposal: async (context: ResearchProposalContext): Promise<ResearchModelCheck> => {
      const config = await deps.settings()
      return usable(config) ? measure(buildProposalPrompt(context), config, deps) : { ok: false, reason: 'model-unavailable' }
    },
    answer: async (input, evidence, signal) => parseResearchAnswer(
      await request(buildResearchAnswerPrompt(input, evidence), signal), new Set(evidence.map(item => item.id))),
    expand: async (input, signal) => parseQuestionExpansion(
      await request(buildExpansionPrompt(input), signal), input.nodeId as ResearchQuestion['parentRef']),
    // P08：指揮官的提案與再次討論。和回答一樣只有一段文字、沒有工具、不重試、不修補回覆。
    propose: async (_input, signal, context) => {
      const raw = await request(buildProposalPrompt(context), signal)
      if (context.revision) return parseRevisionPlan(raw, context.revision.previous)
      return parsePublicationPlan(raw, {
        evidenceIds: new Set(context.evidence.map(item => item.id)),
        noteIds: new Set(context.notes.map(note => note.noteId)),
        chapterIds: new Set(context.chapters.map(chapter => chapter.chapterId)),
      })
    },
  }
}
