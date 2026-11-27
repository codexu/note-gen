// ALMNC-96.6（P06）：research 任務指向的 run 要跟任務一起存下來，重開後認得出是哪一個。用真的 node:sqlite。
import { describe, expect, it, vi } from 'vitest'
import type { AgentTask } from '@/lib/agent-tasks/types'
import { createTestResearchDb } from './research-map.test-db'
import { listAgentTasks, saveAgentTask } from './agent-tasks'

const env = vi.hoisted(() => ({ db: null as unknown as { getDb(): Promise<unknown> } }))
vi.mock('./index', () => ({ getDb: () => env.db.getDb() }))

const task: AgentTask = {
  id: 'research-1', kind: 'research', title: '問題', prompt: '問題', status: 'queued', drafts: [], tokens: 0,
  createdAt: 1, updatedAt: 1, research: { vaultIdentity: 'default:article', runId: 'run-1' },
}

describe('agent_tasks 的 research 欄位', () => {
  it('存回來仍帶著 run 參照；之後的更新不能改掉它', async () => {
    env.db = createTestResearchDb().deps
    await saveAgentTask(task)
    await saveAgentTask({ ...task, status: 'completed', research: { vaultIdentity: 'other', runId: 'other' } })
    await saveAgentTask({ id: 'chat-1', kind: 'chat', title: 't', prompt: 'p', status: 'queued', drafts: [], tokens: 0, createdAt: 2, updatedAt: 2 })
    const [chat, research] = await listAgentTasks()
    expect(research).toMatchObject({ id: 'research-1', status: 'completed', research: task.research })
    expect(chat).not.toHaveProperty('research')
  })
})
