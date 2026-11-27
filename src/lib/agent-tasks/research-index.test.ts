// ALMNC-96.6（P06）：任務中心單一實例的接線。只在 Tauri／模型邊界放替身。
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { agentTaskCenter, applyTaskDraft, applyTaskDraftsInBulk, startAgentTaskCenter } from '.'
import type { AgentTask, DraftChange } from './types'

const env = vi.hoisted(() => ({
  execute: vi.fn(async () => ({ ok: true, message: 'written' })), chat: vi.fn(),
  researchRunner: vi.fn(async () => ({ result: 'ready' })), researchCancel: vi.fn(async () => {}),
}))
vi.mock('@/lib/research-map/runtime', () => ({ runResearchTask: env.researchRunner, handleResearchTaskCancel: env.researchCancel }))
vi.mock('@/lib/agent/runtime', () => ({ AgentRuntime: class { run = env.chat; stop() {} } }))
vi.mock('@/lib/agent/tool-registry', () => ({ agentToolRegistry: { getTool: () => ({ execute: env.execute }) } }))
vi.mock('@/lib/daily/note-io', () => ({ readNote: vi.fn(async () => null) }))
vi.mock('@/db/agent-tasks', () => ({ listAgentTasks: async () => [], saveAgentTask: async () => {}, deleteAgentTask: async () => {} }))
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: async () => ({ get: async () => 2 }) } }))

const illegal: DraftChange = {
  id: 'd1', toolName: 'note_create_file', args: { fileName: 'x.md', content: 'x' }, kind: 'create', path: 'x.md',
  content: 'x', baseContent: null, summary: '', state: 'pending',
}

beforeAll(() => startAgentTaskCenter())

describe('任務中心實例：research', () => {
  it('research_waits_for_registered_runner_instead_of_chat：啟動載入就註冊研究執行器，取消也接到研究層', async () => {
    const created = await agentTaskCenter.enqueue({
      kind: 'research', id: 'research-registered', prompt: '問題', research: { vaultIdentity: 'v', runId: 'r1' },
    })
    await vi.waitFor(() => expect(agentTaskCenter.get(created.id)!.status).toBe('completed'))
    expect(env.researchRunner).toHaveBeenCalledWith(expect.objectContaining({ id: created.id }), expect.anything())
    expect(env.chat).not.toHaveBeenCalled()
    env.researchRunner.mockImplementationOnce(() => new Promise(() => {}))
    const hanging = await agentTaskCenter.enqueue({
      kind: 'research', id: 'research-hanging', prompt: '問題', research: { vaultIdentity: 'v', runId: 'r2' },
    })
    await vi.waitFor(() => expect(agentTaskCenter.get(hanging.id)!.status).toBe('running'))
    // 研究層收尾失敗（例如資料庫寫不進去）不能讓畫面上的「取消」變成沒人接的錯誤；任務照樣取消。
    env.researchCancel.mockRejectedValueOnce(new Error('database is locked'))
    await expect(agentTaskCenter.cancel(hanging.id)).resolves.toBeUndefined()
    expect(env.researchCancel).toHaveBeenCalledWith(expect.objectContaining({ id: hanging.id }))
  })

  it('research_draft_sink_and_bulk_apply_are_rejected：收下單筆與整批都不寫入', async () => {
    const task: AgentTask = await agentTaskCenter.enqueue({
      kind: 'research', id: 'research-apply', prompt: '問題', research: { vaultIdentity: 'v', runId: 'r' },
    })
    // 就算記憶體裡真的出現草稿（繞過所有前面的擋板），收下的入口仍直接拒絕。
    agentTaskCenter.get(task.id)!.drafts.push(illegal)
    await expect(applyTaskDraft(task.id, 'd1')).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    await expect(applyTaskDraft(task.id, 'd1', true)).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    await expect(applyTaskDraftsInBulk(task.id)).rejects.toThrow('RESEARCH_DRAFT_REJECTED')
    expect(env.execute).not.toHaveBeenCalled()
    agentTaskCenter.get(task.id)!.drafts.length = 0
  })
})
