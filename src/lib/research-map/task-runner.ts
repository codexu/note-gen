// Fork（almanac ALMNC-96.6／P06）：任務中心的 research 執行器。
// 規則：認領到 queued 的 run 才能呼叫任何東西；每次對外呼叫之前和寫入之前都過一次關卡；
// 寫入一律走 commitRun（取消或改版先落地就寫不進去）。永遠不用 draftSink：研究結果只進研究庫。
import type { TaskRunner } from '@/lib/agent-tasks/task-center'
import {
  cancelResearchRun, researchBlock, researchTaskId, settleResearchRun, type ResearchInterception, type ResearchRuntimeDeps,
} from './coordinator'
import { ResearchError } from './errors'
import { ResearchModelError } from './model-adapter'
import { ResearchOutputError } from './result-schema'
import { collectResearchEvidence, type SourceDeps } from './source-adapter'
import type { ResearchEvidence, ResearchModelCheck, ResearchModelInfo, ResearchModelPort, ResearchRun, ResearchScope } from './types'

export type ResearchRunnerDeps = ResearchRuntimeDeps

/** 執行途中停下來：被取消、超過整個 run 的期限，或關卡不放行。 */
class ResearchStop extends Error {
  constructor(readonly kind: ResearchInterception | 'aborted' | 'timeout') {
    super(`RESEARCH_STOPPED: ${kind}`)
  }
}

class ModelFailure extends Error {
  constructor(cause: unknown) {
    super('RESEARCH_MODEL_ERROR', { cause })
  }
}

/** 就算供應者不理會 abort，取消或逾時時也立刻往下走；晚到的回覆沒有人接。 */
export function untilAborted<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ResearchStop('aborted'))
      return
    }
    const abort = () => reject(new ResearchStop('aborted'))
    signal.addEventListener('abort', abort, { once: true })
    new Promise<T>(start => start(work())).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

interface Target { scope: ResearchScope; runId: string }

/** 把停下來的原因寫回 run，並決定任務怎麼收：回傳＝任務已取消；丟錯＝任務失敗。 */
async function conclude({ scope, runId }: Target, kind: ResearchStop['kind'], deps: ResearchRunnerDeps): Promise<{ result: string }> {
  if (kind === 'stale-input') {
    await settleResearchRun(scope, runId, 'stale', 'stale-input', deps)
    throw new Error('RESEARCH_STALE')
  }
  if (kind === 'timeout') {
    await settleResearchRun(scope, runId, 'failed', 'timeout', deps)
    throw new Error('RESEARCH_TIMEOUT')
  }
  // 取消、換庫、停用研究員、關閉功能：run 與任務都收成已取消。
  await cancelResearchRun(scope, runId, deps, kind === 'aborted' ? 'cancelled' : kind)
  return { result: 'cancelled' }
}

/** 沒有呼叫模型就停下來時的結果：沒有模型是「不可用」，內容放不進模型是「失敗」。 */
const MODEL_STOPS = {
  'model-unavailable': 'unavailable', 'input-too-large': 'failed',
} as const satisfies Record<Extract<ResearchModelCheck, { ok: false }>['reason'], ResearchRun['status']>
const MODEL_ERRORS: Partial<Record<ResearchModelError['code'], keyof typeof MODEL_STOPS>> = {
  MODEL_UNAVAILABLE: 'model-unavailable', INPUT_TOO_LARGE: 'input-too-large',
}

/** 不合格的回覆原文留在本機診斷。寫不進去不能蓋掉研究本身的結果。 */
async function keepRawOutput({ scope, runId }: Target, error: ResearchOutputError, model: ResearchModelInfo | undefined, deps: ResearchRunnerDeps) {
  await deps.repository.saveDiagnostic(scope, {
    id: runId, kind: 'answer', code: error.code, raw: error.raw, ...(model ? { model } : {}), createdAt: deps.now(),
  }).catch(caught => console.error('[research-map] could not keep the raw model output:', caught))
}

async function fail({ scope, runId }: Target, reason: string, deps: ResearchRunnerDeps): Promise<never> {
  await settleResearchRun(scope, runId, 'failed', reason, deps)
  throw new Error(`RESEARCH_FAILED: ${reason}`)
}

/**
 * queued → running 的版本 CAS 就是重放防線：額度帳本對同一個 requestId 重送會回原預留，
 * 所以「預留成功」不代表可以呼叫，認領成功才可以。
 */
async function claim(queued: ResearchRun, scope: ResearchScope, deps: ResearchRunnerDeps): Promise<ResearchRun> {
  const running: ResearchRun = { ...queued, status: 'running', revision: queued.revision + 1, updatedAt: deps.now() }
  try {
    await deps.repository.saveRun(scope, running, queued.revision)
  } catch (error) {
    if (error instanceof ResearchError && error.code === 'STALE_REVISION') throw new Error('RESEARCH_RUN_NOT_QUEUED')
    throw error
  }
  return running
}

async function execute(
  target: Target, claimed: ResearchRun, answer: ResearchModelPort['answer'], signal: AbortSignal, deps: ResearchRunnerDeps,
): Promise<{ result: string }> {
  let current = claimed
  const { input } = claimed
  // 整個 run 的期限（含收集和回答）從認領開始算；排隊等全域併發的時間不算。
  const deadline = deps.now() + deps.policy.timeoutMs
  const controller = new AbortController()
  let stopped: ResearchStop | undefined
  const expire = () => {
    stopped ??= new ResearchStop('timeout')
    controller.abort()
  }
  const timer = setTimeout(expire, deps.policy.timeoutMs)
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) controller.abort()

  const checkClock = () => {
    if (signal.aborted) throw new ResearchStop('aborted')
    if (deps.now() >= deadline) expire()
    // 一旦擋下就一直擋：中途換回原本的筆記庫或重新啟用研究員，也不能接著跑。
    if (stopped) throw stopped
  }
  const gate = async () => {
    checkClock()
    const block = await researchBlock(input, deps)
    if (block) stopped ??= new ResearchStop(block)
    checkClock()
  }
  /** 收集過程中每一次搜尋或擷取之前也過關卡：擋下之後不會再開始任何來源呼叫。 */
  const sources: SourceDeps = {
    ...deps.sources,
    search: async (query, abort) => {
      await gate()
      return deps.sources.search(query, abort)
    },
    capture: async (url, abort) => {
      await gate()
      return deps.sources.capture(url, abort)
    },
  }
  const commit = async (change: Partial<ResearchRun>, evidence: readonly ResearchEvidence[]) => {
    const next: ResearchRun = { ...current, ...change, revision: current.revision + 1, updatedAt: deps.now() }
    try {
      await deps.repository.commitRun(input.scope, next, current.revision, evidence)
    } catch (error) {
      if (!(error instanceof ResearchError)) throw error
      if (error.code === 'STALE_INPUT' || error.code === 'WORKSPACE_FROZEN') throw new ResearchStop('stale-input')
      // run 被別人改過（取消先落地）。
      if (error.code === 'STALE_REVISION') throw new ResearchStop('aborted')
      throw error
    }
    current = next
  }

  /** 模型沒呼叫成（沒有模型、放不下）：收集到的證據留著，寫下原因。 */
  const stopForModel = async (reason: keyof typeof MODEL_STOPS): Promise<never> => {
    await commit({ status: MODEL_STOPS[reason], stopReason: reason }, [])
    throw new Error(`RESEARCH_${MODEL_STOPS[reason].toUpperCase()}: ${reason}`)
  }
  let model: ResearchModelInfo | undefined

  try {
    await gate()
    const policy = { ...deps.policy, timeoutMs: Math.max(0, deadline - deps.now()) as typeof deps.policy.timeoutMs }
    const collection = await collectResearchEvidence(input, policy, sources, controller.signal)
    await gate()
    // 部分來源失敗和實際用到的搜尋供應者跟著第一次寫入記下。
    const observed: Partial<ResearchRun> = {
      ...(collection.failures.length
        ? { sourceFailures: collection.failures.map(({ url, stage, code }) => ({ url, stage, code })) }
        : {}),
      ...(collection.searchProvider ? { provenance: { searchProvider: collection.searchProvider } } : {}),
    }
    if (collection.status !== 'collected') {
      if (collection.reason === 'timeout') throw new ResearchStop('timeout')
      if (collection.status === 'cancelled') throw new ResearchStop('aborted')
      await commit({ ...observed, status: collection.status, stopReason: collection.reason }, [])
      throw new Error(`RESEARCH_${collection.status.toUpperCase()}: ${collection.reason}`)
    }
    // 證據先提交：回答失敗時仍看得到收集到了什麼。
    await commit({ ...observed, evidenceIds: collection.evidence.map(item => item.id) }, collection.evidence)
    await gate()
    const check = await deps.checkModel(structuredClone(input), structuredClone(collection.evidence))
    await gate()
    if (!check.ok) return await stopForModel(check.reason)
    model = check.model
    const result = await untilAborted(() => answer(structuredClone(input), structuredClone(collection.evidence), controller.signal), controller.signal)
      .catch(error => { throw error instanceof ResearchStop ? error : new ModelFailure(error) })
    await gate()
    const status = result.sufficiency === 'sufficient' ? 'ready' : 'insufficient'
    await commit({ status, answer: result, provenance: { ...current.provenance, answerModel: model } }, [])
    return { result: status }
  } catch (error) {
    // 使用者取消優先，其次是期限；供應者因 abort 丟的錯不能蓋掉真正的原因。
    if (signal.aborted) return await conclude(target, 'aborted', deps)
    if (stopped) return await conclude(target, stopped.kind, deps)
    if (error instanceof ResearchStop) return await conclude(target, error.kind, deps)
    if (error instanceof ModelFailure) {
      // 模型出錯的當下也可能已經換庫、停用或改版：那些原因優先，和晚到的結果一樣處理。
      const block = await researchBlock(input, deps).catch(() => null)
      if (signal.aborted) return await conclude(target, 'aborted', deps)
      if (block) return await conclude(target, block, deps)
      const cause = error.cause
      const stop = cause instanceof ResearchModelError ? MODEL_ERRORS[cause.code] : undefined
      if (stop) {
        await settleResearchRun(target.scope, target.runId, MODEL_STOPS[stop], stop, deps)
        throw new Error(`RESEARCH_${MODEL_STOPS[stop].toUpperCase()}: ${stop}`)
      }
      if (!(cause instanceof ResearchOutputError)) {
        console.error('[research-map] the answer model failed:', cause)
        return await fail(target, 'model-error', deps)
      }
      await keepRawOutput(target, cause, model, deps)
      return await fail(target, 'invalid-output', deps)
    }
    // 收集沒成功的 run 已經寫好結果。
    if (current.status !== 'running') throw error
    console.error('[research-map] research run failed:', error)
    return await fail(target, 'run-error', deps)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

export function createResearchTaskRunner(deps: ResearchRunnerDeps): TaskRunner {
  return async (task, { signal }) => {
    const ref = task.research
    const scope = { vaultIdentity: ref?.vaultIdentity ?? '' }
    if (!ref || task.id !== researchTaskId(scope, ref.runId)) throw new Error('RESEARCH_TASK_INVALID')
    const target: Target = { scope, runId: ref.runId }
    await deps.ready()
    const queued = await deps.repository.getRun(scope, ref.runId)
    if (!queued) throw new Error('RESEARCH_RUN_NOT_FOUND')
    if (queued.status === 'cancelled') {
      await deps.tasks.cancel(task.id)
      return { result: 'cancelled' }
    }
    if (queued.status !== 'queued') throw new Error('RESEARCH_RUN_NOT_QUEUED')

    // 認領前先擋：功能關閉、換庫、停用、改版、公開搜尋未開放、模型沒接上，都是零呼叫。
    if (signal.aborted) return conclude(target, 'aborted', deps)
    const block = await researchBlock(queued.input, deps)
    if (signal.aborted) return conclude(target, 'aborted', deps)
    if (block) return conclude(target, block, deps)
    if (queued.input.mode === 'public-web' && !deps.publicWebEnabled()) return fail(target, 'public-web-disabled', deps)
    if (!deps.answer) return fail(target, 'model-unavailable', deps)

    return execute(target, await claim(queued, scope, deps), deps.answer, signal, deps)
  }
}
