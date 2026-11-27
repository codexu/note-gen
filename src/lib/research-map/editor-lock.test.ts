// ALMNC-96.9（P09）：用真的 editor path lock 和真的 openEditorWindow 驗證「發表期間開不了獨立編輯視窗」。
// 假的只有邊界：Tauri 視窗／store／fs、筆記庫身分與主視窗分頁。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ created: [] as string[] }))
vi.mock('@/lib/check', () => ({ checkIsTauri: () => true }))
vi.mock('@/lib/workspace', () => ({
  getWorkspacePath: async () => ({ path: '/vault', isCustom: true }),
  getDefaultArticleAbsolutePath: async (path: string) => `/app/article/${path}`,
  isAbsoluteFsPath: (path: string) => path.startsWith('/'),
}))
vi.mock('@tauri-apps/api/path', () => ({ join: async (...parts: string[]) => parts.join('/') }))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: async () => true }))
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: async () => ({ values: async () => [], get: async () => undefined, set: async () => undefined, delete: async () => undefined, save: async () => undefined }) },
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getAllWebviewWindows: async () => [],
  WebviewWindow: class {
    constructor(label: string) { fake.created.push(label) }
    once(event: string, handler: () => void) {
      if (event === 'tauri://created') queueMicrotask(handler)
      return Promise.resolve(() => undefined)
    }
  },
}))
vi.mock('./scope', () => ({ currentResearchScope: async () => ({ vaultIdentity: 'vault' }) }))
vi.mock('@/lib/organize/vault-io', () => ({ currentWorkspaceIdentity: async () => 'vault', inspectNote: async () => null }))
vi.mock('@/stores/article', () => ({ default: { getState: () => ({ activeFilePath: '', openTabs: [], aiGeneratingFilePath: '' }) } }))
vi.mock('@/stores/setting', () => ({ default: { getState: () => ({ workspacePath: '/vault' }) } }))
vi.mock('@/stores/editor-reading', () => ({ readingKey: () => '', useEditorReadingStore: { getState: () => ({ readOnlyFiles: {} }) } }))

import { registerEditorPathWriteTransactionRunner } from '@/lib/editor-deactivation'
import { openEditorWindow } from '@/lib/editor-windows'
import { withResearchEditorMutation } from './editor-safety'

const tab = (path: string) => ({ id: path, path, name: path, isFolder: false })
const scope = { vaultIdentity: 'vault' }

beforeEach(() => {
  fake.created.length = 0
  registerEditorPathWriteTransactionRunner((_path, transaction) => transaction({ hasQueuedSave: () => false }))
})

describe('research publication editor lock', () => {
  it('editor_window_opening_during_publication_is_blocked_by_lock', async () => {
    await withResearchEditorMutation(scope, ['notes/a.md'], async () => {
      expect(await openEditorWindow(tab('notes/a.md'))).toBe(false)
      // 大小寫不同在 macOS 是同一個檔。
      expect(await openEditorWindow(tab('Notes/A.md'))).toBe(false)
      expect(fake.created).toEqual([])
    })
    expect(await openEditorWindow(tab('notes/a.md'))).toBe(true)
    expect(fake.created).toHaveLength(1)
  })

  it('failed_publication_releases_the_lock', async () => {
    await expect(withResearchEditorMutation(scope, ['notes/a.md'], async () => { throw new Error('WRITE_FAILED') })).rejects.toThrow('WRITE_FAILED')
    expect(await openEditorWindow(tab('notes/a.md'))).toBe(true)
  })

  it('second_publication_of_a_locked_path_is_busy', async () => {
    await withResearchEditorMutation(scope, ['notes/a.md'], async () => {
      await expect(withResearchEditorMutation(scope, ['notes/a.md'], async () => undefined)).rejects.toThrow('EditorBusy')
    })
  })
})
