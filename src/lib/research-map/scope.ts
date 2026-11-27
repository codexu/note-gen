import { getWorkspacePath } from '@/lib/workspace'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { readFrontmatter } from '@/lib/migration/id-migration'
import { isId } from '@/lib/v3-model/identity'
import { contentVersion } from '@/lib/ops/version'
import type { ResearchScope, ResolvedResearchNote, ResolveNote } from './types'

export interface ResearchNoteIndexRow { id: string; kind: string; path?: string | null }
export interface ResearchNoteSnapshot extends ReadonlyMap<string, ResolvedResearchNote> {
  readonly vaultIdentity: string
  readonly byTarget: ReadonlyMap<string, ResolvedResearchNote>
}
export interface ResearchResolveDeps {
  workspace: () => Promise<Awaited<ReturnType<typeof getWorkspacePath>>>
  index: () => Promise<{ ready: boolean; workspacePath: string; rows: readonly ResearchNoteIndexRow[] }>
  read: (path: string) => Promise<string | null>
}

export async function currentResearchScope(): Promise<ResearchScope> {
  return { vaultIdentity: getSkillWorkspaceIdentity(await getWorkspacePath()) }
}

const defaultDeps: ResearchResolveDeps = {
  workspace: getWorkspacePath,
  index: async () => {
    const [{ default: store }, { listIdIndex }] = await Promise.all([import('@/stores/vault-index'), import('@/db/id-index')])
    const state = store.getState()
    if (state.status !== 'ready') return { ready: false, workspacePath: state.workspace, rows: [] }
    return { ready: true, workspacePath: state.workspace, rows: await listIdIndex() }
  },
  read: async path => (await import('@/lib/daily/note-io')).readNote(path),
}

/** Read and validate files before exposing any N to synchronous projection. */
export async function resolveResearchNotes(scope: ResearchScope, noteIds: readonly string[], deps: ResearchResolveDeps = defaultDeps): Promise<ResearchNoteSnapshot> {
  const workspace = await deps.workspace()
  const identity = getSkillWorkspaceIdentity(workspace)
  const empty = () => Object.assign(new Map<string, ResolvedResearchNote>(), { vaultIdentity: identity, byTarget: new Map<string, ResolvedResearchNote>() })
  if (scope.vaultIdentity !== identity) return empty()
  const index = await deps.index()
  const normalized = workspace.path.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!index.ready || index.workspacePath !== normalized) return empty()
  const byId = new Map<string, ResolvedResearchNote>()
  const byTarget = new Map<string, ResolvedResearchNote>()
  const names = new Map<string, ResolvedResearchNote | null>()
  const allowed = new Set(noteIds)
  for (const row of index.rows) {
    if (row.kind !== 'N' || !allowed.has(row.id) || !isId(row.id, 'N') || !row.path) continue
    const raw = await deps.read(row.path)
    if (!raw) continue
    const fm = readFrontmatter(raw)
    if (fm?.id !== row.id) continue
    const title = typeof fm.title === 'string' ? fm.title : row.path.split('/').pop()?.replace(/\.md$/, '') ?? row.id
    const note = { id: row.id, path: row.path, title, contentHash: contentVersion(raw) ?? '' }
    byId.set(row.id, note)
    byTarget.set(row.id, note)
    byTarget.set(row.path.replace(/\.md$/, ''), note)
    const name = row.path.split('/').pop()?.replace(/\.md$/, '') ?? ''
    names.set(name, names.has(name) ? null : note)
    if (title !== name) names.set(title, names.has(title) ? null : note)
  }
  for (const [name, note] of names) if (note) byTarget.set(name, note)
  if (getSkillWorkspaceIdentity(await deps.workspace()) !== identity) return empty()
  return Object.assign(byId, { vaultIdentity: identity, byTarget })
}

export function resolveFromSnapshot(scope: ResearchScope, snapshot: ResearchNoteSnapshot): ResolveNote {
  if (scope.vaultIdentity !== snapshot.vaultIdentity) throw new Error('SCOPE_MISMATCH')
  return (requestedScope, target) => requestedScope.vaultIdentity === snapshot.vaultIdentity ? snapshot.byTarget.get(target) ?? null : null
}
