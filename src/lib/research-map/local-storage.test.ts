import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadItems, loadQuarantine, saveItems, type PersistedItem } from '@/lib/collect/persist'
import { loadTrail, saveTrail } from '@/lib/proposals/trail'
import { loadAside, saveAside } from '@/lib/workbench/put-aside'
import { commanderPublication, noteStep, researchCollectItem } from './proposal.test-data'

interface TestSqlite {
  close(): void
  prepare(sql: string): { all(...values: string[]): unknown[], run(...values: string[]): unknown }
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => TestSqlite }

const env = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  disk: new Map<string, unknown>(),
  save: vi.fn(),
  getDb: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({
    get: async (key: string) => structuredClone(env.data.get(key)),
    set: async (key: string, value: unknown) => { env.data.set(key, structuredClone(value)) },
    delete: async (key: string) => env.data.delete(key),
    save: env.save,
  }) },
}))
vi.mock('@/db', () => ({ getDb: env.getDb }))

const NOW = 1_000
const publication = commanderPublication({ vaultIdentity: 'custom:/vault' }, 'pub', 'run', { steps: [noteStep('pub', 's1')] })
const card = researchCollectItem(publication, 's1', NOW)
const key = `collect:${card.id}:${card.proposals[0].id}`
const normal: PersistedItem = {
  id: 'capture-1', createdAt: NOW + 1, state: 'ready', input: { kind: 'text', text: '普通來源' },
  proposals: [{ id: 'normal', kind: 'note', title: '普通卡', body: '', due: '', time: '', tags: [], status: 'wait' }],
}
const normalKey = 'collect:capture-1:normal'
const quarantine = { hash: 'quarantine', reason: 'invalid', itemId: card.id, quarantinedAt: NOW, raw: card }
const trail = {
  [key]: { conversationId: 1 },
  [normalKey]: { conversationId: 2, supersededBy: key },
  another: { conversationId: 3 },
}
const aside = { [key]: { at: NOW, title: '研究卡標題' }, [normalKey]: { at: NOW, title: '一般卡標題' } }

let sqlite: TestSqlite
beforeEach(() => {
  sqlite?.close()
  sqlite = new DatabaseSync(':memory:')
  env.data.clear()
  env.disk.clear()
  env.save.mockReset().mockImplementation(async () => {
    env.disk.clear()
    for (const [key, value] of env.data) env.disk.set(key, structuredClone(value))
  })
  env.getDb.mockReset().mockResolvedValue({
    select: async (sql: string, values: string[] = []) => sqlite.prepare(sql.replace(/\$\d+/g, '?')).all(...values),
    execute: async (sql: string, values: string[] = []) => sqlite.prepare(sql.replace(/\$\d+/g, '?')).run(...values),
  })
})

describe('ALMNC-102 research storage', () => {
  it('moves existing research out of the old settings store and retains regular data', async () => {
    env.data.set('collectItems', [card, normal])
    env.data.set('proposalTrail', trail)
    env.data.set('workbenchAside', aside)
    env.data.set('researchQuarantineV1', [quarantine])

    const [items, restoredTrail, restoredAside, restoredQuarantine] = await Promise.all([
      loadItems(NOW), loadTrail(), loadAside(), loadQuarantine(),
    ])
    expect(items.map(item => item.id)).toEqual([normal.id, card.id])
    expect(restoredTrail).toEqual(trail)
    expect(restoredAside).toEqual(aside)
    expect(restoredQuarantine).toEqual([quarantine])
    // Old settings sync enumerates this file; old V3 reads its three specific keys.
    expect(Object.fromEntries(env.disk)).toEqual({
      collectItems: [normal], proposalTrail: { another: { conversationId: 3 } },
      workbenchAside: { [normalKey]: aside[normalKey] },
    })
    expect((await loadItems(NOW)).map(item => item.id)).toEqual([normal.id, card.id])
    expect(await loadQuarantine()).toEqual([quarantine])
  })

  it('keeps subsequent research saves and removals outside the old sync paths', async () => {
    await Promise.all([saveItems([card, normal]), saveTrail(trail), saveAside(aside)])
    expect(env.disk.get('collectItems')).toEqual([normal])
    expect(env.disk.get('proposalTrail')).toEqual({ another: { conversationId: 3 } })
    expect(env.disk.get('workbenchAside')).toEqual({ [normalKey]: aside[normalKey] })
    await Promise.all([saveItems([normal]), saveTrail({}), saveAside({})])
    expect(await loadItems(NOW)).toEqual([normal])
    expect(await loadTrail()).toEqual({})
    expect(await loadAside()).toEqual({})
  })

  it('keeps the legacy copy when the private write fails and retries without losing data', async () => {
    env.data.set('collectItems', [card, normal])
    env.getDb.mockRejectedValueOnce(new Error('private storage unavailable'))
    await expect(loadItems(NOW)).rejects.toThrow()
    expect(env.data.get('collectItems')).toEqual([card, normal])
    expect(env.save).not.toHaveBeenCalled()
    expect((await loadItems(NOW)).map(item => item.id)).toEqual([normal.id, card.id])
    expect(env.disk.get('collectItems')).toEqual([normal])
  })

  it('retries a failed cleanup after the private copy is committed', async () => {
    env.data.set('researchQuarantineV1', [quarantine])
    env.disk.set('researchQuarantineV1', [quarantine])
    env.save.mockRejectedValueOnce(new Error('settings save failed'))
    // 本機表已寫成功：讀得到資料，只是磁碟上的舊副本還沒清掉。
    expect(await loadQuarantine()).toEqual([quarantine])
    expect(env.disk.get('researchQuarantineV1')).toEqual([quarantine])
    expect(await loadQuarantine()).toEqual([quarantine])
    expect(env.disk.has('researchQuarantineV1')).toBe(false)
  })
})
