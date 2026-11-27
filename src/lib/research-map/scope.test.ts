import { describe, expect, it } from 'vitest'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { resolveFromSnapshot, resolveResearchNotes, type ResearchResolveDeps } from './scope'

const N = 'N-20261127-100000-ABCD'
const scope = { vaultIdentity: 'custom:/vault' }
const deps: ResearchResolveDeps = {
  workspace: async () => ({ path: '/vault', isCustom: true }),
  index: async () => ({ ready: true, workspacePath: '/vault', rows: [{ id: N, kind: 'N', path: '30 筆記/新名稱.md' }] }),
  read: async () => `---\nid: ${N}\ntitle: 新名稱\ntype: knowledge\n---\n`,
}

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
})
