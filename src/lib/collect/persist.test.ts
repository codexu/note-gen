// almanac ALMNC-10：收集提案保存到 store.json，重開後還在；圖片資料與復原資料不存。
import { describe, expect, it } from 'vitest'
import { COLLECT_ITEMS_KEY, CollectQuarantineError, DECIDED_KEEP_MS, loadItems, mergeItems, parseItems, saveItems, serializeItems, type CollectStorage } from './persist'
import { researchProposalId, toResearchProposal } from '@/lib/research-map/proposal-adapter'
import { commanderPublication, noteStep } from '@/lib/research-map/proposal.test-data'

const base = { body: '', due: '', time: '', tags: [] as string[] }
const NOW = Date.UTC(2026, 10, 18)

function fakeStorage(initial?: unknown): CollectStorage & { data: Map<string, unknown>, saves: number } {
  const data = new Map<string, unknown>(initial === undefined ? [] : [[COLLECT_ITEMS_KEY, initial]])
  return { data, saves: 0, get: async key => data.get(key), set: async (key, value) => { data.set(key, value) }, async save() { this.saves += 1 } }
}

const item = (over: Record<string, unknown> = {}) => ({
  id: 'c1', createdAt: NOW - 1000, state: 'ready' as const, source: 'ai' as const,
  input: { kind: 'image' as const, text: '白板', name: 'a.png', imageDataUrl: 'data:image/png;base64,AAAA' },
  proposals: [
    { ...base, id: 'p1', kind: 'task' as const, title: '甲', status: 'wait' as const },
    { ...base, id: 'p2', kind: 'event' as const, title: '乙', time: '10:00', status: 'ok' as const, result: { path: 'd.md', record: { writes: [{ path: 'd.md', before: 'x'.repeat(1000), after: 'y' }] } } },
  ],
  ...over,
})

describe('serializeItems', () => {
  it('只存拆完的項目，不存圖片資料網址與復原資料', () => {
    const out = serializeItems([item(), item({ id: 'c2', state: 'reading', proposals: [] })])
    expect(out).toHaveLength(1)
    expect(JSON.stringify(out)).not.toContain('data:image')
    expect(JSON.stringify(out)).not.toContain('xxxx')
    expect(out[0].proposals[1].result).toEqual({ path: 'd.md' })
  })
})

describe('parseItems', () => {
  it('寫了再讀回來內容一致，wait 的提案還是 wait', async () => {
    const storage = fakeStorage()
    await saveItems([item()], storage)
    expect(storage.saves).toBe(1)
    const [restored] = await loadItems(NOW, storage)
    expect(restored.proposals.map(p => p.status)).toEqual(['wait', 'ok'])
    expect(restored.input).toEqual({ kind: 'image', text: '白板', name: 'a.png' })
  })
  it('壞資料略過、不丟例外', () => {
    expect(parseItems('nope', NOW)).toEqual([])
    expect(parseItems([null, 3, { id: 'x' }, { id: 'y', createdAt: NOW, input: { kind: 'zip', text: '' } }], NOW)).toEqual([])
    const [only] = parseItems([{ ...item(), proposals: [{ id: 'bad' }, ...item().proposals] }], NOW)
    expect(only.proposals).toHaveLength(2)
  })
  it('處理完又太舊的項目丟掉，還有 wait 的一直留著', () => {
    const old = NOW - DECIDED_KEEP_MS - 1
    const decided = item({ id: 'done', createdAt: old, proposals: [{ ...base, id: 'p', kind: 'task', title: 'x', status: 'ok' }] })
    const waiting = item({ id: 'wait', createdAt: old })
    expect(parseItems([decided, waiting], NOW).map(entry => entry.id)).toEqual(['wait'])
  })
})

describe('mergeItems', () => {
  it('記憶體裡的優先，依建立時間新的在前', () => {
    const merged = mergeItems([{ id: 'a', createdAt: 5, v: 'mem' }], [{ id: 'a', createdAt: 5, v: 'disk' }, { id: 'b', createdAt: 9, v: 'disk' }])
    expect(merged).toEqual([{ id: 'b', createdAt: 9, v: 'disk' }, { id: 'a', createdAt: 5, v: 'mem' }])
  })
})

// Fork（almanac ALMNC-54.5）：提案記錄來自哪段對話，重開後還在。
describe('proposal source conversation', () => {
  it('keeps the revision’s write operations and workbench label through save and load', () => {
    const proposal = {
      ...base, id: 'p1', kind: 'note' as const, title: '改筆記', status: 'wait' as const,
      previousProposalId: 'collect:c0:p1',
      edits: [{ path: 'a.md', baseContent: '舊', content: '修訂', summary: '改筆記' }],
      card: { label: 'knowledge' as const, verb: 'modify' as const },
    }
    const saved = serializeItems([item({ proposals: [proposal] })])
    expect(parseItems(saved, NOW)[0].proposals[0]).toMatchObject(proposal)
  })

  it('keeps conversationId and previousProposalId through save and load', () => {
    const saved = serializeItems([item({ proposals: [{ ...base, id: 'p1', kind: 'task', title: '甲', status: 'wait', conversationId: 12, previousProposalId: 'collect:c0:p1' }] })])
    expect(saved[0].proposals[0]).toMatchObject({ conversationId: 12, previousProposalId: 'collect:c0:p1' })
    expect(parseItems(saved, NOW)[0].proposals[0]).toMatchObject({ conversationId: 12, previousProposalId: 'collect:c0:p1' })
  })
  // Fork（almanac ALMNC-54.21 AC#4）：卡片上改過的存放位置（含最上層 ''）存檔後還在；往上跳的不收。
  it('keeps the folder chosen on the card through save and load', () => {
    const saved = serializeItems([item({ proposals: [
      { ...base, id: 'p1', kind: 'note', title: '甲', status: 'wait', folder: '10 Projects/產線' },
      { ...base, id: 'p2', kind: 'note', title: '乙', status: 'wait', folder: '' },
      { ...base, id: 'p3', kind: 'note', title: '丙', status: 'wait' },
    ] })])
    const [p1, p2, p3] = parseItems(saved, NOW)[0].proposals
    expect(p1.folder).toBe('10 Projects/產線')
    expect(p2.folder).toBe('')
    expect('folder' in p3).toBe(false)
    const [bad] = parseItems([{ ...item(), proposals: [{ ...base, id: 'p4', kind: 'note', title: '丁', status: 'wait', folder: '../外面' }] }], NOW)[0].proposals
    expect(bad).toMatchObject({ id: 'p4', title: '丁' })
    expect('folder' in bad).toBe(false)
  })

  // Fork（almanac ALMNC-69.2）：新增筆記的原建議存檔後還在；型別不對只丟這個欄位。
  it('keeps the original suggestion through save and load', () => {
    const saved = serializeItems([item({ proposals: [
      { ...base, id: 'p1', kind: 'note', title: '新', status: 'ok', suggested: { title: '舊', folder: '' } },
      { ...base, id: 'p2', kind: 'note', title: '乙', status: 'wait', suggested: { title: '甲' } },
    ] })])
    const [p1, p2] = parseItems(saved, NOW)[0].proposals
    expect(p1.suggested).toEqual({ title: '舊', folder: '' })
    expect(p2.suggested).toEqual({ title: '甲' })
    const [bad] = parseItems([{ ...item(), proposals: [{ ...base, id: 'p3', kind: 'note', title: '丙', status: 'wait', suggested: { title: 3 } }] }], NOW)[0].proposals
    expect(bad).toMatchObject({ id: 'p3', title: '丙' })
    expect('suggested' in bad).toBe(false)
  })

  it('drops only malformed link fields, not the proposal', () => {
    const raw = [{ ...item(), proposals: [{ ...base, id: 'p1', kind: 'task', title: '甲', status: 'wait', conversationId: 'x', previousProposalId: 3 }] }]
    const [proposal] = parseItems(raw, NOW)[0].proposals
    expect(proposal.id).toBe('p1')
    expect(proposal).not.toHaveProperty('conversationId')
    expect(proposal).not.toHaveProperty('previousProposalId')
  })
})

// Fork（almanac ALMNC-54.7）：右側欄指揮官的檔案變更提案，重開後還能接受。
describe('file change proposals', () => {
  const change = { toolName: 'note_update_file', args: { filePath: 'a.md', content: 'new' }, kind: 'update' as const, path: 'a.md', content: 'new', baseContent: 'old', summary: '修改 a.md（1 → 1 行）' }
  it('keeps the change through save and load', () => {
    const saved = serializeItems([item({ proposals: [{ ...base, id: 'p1', kind: 'note', title: change.summary, status: 'wait', conversationId: 7, change }] })])
    expect(parseItems(saved, NOW)[0].proposals[0]).toMatchObject({ conversationId: 7, change })
  })
  it('drops a proposal whose change cannot be read', () => {
    const raw = [{ ...item(), proposals: [{ ...base, id: 'p1', kind: 'note', title: 'x', status: 'wait', change: { kind: 'update' } }, { ...base, id: 'p2', kind: 'task', title: '乙', status: 'wait' }] }]
    expect(parseItems(raw, NOW)[0].proposals.map(proposal => proposal.id)).toEqual(['p2'])
  })
})

// Fork（almanac ALMNC-69.7）：清理提案的領域承接（合併、取代）重開後還在，接受時才能寫 MOC。
describe('membership transfers', () => {
  it('keeps membershipTransfers through save and load', () => {
    const membershipTransfers = [{ from: 'k/a.md', to: 'k/b.md' }]
    const saved = serializeItems([item({ proposals: [{ ...base, id: 'p1', kind: 'note', title: '取代', status: 'wait', membershipTransfers }] })])
    expect(parseItems(saved, NOW)[0].proposals[0]).toMatchObject({ membershipTransfers })
  })
})

// ── ALMNC-96.8（P08）：研究提案經實際的序列化／讀回。 ──
const QUARANTINE = 'researchQuarantineV1'
const publication = commanderPublication({ vaultIdentity: 'custom:/vault' }, 'pub', 'run-1', {
  steps: [noteStep('pub', 's1'), noteStep('pub', 's2', 'note.edit', { itemRevision: 2, conversationId: 7 })],
})
const researchItem = (stepId: string) => {
  const proposal = toResearchProposal(publication, stepId)
  return {
    id: publication.steps.find(step => step.id === stepId)!.collectItemId!, createdAt: NOW - 1000, state: 'ready' as const, source: 'ai' as const,
    input: { kind: 'text' as const, text: '', name: '指揮官研究提案' }, proposals: [{ ...proposal, status: 'wait' as const }],
  }
}
/** 模擬 store.json：存進去的值會過一次 JSON。 */
function jsonStorage(initial?: unknown) {
  const values = new Map<string, string>(initial === undefined ? [] : [[COLLECT_ITEMS_KEY, JSON.stringify(initial)]])
  const log: string[] = []
  const fail = { save: false }
  const storage: CollectStorage = {
    get: async key => values.has(key) ? JSON.parse(values.get(key)!) : undefined,
    set: async (key, value) => { log.push(`set:${key}`); values.set(key, JSON.stringify(value)) },
    save: async () => { if (fail.save) throw new Error('disk full'); log.push('save') },
  }
  return { storage, values, log, fail, read: <T,>(key: string) => (values.has(key) ? JSON.parse(values.get(key)!) : undefined) as T }
}

describe('研究提案的保存（ALMNC-96.8）', () => {
  it('research_metadata_survives_save_and_reload', async () => {
    const { storage } = jsonStorage()
    const items = [researchItem('s1'), researchItem('s2')]
    await saveItems(items, storage)
    const restored = await loadItems(NOW, storage)
    expect(restored.map(entry => entry.id)).toEqual(['research:pub:s1:r0', 'research:pub:s2:r2'])
    restored.forEach((entry, index) => {
      const [proposal] = entry.proposals
      expect(proposal.research).toEqual(items[index].proposals[0].research)
      expect(proposal.researchReview).toEqual(items[index].proposals[0].researchReview)
      expect(proposal.id).toBe(researchProposalId(entry.id))
      expect(proposal.status).toBe('wait')
    })
    expect(restored[1].proposals[0].conversationId).toBe(7)
    // 再存再讀一次內容不變。
    await saveItems(restored, storage)
    expect(await loadItems(NOW, storage)).toEqual(restored)
  })

  it('research_revision_id_is_namespaced_and_survives_reload', async () => {
    const harness = jsonStorage()
    await saveItems([researchItem('s2')], harness.storage)
    // 落到 store.json 的字串本身就帶命名空間 id 與版本。
    expect(harness.values.get(COLLECT_ITEMS_KEY)).toContain('"research:pub:s2:r2:proposal"')
    const [restored] = await loadItems(NOW, harness.storage)
    expect(restored.id).toBe('research:pub:s2:r2')
    expect(restored.proposals[0].id).toBe('research:pub:s2:r2:proposal')
    expect(restored.proposals[0].research).toMatchObject({ publicationId: 'pub', stepId: 's2', publicationRevision: 2 })
    // 版本號和 id 對不上的舊快照讀不回來。
    const raw = JSON.parse(harness.values.get(COLLECT_ITEMS_KEY)!)
    raw[0].proposals[0].research.publicationRevision = 1
    expect(parseItems(raw, NOW)).toEqual([])
  })

  const broken = (change: (proposal: Record<string, unknown>) => void, itemId?: string) => {
    const raw = JSON.parse(JSON.stringify(serializeItems([researchItem('s1')])[0]))
    change(raw.proposals[0])
    return itemId ? { ...raw, id: itemId } : raw
  }
  const cases: Array<[string, () => unknown]> = [
    ['未知版本', () => broken(p => { (p.research as Record<string, unknown>).version = 2 })],
    ['metadata 型別錯', () => broken(p => { (p.research as Record<string, unknown>).evidenceIds = 'e-note' })],
    ['metadata 消失', () => broken(p => { delete p.research })],
    ['metadata 與審核內容都消失', () => broken(p => { delete p.research; delete p.researchReview })],
    ['審核內容壞掉', () => broken(p => { p.researchReview = { version: 1 } })],
    ['提案 id 不是研究命名空間', () => broken(p => { p.id = 'plain' })],
    ['項目 id 不是研究命名空間', () => broken(() => {}, 'capture-1')],
    ['整則被改成別種提案', () => broken(p => { p.kind = 'task' })],
    ['多出檔案變更', () => broken(p => { p.edits = [{ path: 'a.md', baseContent: null, content: 'x', summary: 's' }] })],
  ]

  it.each(cases)('malformed_or_missing_research_metadata_quarantines_proposal：%s', async (_name, make) => {
    const bad = make() as { id: string, proposals: unknown[] }
    const { storage, read } = jsonStorage([bad, serializeItems([item()])[0]])
    const restored = await loadItems(NOW, storage)
    // 整則隔離：不能剝掉標記後變成普通提案。
    expect(restored.map(entry => entry.id)).toEqual(['c1'])
    const kept = read<Array<{ itemId: string, raw: { proposals: unknown[] }, hash: string, reason: string }>>(QUARANTINE)
    expect(kept).toHaveLength(1)
    expect(kept[0].itemId).toBe(bad.id)
    expect(kept[0].raw.proposals).toEqual(bad.proposals)
    expect(kept[0].hash).toBeTruthy()
    expect(kept[0].reason).toBeTruthy()
    expect(parseItems([bad], NOW)).toEqual([])
  })

  it('一般項目裡混進研究標記：只隔離那一則，其他照常', async () => {
    const raw = serializeItems([item()])[0] as unknown as { proposals: Array<Record<string, unknown>> }
    raw.proposals[0] = { ...raw.proposals[0], research: toResearchProposal(publication, 's1').research }
    const { storage, read } = jsonStorage([raw])
    const [restored] = await loadItems(NOW, storage)
    expect(restored.proposals.map(p => p.id)).toEqual(['p2'])
    expect(read<Array<{ raw: { proposals: Array<{ id: string }> } }>>(QUARANTINE)[0].raw.proposals.map(p => p.id)).toEqual(['p1'])
  })

  it('invalid_metadata_is_preserved_in_quarantine_before_cleanup', async () => {
    const bad = broken(p => { (p.research as Record<string, unknown>).version = 9 })
    const original = [bad, serializeItems([item()])[0]]
    const harness = jsonStorage(original)

    // 隔離資料保存失敗：不發布任何項目，原本的 collectItems 一個字都不動。
    harness.fail.save = true
    await expect(loadItems(NOW, harness.storage)).rejects.toBeInstanceOf(CollectQuarantineError)
    expect(harness.read(COLLECT_ITEMS_KEY)).toEqual(original)
    expect(harness.log.filter(entry => entry === `set:${COLLECT_ITEMS_KEY}`)).toEqual([])

    // 重試成功：先存隔離資料，才回傳清掉壞資料的清單；重複載入不會重複收。
    harness.fail.save = false
    harness.log.length = 0
    expect((await loadItems(NOW, harness.storage)).map(entry => entry.id)).toEqual(['c1'])
    expect(harness.log).toEqual([`set:${QUARANTINE}`, 'save'])
    await loadItems(NOW, harness.storage)
    expect(harness.read<unknown[]>(QUARANTINE)).toHaveLength(1)
  })

  it('沒有壞資料就不碰隔離區；既有的隔離資料看不懂也不覆蓋掉', async () => {
    const clean = jsonStorage(serializeItems([item()]))
    await loadItems(NOW, clean.storage)
    expect(clean.log).toEqual([])
    const odd = jsonStorage([broken(p => { delete p.research })])
    await odd.storage.set(QUARANTINE, { not: 'a list' })
    await loadItems(NOW, odd.storage)
    const kept = odd.read<Array<{ raw: unknown }>>(QUARANTINE)
    expect(kept).toHaveLength(2)
    expect(kept[0].raw).toEqual({ not: 'a list' })
  })
})

// ALMNC-90 回歸（ALMNC-96.9）：研究決策會立刻整批 persist()；萃取提案連回紀錄筆記的 related 不能在存檔時掉。
describe('Proposal.related 的保存（ALMNC-90）', () => {
  const related = { ...base, id: 'p1', kind: 'note' as const, title: '萃取', related: ['[[紀錄]]'], status: 'wait' as const }
  it('serialize_keeps_extraction_related_links', () => {
    const [saved] = serializeItems([item({ proposals: [related] })])
    expect(saved.proposals[0].related).toEqual(['[[紀錄]]'])
    expect(parseItems(JSON.parse(JSON.stringify([saved])), NOW)[0].proposals[0].related).toEqual(['[[紀錄]]'])
  })
  it('parseItems 保留檔案裡已有的 related', () => {
    const [restored] = parseItems([{ ...item(), proposals: [related] }], NOW)
    expect(restored.proposals[0].related).toEqual(['[[紀錄]]'])
  })
})
