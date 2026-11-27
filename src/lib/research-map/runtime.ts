// Fork（almanac ALMNC-96.6／P06）：研究執行的預設接線（App 用的那一份依賴）與生命週期監看。
// 邏輯在 coordinator.ts／task-runner.ts；這裡只決定每個邊界接到哪裡。
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { researchDbDeps } from '@/db/research-map'
import { agentTaskCenter, startAgentTaskCenter } from '@/lib/agent-tasks'
import type { TaskRunner } from '@/lib/agent-tasks/task-center'
import type { AgentTask } from '@/lib/agent-tasks/types'
import { useUiModeStore } from '@/lib/fork-ui'
import useSettingStore from '@/stores/setting'
import { isResearchMapAvailableNow } from './availability'
import { RESEARCH_POLICY } from './budget'
import {
  cancelResearchRun, createResearchRecovery, researchTaskCancelled, retryResearch as retryWith, startResearch as startWith,
  type RecoverySummary, type ResearchRuntimeDeps,
} from './coordinator'
import { cancelExpansions, expandQuestion } from './expansion'
import { openReadyVault, verifyImportedWorkspaces } from './import-verification'
import { loadMaterialCandidates } from './material-sources'
import { checkResearchModel, createResearchModelAdapter, currentAnswerModel, researchModelInfo } from './model-adapter'
import { cancelResearchProposals } from './proposals'
import { createResearchRepository, type ResearchRepository } from './repository'
import { currentResearchScope } from './scope'
import { defaultSourceDeps, type SearchAvailability } from './source-adapter'
import { createResearchTaskRunner } from './task-runner'
import type { FrozenResearchInput, ResearchModelCheck, ResearchModelInfo, ResearchScope, SelectedMaterial } from './types'

/**
 * 公開網路搜尋的總開關。擷取服務的轉址安全修正（ALMNC-96.5）要先在原生 App 驗過（含中文 Location）
 * 才能改成 true；在那之前只能用「不網搜」模式。
 */
export const PUBLIC_WEB_RESEARCH_ENABLED: boolean = false

/** 目前材料版本是否和凍結時一致。現階段材料只有筆記。 */
export async function materialsMatch(scope: ResearchScope, materials: readonly SelectedMaterial[]): Promise<boolean> {
  if (materials.some(material => material.kind !== 'note' || !material.ref.startsWith('n:'))) return false
  if (!materials.length) return true
  const { candidates } = await loadMaterialCandidates(scope, materials.map(material => material.ref.slice(2)))
  const versions = new Map<string, string>(candidates.map(candidate => [candidate.ref, candidate.versionHash]))
  return materials.every(material => versions.get(material.ref) === material.versionHash)
}

let repository: ResearchRepository | undefined
const researchRepository = () => repository ??= createResearchRepository(researchDbDeps)

export function isMainWindow(): boolean {
  return isTauri() && getCurrentWindow().label === 'main'
}

/** App 的啟動對帳接線；每次呼叫是一個新的「程序」（App 只用 processRecovery 那一個）。 */
export const createAppRecovery = () => createResearchRecovery({
  isMainWindow, repository: researchRepository(), now: () => Date.now(),
  verifyImports: () => verifyImportedWorkspaces({
    repository: researchRepository(), currentScope: currentResearchScope, openVault: openReadyVault, now: () => Date.now(),
  }),
})

let recovery: ReturnType<typeof createResearchRecovery> | undefined
const processRecovery = () => recovery ??= createAppRecovery()

/** 主視窗啟動時呼叫；整個程序只會真的對帳一次。 */
export function startResearchRecovery(): Promise<RecoverySummary[]> {
  return processRecovery().run()
}

/** 回傳這個筆記庫在啟動對帳改到的 run。程序已經對過帳就不再動任何 run。 */
export function reconcileResearchRuns(scope: ResearchScope): Promise<RecoverySummary> {
  return processRecovery().reconcile(scope)
}

/**
 * 換庫、切回舊介面、關掉實驗開關：排隊中和執行中的研究立刻取消（同步 abort），
 * 就算馬上切回來也不會接著寫。研究員停用由執行器在每個步驟之間檢查。
 */
export function watchResearchLifecycle(tasks: () => readonly AgentTask[], deps: ResearchRuntimeDeps): () => void {
  const cancelActive = (reason: 'scope-changed' | 'feature-disabled') => {
    // 展開和指揮官提案不是任務中心的任務，另外中止。
    cancelExpansions(reason)
    cancelResearchProposals(reason)
    for (const task of tasks()) {
      if (task.kind !== 'research' || !task.research || (task.status !== 'queued' && task.status !== 'running')) continue
      const { vaultIdentity, runId } = task.research
      void cancelResearchRun({ vaultIdentity }, runId, deps, reason)
        .catch(error => console.error('[research-map] could not cancel a run:', error))
    }
  }
  const unwatchSettings = useSettingStore.subscribe((state, previous) => {
    if (state.workspacePath !== previous.workspacePath) cancelActive('scope-changed')
    else if (previous.almanacResearchMapV1 && !state.almanacResearchMapV1) cancelActive('feature-disabled')
  })
  const unwatchUiMode = useUiModeStore.subscribe((state, previous) => {
    if (previous.mode === 'v3' && state.mode !== 'v3') cancelActive('feature-disabled')
  })
  return () => {
    unwatchSettings()
    unwatchUiMode()
  }
}

/** App 用的依賴比執行層多一個只給畫面看的「搜尋主模型」。 */
export interface ResearchAppDeps extends ResearchRuntimeDeps {
  /** 公開研究的網搜能力看主模型（getAISettings），和回答用的編輯器模型分開。 */
  searchModel(): Promise<ResearchModelInfo | null>
}

let defaults: ResearchAppDeps | undefined

/** App 用的依賴；第一次取用時掛上生命週期監看（有研究任務之前一定取用過）。 */
export function researchRuntimeDeps(): ResearchAppDeps {
  if (defaults) return defaults
  defaults = {
    repository: researchRepository(),
    currentScope: currentResearchScope,
    enabled: isResearchMapAvailableNow,
    researcherEnabled: async () => {
      const { listAgentSettings } = await import('@/db/agents')
      return (await listAgentSettings()).some(agent => agent.role === 'researcher' && agent.enabled)
    },
    publicWebEnabled: () => PUBLIC_WEB_RESEARCH_ENABLED,
    sources: defaultSourceDeps,
    // 一律用編輯器模型（P07）；研究員角色只提供工作指示與啟停。
    answer: createResearchModelAdapter().answer,
    expand: createResearchModelAdapter().expand,
    checkModel: (input, evidence) => checkResearchModel(input, evidence),
    searchModel: async () => {
      const config = await (await import('@/lib/ai/utils')).getAISettings()
      return config?.model ? researchModelInfo(config) : null
    },
    now: () => Date.now(),
    policy: RESEARCH_POLICY,
    materialsCurrent: materialsMatch,
    tasks: {
      enqueue: async task => {
        // 任務中心要先載入完，不然剛排進去的任務會被當成上次沒跑完的。
        await startAgentTaskCenter()
        await agentTaskCenter.enqueue({ ...task, kind: 'research' })
      },
      cancel: id => agentTaskCenter.cancel(id),
    },
    ready: async () => { await startResearchRecovery() },
  }
  watchResearchLifecycle(() => agentTaskCenter.list(), defaults)
  return defaults
}

export const startResearch = (input: FrozenResearchInput) => startWith(input, researchRuntimeDeps())
export const retryResearch = (scope: ResearchScope, runId: string) => retryWith(scope, runId, researchRuntimeDeps())

/** 開始之前要給使用者看的設定。全部只讀設定，零網路。 */
export interface ResearchSetup {
  /** 「只用已選資料」的回答模型與長度檢查（子題建議也看這個）。 */
  selected: ResearchModelCheck
  /** 公開研究開放時才有：回答模型的長度檢查多算網頁節錄，另外列出搜尋用的主模型與可能的搜尋方式。 */
  publicWeb?: { answer: ResearchModelCheck; searchModel: ResearchModelInfo | null; search: SearchAvailability }
}

export async function describeResearchSetup(input: FrozenResearchInput): Promise<ResearchSetup> {
  const deps = researchRuntimeDeps()
  const selected = await deps.checkModel({ ...input, mode: 'selected', intent: 'research' })
  if (!deps.publicWebEnabled()) return { selected }
  const [answer, searchModel, search] = await Promise.all([
    deps.checkModel({ ...input, mode: 'public-web', intent: 'research' }), deps.searchModel(), deps.sources.checkAvailability(),
  ])
  return { selected, publicWeb: { answer, searchModel, search } }
}

/** 「重新執行」按下去之前要看得到的模型身分。只讀設定。 */
export async function describeResearchModels(): Promise<{ answer: ResearchModelInfo | null; search: ResearchModelInfo | null }> {
  const [answer, search] = await Promise.all([currentAnswerModel(), researchRuntimeDeps().searchModel()])
  return { answer, search }
}

/** 只回傳建議；寫進工作稿要使用者確認。 */
export const expandResearchQuestion = (input: FrozenResearchInput, signal: AbortSignal) =>
  expandQuestion(input, researchRuntimeDeps(), signal)

export function cancelResearch(scope: ResearchScope, runId: string): Promise<void> {
  return cancelResearchRun(scope, runId, researchRuntimeDeps())
}

/** 任務中心的 research 執行器。功能關閉時照樣掛著，關卡會拒絕執行。 */
export const runResearchTask: TaskRunner = (task, context) => createResearchTaskRunner(researchRuntimeDeps())(task, context)

export function handleResearchTaskCancel(task: AgentTask): Promise<void> {
  return researchTaskCancelled(task, researchRuntimeDeps())
}
