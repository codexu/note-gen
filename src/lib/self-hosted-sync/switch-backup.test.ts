// ALMNC-96.2（R4）回歸：native 錯誤加上穩定前綴後，switch-backup 原有的原句 includes 判斷仍成立。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hashBytes } from './blob'

const NATIVE = 'RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.'
const { executeRecordTransaction, files, settings } = vi.hoisted(() => ({
  executeRecordTransaction: vi.fn(), files: new Map<string, Uint8Array>(), settings: new Map<string, unknown>(),
}))

vi.mock('@/db', () => ({ executeRecordTransaction, getDb: async () => ({ select: async () => [] }) }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: async () => '/app', dirname: async (path: string) => path, join: async (...parts: string[]) => parts.join('/'),
}))
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 1 }, exists: async () => false, mkdir: async () => {}, readDir: async () => [], writeFile: async () => {},
  readFile: async (path: string) => files.get(path)!,
}))
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: async () => ({
  get: async (key: string) => settings.get(key),
  set: async (key: string, value: unknown) => { settings.set(key, value) },
  delete: async (key: string) => settings.delete(key),
  entries: async () => [...settings],
  save: async () => {},
}) } }))

import { restoreSelfHostedSwitchBackup } from './switch-backup'

const backup = 'self-hosted-switch-backups/1-aa'
const safety = 'self-hosted-switch-backups/2-bb'

async function restore() {
  return restoreSelfHostedSwitchBackup(backup, safety, () => {}, () => {})
}

describe('restoreSelfHostedSwitchBackup 對 native 交易錯誤的分類', () => {
  beforeEach(async () => {
    executeRecordTransaction.mockReset()
    const personal = new TextEncoder().encode(JSON.stringify({ tables: {}, settings: {} }))
    const manifest = new TextEncoder().encode(JSON.stringify({
      version: 2, profileId: 'p', serverUrl: 'https://example.test', fingerprint: 'f',
      libraries: [{ workspaceId: null, localRoot: '/library' }], files: [], directories: [], personalHash: await hashBytes(personal),
    }))
    for (const path of [backup, safety]) {
      files.set(`${path}/manifest.json`, manifest)
      files.set(`${path}/personal-data.json`, personal)
    }
  })

  it.each([
    ['Tauri 字串拒絕', NATIVE],
    ['Error 物件', new Error(NATIVE)],
  ])('帶前綴的 expectedRows 錯誤（%s）仍轉成 SYNC_SWITCH_RECOVERY_CHANGED', async (_name, error) => {
    executeRecordTransaction.mockRejectedValue(error)
    await expect(restore()).rejects.toThrow('SYNC_SWITCH_RECOVERY_CHANGED')
    expect(executeRecordTransaction).toHaveBeenCalledOnce()
  })

  it('其他錯誤原樣拋出', async () => {
    executeRecordTransaction.mockRejectedValue('database is locked')
    await expect(restore()).rejects.toBe('database is locked')
  })
})

describe('restoreSelfHostedSwitchBackup 還原設定', () => {
  it('restore_keeps_research_data_that_the_backup_does_not_have', async () => {
    // ALMNC-96：研究提案只存本機、跟著現在的研究 journal；整份還原設定不能把它刪掉或換回備份裡的清單。
    const card = { id: 'research:pub:s1:r0', createdAt: 2, proposals: [] }
    const personal = new TextEncoder().encode(JSON.stringify({ tables: {}, settings: { theme: 'dark' } }))
    const manifest = new TextEncoder().encode(JSON.stringify({
      version: 2, profileId: 'p', serverUrl: 'https://example.test', fingerprint: 'f',
      libraries: [{ workspaceId: null, localRoot: '/library' }], files: [], directories: [], personalHash: await hashBytes(personal),
    }))
    for (const path of [backup, safety]) {
      files.set(`${path}/manifest.json`, manifest)
      files.set(`${path}/personal-data.json`, personal)
    }
    executeRecordTransaction.mockReset()
    settings.clear()
    settings.set('collectItems', [{ id: 'capture-1', createdAt: 1, proposals: [] }, card])

    await restore()

    expect(settings.get('collectItems')).toEqual([card])
    expect(settings.get('theme')).toBe('dark')
  })
})
