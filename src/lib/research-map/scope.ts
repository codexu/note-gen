import { formalEntries, targetKey, type ParsedMoc } from '@/lib/moc/parse'
import { getWorkspacePath } from '@/lib/workspace'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { readFrontmatter } from '@/lib/migration/id-migration'
import { isId } from '@/lib/v3-model/identity'
import { lastNameOf } from '@/lib/v3-model/id-index'
import { contentVersion } from '@/lib/ops/version'
import { inspectResearchRoot, type ResearchRootCheck } from './root'
import type { ResearchScope, ResolvedResearchNote, ResolveNote } from './types'

export interface ResearchNoteIndexRow { id: string; kind: string; path?: string | null }
export interface ResearchNoteSnapshot extends ReadonlyMap<string, ResolvedResearchNote> {
  readonly vaultIdentity: string
  readonly byTarget: ReadonlyMap<string, ResolvedResearchNote>
}
export interface ResearchResolveDeps {
  workspace: () => Promise<Awaited<ReturnType<typeof getWorkspacePath>>>
  inspectRoot: () => Promise<ResearchRootCheck>
  index: () => Promise<{ ready: boolean; workspacePath: string; rows: readonly ResearchNoteIndexRow[] }>
  read: (path: string) => Promise<string | null>
}

export async function currentResearchScope(): Promise<ResearchScope> {
  return { vaultIdentity: getSkillWorkspaceIdentity(await getWorkspacePath()) }
}

const defaultDeps: ResearchResolveDeps = {
  workspace: getWorkspacePath,
  inspectRoot: () => inspectResearchRoot(),
  index: async () => {
    const [{ default: store }, { listIdIndex }] = await Promise.all([import('@/stores/vault-index'), import('@/db/id-index')])
    const state = store.getState()
    if (state.status !== 'ready') return { ready: false, workspacePath: state.workspace, rows: [] }
    return { ready: true, workspacePath: state.workspace, rows: await listIdIndex() }
  },
  read: async path => (await import('@/lib/daily/note-io')).readNote(path),
}

/** MOC 正式收錄的連結目標（編號、筆記標題或路徑）；直接交給 resolveResearchNotes，呼叫端不必先知道 N。 */
export function researchNoteTargets(moc: Pick<ParsedMoc, 'chapters' | 'unsorted'>): string[] {
  return [...new Set(formalEntries(moc).map(({ entry }) => entry.target))]
}

const snapshotKey = (target: string) => isId(target, 'N') ? target : targetKey(target)

type NoteRow = ResearchNoteIndexRow & { path: string }

/** 以索引裡全部的 N 列對照目標（不限呼叫端要的那些）；同名不只一筆就是不明確，回 null。 */
function noteRowFinder(rows: readonly ResearchNoteIndexRow[]): (target: string) => NoteRow | null {
  const byId = new Map<string, NoteRow>()
  const byPath = new Map<string, NoteRow[]>()
  const byName = new Map<string, NoteRow[]>()
  const push = (map: Map<string, NoteRow[]>, key: string, row: NoteRow) => map.set(key, [...map.get(key) ?? [], row])
  for (const row of rows) {
    if (row.kind !== 'N' || !isId(row.id, 'N') || !row.path) continue
    const note = { ...row, path: row.path }
    byId.set(note.id, note)
    push(byPath, targetKey(note.path), note)
    push(byName, targetKey(lastNameOf(note.path)), note)
  }
  return target => {
    if (isId(target, 'N')) return byId.get(target) ?? null
    const key = targetKey(target)
    const hits = (key.includes('/') ? byPath : byName).get(key)
    return hits?.length === 1 ? hits[0] : null
  }
}

const nameKey = (target: string) => targetKey(lastNameOf(target))

/**
 * id_index 是只增不刪的身分登記表：在 App 外刪掉的筆記，舊列會一直記著「上次路徑」。
 * 要找的名稱在索引裡不只一列時才讀檔確認：讀不到、或檔案裡的編號不是它的，就不是現在存在的筆記，
 * 不能讓標題連結因此變成不明確。真的有兩個同名的檔仍然不明確。
 */
async function withoutStaleNamesakes(
  rows: readonly ResearchNoteIndexRow[], targets: readonly string[], read: ResearchResolveDeps['read'],
): Promise<readonly ResearchNoteIndexRow[]> {
  const namesakes = new Map<string, ResearchNoteIndexRow[]>()
  const nameOfId = new Map<string, string>()
  for (const row of rows) {
    if (row.kind !== 'N' || !isId(row.id, 'N') || !row.path) continue
    const name = nameKey(row.path)
    nameOfId.set(row.id, name)
    namesakes.set(name, [...namesakes.get(name) ?? [], row])
  }
  const wanted = new Set(targets.map(target => isId(target, 'N') ? nameOfId.get(target) : nameKey(targetKey(target))))
  const stale = new Set<ResearchNoteIndexRow>()
  for (const [name, group] of namesakes) {
    if (group.length < 2 || !wanted.has(name)) continue
    for (const row of group) {
      const raw = await read(row.path!)
      if (!raw || readFrontmatter(raw)?.id !== row.id) stale.add(row)
    }
  }
  return rows.filter(row => !stale.has(row))
}

/** Read and validate files before exposing any N to synchronous projection. noteIds 收 N 編號或 MOC 連結目標。 */
export async function resolveResearchNotes(scope: ResearchScope, noteIds: readonly string[], deps: ResearchResolveDeps = defaultDeps): Promise<ResearchNoteSnapshot> {
  const workspace = await deps.workspace()
  const identity = getSkillWorkspaceIdentity(workspace)
  const empty = () => Object.assign(new Map<string, ResolvedResearchNote>(), { vaultIdentity: identity, byTarget: new Map<string, ResolvedResearchNote>() })
  if (scope.vaultIdentity !== identity) return empty()
  const root = await deps.inspectRoot()
  if (root.status !== 'ok') return empty()
  const index = await deps.index()
  // 索引記的是絕對根；預設工作區的 workspace.path 只是 'article'，不能拿來比。
  if (!index.ready || index.workspacePath !== root.root.replace(/\\/g, '/').replace(/\/+$/, '')) return empty()
  // 同一個檔案在一次解析裡只讀一次：確認過期列和取內容用同一份。
  const contents = new Map<string, Promise<string | null>>()
  const read = (path: string) => {
    let content = contents.get(path)
    if (!content) contents.set(path, content = deps.read(path))
    return content
  }
  const find = noteRowFinder(await withoutStaleNamesakes(index.rows, noteIds, read))
  const wanted = new Map<NoteRow, string[]>()
  for (const target of noteIds) {
    const row = find(target)
    if (row) wanted.set(row, [...wanted.get(row) ?? [], target])
  }
  const byId = new Map<string, ResolvedResearchNote>()
  const byTarget = new Map<string, ResolvedResearchNote>()
  for (const [row, targets] of wanted) {
    const raw = await read(row.path)
    if (!raw) continue
    const fm = readFrontmatter(raw)
    if (fm?.id !== row.id) continue
    const title = typeof fm.title === 'string' ? fm.title : lastNameOf(row.path)
    const note = { id: row.id, path: row.path, title, contentHash: contentVersion(raw) ?? '' }
    byId.set(row.id, note)
    // frontmatter title 只供顯示；snapshot 只收在整個索引裡唯一指向本筆的寫法。
    for (const target of [row.id, targetKey(row.path), lastNameOf(row.path), ...targets]) {
      if (find(target) === row) byTarget.set(snapshotKey(target), note)
    }
  }
  if (getSkillWorkspaceIdentity(await deps.workspace()) !== identity) return empty()
  return Object.assign(byId, { vaultIdentity: identity, byTarget })
}

export function resolveFromSnapshot(scope: ResearchScope, snapshot: ResearchNoteSnapshot): ResolveNote {
  if (scope.vaultIdentity !== snapshot.vaultIdentity) throw new Error('SCOPE_MISMATCH')
  return (requestedScope, target) => requestedScope.vaultIdentity === snapshot.vaultIdentity ? snapshot.byTarget.get(snapshotKey(target)) ?? null : null
}
