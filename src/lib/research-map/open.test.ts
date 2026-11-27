// ALMNC-96.3（P03）：研究圖只用 N 編號開原筆記。
import { describe, expect, it, vi } from 'vitest'
import { openResearchNote, type ResearchOpenDeps } from './open'
import { N, SCOPE } from './load.test-data'
import type { ResolvedResearchNote } from './types'

const note: ResolvedResearchNote = { id: N, path: '30 筆記/新名稱.md', title: '新名稱', contentHash: 'h' }

function setup(over: Partial<ResearchOpenDeps> = {}) {
  let active = ''
  const deps = {
    resolve: vi.fn(async () => Object.assign(new Map([[N, note]]), { vaultIdentity: SCOPE.vaultIdentity, byTarget: new Map() })),
    reveal: vi.fn(async () => {}),
    setActiveFilePath: vi.fn(async (path: string) => { active = path }),
    activeFilePath: () => active,
    showEditor: vi.fn(),
    currentScope: vi.fn(async () => SCOPE),
    ...over,
  }
  return deps
}

describe('openResearchNote', () => {
  it('以 N 重新解析目前路徑，開檔時禁止建立新檔，確認開到才回編輯器', async () => {
    const deps = setup()
    await expect(openResearchNote(SCOPE, N, deps)).resolves.toBe('opened')
    expect(deps.resolve).toHaveBeenCalledWith(SCOPE, [N])
    expect(deps.reveal).toHaveBeenCalledWith(note.path)
    expect(deps.setActiveFilePath).toHaveBeenCalledWith(note.path, true, { createIfMissing: false })
    expect(deps.showEditor).toHaveBeenCalledOnce()
  })

  it('解析不到時不碰檔案樹也不開檔', async () => {
    const deps = setup({ resolve: vi.fn(async () => Object.assign(new Map(), { vaultIdentity: SCOPE.vaultIdentity, byTarget: new Map() })) })
    await expect(openResearchNote(SCOPE, N, deps)).resolves.toBe('not-found')
    expect(deps.reveal).not.toHaveBeenCalled()
    expect(deps.setActiveFilePath).not.toHaveBeenCalled()
    expect(deps.showEditor).not.toHaveBeenCalled()
  })

  it('編輯器沒有切到那個檔案就不假裝成功', async () => {
    const deps = setup({ setActiveFilePath: vi.fn(async () => {}) })
    await expect(openResearchNote(SCOPE, N, deps)).resolves.toBe('failed')
    expect(deps.showEditor).not.toHaveBeenCalled()
  })

  it.each(['resolve', 'reveal', 'setActiveFilePath'] as const)('%s 丟例外時回報失敗', async step => {
    const deps = setup({ [step]: vi.fn(async () => { throw new Error('io') }) })
    await expect(openResearchNote(SCOPE, N, deps)).resolves.toBe('failed')
    expect(deps.showEditor).not.toHaveBeenCalled()
  })

  describe('open_note_stops_when_the_user_leaves_during_any_await（審查 4，P03-AC2）', () => {
    /** 在指定步驟進行中讓使用者離開或換筆記庫。 */
    function leaving(step: 'reveal' | 'setActiveFilePath', change: 'domain' | 'vault') {
      let wanted = true
      let vault = SCOPE.vaultIdentity
      let active = ''
      const leave = () => { if (change === 'domain') wanted = false; else vault = 'custom:/other' }
      const deps = setup({
        reveal: vi.fn(async () => { if (step === 'reveal') leave() }),
        setActiveFilePath: vi.fn(async (path: string) => { active = path; if (step === 'setActiveFilePath') leave() }),
        activeFilePath: () => active,
        currentScope: vi.fn(async () => ({ vaultIdentity: vault })),
      })
      return { deps, run: () => openResearchNote(SCOPE, N, deps, () => wanted) }
    }

    it.each(['domain', 'vault'] as const)('reveal 途中離開（%s）：不開舊路徑、不搶畫面', async change => {
      const { deps, run } = leaving('reveal', change)

      await expect(run()).resolves.toBe('cancelled')

      expect(deps.setActiveFilePath).not.toHaveBeenCalled()
      expect(deps.showEditor).not.toHaveBeenCalled()
    })

    it.each(['domain', 'vault'] as const)('開檔途中離開（%s）：不切回編輯器', async change => {
      const { deps, run } = leaving('setActiveFilePath', change)

      await expect(run()).resolves.toBe('cancelled')

      expect(deps.showEditor).not.toHaveBeenCalled()
    })

    it('解析完才發現筆記庫換了：連檔案樹都不碰', async () => {
      const deps = setup({ currentScope: vi.fn(async () => ({ vaultIdentity: 'custom:/other' })) })

      await expect(openResearchNote(SCOPE, N, deps)).resolves.toBe('cancelled')

      expect(deps.reveal).not.toHaveBeenCalled()
      expect(deps.setActiveFilePath).not.toHaveBeenCalled()
    })
  })

  it('解析途中使用者已離開研究圖就不搶走畫面', async () => {
    const deps = setup()
    await expect(openResearchNote(SCOPE, N, deps, () => false)).resolves.toBe('cancelled')
    expect(deps.reveal).not.toHaveBeenCalled()
    expect(deps.setActiveFilePath).not.toHaveBeenCalled()
  })
})
