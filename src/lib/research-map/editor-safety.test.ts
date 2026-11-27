import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  scope: 'vault', root: '/vault', open: false, queued: false, active: '', tabs: [] as string[],
  locked: false, symlink: false, unlock: vi.fn(), mark: vi.fn(), prepare: vi.fn(async () => true),
}))
vi.mock('./scope', () => ({ currentResearchScope: async () => ({ vaultIdentity: state.scope }) }))
vi.mock('@/lib/organize/vault-io', () => ({ currentWorkspaceIdentity: async () => state.scope, inspectNote: async () => { if (state.symlink) throw new Error('CONFLICT'); return null } }))
vi.mock('@/lib/editor-windows', () => ({ hasEditorWindowForPaths: async () => state.open }))
vi.mock('@/stores/article', () => ({ default: { getState: () => ({ activeFilePath: state.active, openTabs: state.tabs.map(path => ({ path })), aiGeneratingFilePath: '' }) } }))
vi.mock('@/lib/editor-deactivation', () => ({
  getCurrentEditorWorkspaceRoot: async () => state.root,
  editorPathsCouldReferToSameFile: (a: string, b: string) => a === b,
  lockEditorPathsForMutation: () => state.locked ? null : state.unlock,
  prepareActiveEditorPathMutationDurably: state.prepare,
  markEditorPathMutation: state.mark,
  runEditorPathWriteTransaction: async (_path: string, fn: (context: { hasQueuedSave: () => boolean }) => Promise<boolean>) => fn({ hasQueuedSave: () => state.queued }),
}))
import { markResearchEditorMutation, withResearchEditorMutation } from './editor-safety'

beforeEach(() => {
  vi.unstubAllGlobals()
  state.scope = 'vault'; state.root = '/vault'; state.open = false; state.queued = false
  state.active = ''; state.tabs = []; state.locked = false; state.symlink = false
  state.unlock.mockClear(); state.mark.mockClear(); state.prepare.mockClear()
})

describe('withResearchEditorMutation', () => {
  it('independent_editor_window_blocks_research_publication', async () => {
    state.open = true
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('EditorBusy')
    expect(write).not.toHaveBeenCalled()
    expect(state.unlock).not.toHaveBeenCalled()
  })

  it('separate_editor_cannot_publish_on_its_own_webview', async () => {
    vi.stubGlobal('window', { location: { pathname: '/editor-window' } })
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('EditorBusy')
    expect(write).not.toHaveBeenCalled()
  })

  it('open_editor_unsaved_change_causes_conflict_without_overwrite', async () => {
    state.tabs = ['notes/a.md']
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('EditorBusy')
    expect(write).not.toHaveBeenCalled()
  })

  it('symlink_or_workspace_switch_prevents_write', async () => {
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'other' }, ['notes/a.md'], write)).rejects.toThrow('SCOPE_MISMATCH')
    state.symlink = true
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('CONFLICT')
    expect(write).not.toHaveBeenCalled()
  })

  it('workspace_switch_after_editor_prepare_prevents_write', async () => {
    state.prepare.mockImplementationOnce(async () => { state.scope = 'other'; return true })
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('SCOPE_MISMATCH')
    expect(write).not.toHaveBeenCalled()
    expect(state.unlock).toHaveBeenCalledOnce()
  })

  it('editor_window_opening_during_publication_is_blocked_by_lock', async () => {
    state.prepare.mockImplementationOnce(async () => { state.open = true; return true })
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('EditorBusy')
    expect(write).not.toHaveBeenCalled()
    expect(state.unlock).toHaveBeenCalledOnce()
  })

  it('queued_save_prevents_write_and_unlocks', async () => {
    state.queued = true
    const write = vi.fn(async () => undefined)
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], write)).rejects.toThrow('EditorBusy')
    expect(write).not.toHaveBeenCalled()
    expect(state.unlock).toHaveBeenCalledOnce()
  })

  it('explicit_mark_survives_downstream_failure', async () => {
    const writeAndRecord = vi.fn(async () => {
      markResearchEditorMutation('notes/a.md', '/vault')
      throw new Error('OPS_RECORD_FAILED')
    })
    await expect(withResearchEditorMutation({ vaultIdentity: 'vault' }, ['notes/a.md'], writeAndRecord)).rejects.toThrow('OPS_RECORD_FAILED')
    expect(state.mark).toHaveBeenCalledWith('notes/a.md', '/vault')
    expect(state.unlock).toHaveBeenCalledOnce()
  })
})
