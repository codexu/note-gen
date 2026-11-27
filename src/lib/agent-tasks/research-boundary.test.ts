// ALMNC-96.6（P06）：任務中心對 research 的硬邊界。只用公開的 AgentTaskCenter。
import { describe, expect, it, vi } from 'vitest'
import type { AgentRuntimeResult } from '@/lib/agent/types'
import { AgentTaskCenter, type RuntimeLike, type TaskCenterDeps, type TaskRunner } from './task-center'
import type { AgentTask, DraftChange } from './types'

const done: AgentRuntimeResult = { runId: 'r', content: 'chat', stopped: false, steps: [], toolCalls: [], changes: [], trace: [] }
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const REF = { vaultIdentity: 'default:article', runId: 'run-1' }
const illegal: DraftChange = {
  id: 'd1', toolName: 'note_create_file', args: { fileName: 'x.md', content: 'x' }, kind: 'create', path: 'x.md',
  content: 'x', baseContent: null, summary: '', state: 'pending',
}

function setup(over: Partial<TaskCenterDeps> = {}, stored: AgentTask[] = []) {
  const persisted: AgentTask[] = []
  const notified: string[] = []
  const chatRuntime = { run: vi.fn(async () => done), stop: vi.fn() } satisfies RuntimeLike
  const autoAccept = vi.fn(async (task: AgentTask) => task.drafts)
  const onResearchCancel = vi.fn<(task: AgentTask) => Promise<void>>(async () => {})
  let clock = 100
  const center = new AgentTaskCenter({
    createRuntime: () => chatRuntime,
    persist: async task => { persisted.push(structuredClone(task)) },
    load: async () => stored,
    remove: async () => {},
    concurrency: async () => 2,
    notify: (event, task) => notified.push(`${event}:${task.id}`),
    now: () => ++clock,
    reviewWorkspace: () => '/vault',
    autoAcceptDrafts: autoAccept,
    onResearchCancel,
    ...over,
  })
  const enqueueResearch = (id = 'research-1', runId = 'run-1') =>
    center.enqueue({ kind: 'research', id, prompt: '研究問題', research: { ...REF, runId } })
  return { center, persisted, notified, chatRuntime, autoAccept, onResearchCancel, enqueueResearch }
}

const hangUntilAbort: TaskRunner = (_task, { signal }) =>
  new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))

describe('任務中心：research', () => {
  it('research_waits_for_registered_runner_instead_of_chat', async () => {
    const { center, chatRuntime, enqueueResearch } = setup()
    const created = await enqueueResearch()
    await flush()
    expect(center.get(created.id)!.status).toBe('queued')
    expect(chatRuntime.run).not.toHaveBeenCalled()
    const runner = vi.fn<TaskRunner>(async () => ({ result: 'ready' }))
    center.registerRunner('research', runner)
    await flush()
    expect(runner).toHaveBeenCalledTimes(1)
    expect(center.get(created.id)).toMatchObject({ status: 'completed', research: REF })
    expect(chatRuntime.run).not.toHaveBeenCalled()
  })

  it('runner_unregistered_between_pump_and_run_never_uses_chat', async () => {
    const { center, chatRuntime, enqueueResearch } = setup()
    const runner = vi.fn<TaskRunner>(async () => ({ result: 'ready' }))
    // 兩個任務同一輪 pump 起跑；第一個一變成 running，就在第二個 run() 之前拿掉 research 執行器。
    await center.enqueue({ prompt: '先跑的報告', kind: 'report', id: 'report-1' })
    const created = await enqueueResearch()
    const unregister = center.registerRunner('research', runner)
    unregister()
    let removed = false
    const off = center.registerRunner('research', runner)
    center.subscribe(tasks => {
      if (removed || tasks.find(task => task.id === 'report-1')?.status !== 'running') return
      removed = true
      off()
    })
    center.registerRunner('report', async () => ({ result: 'report' }))
    await flush()
    expect(removed).toBe(true)
    expect(runner).not.toHaveBeenCalled()
    expect(chatRuntime.run).not.toHaveBeenCalled()
    expect(center.get(created.id)!.status).toBe('queued')
  })

  it('相同 task id 的 research 只建一次；沒有 run 參照不收；先存檔才公開', async () => {
    const order: string[] = []
    const { center, persisted, enqueueResearch } = setup({ persist: async () => { order.push('persist') } })
    center.subscribe(tasks => { if (tasks.length) order.push('publish') })
    await enqueueResearch()
    await enqueueResearch()
    expect(center.list()).toHaveLength(1)
    expect(order.slice(0, 2)).toEqual(['persist', 'publish'])
    expect(order.filter(step => step === 'persist')).toHaveLength(1)
    await expect(center.enqueue({ kind: 'research', prompt: 'x' })).rejects.toThrow('RESEARCH_TASK_INVALID')
    expect(persisted).toEqual([])
  })

  it('存檔失敗的 research 不會留在排隊清單裡被撿去跑', async () => {
    const { center, enqueueResearch } = setup({ persist: async () => { throw new Error('disk') } })
    const runner = vi.fn<TaskRunner>(async () => ({ result: 'ready' }))
    center.registerRunner('research', runner)
    await expect(enqueueResearch()).rejects.toThrow('disk')
    await flush()
    expect(center.list()).toEqual([])
    expect(runner).not.toHaveBeenCalled()
  })

  it('跨工作稿的 research 仍受全域併發上限', async () => {
    const { center, enqueueResearch } = setup()
    center.registerRunner('research', hangUntilAbort)
    await enqueueResearch('a', 'run-a')
    await enqueueResearch('b', 'run-b')
    await enqueueResearch('c', 'run-c')
    await flush()
    expect(center.list().map(task => task.status).sort()).toEqual(['queued', 'running', 'running'])
  })

  it('research_draft_sink_and_bulk_apply_are_rejected', async () => {
    const { center, autoAccept, enqueueResearch } = setup()
    const attempts: string[] = []
    center.registerRunner('research', async (_task, { draftSink }) => {
      await Promise.resolve(draftSink.add(illegal)).catch(error => attempts.push(error.message))
      return { result: 'ready' }
    })
    const created = await enqueueResearch()
    await flush()
    expect(attempts).toEqual(['RESEARCH_DRAFT_REJECTED'])
    expect(center.get(created.id)).toMatchObject({ status: 'completed', drafts: [] })
    await expect(center.updateDrafts(created.id, [illegal])).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    await expect(center.submitDrafts({ kind: 'research' as 'organize', title: 't', drafts: [illegal] })).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    expect(center.list()).toHaveLength(1)
    expect(center.get(created.id)!.drafts).toEqual([])
    expect(autoAccept).not.toHaveBeenCalled()
  })

  it('direct_resume_research_is_rejected', async () => {
    const stored: AgentTask[] = (['interrupted', 'failed'] as const).map(status => ({
      id: status, kind: 'research', title: 't', prompt: 'p', status, drafts: [], tokens: 0, createdAt: 1, updatedAt: 1, research: REF,
    }))
    const { center, chatRuntime } = setup({}, stored)
    const runner = vi.fn<TaskRunner>(async () => ({ result: 'ready' }))
    center.registerRunner('research', runner)
    await center.init()
    await center.resume('interrupted')
    await center.resume('failed')
    await flush()
    expect([center.get('interrupted')!.status, center.get('failed')!.status]).toEqual(['interrupted', 'failed'])
    expect(runner).not.toHaveBeenCalled()
    expect(chatRuntime.run).not.toHaveBeenCalled()
  })

  it('cancel_after_illegal_draft_never_leaves_awaiting_review', async () => {
    const stored: AgentTask[] = [
      { id: 'old-review', kind: 'research', title: 't', prompt: 'p', status: 'awaiting_review', drafts: [illegal], tokens: 0, createdAt: 1, updatedAt: 1, research: REF },
      { id: 'old-running', kind: 'research', title: 't', prompt: 'p', status: 'running', drafts: [illegal], tokens: 0, createdAt: 2, updatedAt: 2, research: REF },
    ]
    const { center, persisted, notified, autoAccept, enqueueResearch } = setup({}, stored)
    await center.init()
    // 讀到的非法舊草稿隔離：不投影、不會變成等審；原本等審的列不改寫資料庫。
    expect(center.get('old-review')).toMatchObject({ status: 'interrupted', drafts: [] })
    expect(center.get('old-running')).toMatchObject({ status: 'interrupted', drafts: [] })
    expect(persisted.map(task => task.id)).toEqual(['old-running'])

    // 就算草稿被塞進執行中的任務（繞過 draftSink），取消後也只會是已取消。
    center.registerRunner('research', (task, context) => {
      center.get(task.id)!.drafts.push(illegal)
      return hangUntilAbort(task, context)
    })
    const created = await enqueueResearch()
    await flush()
    expect(center.get(created.id)!.status).toBe('running')
    await center.cancel(created.id)
    await flush()
    expect(center.get(created.id)).toMatchObject({ status: 'cancelled', drafts: [] })
    expect(notified).toEqual([])
    expect(autoAccept).not.toHaveBeenCalled()
  })

  it('取消排隊中或執行中的 research 都通知研究層；執行器不理 abort 也算已取消', async () => {
    const { center, onResearchCancel, enqueueResearch } = setup()
    const queued = await enqueueResearch('q', 'run-q')
    await center.cancel(queued.id)
    expect(center.get(queued.id)!.status).toBe('cancelled')
    let finish!: () => void
    let signal!: AbortSignal
    center.registerRunner('research', (_task, context) => new Promise(resolve => {
      signal = context.signal
      finish = () => resolve({ result: 'late' })
    }))
    const running = await enqueueResearch('r', 'run-r')
    await flush()
    const cancelling = center.cancel(running.id)
    // 同步就標記並 abort，不必等任何 I/O。
    expect(signal.aborted).toBe(true)
    await cancelling
    finish()
    await flush()
    expect(center.get(running.id)!.status).toBe('cancelled')
    expect(onResearchCancel.mock.calls.map(([task]) => task.id)).toEqual(['q', 'r'])
    // 其他 kind 不通知。
    const chat = await center.enqueue({ prompt: 'a', kind: 'suggestion' })
    await center.cancel(chat.id)
    expect(onResearchCancel).toHaveBeenCalledTimes(2)
  })

  it('移除排隊中的 research 也要取消它的 run', async () => {
    const { center, onResearchCancel, enqueueResearch } = setup()
    const queued = await enqueueResearch()
    await center.remove(queued.id)
    expect(center.list()).toEqual([])
    expect(onResearchCancel).toHaveBeenCalledTimes(1)
  })
})
