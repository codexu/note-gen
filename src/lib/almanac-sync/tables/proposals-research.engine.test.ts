// ALMNC-96 併 dev V3 同步：研究 journal 只在本機 SQLite、第一版不納入同步，所以研究提案和它的紀錄一律只存這台裝置。
// 兩份 node:sqlite＋記憶體遠端，用正式的同步引擎與 createProposalsTable；研究卡用結構完整的真卡。
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { researchCollectItem, commanderPublication, noteStep } from '@/lib/research-map/proposal.test-data'
import { researchProposalKey } from '@/lib/research-map/proposal-adapter'
import { runAlmanacSync } from '../engine'
import { createMemoryRemote } from '../remote-memory'
import { ALMANAC_ACCOUNT_ROOT } from '../remote'
import { recordAlias } from '../aliases'
import { initAlmanacSyncTables, type AlmanacSqlDb, type SqlValue } from '../sql'
import { saveBases } from '../base'
import { buildRowBase } from '../merge'
import { AGENT_ALIAS_TABLE } from './crew'
import { createProposalsTable, type ProposalsAccess, type ProposalsChange, type ProposalsSnapshot, type SyncCollectItem } from './proposals'

type Bindings = Record<string, SqlValue>
interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): { all(bindings: Bindings): unknown[]; run(bindings: Bindings): { changes: number } }
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => SqliteDb }
const bind = (values: SqlValue[] = []) => Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]))

const PATH = `${ALMANAC_ACCOUNT_ROOT}/proposals.json`

/** 一台裝置的研究卡：每台的 publication id 不同。decided＝已處理（dev 的墓碑防護只保護還在等決定的項目）。 */
function researchItem(publicationId: string, status: 'wait' | 'ok' = 'wait') {
  const publication = commanderPublication({ vaultIdentity: 'custom:/vault' }, publicationId, `run-${publicationId}`, {
    steps: [noteStep(publicationId, 's1')],
  })
  const item = researchCollectItem(publication, 's1')
  item.proposals[0].status = status
  return item as unknown as SyncCollectItem
}

const plainItem = (id: string, status: 'wait' | 'ok' = 'wait'): SyncCollectItem => ({
  id, createdAt: 2000, state: 'ready', input: { kind: 'text', text: `原文 ${id}` }, proposals: [{ id: `${id}-p`, status, kind: 'task', title: id }],
})

/** 記錄 access.apply 收到的每一次變動，才看得出同步有沒有「想」刪或匯入研究資料。 */
function memoryProposals() {
  const state: Required<ProposalsSnapshot> = { items: [], trail: {}, weeklySent: [], cleanup: [], aside: {}, awaiting: {}, awaitingRemote: {} }
  const applied: ProposalsChange[] = []
  const access: ProposalsAccess = {
    async load() {
      return JSON.parse(JSON.stringify(state)) as ProposalsSnapshot
    },
    async apply(change) {
      applied.push(JSON.parse(JSON.stringify(change)) as ProposalsChange)
      const incoming = new Map(change.items.upserts.map(item => [item.id, item]))
      state.items = [
        ...state.items.filter(item => !change.items.deletes.includes(item.id)).map(item => incoming.get(item.id) ?? item),
        ...change.items.upserts.filter(item => !state.items.some(existing => existing.id === item.id)),
      ]
      Object.assign(state.trail, change.trail.upserts)
      for (const key of change.trail.deletes) delete state.trail[key]
      Object.assign(state.aside, change.aside?.upserts ?? {})
      for (const key of change.aside?.deletes ?? []) delete state.aside[key]
    },
  }
  return { state, applied, access }
}

function createDevice(deviceId: string) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('create table conversations (id integer primary key autoincrement, syncId text unique, title text)')
  const db: AlmanacSqlDb = {
    async execute(sql, values) { return sqlite.prepare(sql).run(bind(values)) },
    async select<T>(sql: string, values?: SqlValue[]) { return sqlite.prepare(sql).all(bind(values)) as T },
  }
  const proposals = memoryProposals()
  return { deviceId, db, state: proposals.state, applied: proposals.applied, tables: [createProposalsTable(proposals.access)] }
}

type Device = ReturnType<typeof createDevice>

function harness() {
  const remote = createMemoryRemote()
  let now = 1_764_000_000_000
  const clock = () => (now += 1_000)
  const a = createDevice('dev-a')
  const b = createDevice('dev-b')
  const sync = (device: Device) => runAlmanacSync({
    db: device.db, deviceId: device.deviceId, deviceName: device.deviceId, now: clock,
    remotes: { account: remote, library: remote }, libraryScope: '/vault', tables: device.tables,
  })
  const remoteContent = () => remote.files.get(PATH)?.content ?? ''
  const remoteFile = () => JSON.parse(remoteContent()) as { rows: Record<string, unknown>; deleted: Record<string, unknown> }
  /** 模擬別台（沒有研究隔離的版本）寫上去的同步檔。 */
  const seedRemote = async (rows: Record<string, Record<string, unknown>>, deleted: string[] = []) => {
    const current = await remote.read(PATH)
    const previous = current ? JSON.parse(current.content) : { rows: {}, deleted: {} }
    const at = clock()
    await remote.write(PATH, JSON.stringify({
      format: 'almanac-v3-sync', table: 'proposals', version: 1, updatedAt: at, updatedBy: 'dev-old',
      rows: { ...previous.rows, ...Object.fromEntries(Object.entries(rows).map(([key, v]) => [key, { v, u: at, d: 'dev-old' }])) },
      deleted: { ...previous.deleted, ...Object.fromEntries(deleted.map(key => [key, { deletedAt: at, deviceId: 'dev-old' }])) },
    }), { version: current?.version ?? null })
  }
  return { a, b, sync, remote, remoteContent, remoteFile, seedRemote, clock }
}

const ids = (device: Device) => device.state.items.map(item => item.id).sort()

describe('研究提案不經 V3 同步', () => {
  it('research_collect_items_are_never_pushed_to_sync', async () => {
    const { a, b, sync, remoteContent, remoteFile } = harness()
    const card = researchItem('pub-a')
    const key = researchProposalKey(card.id)
    // 命名空間 id 被換掉、只剩提案上的研究記號，一樣算研究項目。
    const marked = { ...researchItem('pub-marked'), id: 'capture-marked' }
    a.state.items = [card, marked, plainItem('capture-1')]
    a.state.trail = {
      [key]: { discussion: { note: '研究卡再討論的說明', at: 10 } },
      'collect:capture-1:capture-1-p': { discussion: { note: '一般再討論', at: 10 } },
      'collect:capture-0:p': { supersededBy: key },
    }
    a.state.aside = { [key]: { at: 10, title: '研究卡先放著' }, 'source:src_1': { at: 10, title: '一般先放著' } }

    await sync(a)
    await sync(b)
    card.proposals[0].status = 'ok'
    await sync(a)

    expect(Object.keys(remoteFile().rows).sort()).toEqual(['aside:source:src_1', 'item:capture-1', 'trail:collect:capture-1:capture-1-p'])
    expect(remoteFile().deleted).toEqual({})
    expect(remoteContent()).not.toContain('research')
    expect(remoteContent()).not.toContain('步行與心血管風險')
    expect(ids(b)).toEqual(['capture-1'])
    expect(Object.keys(b.state.aside)).toEqual(['source:src_1'])
    // 這台自己的研究資料原樣留著。
    expect(ids(a)).toEqual(['capture-1', 'capture-marked', card.id].sort())
    expect(Object.keys(a.state.trail)).toHaveLength(3)
    expect(Object.keys(a.state.aside)).toHaveLength(2)
  })

  it('incoming_sync_never_deletes_or_imports_research_items', async () => {
    const { a, sync, seedRemote } = harness()
    const mine = researchItem('pub-a', 'ok')
    const myKey = researchProposalKey(mine.id)
    a.state.items = [mine, plainItem('capture-1')]
    a.state.trail = { [myKey]: { discussion: { note: '本機的再討論', at: 10 } } }
    a.state.aside = { [myKey]: { at: 10, title: '本機先放著' } }
    await sync(a)

    const theirs = researchItem('pub-old')
    const theirKey = researchProposalKey(theirs.id)
    await seedRemote({
      [`item:${theirs.id}`]: theirs as unknown as Record<string, unknown>,
      'item:capture-marked': { ...researchItem('pub-old-2'), id: 'capture-marked' } as unknown as Record<string, unknown>,
      [`trail:${theirKey}`]: { discussion: { note: '別台的再討論', at: 20 } },
      'trail:collect:capture-0:p': { supersededBy: theirKey },
      [`aside:${theirKey}`]: { at: 20, title: '別台先放著' },
      'item:capture-2': plainItem('capture-2') as unknown as Record<string, unknown>,
    }, [`item:${mine.id}`, `trail:${myKey}`, `aside:${myKey}`])
    await sync(a)
    await sync(a)

    expect(ids(a)).toEqual(['capture-1', 'capture-2', mine.id].sort())
    expect(a.state.items.find(item => item.id === mine.id)).toEqual(mine)
    expect(a.state.trail).toEqual({ [myKey]: { discussion: { note: '本機的再討論', at: 10 } } })
    expect(Object.keys(a.state.aside)).toEqual([myKey])
    expect(JSON.stringify(a.applied)).not.toContain('research')
  })

  it('earlier_synced_research_rows_are_forgotten_without_tombstones', async () => {
    // 基準裡還記著研究列（沒有隔離的版本同步過）：不能因為「基準有、讀不到」就推斷這台刪了它。
    const { a, sync, seedRemote, remoteFile } = harness()
    const card = researchItem('pub-a')
    a.state.items = [card]
    await seedRemote({ [`item:${card.id}`]: card as unknown as Record<string, unknown> })
    await initAlmanacSyncTables(a.db)
    await saveBases(a.db, 'account', 'proposals', { [`item:${card.id}`]: buildRowBase(card as unknown as Record<string, unknown>) }, [], 1)

    await sync(a)
    await sync(a)

    expect(remoteFile().deleted).toEqual({})
    expect(ids(a)).toEqual([card.id])
  })

  it('crew_alias_rewrite_never_touches_research_cards', async () => {
    // 研究卡的起草者必須和 journal 的作者一致；改寫別名會讓下次載入把整張卡丟進隔離區。
    const { a, sync, clock } = harness()
    await recordAlias(a.db, AGENT_ALIAS_TABLE, 'mia', 'dev-b-commander', clock())
    const card = researchItem('pub-a')
    a.state.items = [card, { ...plainItem('capture-1'), proposals: [{ id: 'p', status: 'wait', drafter: { role: 'commander', agentId: 'mia' } }] }]

    await sync(a)

    expect(a.state.items.find(item => item.id === card.id)).toEqual(card)
    expect(a.state.items.find(item => item.id === 'capture-1')!.proposals[0].drafter).toEqual({ role: 'commander', agentId: 'dev-b-commander' })
  })
})
