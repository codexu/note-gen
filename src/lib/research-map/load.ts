// 研究圖的只讀載入（ALMNC-96.3）。依賴只拿得到 listWorkspaces，沒有任何寫工作稿或寫筆記的接點；
// 還沒有工作稿時用記憶體空稿投影（第一次編輯才落庫，見 stores/research-map）。任何一步不成立都回報原因，不能讓畫面顯示成「空的但成功」。
import type { ParsedMoc } from '@/lib/moc/parse'
import useMocStore from '@/stores/moc'
import { useSettingsHydrationStore } from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'
import { ResearchError } from './errors'
import { createResearchWorkspace } from './model'
import { projectResearchGraph } from './projection'
import type { ResearchRepository } from './repository'
import { inspectResearchRoot, type ResearchRootCheck } from './root'
import { currentResearchScope, researchNoteTargets, resolveFromSnapshot, resolveResearchNotes, type ResearchNoteSnapshot } from './scope'
import type { ResearchGraph, ResearchScope, ResearchWorkspace, ResolveNote } from './types'

export type ResearchLoadFailure =
  | 'settings-not-ready'
  | 'index-not-ready'
  | 'mocs-not-ready'
  | 'root-alias'
  | 'root-unsupported'
  | 'root-unavailable'
  | 'index-mismatch'
  | 'moc-unavailable'
  | 'notes-unresolved'
  | 'db-error'
  | 'schema-unsupported'
  | 'scope-changed'
  | 'unknown'

/** 「依 MOC 的新工作稿」：還沒落庫的那一份。 */
export const NEW_WORKSPACE = 'new'

export interface ResearchWorkspaceOption { id: string, kind: 'local' | 'imported' | 'readonly', updatedAt: number }

export interface ResearchMapData {
  scope: ResearchScope
  /** graph 來自這一份；編輯以它為基準。 */
  workspace: ResearchWorkspace
  /** 和 graph 同一份解析快照；編輯後重新投影用。 */
  resolveNote: ResolveNote
  /** 這個領域已落庫的工作稿。 */
  workspaces: ResearchWorkspaceOption[]
  /** null＝還沒有存過工作稿，graph 來自記憶體空稿。 */
  workspaceId: string | null
  /** 選到的是版本失配的凍結稿：畫面顯示唯讀衝突提示。 */
  conflict: boolean
  graph: ResearchGraph
}

export type ResearchLoadResult =
  | { status: 'ready', data: ResearchMapData }
  | { status: 'error', reason: ResearchLoadFailure }

export interface ResearchLoadDeps {
  settingsReady: () => boolean
  vaultIndex: () => { ready: boolean, workspace: string, hasNote: (path: string) => boolean }
  mocs: () => { loaded: boolean, mocs: readonly ParsedMoc[] }
  scope: () => Promise<ResearchScope>
  inspectRoot: () => Promise<ResearchRootCheck>
  listWorkspaces: ResearchRepository['listWorkspaces']
  resolveNotes: (scope: ResearchScope, targets: readonly string[]) => Promise<ResearchNoteSnapshot>
  now: () => number
}

export const defaultResearchLoadDeps: ResearchLoadDeps = {
  settingsReady: () => useSettingsHydrationStore.getState().status === 'ready',
  vaultIndex: () => {
    const { status, workspace, notes } = useVaultIndexStore.getState()
    return { ready: status === 'ready', workspace, hasNote: path => notes.has(path) }
  },
  mocs: () => useMocStore.getState(),
  scope: currentResearchScope,
  inspectRoot: () => inspectResearchRoot(),
  listWorkspaces: async scope => {
    const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([import('./repository'), import('@/db/research-map')])
    return createResearchRepository(researchDbDeps).listWorkspaces(scope)
  },
  resolveNotes: (scope, targets) => resolveResearchNotes(scope, targets),
  now: () => Date.now(),
}

const normalizeRoot = (root: string) => root.replace(/\\/g, '/').replace(/\/+$/, '')

/** 同一個領域有多份時：先照使用者選的；否則取最新的自家可寫稿；全是匯入或凍結的就取第一份。 */
function pickWorkspace(matches: readonly ResearchWorkspace[], preferred: string | undefined): ResearchWorkspace | undefined {
  if (preferred === NEW_WORKSPACE) return undefined
  return matches.find(item => item.id === preferred) ?? matches.find(item => !item.importOrigin && !item.conflict) ?? matches[0]
}

const workspaceOption = (item: ResearchWorkspace): ResearchWorkspaceOption =>
  ({ id: item.id, kind: item.conflict ? 'readonly' : item.importOrigin ? 'imported' : 'local', updatedAt: item.updatedAt })

export type PreferredWorkspace = (scope: ResearchScope) => string | undefined

const failed = (reason: ResearchLoadFailure): ResearchLoadResult => ({ status: 'error', reason })

async function load(mocId: string, deps: ResearchLoadDeps, preferred: PreferredWorkspace): Promise<ResearchLoadResult> {
  if (!deps.settingsReady()) return failed('settings-not-ready')
  const index = deps.vaultIndex()
  if (!index.ready) return failed('index-not-ready')
  const cache = deps.mocs()
  if (!cache.loaded) return failed('mocs-not-ready')

  const scope = await deps.scope()
  const root = await deps.inspectRoot()
  if (root.status !== 'ok') return failed(`root-${root.status}`)
  if (index.workspace !== normalizeRoot(root.root)) return failed('index-mismatch')

  // MOC 快取沒有標記筆記庫：路徑不在目前索引裡的，是別的庫或舊狀態留下的。
  const moc = cache.mocs.find(item => item.isMoc && item.id === mocId && item.path && index.hasNote(item.path))
  if (!moc) return failed('moc-unavailable')

  const matches = (await deps.listWorkspaces(scope)).filter(item => item.mocId === mocId).sort((a, b) => b.updatedAt - a.updatedAt)
  const stored = pickWorkspace(matches, preferred(scope))
  const targets = researchNoteTargets(moc)
  const snapshot = await deps.resolveNotes(scope, targets)
  if ((await deps.scope()).vaultIdentity !== scope.vaultIdentity) return failed('scope-changed')
  // 解析器遇到任何不確定都回空表；有收錄卻一則都解不到，不當成「這個領域沒有筆記」。
  if (targets.length > 0 && snapshot.size === 0) return failed('notes-unresolved')

  const workspace = stored ?? createResearchWorkspace(scope, moc, deps.now())
  const resolveNote = resolveFromSnapshot(scope, snapshot)
  return {
    status: 'ready',
    data: {
      scope, workspace, resolveNote, workspaces: matches.map(workspaceOption), workspaceId: stored?.id ?? null,
      conflict: Boolean(stored?.conflict), graph: projectResearchGraph(workspace, moc, resolveNote),
    },
  }
}

export async function loadResearchMap(
  mocId: string, deps: ResearchLoadDeps = defaultResearchLoadDeps, preferred: PreferredWorkspace = () => undefined,
): Promise<ResearchLoadResult> {
  try {
    return await load(mocId, deps, preferred)
  } catch (error) {
    console.warn('[research-map] load failed:', error)
    if (!(error instanceof ResearchError)) return failed('unknown')
    return failed(error.code === 'UNSUPPORTED_SCHEMA' ? 'schema-unsupported' : error.code === 'DB_ERROR' ? 'db-error' : 'unknown')
  }
}
