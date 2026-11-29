// Fork（almanac ALMNC-96.6／P06）：研究 run 的啟動、取消與接續檢查。依賴全部注入；預設接線在 runtime.ts。
// 研究庫的 run 是唯一的狀態來源，任務中心的任務只是排程殼。這裡不呼叫任何模型或搜尋。
import type { ResearchTaskRef } from '@/lib/agent-tasks/types'
import { hashText } from '@/lib/ops/version'
import { reserveResearchBudget } from './budget'
import { ResearchError, type ResearchErrorCode } from './errors'
import { freezeResearchInput, isResearchInputCurrent } from './freeze'
import type { ResearchRepository } from './repository'
import { preflightResearch, type CollectionReason, type SourceDeps } from './source-adapter'
import type {
  FrozenResearchInput, ResearchEvidence, ResearchModelCheck, ResearchModelPort, ResearchPolicy, ResearchRun, ResearchScope, ResearchStatus,
} from './types'

export interface ResearchRuntimeDeps {
  repository: ResearchRepository
  /** 目前的筆記庫；讀不到就丟錯，一律當作換庫。 */
  currentScope(): Promise<ResearchScope>
  /** V3、桌面 Tauri、實驗旗標都成立。 */
  enabled(): boolean
  researcherEnabled(): Promise<boolean>
  /** 公開網路搜尋的總開關：轉址安全修正在原生 App 驗過之前是關的。 */
  publicWebEnabled(): boolean
  sources: SourceDeps
  /** 回答用的模型（P07 接線）。沒接上就不能發起，也不扣次。 */
  answer?: ResearchModelPort['answer']
  /** 子題建議的模型（P07）。沒接上就不能展開，也不扣次。 */
  expand?: ResearchModelPort['expand']
  /** 零網路：編輯器模型有沒有設定、要送的內容放不放得進它的上限。evidence 沒給就是收集之前用上限估。 */
  checkModel(input: FrozenResearchInput, evidence?: readonly ResearchEvidence[]): Promise<ResearchModelCheck>
  now(): number
  policy: ResearchPolicy
  /** 凍結的材料和目前筆記的版本是否仍一致（「重新執行」不能送出使用者沒看過的舊內容）。 */
  materialsCurrent(scope: ResearchScope, materials: FrozenResearchInput['materials']): Promise<boolean>
  tasks: {
    /** 任務要先存檔才排隊；同一個 id 只建一次。 */
    enqueue(task: { id: string; title: string; prompt: string; research: ResearchTaskRef }): Promise<unknown>
    cancel(taskId: string): Promise<void>
  }
  /** 啟動對帳做完才可以建立或執行 run，否則剛開的 run 會被對帳標成中斷。 */
  ready(): Promise<void>
}

/** 執行途中讓研究停下來的原因（使用者取消另外走 signal）。 */
export type ResearchInterception = 'feature-disabled' | 'scope-changed' | 'role-disabled' | 'stale-input'

/** 不能發起的原因。除了 budget-exhausted 與 start-failed，都在建立 run 與扣次數之前判斷。 */
export type ResearchRefusal =
  | ResearchInterception | CollectionReason
  | 'unsupported-intent' | 'public-web-disabled' | 'model-unavailable' | 'input-too-large'
  | 'active-run' | 'duplicate-request' | 'run-conflict' | 'frozen' | 'not-found'
  | 'budget-exhausted' | 'start-failed'
  | 'input-changed' | 'materials-changed' | 'run-active'

export class ResearchRefusedError extends Error {
  constructor(readonly reason: ResearchRefusal, cause?: unknown) {
    super(`RESEARCH_REFUSED: ${reason}`, { cause })
    this.name = 'ResearchRefusedError'
  }
}

/** run 已建立、但在扣次數或排隊時失敗：stopReason 用這個前綴，同一個啟動鍵重送才回同樣的拒絕。 */
const START_FAILURE = 'start:'

export function researchTaskId(scope: ResearchScope, runId: string): string {
  return `research-${hashText(scope.vaultIdentity)}-${runId}`
}

const runKey = (scope: ResearchScope, runId: string) => JSON.stringify([scope.vaultIdentity, runId])

export function isActiveResearchStatus(status: ResearchStatus): boolean {
  return status === 'queued' || status === 'running'
}

/** 每次 await 之後、發出任何外部呼叫或寫入之前問一次：功能還開著、還是同一庫、研究員啟用中、工作稿沒改過。 */
export async function researchBlock(input: FrozenResearchInput, deps: ResearchRuntimeDeps): Promise<ResearchInterception | null> {
  if (!deps.enabled()) return 'feature-disabled'
  if (!await isCurrentScope(input.scope, deps)) return 'scope-changed'
  if (!await deps.researcherEnabled()) return 'role-disabled'
  const workspace = await deps.repository.getWorkspace(input.scope, input.workspaceId)
  if (!isResearchInputCurrent(workspace, input)) return 'stale-input'
  // 上面幾步都要等 I/O，回傳前再看一次不用等的條件。
  return deps.enabled() ? null : 'feature-disabled'
}

async function isCurrentScope(scope: ResearchScope, deps: Pick<ResearchRuntimeDeps, 'currentScope'>): Promise<boolean> {
  const current = await deps.currentScope().catch(() => null)
  return current?.vaultIdentity === scope.vaultIdentity
}

/**
 * 把還在排隊或執行中的 run 收尾（取消、過期、失敗、模型不可用）。用版本 CAS；和結果寫入同時發生時，先落地的算數：
 * 結果先寫入就保留（這裡看到已結束，什麼都不做），這裡先寫入，晚到的結果就寫不進去。回傳目前的 run。
 */
export async function settleResearchRun(
  scope: ResearchScope, runId: string, status: Extract<ResearchStatus, 'cancelled' | 'stale' | 'failed' | 'unavailable'>, stopReason: string,
  deps: ResearchRuntimeDeps,
): Promise<ResearchRun | null> {
  for (let attempt = 0; ; attempt++) {
    const run = await deps.repository.getRun(scope, runId)
    if (!run || !isActiveResearchStatus(run.status)) return run
    const next: ResearchRun = { ...run, status, stopReason, revision: run.revision + 1, updatedAt: deps.now() }
    try {
      await deps.repository.saveRun(scope, next, run.revision)
      return next
    } catch (error) {
      if (attempt >= 4 || !(error instanceof ResearchError) || error.code !== 'STALE_REVISION') throw error
    }
  }
}

/** 取消原因要比任務中心的回呼先記下：回呼和 cancelResearchRun 誰先寫到資料庫，原因都一樣。 */
const cancelReasons = new Map<string, string>()

/** 任務中心取消 research 任務時的回呼（任務清單、首頁的「取消」也走這裡）。 */
export async function researchTaskCancelled(task: { research?: ResearchTaskRef }, deps: ResearchRuntimeDeps): Promise<void> {
  if (!task.research) return
  const scope = { vaultIdentity: task.research.vaultIdentity }
  const reason = cancelReasons.get(runKey(scope, task.research.runId)) ?? 'cancelled'
  await settleResearchRun(scope, task.research.runId, 'cancelled', reason, deps)
}

export async function cancelResearchRun(
  scope: ResearchScope, runId: string, deps: ResearchRuntimeDeps, reason = 'cancelled',
): Promise<void> {
  const key = runKey(scope, runId)
  cancelReasons.set(key, reason)
  try {
    // tasks.cancel 在第一個 await 之前就同步標記並 abort，晚到的結果看得到。任務 id 帶著 scope，取消不到別庫的任務。
    const stopped = deps.tasks.cancel(researchTaskId(scope, runId))
    await Promise.all([stopped, settleResearchRun(scope, runId, 'cancelled', reason, deps)])
  } finally {
    cancelReasons.delete(key)
  }
}

const starting = new Map<string, Promise<{ runId: string; taskId: string }>>()

/**
 * 發起一次研究。順序：零網路檢查 → 建 run（同時佔住工作稿唯一的活躍名額）→ 預留次數 → 排隊。
 * 啟動鍵是（筆記庫、runId、requestId）：重送拿回原本的任務，不會再建、再扣、再排。
 * 每次使用者發起都要帶新的 runId 與 requestId（freezeResearchInput 或 retryResearch 產生）。
 */
export function startResearch(input: FrozenResearchInput, deps: ResearchRuntimeDeps): Promise<{ runId: string; taskId: string }> {
  const frozen = structuredClone(input)
  const key = JSON.stringify([frozen.scope.vaultIdentity, frozen.runId, frozen.requestId])
  let pending = starting.get(key)
  if (!pending) {
    pending = begin(frozen, deps)
      .catch(error => {
        throw error instanceof ResearchRefusedError ? error : new ResearchRefusedError(refusalFor(error), error)
      })
      .finally(() => starting.delete(key))
    starting.set(key, pending)
  }
  return pending
}

const REFUSAL_BY_CODE: Partial<Record<ResearchErrorCode, ResearchRefusal>> = {
  ACTIVE_RUN: 'active-run', DUPLICATE_REQUEST: 'duplicate-request', ID_CONFLICT: 'run-conflict', STALE_INPUT: 'stale-input',
  WORKSPACE_FROZEN: 'frozen', NOT_FOUND: 'not-found', BUDGET_EXHAUSTED: 'budget-exhausted',
}

function refusalFor(error: unknown): ResearchRefusal {
  return (error instanceof ResearchError ? REFUSAL_BY_CODE[error.code] : undefined) ?? 'start-failed'
}

async function begin(input: FrozenResearchInput, deps: ResearchRuntimeDeps): Promise<{ runId: string; taskId: string }> {
  await deps.ready()
  const { scope, runId, requestId } = input
  const started = { runId, taskId: researchTaskId(scope, runId) }

  const existing = await deps.repository.getRun(scope, runId)
  if (existing) {
    if (existing.input.requestId !== requestId || existing.input.inputHash !== input.inputHash) {
      throw new ResearchRefusedError('run-conflict')
    }
    if (existing.stopReason?.startsWith(START_FAILURE)) {
      throw new ResearchRefusedError(existing.stopReason.slice(START_FAILURE.length) as ResearchRefusal)
    }
    return started
  }

  await assertStartable(input, deps)
  const now = deps.now()
  await deps.repository.claimRun(scope, {
    id: runId, revision: 0, input, taskId: started.taskId, status: 'queued', evidenceIds: [], createdAt: now, updatedAt: now,
  })
  try {
    await reserveResearchBudget(scope, { requestId, operation: 'research' }, deps.policy, deps)
    // 扣次數期間可能已經被取消。
    if ((await deps.repository.getRun(scope, runId))?.status !== 'queued') return started
    await deps.tasks.enqueue({
      id: started.taskId, title: input.question, prompt: input.question, research: { vaultIdentity: scope.vaultIdentity, runId },
    })
  } catch (error) {
    const reason = refusalFor(error)
    // 收尾失敗時 run 停在 queued：沒有任務會執行它，研究頁可以取消，重開後會標成中斷。
    await settleResearchRun(scope, runId, 'failed', `${START_FAILURE}${reason}`, deps)
      .catch(caught => console.error('[research-map] could not close a run that never started:', caught))
    throw new ResearchRefusedError(reason, error)
  }
  // 取消可能剛好落在排隊途中：run 已取消，任務跟著取消。
  if ((await deps.repository.getRun(scope, runId))?.status === 'cancelled') await deps.tasks.cancel(started.taskId)
  return started
}

/** 扣次數之前的檢查，全部零網路。沒過就不算發起：不建 run、不扣次。 */
async function assertStartable(input: FrozenResearchInput, deps: ResearchRuntimeDeps): Promise<void> {
  if (input.intent !== 'research') throw new ResearchRefusedError('unsupported-intent')
  const block = await researchBlock(input, deps)
  if (block) throw new ResearchRefusedError(block)
  if (input.mode === 'public-web' && !deps.publicWebEnabled()) throw new ResearchRefusedError('public-web-disabled')
  if (!deps.answer) throw new ResearchRefusedError('model-unavailable')
  const preflight = await preflightResearch(input, deps.sources)
  if (!preflight.ok) throw new ResearchRefusedError(preflight.reason)
  const model = await deps.checkModel(input)
  if (!model.ok) throw new ResearchRefusedError(model.reason)
}

export type ResearchContinuationBlock = 'not-found' | 'not-finished' | Exclude<ResearchInterception, 'role-disabled'>

/**
 * P08 在用一份研究結果產生任何提案或後續來源之前（以及寫入前最後一次）要問這裡；回 null 才能往下做。
 * 取消、過期、中斷、失敗的 run 一律是 not-finished。指揮官是否啟用由 P08 自己檢查。
 */
export async function researchContinuationBlock(
  scope: ResearchScope, runId: string, deps: Pick<ResearchRuntimeDeps, 'repository' | 'currentScope' | 'enabled'>,
): Promise<ResearchContinuationBlock | null> {
  const run = await deps.repository.getRun(scope, runId)
  if (!run) return 'not-found'
  if (run.status !== 'ready' && run.status !== 'insufficient') return 'not-finished'
  if (!deps.enabled()) return 'feature-disabled'
  if (!await isCurrentScope(scope, deps)) return 'scope-changed'
  const workspace = await deps.repository.getWorkspace(scope, run.input.workspaceId)
  if (!isResearchInputCurrent(workspace, run.input)) return 'stale-input'
  return deps.enabled() ? null : 'feature-disabled'
}

/**
 * 「重新執行」：用同一個問題與同一份材料開一個全新的 run（新 runId、新 requestId、重新預留次數），舊 run 不動。
 * 問題改過或筆記版本變了就拒絕：不能送出使用者沒看過的內容，得回去重新選來源。
 */
export async function retryResearch(
  scope: ResearchScope, runId: string, deps: ResearchRuntimeDeps,
): Promise<{ runId: string; taskId: string }> {
  let input: FrozenResearchInput
  try {
    await deps.ready()
    if (!await isCurrentScope(scope, deps)) throw new ResearchRefusedError('scope-changed')
    const previous = await deps.repository.getRun(scope, runId)
    if (!previous) throw new ResearchRefusedError('not-found')
    if (isActiveResearchStatus(previous.status)) throw new ResearchRefusedError('run-active')
    const { workspaceId, nodeId, question, materials, mode } = previous.input
    const workspace = await deps.repository.getWorkspace(scope, workspaceId)
    if (!workspace) throw new ResearchRefusedError('not-found')
    if (workspace.conflict) throw new ResearchRefusedError('frozen')
    if (workspace.questions.find(item => item.id === nodeId)?.text !== question) throw new ResearchRefusedError('input-changed')
    if (!await deps.materialsCurrent(scope, materials)) throw new ResearchRefusedError('materials-changed')
    input = { ...freezeResearchInput(workspace, nodeId, materials), mode }
  } catch (error) {
    throw error instanceof ResearchRefusedError ? error : new ResearchRefusedError(refusalFor(error), error)
  }
  return startResearch(input, deps)
}

export interface RecoverySummary { vaultIdentity: string; interruptedRunIds: string[] }

/**
 * 啟動對帳，兩步：
 * 1. 把上一個程序沒跑完的 run 標成 interrupted（所有筆記庫）。只標記，不重送、不扣次。
 * 2. 重驗目前筆記庫的匯入稿（verifyImports）；要等筆記庫可讀，所以可能晚一點才完成。
 * 每個實例（App 裡就是每次程序啟動）只在主視窗做一次；之後切庫、開獨立視窗或再呼叫都不會再做，
 * 所以執行中的 run 不會被誤標。這個程序的任何 run 都要等兩步都做完才建立（deps.ready）。
 */
export function createResearchRecovery(deps: {
  isMainWindow(): boolean
  repository: Pick<ResearchRepository, 'listUnfinishedScopes' | 'markInterrupted'>
  verifyImports?(): Promise<unknown>
  now(): number
}) {
  let done: Promise<RecoverySummary[]> | undefined
  /** 第一步成功就記住：第二步失敗重試時不能再標一次中斷。 */
  let interrupted: Promise<RecoverySummary[]> | undefined
  let finished = false

  async function markAll(): Promise<RecoverySummary[]> {
    const summaries: RecoverySummary[] = []
    for (const scope of await deps.repository.listUnfinishedScopes()) {
      summaries.push({ vaultIdentity: scope.vaultIdentity, interruptedRunIds: await deps.repository.markInterrupted(scope, deps.now()) })
    }
    return summaries
  }

  async function recover(): Promise<RecoverySummary[]> {
    interrupted ??= markAll().catch(error => {
      interrupted = undefined
      throw error
    })
    const summaries = await interrupted
    await deps.verifyImports?.()
    return summaries
  }

  /** 第一次呼叫才真的對帳；之後回空清單（這個程序已經對過了）。失敗可重試。 */
  async function run(): Promise<RecoverySummary[]> {
    if (!deps.isMainWindow() || finished) return []
    done ??= recover().then(
      summaries => {
        finished = true
        return summaries
      },
      error => {
        done = undefined
        throw error
      },
    )
    return done
  }

  return {
    run,
    /** 單一筆記庫在這次啟動對帳改到的 run；已經對帳過就是空的。 */
    reconcile: async (scope: ResearchScope): Promise<RecoverySummary> =>
      (await run()).find(item => item.vaultIdentity === scope.vaultIdentity)
        ?? { vaultIdentity: scope.vaultIdentity, interruptedRunIds: [] },
  }
}
