// Fork（almanac ALMNC-96.4／P04 AC3）：研究工作稿的匯出與匯入流程。
// 兩者都只由使用者明確操作觸發；檔案位置由系統對話框決定。這裡沒有任何模型、搜尋或寫正式筆記的接點。
import type { ParsedMoc } from '@/lib/moc/parse'
import { contentVersion } from '@/lib/ops/version'
import useMocStore from '@/stores/moc'
import useVaultIndexStore from '@/stores/vault-index'
import { ResearchError } from './errors'
import { undeterminedTargets } from './import-verification'
import { defaultMaterialSourceDeps, type MaterialSourceDeps } from './material-sources'
import {
  exportResearchWorkspace, importResearchWorkspace, previewResearchImport, requiredNoteIds, researchBaseline,
  type ResearchImportPreview,
} from './portable'
import { projectResearchGraph } from './projection'
import type { ResearchRepository } from './repository'
import { currentResearchScope } from './scope'
import type { ResearchBundle, ResearchScope, ResearchWorkspace } from './types'

export interface ResearchBackupDeps extends MaterialSourceDeps {
  repository: () => Promise<Pick<ResearchRepository, 'exportBundle' | 'importBundle'>>
  scope: () => Promise<ResearchScope>
  /** 目前筆記庫裡讀得到的領域 MOC。 */
  mocs: () => readonly ParsedMoc[]
  /** 讀不到版本的編號裡，哪些只是「現在判定不了」而不是確定缺檔（P06）。 */
  undetermined: (scope: ResearchScope, ids: readonly string[]) => Promise<ReadonlySet<string>>
  pickSavePath: (defaultName: string) => Promise<string | null>
  pickOpenPath: () => Promise<string | null>
  readFile: (path: string) => Promise<string>
  writeFile: (path: string, text: string) => Promise<void>
  now: () => number
}

const JSON_FILTER = [{ name: 'JSON', extensions: ['json'] }]

export const defaultResearchBackupDeps: ResearchBackupDeps = {
  ...defaultMaterialSourceDeps,
  repository: async () => {
    const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([import('./repository'), import('@/db/research-map')])
    return createResearchRepository(researchDbDeps)
  },
  scope: currentResearchScope,
  undetermined: undeterminedTargets,
  // MOC 快取沒有標記筆記庫：只認路徑在目前索引裡的（和載入研究圖同一條規則）。
  mocs: () => useMocStore.getState().mocs.filter(moc => moc.isMoc && moc.path && useVaultIndexStore.getState().notes.has(moc.path)),
  pickSavePath: async defaultName => (await import('@tauri-apps/plugin-dialog')).save({ defaultPath: defaultName, filters: JSON_FILTER }),
  pickOpenPath: async () => {
    const picked = await (await import('@tauri-apps/plugin-dialog')).open({ multiple: false, directory: false, filters: JSON_FILTER })
    return typeof picked === 'string' ? picked : null
  },
  readFile: async path => (await import('@tauri-apps/plugin-fs')).readTextFile(path),
  writeFile: async (path, text) => (await import('@tauri-apps/plugin-fs')).writeTextFile(path, text),
  now: () => Date.now(),
}

/**
 * 讀目前筆記庫裡 MOC 與指定筆記的內容；讀不到是 null。scope 不是目前的筆記庫時一律當讀不到。
 * tolerateFailures（匯入用）：讀取丟錯也當讀不到；匯出時照樣丟錯，不能默默寫出空的基準。
 */
async function readCurrentContents(
  scope: ResearchScope, mocId: string, noteIds: readonly string[], deps: ResearchBackupDeps, tolerateFailures = false,
) {
  const attempt = async <T>(work: Promise<T>, fallback: T): Promise<T> => {
    if (!tolerateFailures) return work
    return work.catch(error => {
      console.warn('[research-map] could not read the import target:', error)
      return fallback
    })
  }
  const read = (path: string) => attempt(deps.read(path), null)
  const here = (await deps.scope()).vaultIdentity === scope.vaultIdentity
  const targetMoc = here ? deps.mocs().find(moc => moc.id === mocId) ?? null : null
  const snapshot: ReadonlyMap<string, { path: string }> = await attempt<ReadonlyMap<string, { path: string }>>(
    deps.resolveNotes(scope, noteIds), new Map())
  const notes = await Promise.all(noteIds.map(async id => {
    const path = snapshot.get(id)?.path
    return { id, content: path ? await read(path) : null }
  }))
  return { targetMoc, moc: { id: mocId, content: targetMoc?.path ? await read(targetMoc.path) : null }, notes }
}

export type ResearchExportResult =
  | { status: 'cancelled' }
  /** draftOnly：讀不到資料庫裡的研究紀錄，備份只含工作稿。 */
  | { status: 'saved', path: string, draftOnly: boolean }

async function buildBundle(workspace: ResearchWorkspace, unsaved: boolean, deps: ResearchBackupDeps): Promise<{ bundle: ResearchBundle, draftOnly: boolean }> {
  const baselineFor = async (content: Parameters<typeof requiredNoteIds>[0]) => {
    const current = await readCurrentContents(workspace.scope, workspace.mocId, requiredNoteIds(content), deps)
    return researchBaseline(current.moc, current.notes)
  }
  /** 還沒存進資料庫的修改要跟著備份走，所以未儲存時以記憶體草稿取代資料庫裡的工作稿。 */
  const latest = (bundle: ResearchBundle): ResearchBundle => unsaved ? { ...bundle, workspace } : bundle
  try {
    const repository = await deps.repository()
    // 基準版本要涵蓋引用到的筆記，所以先讀一次知道有哪些研究紀錄。
    const probe = await repository.exportBundle(workspace.scope, workspace.id, researchBaseline({ id: workspace.mocId, content: null }, []))
    const baseline = await baselineFor(latest(probe))
    return { bundle: latest(await repository.exportBundle(workspace.scope, workspace.id, baseline)), draftOnly: false }
  } catch (error) {
    if (!unsaved) throw error
    const empty = { workspace, runs: [], evidence: [] }
    // 筆記索引也在同一個資料庫裡：連版本都讀不到時記成 null（匯回來會是唯讀），草稿仍要匯得出去。
    const baseline = await baselineFor(empty).catch(() => researchBaseline(
      { id: workspace.mocId, content: null }, requiredNoteIds(empty).map(id => ({ id, content: null })),
    ))
    return {
      bundle: { format: 'almanac-research', version: 1, ...empty, publications: [], baseline },
      // 從沒建立過的工作稿本來就沒有研究紀錄，不用提醒。
      draftOnly: !(error instanceof ResearchError && error.code === 'NOT_FOUND'),
    }
  }
}

export async function exportResearchDraft(
  workspace: ResearchWorkspace, unsaved: boolean, deps: ResearchBackupDeps = defaultResearchBackupDeps,
): Promise<ResearchExportResult> {
  const { bundle, draftOnly } = await buildBundle(workspace, unsaved, deps)
  const text = exportResearchWorkspace(bundle)
  const day = new Date(deps.now()).toISOString().slice(0, 10)
  const path = await deps.pickSavePath(`almanac-research-${workspace.mocId}-${day}.json`)
  if (!path) return { status: 'cancelled' }
  await deps.writeFile(path, text)
  return { status: 'saved', path, draftOnly }
}

export interface ResearchImportReference { kind: 'moc' | 'note', id: string, problem: 'missing' | 'changed' | 'unreadable' }

export interface ResearchImportReview {
  status: 'preview'
  fileName: string
  raw: string
  preview: ResearchImportPreview
  /** 備份所屬領域在目前筆記庫的名稱；找不到是 null。 */
  mocName: string | null
  /** 目前筆記庫裡找不到、或版本和備份不同的引用。有任何一項，匯入後就是唯讀。 */
  references: ResearchImportReference[]
  /** 在目前的領域上找不到上層的問題。 */
  unbound: Array<{ id: string, text: string }>
}

export type ResearchImportRead =
  | { status: 'cancelled' }
  | { status: 'rejected', fileName: string, reason: 'unsupported-version' | 'invalid' | 'unreadable' }
  | ResearchImportReview

async function targetState(raw: string, scope: ResearchScope, deps: ResearchBackupDeps) {
  const preview = previewResearchImport(raw, scope)
  const current = await readCurrentContents(scope, preview.mocId, preview.requiredNoteIds, deps, true)
  const targetVersions = Object.fromEntries([current.moc, ...current.notes].map(item => [item.id, contentVersion(item.content)]))
  const unread = Object.keys(targetVersions).filter(id => targetVersions[id] === null)
  const undetermined: ReadonlySet<string> = unread.length ? await deps.undetermined(scope, unread) : new Set()
  return { preview, targetMoc: current.targetMoc, targetVersions, undetermined }
}

/** 讀檔並整理預覽。只讀：不改原檔、不碰資料庫。 */
export async function readResearchImport(deps: ResearchBackupDeps = defaultResearchBackupDeps): Promise<ResearchImportRead> {
  const path = await deps.pickOpenPath()
  if (!path) return { status: 'cancelled' }
  const fileName = path.split(/[\\/]/).pop() ?? path
  let raw: string
  try {
    raw = await deps.readFile(path)
  } catch (error) {
    console.warn('[research-map] read backup failed:', error)
    return { status: 'rejected', fileName, reason: 'unreadable' }
  }
  try {
    const scope = await deps.scope()
    const { targetMoc, targetVersions, undetermined } = await targetState(raw, scope, deps)
    const preview = previewResearchImport(raw, scope, targetVersions)
    // 純轉換、不寫入：用匯入後的樣子在目前的領域上投影，找出接不上的問題。
    const { workspace } = importResearchWorkspace(raw, scope, { rebind: true, targetVersions, now: deps.now() })
    const detached = targetMoc
      ? new Set(projectResearchGraph(workspace, targetMoc, () => null).problems
        .filter(problem => problem.reason === 'invalid-parent' || problem.reason === 'cycle').map(problem => problem.id))
      : null
    return {
      status: 'preview', fileName, raw, preview, mocName: targetMoc?.name ?? null,
      references: (preview.mismatches ?? []).map(({ id, actual }) => ({
        kind: id === preview.mocId ? 'moc' : 'note', id,
        problem: actual !== null ? 'changed' : undetermined.has(id) ? 'unreadable' : 'missing',
      })),
      unbound: workspace.questions.filter(question => detached?.has(question.id) ?? true).map(({ id, text }) => ({ id, text })),
    }
  } catch (error) {
    if (!(error instanceof ResearchError)) throw error
    return { status: 'rejected', fileName, reason: error.code === 'UNSUPPORTED_VERSION' ? 'unsupported-version' : 'invalid' }
  }
}

/** 使用者看過預覽後才呼叫。版本在這時重新讀一次；匯入結果是新的工作稿與唯讀歷史，不覆蓋任何既有資料。 */
export async function applyResearchImport(
  review: ResearchImportReview, options: { rebind: boolean }, deps: ResearchBackupDeps = defaultResearchBackupDeps,
): Promise<ResearchWorkspace> {
  const scope = await deps.scope()
  if (scope.vaultIdentity !== review.preview.targetScope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  const { targetVersions, undetermined } = await targetState(review.raw, scope, deps)
  // 讀的期間換了庫：剛讀到的可能是別庫的內容，不能拿來決定凍結或「驗過」。什麼都不匯入。
  if ((await deps.scope()).vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  const bundle = importResearchWorkspace(review.raw, scope, { rebind: options.rebind, targetVersions, undetermined, now: deps.now() })
  await (await deps.repository()).importBundle(scope, bundle)
  return bundle.workspace
}
