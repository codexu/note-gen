import { describe, expect, it } from 'vitest'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { researchMocFixture } from './fixtures'
import { createResearchWorkspace } from './model'
import { projectResearchGraph } from './projection'
import { inspectResearchRoot } from './root'
import { researchNoteTargets, resolveFromSnapshot, resolveResearchNotes, type ResearchResolveDeps } from './scope'

const N = 'N-20261127-100000-ABCD'
const scope = { vaultIdentity: 'custom:/vault' }
const deps: ResearchResolveDeps = {
  workspace: async () => ({ path: '/vault', isCustom: true }),
  inspectRoot: async () => ({ status: 'ok', root: '/vault' }),
  index: async () => ({ ready: true, workspacePath: '/vault', rows: [{ id: N, kind: 'N', path: '30 筆記/新名稱.md' }] }),
  read: async () => `---\nid: ${N}\ntitle: 新名稱\ntype: knowledge\n---\n`,
}

const M = 'M-20261127-100000-ABCD'
const C = 'C-20261127-100000-ABCD'
const other = 'N-20261127-100000-WXYZ'

/** 以假的 index／檔案組出 deps，並記錄實際讀了哪些檔。 */
function vault(files: ReadonlyArray<{ id: string, path: string, title?: string, fileId?: string }>) {
  const reads: string[] = []
  const custom: ResearchResolveDeps = {
    ...deps,
    index: async () => ({ ready: true, workspacePath: '/vault', rows: files.map(file => ({ id: file.id, kind: 'N', path: file.path })) }),
    read: async path => {
      reads.push(path)
      const file = files.find(item => item.path === path)
      return file ? `---\nid: ${file.fileId ?? file.id}\n${file.title ? `title: ${file.title}\n` : ''}---\n` : null
    },
  }
  return { deps: custom, reads }
}

/** 真實呼叫順序：從 MOC 取 target → 解析 snapshot → 投影；呼叫端不先知道任何 N。 */
async function projectLink(link: string, custom: ResearchResolveDeps) {
  const moc = researchMocFixture(M, C, link)
  const snapshot = await resolveResearchNotes(scope, researchNoteTargets(moc), custom)
  return projectResearchGraph(createResearchWorkspace(scope, moc, 1), moc, resolveFromSnapshot(scope, snapshot))
}
const noteIdsOf = (graph: Awaited<ReturnType<typeof projectLink>>) => graph.nodes.filter(n => n.kind === 'note').map(n => n.noteId)

describe('research scope resolution', () => {
  it('foreign_workspace_cannot_resolve_note_from_current_id_index', async () => {
    const foreign = await resolveResearchNotes({ ...scope, vaultIdentity: 'custom:/foreign' }, [N], deps)
    expect(foreign.size).toBe(0)
    const notReady = await resolveResearchNotes(scope, [N], { ...deps, index: async () => ({ ready: false, workspacePath: '/vault', rows: [{ id: N, kind: 'N', path: 'x.md' }] }) })
    expect(notReady.size).toBe(0)
  })
  it('note_frontmatter_must_match_resolved_id', async () => {
    const bad = await resolveResearchNotes(scope, [N], { ...deps, read: async () => '---\nid: N-20261127-100000-WXYZ\n---\n' })
    expect(bad.size).toBe(0)
  })
  it('resolved_snapshot_is_scope_bound_and_projection_is_synchronous', async () => {
    expect(getSkillWorkspaceIdentity(await deps.workspace())).toBe(scope.vaultIdentity)
    const snapshot = await resolveResearchNotes(scope, [N], deps)
    expect(resolveFromSnapshot(scope, snapshot)(scope, N)?.id).toBe(N)
    expect(() => resolveFromSnapshot({ ...scope, vaultIdentity: 'custom:/other' }, snapshot)).toThrow('SCOPE_MISMATCH')
  })
  it('title_link_uses_indexed_id_without_same_name_impersonation', async () => {
    const snapshot = await resolveResearchNotes(scope, [N], deps)
    expect(resolveFromSnapshot(scope, snapshot)(scope, '新名稱')?.id).toBe(N)
    const other = 'N-20261127-100000-WXYZ'
    const replaced = await resolveResearchNotes(scope, [N], {
      ...deps,
      index: async () => ({ ready: true, workspacePath: '/vault', rows: [{ id: other, kind: 'N', path: '30 筆記/新名稱.md' }] }),
      read: async () => `---\nid: ${other}\ntitle: 新名稱\n---\n`,
    })
    expect(resolveFromSnapshot(scope, replaced)(scope, '新名稱')).toBeNull()
  })

  it('title_only_link_resolves_through_real_moc_flow_reading_only_needed_notes', async () => {
    const v = vault([{ id: N, path: '30 筆記/標題筆記.md' }, { id: other, path: '30 筆記/無關.md' }])
    const graph = await projectLink('標題筆記', v.deps)
    expect(noteIdsOf(graph)).toEqual([N])
    expect(graph.problems).toEqual([])
    expect(v.reads).toEqual(['30 筆記/標題筆記.md'])
  })

  it('duplicate_titles_across_index_are_ambiguous_even_when_one_id_is_requested', async () => {
    const v = vault([{ id: N, path: '30 筆記/同名.md' }, { id: other, path: '40 其他/同名.md' }])
    const graph = await projectLink('同名', v.deps)
    expect(noteIdsOf(graph)).toEqual([])
    expect(graph.problems).toContainEqual({ reason: 'missing-note', id: '同名' })
    expect(v.reads).toEqual([])
    const snapshot = await resolveResearchNotes(scope, [other, '同名'], v.deps)
    expect(resolveFromSnapshot(scope, snapshot)(scope, other)?.id).toBe(other)
    expect(resolveFromSnapshot(scope, snapshot)(scope, '同名')).toBeNull()
  })

  it('root_note_does_not_win_over_same_name_in_folder', async () => {
    const v = vault([{ id: N, path: '同名.md' }, { id: other, path: '40 其他/同名.md' }])
    const snapshot = await resolveResearchNotes(scope, [N, '同名'], v.deps)
    expect(resolveFromSnapshot(scope, snapshot)(scope, '同名')).toBeNull()
  })

  it('path_link_resolves_exact_note_among_same_names', async () => {
    const v = vault([{ id: N, path: '30 筆記/同名.md' }, { id: other, path: '40 其他/同名.md' }])
    expect(noteIdsOf(await projectLink('40 其他/同名', v.deps))).toEqual([other])
  })

  it('requested_note_cannot_impersonate_unrequested_title_target', async () => {
    // 允許集合只有 Y，而 MOC 的 [[同名]] 另有 X：不得因為只讀 Y 就把連結認成 Y。
    const v = vault([{ id: N, path: '30 筆記/同名.md' }, { id: other, path: '40 其他/同名.md' }])
    const snapshot = await resolveResearchNotes(scope, [other], v.deps)
    expect(resolveFromSnapshot(scope, snapshot)(scope, '同名')).toBeNull()
    // frontmatter title 不是連結目標，不能蓋過另一則筆記的檔名。
    const titled = vault([{ id: N, path: '30 筆記/目標.md', fileId: 'N-20261127-100000-QQQQ' }, { id: other, path: '30 筆記/Y.md', title: '目標' }])
    const second = await resolveResearchNotes(scope, [other, '目標'], titled.deps)
    expect(resolveFromSnapshot(scope, second)(scope, '目標')).toBeNull()
  })

  it('default_workspace_compares_index_with_absolute_root', async () => {
    const root = '/Users/x/Library/Application Support/app/article'
    const v = vault([{ id: N, path: '30 筆記/新名稱.md' }])
    const base = await v.deps.index()
    const snapshot = await resolveResearchNotes({ vaultIdentity: 'default:article' }, [N], {
      ...v.deps,
      workspace: async () => ({ path: 'article', isCustom: false }),
      inspectRoot: async () => ({ status: 'ok', root }),
      index: async () => ({ ...base, workspacePath: root }),
    })
    expect(snapshot.get(N)?.id).toBe(N)
  })

  it('unsafe_research_root_returns_empty_without_reading_index_or_files', async () => {
    for (const status of ['alias', 'unavailable', 'unsupported'] as const) {
      let touched = 0
      const snapshot = await resolveResearchNotes(scope, [N], {
        ...deps,
        inspectRoot: async () => ({ status }),
        index: async () => { touched++; return deps.index() },
        read: async path => { touched++; return deps.read(path) },
      })
      expect(snapshot.size).toBe(0)
      expect(snapshot.byTarget.size).toBe(0)
      expect(touched).toBe(0)
    }
  })

  it('research_root_adapter_calls_tauri_command_and_fails_closed', async () => {
    const calls: unknown[] = []
    const check = (reply: () => Promise<unknown>) => inspectResearchRoot({
      absoluteRoot: async () => '/vault',
      invoke: async (command, args) => { calls.push([command, args]); return reply() },
    })
    await expect(check(async () => ({ canonicalPath: '/vault', isSymlinkAlias: false }))).resolves.toEqual({ status: 'ok', root: '/vault' })
    expect(calls[0]).toEqual(['inspect_research_root', { path: '/vault' }])
    await expect(check(async () => ({ canonicalPath: '/real', isSymlinkAlias: true }))).resolves.toEqual({ status: 'alias' })
    await expect(check(async () => { throw 'RESEARCH_ROOT_UNAVAILABLE: gone' })).resolves.toEqual({ status: 'unavailable' })
    await expect(check(async () => { throw 'RESEARCH_ROOT_NOT_DIRECTORY' })).resolves.toEqual({ status: 'unavailable' })
    await expect(check(async () => { throw new Error('Command inspect_research_root not found') })).resolves.toEqual({ status: 'unsupported' })
    await expect(check(async () => undefined)).resolves.toEqual({ status: 'unsupported' })
    await expect(inspectResearchRoot({ absoluteRoot: async () => { throw new Error('no path api') }, invoke: async () => undefined })).resolves.toEqual({ status: 'unavailable' })
  })
})
