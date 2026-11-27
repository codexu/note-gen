// Fork（#30）：任務中心的單一實例與 UI 用的 store。
import { create } from 'zustand'
import { Store } from '@tauri-apps/plugin-store'
import { AgentRuntime } from '@/lib/agent/runtime'
import { agentToolRegistry } from '@/lib/agent/tool-registry'
import { readNote } from '@/lib/daily/note-io'
import { deleteAgentTask, listAgentTasks, saveAgentTask } from '@/db/agent-tasks'
import { AgentTaskCenter, DEFAULT_CONCURRENCY, type TaskEvent } from './task-center'
import { applyBulk, applyDraft, discardDraft, inspectDrafts, type DraftReviewView, type ReviewDeps } from './review'
import { RESEARCH_DRAFT_REJECTED } from './draft'
import { isAgentRunnerKind, type AgentTask } from './types'
import { createAgentRunner } from '@/lib/agents/runner'
import { isTauri } from '@tauri-apps/api/core'
import { isUiV3 } from '@/lib/fork-ui'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'

export const AGENT_TASK_CONCURRENCY_KEY = 'agentTaskConcurrency'

let notifier: (event: TaskEvent, task: AgentTask) => void = () => {}

/** 由掛在畫面上的元件註冊，才能用目前語系的文字發通知。 */
export function setAgentTaskNotifier(next: typeof notifier) {
  notifier = next
}

export const agentTaskCenter = new AgentTaskCenter({
  createRuntime: () => new AgentRuntime(),
  persist: saveAgentTask,
  load: async () => {
    // Fork（almanac ALMNC-96.6）：研究執行器在載入時就註冊，不跟研究圖頁面的掛載走。
    // 動態載入：研究層反過來要用任務中心，靜態匯入會繞成一圈。
    agentTaskCenter.registerRunner('research', async (task, context) =>
      (await import('@/lib/research-map/runtime')).runResearchTask(task, context))
    const tasks = await listAgentTasks()
    const kinds = new Set(tasks.map(task => task.kind).filter(isAgentRunnerKind))
    for (const kind of kinds) agentTaskCenter.registerRunner(kind, createAgentRunner(kind))
    return tasks
  },
  remove: deleteAgentTask,
  concurrency: async () => {
    try {
      const store = await Store.load('store.json')
      const value = await store.get<number>(AGENT_TASK_CONCURRENCY_KEY)
      return typeof value === 'number' && value >= 1 ? Math.floor(value) : DEFAULT_CONCURRENCY
    } catch {
      return DEFAULT_CONCURRENCY
    }
  },
  notify: (event, task) => notifier(event, task),
  reviewWorkspace: () => {
    if (isTauri() && isUiV3() && useSettingsHydrationStore.getState().status === 'ready') {
      return useSettingStore.getState().workspacePath || ''
    }
  },
  autoAcceptDrafts: async (task, workspace) => {
    try {
      const { autoAcceptTaskDrafts } = await import('@/lib/workbench/auto-accept-runtime')
      return await autoAcceptTaskDrafts(task, workspace)
    } catch (error) {
      console.debug('[workbench] draft auto-accept unavailable:', error)
      return task.drafts
    }
  },
  now: () => Date.now(),
  // 收尾失敗只記錄：任務照樣取消；停在 queued／running 的 run 可以在研究圖再取消一次，重開也會標成中斷。
  onResearchCancel: async task => {
    try {
      await (await import('@/lib/research-map/runtime')).handleResearchTaskCancel(task)
    } catch (error) {
      console.error('[research-map] could not close a cancelled run:', error)
    }
  },
})

const reviewDeps: ReviewDeps = {
  readFile: readNote,
  getTool: name => agentToolRegistry.getTool(name),
}

export async function inspectTaskDrafts(task: AgentTask): Promise<DraftReviewView[]> {
  return inspectDrafts(task.drafts, reviewDeps)
}

function replaceDraft(task: AgentTask, next: AgentTask['drafts'][number]) {
  return task.drafts.map(draft => (draft.id === next.id ? next : draft))
}

/**
 * 檔案正開在編輯器時，修改工具改的是編輯器內容，磁碟要等編輯器的延遲存檔。
 * 等到磁碟與草稿一致（最多 3 秒），之後的衝突比對才不會讀到舊內容。
 */
async function waitForDisk(draft: AgentTask['drafts'][number]) {
  if (draft.state !== 'applied' || (draft.kind !== 'create' && draft.kind !== 'update') || draft.content === undefined) return
  for (let waited = 0; waited < 3000; waited += 150) {
    if (await readNote(draft.path) === draft.content) return
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

/** research 任務沒有可以收的草稿：單筆與整批都在讀任何檔案、呼叫任何工具之前拒絕。 */
function rejectResearch(task: AgentTask | undefined) {
  if (task?.kind === 'research') throw new Error(RESEARCH_DRAFT_REJECTED)
}

export async function applyTaskDraft(taskId: string, draftId: string, confirmedConflict = false) {
  const task = agentTaskCenter.get(taskId)
  rejectResearch(task)
  if (task?.kind === 'organize') return
  const draft = task?.drafts.find(item => item.id === draftId)
  if (!task || !draft) return
  const next = await applyDraft(draft, reviewDeps, confirmedConflict, task.drafts)
  await waitForDisk(next)
  await agentTaskCenter.updateDrafts(taskId, replaceDraft(agentTaskCenter.get(taskId) ?? task, next))
}

export async function applyTaskDraftsInBulk(taskId: string) {
  const task = agentTaskCenter.get(taskId)
  rejectResearch(task)
  if (task?.kind === 'organize') return
  if (!task) return
  const results = await applyBulk(await inspectTaskDrafts(task), reviewDeps)
  for (const draft of results) await waitForDisk(draft)
  await agentTaskCenter.updateDrafts(taskId, results)
}

export async function discardTaskDrafts(taskId: string, draftIds?: string[]) {
  const task = agentTaskCenter.get(taskId)
  if (!task) return
  const drafts = task.drafts.map(draft => (!draftIds || draftIds.includes(draft.id) ? discardDraft(draft) : draft))
  await agentTaskCenter.updateDrafts(taskId, drafts)
}

interface AgentTaskUiState {
  tasks: AgentTask[]
  sheetOpen: boolean
  reviewTaskId: string | null
  openSheet: (reviewTaskId?: string | null) => void
  closeSheet: () => void
  setReviewTask: (id: string | null) => void
}

export const useAgentTaskStore = create<AgentTaskUiState>(set => ({
  tasks: [],
  sheetOpen: false,
  reviewTaskId: null,
  openSheet: (reviewTaskId = null) => set({ sheetOpen: true, reviewTaskId }),
  closeSheet: () => set({ sheetOpen: false, reviewTaskId: null }),
  setReviewTask: id => set({ reviewTaskId: id }),
}))

let startup: Promise<void> | undefined

/** 主視窗啟動時呼叫一次：載入任務、把中斷的標成「沒做完」，並讓 store 跟著更新。 */
export function startAgentTaskCenter(): Promise<void> {
  if (!startup) {
    const unsubscribe = agentTaskCenter.subscribe(tasks => useAgentTaskStore.setState({ tasks }))
    startup = agentTaskCenter.init().catch(error => {
      unsubscribe()
      startup = undefined
      throw error
    })
  }
  return startup
}
