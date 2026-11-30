// ALMNC-96 併 dev V3 同步：研究提案、隔離區只存這台裝置。這裡是 App 端：舊的設定同步（V3 關著時 collectItems 整個 key 走它）、
// 收集 store 的同步寫入口，以及收集還沒就緒時 V3 同步不能把它當成「清空了」。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commanderPublication, noteStep, researchCollectItem } from '@/lib/research-map/proposal.test-data'

const env = vi.hoisted(() => ({
  values: new Map<string, string>(), failSave: false,
  remote: '' as string, uploaded: [] as string[], duringDownload: null as null | (() => void),
}))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => env.values.has(key) ? JSON.parse(env.values.get(key)!) : undefined,
      set: async (key: string, value: unknown) => { env.values.set(key, JSON.stringify(value)) },
      delete: async (key: string) => env.values.delete(key),
      entries: async () => [...env.values].map(([key, value]) => [key, JSON.parse(value)]),
      save: async () => { if (env.failSave) throw new Error('disk full') },
    }),
  },
}))
// ALMNC-102：研究資料存本機私有表（note.db），不在 store.json。
const privateDb = await vi.hoisted(async () => (await import('@/lib/research-map/local-storage.test-db')).createDeviceLocalTestDb())
vi.mock('@/db', () => ({ getDb: async () => privateDb.db, executeRecordTransaction: async () => { throw new Error('not used') } }))
vi.mock('@/lib/daily/note-io', () => ({
  noteExists: async () => false, readNote: async () => null, revealInFileTree: vi.fn(), writeNote: vi.fn(),
}))
vi.mock('@/lib/sync/cloud-folder', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/sync/cloud-folder')>(),
  cloudFolderDownload: async () => {
    env.duringDownload?.()
    return { content: env.remote, version: 'v1' }
  },
  cloudFolderUpload: async (_config: unknown, _path: string, content: string) => { env.uploaded.push(content); return true },
}))

const publication = commanderPublication({ vaultIdentity: 'custom:/vault' }, 'pub', 'run-1', { steps: [noteStep('pub', 's1')] })
const CARD = researchCollectItem(publication, 's1', Date.now())
const LATE = researchCollectItem(
  commanderPublication({ vaultIdentity: 'custom:/vault' }, 'late', 'run-2', { steps: [noteStep('late', 's1')] }), 's1', Date.now() + 1,
)
const THEIRS = researchCollectItem(
  commanderPublication({ vaultIdentity: 'custom:/vault' }, 'theirs', 'run-3', { steps: [noteStep('theirs', 's1')] }), 's1', Date.now(),
)
const plain = (id: string) => ({
  id, createdAt: Date.now(), state: 'ready' as const, input: { kind: 'text' as const, text: id },
  proposals: [{ id: `${id}-p`, kind: 'task' as const, title: id, body: '', due: '', time: '', tags: [], status: 'wait' as const }],
})
const QUARANTINE = [{ hash: 'h', reason: 'invalid-metadata', quarantinedAt: 1, itemId: 'research:x:s1:r0', raw: { secret: '研究原文' } }]
const stored = (key: string) => env.values.has(key) ? JSON.parse(env.values.get(key)!) : undefined
const storedIds = () => (stored('collectItems') as Array<{ id: string }>).map(item => item.id).sort()
const seed = (values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) env.values.set(key, JSON.stringify(value))
}

beforeEach(() => {
  env.values.clear()
  privateDb.clear()
  env.failSave = false
  env.uploaded = []
  env.duringDownload = null
  vi.resetModules()
})

describe('舊的設定同步（V3 同步關著）', () => {
  it('research_quarantine_stays_device_local', async () => {
    const { filterSyncData, mergeSyncData } = await import('@/config/sync-exclusions')
    const { resolveStoreKeySyncDomain } = await import('@/lib/almanac-sync/store-keys')
    const { PROPOSAL_STORE_KEYS } = await import('@/lib/almanac-sync/tables/proposals')
    const local = { researchQuarantineV1: QUARANTINE, theme: 'light' }
    for (const excludeSensitiveConfig of [true, false]) {
      expect(filterSyncData(local, { excludeSensitiveConfig })).toEqual({ theme: 'light' })
      const incoming: Record<string, unknown> = { researchQuarantineV1: [{ hash: 'other' }], theme: 'dark' }
      expect(mergeSyncData(local as Record<string, unknown>, incoming, { excludeSensitiveConfig }))
        .toEqual({ researchQuarantineV1: QUARANTINE, theme: 'dark' })
    }
    expect(resolveStoreKeySyncDomain('researchQuarantineV1')).toBeNull()
    expect(PROPOSAL_STORE_KEYS).not.toContain('researchQuarantineV1')
  })

  it('settings_sync_never_uploads_research_collect_items', async () => {
    seed({
      primaryBackupMethod: 'cloudFolder', cloudFolderSyncConfig: { path: '/cloud' },
      collectItems: [CARD, plain('capture-1')], researchQuarantineV1: QUARANTINE,
      proposalTrail: { [`collect:${CARD.id}:${CARD.proposals[0].id}`]: { discussion: { note: '研究再討論', at: 1 } }, 'collect:capture-1:capture-1-p': { conversationId: 1 } },
      workbenchAside: { [`collect:${CARD.id}:${CARD.proposals[0].id}`]: { at: 1, title: '研究先放著' } },
    })
    const { default: useSettingsSyncStore } = await import('./settingsSync')
    expect(await useSettingsSyncStore.getState().uploadSettings()).toBe(true)
    const [content] = env.uploaded
    expect(content).not.toContain('research')
    expect(JSON.parse(content).collectItems.map((item: { id: string }) => item.id)).toEqual(['capture-1'])
    expect(Object.keys(JSON.parse(content).proposalTrail)).toEqual(['collect:capture-1:capture-1-p'])
    expect(JSON.parse(content).workbenchAside).toEqual({})
  })

  it('settings_download_keeps_local_research_data_and_ignores_remote_research', async () => {
    const myKey = `collect:${CARD.id}:${CARD.proposals[0].id}`
    const theirKey = `collect:${THEIRS.id}:${THEIRS.proposals[0].id}`
    seed({
      primaryBackupMethod: 'cloudFolder', cloudFolderSyncConfig: { path: '/cloud' },
      collectItems: [CARD, plain('capture-old')], researchQuarantineV1: QUARANTINE,
      proposalTrail: { [myKey]: { discussion: { note: '本機研究再討論', at: 1 } } },
    })
    env.remote = JSON.stringify({
      collectItems: [THEIRS, plain('capture-remote')], researchQuarantineV1: [{ hash: 'other' }],
      proposalTrail: { [theirKey]: { discussion: { note: '別台的', at: 2 } } }, workbenchAside: { [theirKey]: { at: 2, title: '別台' } },
    })
    // 下載進行中，這台又送出一張研究卡：寫回時要看當下的值，不能用下載前讀到的舊清單。
    env.duringDownload = () => seed({ collectItems: [LATE, CARD, plain('capture-old')] })
    const { default: useSettingsSyncStore } = await import('./settingsSync')
    expect(await useSettingsSyncStore.getState().downloadSettings()).toBe(true)

    expect(storedIds()).toEqual(['capture-remote', CARD.id, LATE.id].sort())
    expect(stored('researchQuarantineV1')).toEqual(QUARANTINE)
    expect(stored('proposalTrail')).toEqual({ [myKey]: { discussion: { note: '本機研究再討論', at: 1 } } })
    expect(stored('workbenchAside')).toEqual({})
  })

  it('replacing_settings_wholesale_keeps_local_research_data', async () => {
    // 平台切換、自架切換與還原是「整份換掉、遠端沒有的 key 刪掉」：研究資料不能跟著被刪或蓋掉。
    const { deleteSyncedSetting, writeSyncedSetting } = await import('@/config/sync-exclusions')
    const { Store } = await import('@tauri-apps/plugin-store')
    const store = await Store.load('store.json')
    seed({ collectItems: [CARD, plain('capture-1')], workbenchAside: { 'source:a': { at: 1, title: 'x' } } })
    await deleteSyncedSetting(store, 'collectItems')
    await deleteSyncedSetting(store, 'workbenchAside')
    expect(storedIds()).toEqual([CARD.id])
    expect(env.values.has('workbenchAside')).toBe(false)
    await writeSyncedSetting(store, 'collectItems', [plain('capture-remote'), THEIRS])
    expect(storedIds()).toEqual(['capture-remote', CARD.id].sort())
    await writeSyncedSetting(store, 'theme', 'dark')
    expect(stored('theme')).toBe('dark')
  })
})

describe('研究資料的判斷', () => {
  it('device_local_detection_matches_the_research_proposal_adapter', async () => {
    // config/sync-exclusions 為了打包大小沒有 import proposal-adapter，自己寫了一份判斷；兩邊要永遠一致。
    const { isResearchCardKey, isResearchCollectItem } = await import('@/config/sync-exclusions')
    const { isResearchProposal, researchProposalKey } = await import('@/lib/research-map/proposal-adapter')
    const [real] = CARD.proposals
    const base = plain('capture-1').proposals[0]
    for (const proposal of [real, base, { ...base, id: real.id }, { ...base, research: real.research }, { ...base, researchReview: real.researchReview }]) {
      for (const itemId of ['capture-1', CARD.id]) {
        expect(isResearchCollectItem({ id: itemId, proposals: [proposal] })).toBe(isResearchProposal(proposal, itemId))
      }
    }
    expect(isResearchCardKey(researchProposalKey(CARD.id))).toBe(true)
    expect(isResearchCardKey('collect:capture-1:capture-1-p')).toBe(false)
  })
})

describe('平台切換的設定快照', () => {
  it('settings_snapshot_ignores_a_list_that_only_holds_research_cards', async () => {
    // 平台切換寫回後會重讀比對：遠端沒有 collectItems、本機只剩研究卡，兩邊的快照要一樣，不能誤判成「切換期間被改過」。
    const { normalizeSettingsSnapshot } = await import('@/lib/sync/settings-snapshot')
    const before = normalizeSettingsSnapshot({ theme: 'light' }, {})
    expect(normalizeSettingsSnapshot({ theme: 'light', collectItems: [CARD], proposalTrail: {}, workbenchAside: {} }, {})).toEqual(before)
    expect(normalizeSettingsSnapshot({ theme: 'light', collectItems: [CARD, plain('capture-1')] }, {}).collectItems)
      .toEqual([expect.objectContaining({ id: 'capture-1' })])
  })
})

describe('收集 store 的 V3 同步入口', () => {
  it('store_apply_sync_never_deletes_overwrites_or_imports_research_items', async () => {
    const { default: useCollectStore } = await import('./collect')
    await useCollectStore.getState().hydrate()
    useCollectStore.setState({ items: [structuredClone(CARD), plain('capture-1')] as never })
    await useCollectStore.getState().applySync({
      upserts: [THEIRS, { ...plain(CARD.id), createdAt: 1 }, plain('capture-2')] as never,
      deletes: [CARD.id, 'capture-1'],
    })
    const items = useCollectStore.getState().items
    expect(items.map(item => item.id).sort()).toEqual(['capture-2', CARD.id].sort())
    expect(items.find(item => item.id === CARD.id)).toEqual(CARD)
    // 立刻存掉：不留 300 ms 的延遲存檔給下一個測試（晚到的寫入會蓋掉它放好的壞資料）。
    await useCollectStore.getState().persist()
  })

  it('unready_collect_store_stops_sync_instead_of_reporting_an_empty_list', async () => {
    // 隔離區存不進去時收集保持未就緒、清單是空的；同步如果照讀，會把「空清單」當成這台刪光了，墓碑傳到別台。
    const bad = { ...structuredClone(CARD), proposals: [{ ...CARD.proposals[0], research: { ...CARD.proposals[0].research!, version: 2 } }] }
    seed({ collectItems: [bad, plain('capture-1')] })
    env.failSave = true
    const { appProposalsAccess } = await import('@/lib/almanac-sync/tables/app')
    await expect(appProposalsAccess.load()).rejects.toThrow('COLLECT_NOT_READY')
  })
})
