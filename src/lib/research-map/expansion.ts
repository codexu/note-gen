// Fork（almanac ALMNC-96.7／P07）：展開子題。只回傳建議：不建 run、不寫工作稿，使用者確認後才由畫面用 applyQuestionEdit 寫入。
// 和研究同一套規矩：零網路檢查沒過不算發起；發起時先預留一次當日次數，之後失敗或取消都不退；
// 呼叫前後各過一次關卡；取消、換庫、關閉功能立刻中止，晚到的回覆丟掉。不搜尋網路、不重試。
import { reserveResearchBudget } from './budget'
import { researchBlock, ResearchRefusedError, type ResearchInterception, type ResearchRuntimeDeps } from './coordinator'
import { ResearchError } from './errors'
import { ResearchModelError } from './model-adapter'
import { ResearchOutputError } from './result-schema'
import { untilAborted } from './task-runner'
import type { FrozenResearchInput, QuestionSuggestion, ResearchModelInfo } from './types'

export type ExpansionResult = { requestId: string } & (
  | { status: 'ready'; suggestions: QuestionSuggestion[]; model: ResearchModelInfo }
  /** reason：unavailable＝model-unavailable；failed＝invalid-output／model-error／input-too-large／timeout；其餘是停下來的原因。 */
  | { status: 'unavailable' | 'failed' | 'cancelled' | 'stale'; reason: string }
)

type CancelReason = 'cancelled' | 'scope-changed' | 'feature-disabled'
type Stop = (reason: CancelReason | 'timeout') => void

/** 進行中的展開，給生命週期監看取消。 */
const active = new Set<Stop>()
/** 同一份輸入同時只有一個在跑（連按兩下只扣一次）。 */
const running = new Map<string, Promise<ExpansionResult>>()

/** 換庫、切回舊介面、關掉實驗開關：立刻中止，就算馬上切回來也不交出建議。 */
export function cancelExpansions(reason: Exclude<CancelReason, 'cancelled'>): void {
  for (const stop of active) stop(reason)
}

export function expandQuestion(input: FrozenResearchInput, deps: ResearchRuntimeDeps, signal: AbortSignal): Promise<ExpansionResult> {
  // 展開不搜尋網路，只送使用者確認過的凍結內容。
  const frozen: FrozenResearchInput = { ...structuredClone(input), intent: 'expand', mode: 'selected' }
  const key = JSON.stringify([frozen.scope.vaultIdentity, frozen.workspaceId, frozen.nodeId, frozen.inputHash])
  let pending = running.get(key)
  if (!pending) {
    pending = expand(frozen, deps, signal).finally(() => running.delete(key))
    running.set(key, pending)
  }
  return pending
}

async function expand(input: FrozenResearchInput, deps: ResearchRuntimeDeps, signal: AbortSignal): Promise<ExpansionResult> {
  // 每次發起都是新的一次扣款。不能沿用凍結輸入的 requestId：帳本對重送會回原預留，等於不扣次。
  const requestId = crypto.randomUUID()
  const controller = new AbortController()
  let stopped: CancelReason | 'timeout' | undefined
  const stop: Stop = reason => {
    stopped ??= reason
    controller.abort()
  }
  const onAbort = () => stop('cancelled')
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  active.add(stop)
  const timer = setTimeout(() => stop('timeout'), deps.policy.timeoutMs)

  const cancelled = (): ExpansionResult => stopped === 'timeout'
    ? { requestId, status: 'failed', reason: 'timeout' }
    : { requestId, status: 'cancelled', reason: stopped ?? 'cancelled' }
  const blocked = (block: ResearchInterception): ExpansionResult => block === 'stale-input'
    ? { requestId, status: 'stale', reason: block }
    : { requestId, status: 'cancelled', reason: block }

  try {
    let answer: NonNullable<ResearchRuntimeDeps['expand']>
    let model: ResearchModelInfo
    try {
      await deps.ready()
      const block = await researchBlock(input, deps)
      if (block) throw new ResearchRefusedError(block)
      if (!deps.expand) throw new ResearchRefusedError('model-unavailable')
      answer = deps.expand
      const check = await deps.checkModel(input)
      if (!check.ok) throw new ResearchRefusedError(check.reason)
      model = check.model
      if (stopped) return cancelled()
      await reserveResearchBudget(input.scope, { requestId, operation: 'expand' }, deps.policy, deps)
    } catch (error) {
      if (error instanceof ResearchRefusedError) throw error
      const exhausted = error instanceof ResearchError && error.code === 'BUDGET_EXHAUSTED'
      throw new ResearchRefusedError(exhausted ? 'budget-exhausted' : 'start-failed', error)
    }

    try {
      const before = await researchBlock(input, deps)
      if (stopped) return cancelled()
      if (before) return blocked(before)
      const suggestions = await untilAborted(() => answer(structuredClone(input), controller.signal), controller.signal)
      if (stopped) return cancelled()
      const after = await researchBlock(input, deps)
      if (stopped) return cancelled()
      if (after) return blocked(after)
      // 接點可以換掉，數量和上層在這裡再守一次。
      if (suggestions.length > deps.policy.maxQuestionSuggestions || suggestions.some(item => item.parentRef !== input.nodeId)) {
        throw new ResearchOutputError('INVALID_SHAPE', JSON.stringify(suggestions))
      }
      return { requestId, status: 'ready', suggestions, model }
    } catch (error) {
      if (stopped) return cancelled()
      const after = await researchBlock(input, deps).catch(() => null)
      if (stopped) return cancelled()
      if (after) return blocked(after)
      if (error instanceof ResearchModelError && error.code === 'MODEL_UNAVAILABLE') {
        return { requestId, status: 'unavailable', reason: 'model-unavailable' }
      }
      if (error instanceof ResearchModelError && error.code === 'INPUT_TOO_LARGE') {
        return { requestId, status: 'failed', reason: 'input-too-large' }
      }
      if (error instanceof ResearchOutputError) {
        await deps.repository.saveDiagnostic(input.scope, {
          id: requestId, kind: 'expand', code: error.code, raw: error.raw, model, createdAt: deps.now(),
        }).catch(caught => console.error('[research-map] could not keep the raw model output:', caught))
        return { requestId, status: 'failed', reason: 'invalid-output' }
      }
      console.error('[research-map] question expansion failed:', error)
      return { requestId, status: 'failed', reason: 'model-error' }
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    active.delete(stop)
  }
}
