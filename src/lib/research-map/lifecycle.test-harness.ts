// ALMNC-96.6（P06）測試用：真的研究庫（node:sqlite）＋真的任務中心。
// 只有邊界是假的：目前筆記庫、V3／旗標、研究員啟停、搜尋與擷取、回答用的模型。不呼叫任何真實模型或搜尋。
import { vi } from 'vitest'
import { createTestResearchDb } from '@/db/research-map.test-db'
import type { AgentRuntimeResult } from '@/lib/agent/types'
import { AgentTaskCenter } from '@/lib/agent-tasks/task-center'
import type { AgentTask } from '@/lib/agent-tasks/types'
import type { WebCaptureResult } from '@/lib/web-capture/types'
import { RESEARCH_POLICY } from './budget'
import { researchTaskCancelled, type ResearchRuntimeDeps } from './coordinator'
import { freezeResearchInput } from './freeze'
import { createResearchRepository } from './repository'
import type { SourceDeps } from './source-adapter'
import type { FrozenResearchInput, ResearchAnswer, ResearchModelPort, ResearchWorkspace, SelectedMaterial } from './types'

export const SCOPE = { vaultIdentity: 'custom:/vault' }
export const OTHER_SCOPE = { vaultIdentity: 'custom:/other' }
export const NOTE: SelectedMaterial = { ref: 'n:N-20261127-000000-CCCC', kind: 'note', versionHash: 'v-note', excerpt: '步行筆記\n\n內文' }
export const ANSWER: ResearchAnswer = { summary: '摘要', claims: [], gaps: [], sufficiency: 'sufficient' }

export const researchWorkspace = (id: string, over: Partial<ResearchWorkspace> = {}): ResearchWorkspace => ({
  id, schemaVersion: 1, scope: SCOPE, mocId: 'M-20261127-000000-AAAA', revision: 0, createdAt: 1, updatedAt: 1,
  questions: [
    { id: 'q:1', parentRef: 'm:M-20261127-000000-AAAA', text: '步行和心血管風險有什麼關係？', origin: 'manual' },
    { id: 'q:2', parentRef: 'q:1', text: '每天幾步？', origin: 'manual' },
  ],
  layout: {}, selectedMaterials: [], ...over,
})

export const flush = async () => { for (let i = 0; i < 25; i++) await new Promise(resolve => setTimeout(resolve, 0)) }

export const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

export const captured = (url: string): WebCaptureResult => ({
  requestedUrl: url, finalUrl: url, title: `頁面 ${url}`, contentMarkdown: '正文', plainText: `${url} 的正文`,
  method: 'http', status: 'success', qualityScore: 80, capturedAt: 1,
})

export async function createResearchHarness() {
  const db = createTestResearchDb()
  const repo = createResearchRepository(db.deps)
  const state = { scope: SCOPE, enabled: true, role: true, publicWeb: false, clock: Date.UTC(2026, 10, 27, 4) }
  const sources = {
    checkAvailability: vi.fn<SourceDeps['checkAvailability']>(async () => ({ available: true, layers: [{ kind: 'basic' }] })),
    search: vi.fn<SourceDeps['search']>(async () => ({
      query: 'q', provider: 'bing', sources: [{ title: '一', url: 'https://one.test/a' }, { title: '二', url: 'https://two.test/b' }],
    })),
    capture: vi.fn<SourceDeps['capture']>(async url => captured(url)),
    now: () => state.clock,
  }
  const answer = vi.fn<ResearchModelPort['answer']>(async () => ANSWER)
  const expand = vi.fn<ResearchModelPort['expand']>(async () => [])
  const chat = vi.fn(async (): Promise<AgentRuntimeResult> => ({ runId: 'r', content: '', stopped: false, steps: [], toolCalls: [], changes: [], trace: [] }))
  const stored: AgentTask[] = []
  const rows = new Map<string, AgentTask>()
  const newCenter = (): AgentTaskCenter => new AgentTaskCenter({
    createRuntime: () => ({ run: chat, stop: () => {} }),
    persist: async task => { rows.set(task.id, structuredClone(task)) },
    load: async () => stored.map(task => structuredClone(task)),
    remove: async id => { rows.delete(id) },
    concurrency: async () => 2,
    notify: () => {},
    now: () => ++state.clock,
    onResearchCancel: task => researchTaskCancelled(task, deps),
  })
  let center = newCenter()
  const deps: ResearchRuntimeDeps = {
    repository: repo,
    currentScope: async () => state.scope,
    enabled: () => state.enabled,
    researcherEnabled: async () => state.role,
    publicWebEnabled: () => state.publicWeb,
    sources, answer, expand, policy: RESEARCH_POLICY,
    checkModel: async () => ({ ok: true, model: { provider: '供應者甲', model: 'writer-1' }, estimatedTokens: 100, budgetTokens: 1_000 }),
    now: () => state.clock,
    ready: async () => {},
    materialsCurrent: async () => true,
    tasks: {
      enqueue: task => center.enqueue({ ...task, kind: 'research' }),
      cancel: id => center.cancel(id),
    },
  }
  await repo.createWorkspace(researchWorkspace('w1'))
  await repo.createWorkspace(researchWorkspace('w2'))
  await repo.createWorkspace(researchWorkspace('w3'))

  const freeze = async (workspaceId = 'w1', over: Partial<FrozenResearchInput> = {}, materials: SelectedMaterial[] = [NOTE]) => {
    const workspace = (await repo.getWorkspace(SCOPE, workspaceId))!
    return { ...freezeResearchInput(workspace, 'q:1', materials), ...over }
  }
  const editWorkspace = async (change: (workspace: ResearchWorkspace) => Partial<ResearchWorkspace>, id = 'w1') => {
    const workspace = (await repo.getWorkspace(SCOPE, id))!
    await repo.saveWorkspace(SCOPE, { ...workspace, ...change(workspace), revision: workspace.revision + 1 }, workspace.revision)
  }
  const reword = (id = 'w1') => editWorkspace(workspace => ({
    questions: workspace.questions.map(question => question.id === 'q:1' ? { ...question, text: '改過的問題' } : question),
  }), id)

  return {
    db, repo, state, deps, sources, answer, expand, chat, rows, stored, freeze, editWorkspace, reword,
    get center() { return center },
    /** 模擬重開 App：任務中心換一個新的，從存下來的任務列載入。 */
    restart() {
      stored.splice(0, stored.length, ...[...rows.values()].map(task => structuredClone(task)))
      center = newCenter()
      return center
    },
    budgetRows: () => db.rows<{ request_id: string }>('select request_id from research_budget order by rowid').map(row => row.request_id),
    run: async (id: string) => (await repo.getRun(SCOPE, id))!,
    networkCalls: () => sources.search.mock.calls.length + sources.capture.mock.calls.length + answer.mock.calls.length + chat.mock.calls.length,
  }
}

export type ResearchHarness = Awaited<ReturnType<typeof createResearchHarness>>
