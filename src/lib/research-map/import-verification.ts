// Fork（almanac ALMNC-96.6／P06 接線 P02-AC5）：啟動時重驗匯入稿。匯入當下版本一致的稿，如果目標庫的 MOC 或引用筆記
// 後來變了，就凍結成 conflict。凍結沒有解除操作，所以只在確定讀的是「目前這一庫、已掃描完」的內容時才做。
// 這裡只讀筆記；唯一的寫入是研究庫的凍結。
import { contentVersion } from '@/lib/ops/version'
import { getWorkspaceAbsolutePath } from '@/lib/workspace'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useVaultIndexStore from '@/stores/vault-index'
import { ResearchError } from './errors'
import { researchBaselineMismatches } from './portable'
import type { ResearchRepository } from './repository'
import { currentResearchScope } from './scope'
import type { ResearchBaseline, ResearchScope, ResearchWorkspace, ResearchWorkspaceConflict } from './types'

/** 掃描完成的目前筆記庫。 */
export interface OpenedVault {
  scope: ResearchScope
  /** 這個編號現在在哪個檔案：沒有檔案回空陣列；多於一個代表指不出是哪一個。 */
  locate(id: string): Promise<string[]>
  /** 檔案不存在回 null；讀取失敗丟錯。 */
  read(path: string): Promise<string | null>
  /** 還是同一個筆記庫、索引沒有重來。讀完之後問；false 代表讀到的東西不能用。 */
  stillCurrent(): Promise<boolean>
}

export interface ImportVerificationDeps {
  repository: Pick<ResearchRepository, 'listImportedScopes' | 'listWorkspaces' | 'getWorkspace' | 'freezeWorkspace'>
  currentScope(): Promise<ResearchScope>
  /** 等到目前筆記庫可以讀（設定載入完、索引掃描完且屬於這一庫）才回傳。 */
  openVault(): Promise<OpenedVault>
  now(): number
}

type Verdict = Pick<ResearchWorkspaceConflict, 'reason' | 'mismatches'>

/** 用目標庫目前的內容比對匯入時帶來的基準。定位得到卻讀不出來、或指不出是哪個檔，記成「讀不到」。 */
async function compare(baseline: ResearchBaseline, vault: OpenedVault): Promise<Verdict> {
  const versions: Record<string, string | null> = {}
  let unreadable = false
  for (const { id } of [baseline.moc, ...baseline.notes]) {
    versions[id] = null
    try {
      const paths = await vault.locate(id)
      if (!paths.length) continue
      const content = paths.length === 1 ? await vault.read(paths[0]) : null
      if (content === null) unreadable = true
      versions[id] = contentVersion(content)
    } catch (error) {
      console.warn('[research-map] could not read a baseline file:', id, error)
      unreadable = true
    }
  }
  return { reason: unreadable ? 'version-unreadable' : 'version-mismatch', mismatches: researchBaselineMismatches(baseline, versions) }
}

/** 使用者可能剛好在編輯這份稿：版本撞到就用最新版本再凍結；已經凍結就不用做了。 */
async function freeze(workspace: ResearchWorkspace, verdict: Verdict, deps: ImportVerificationDeps): Promise<boolean> {
  let latest: ResearchWorkspace | null = workspace
  for (let attempt = 0; latest && !latest.conflict; attempt++) {
    try {
      await deps.repository.freezeWorkspace(latest.scope, latest.id, { ...verdict, detectedAt: deps.now() }, latest.revision)
      return true
    } catch (error) {
      if (attempt >= 4 || !(error instanceof ResearchError) || error.code !== 'STALE_REVISION') throw error
      latest = await deps.repository.getWorkspace(workspace.scope, workspace.id)
    }
  }
  return false
}

const VAULT_ATTEMPTS = 3

/**
 * 重驗目前筆記庫裡帶匯入來源、還沒凍結的稿，回傳這次凍結的工作稿 id。別的筆記庫的檔案現在讀不到，不碰。
 * 沒有任何匯入稿時立刻結束，不等索引。
 */
export async function verifyImportedWorkspaces(deps: ImportVerificationDeps): Promise<string[]> {
  const pending = new Set((await deps.repository.listImportedScopes()).map(scope => scope.vaultIdentity))
  for (let attempt = 0; attempt < VAULT_ATTEMPTS; attempt++) {
    if (!pending.size || !pending.has((await deps.currentScope()).vaultIdentity)) return []
    const vault = await deps.openVault()
    const verdicts: Array<[ResearchWorkspace, Verdict]> = []
    for (const workspace of await deps.repository.listWorkspaces(vault.scope)) {
      if (!workspace.importOrigin?.baseline || workspace.conflict) continue
      const verdict = await compare(workspace.importOrigin.baseline, vault)
      if (verdict.mismatches.length) verdicts.push([workspace, verdict])
    }
    // 讀的期間換了庫：剛讀到的可能是別庫的內容，一個都不能凍結。
    if (!await vault.stillCurrent()) continue
    const frozen: string[] = []
    for (const [workspace, verdict] of verdicts) {
      if (await freeze(workspace, verdict, deps)) frozen.push(workspace.id)
    }
    return frozen
  }
  throw new Error('RESEARCH_IMPORT_CHECK_UNSTABLE')
}

const normalizeRoot = (root: string) => root.replace(/\\/g, '/').replace(/\/+$/, '')

/** 現在就能讀的話回傳目前筆記庫與它的根目錄。索引記的是絕對根，要和絕對根比。 */
async function readyVault(): Promise<{ scope: ResearchScope; root: string } | null> {
  if (useSettingsHydrationStore.getState().status !== 'ready' || useVaultIndexStore.getState().status !== 'ready') return null
  try {
    const scope = await currentResearchScope()
    const root = normalizeRoot(await getWorkspaceAbsolutePath())
    const index = useVaultIndexStore.getState()
    return index.status === 'ready' && index.workspace === root ? { scope, root } : null
  } catch {
    return null
  }
}

/** 設定、筆記庫路徑或索引有任何變動就叫醒。先訂閱再檢查，中間的變動才不會漏掉。 */
function nextVaultChange() {
  let wake!: () => void
  const changed = new Promise<void>(resolve => { wake = resolve })
  const unsubscribe = [
    useSettingsHydrationStore.subscribe(() => wake()),
    useSettingStore.subscribe((state, previous) => { if (state.workspacePath !== previous.workspacePath) wake() }),
    useVaultIndexStore.subscribe(() => wake()),
  ]
  return { changed, stop: () => unsubscribe.forEach(stop => stop()) }
}

/**
 * App 的目前筆記庫。不用 MOC 快取：它只在新介面由重建服務填，重建失敗也會標成「載入過」，拿它當依據會把稿誤凍結。
 * 檔案位置看掃描完成的索引（依 frontmatter 的編號），同一編號有多個檔時用身分登記表指的那一個。
 */
export async function openReadyVault(): Promise<OpenedVault> {
  for (;;) {
    const watch = nextVaultChange()
    try {
      const ready = await readyVault()
      if (ready) return openedVault(ready.scope, ready.root)
      await watch.changed
    } finally {
      watch.stop()
    }
  }
}

function openedVault(scope: ResearchScope, root: string): OpenedVault {
  return {
    scope,
    locate: async id => {
      const paths = [...useVaultIndexStore.getState().notes.values()]
        .filter(note => note.frontmatter?.id === id).map(note => note.path)
      if (paths.length < 2) return paths
      const { listIdIndex } = await import('@/db/id-index')
      const registered = (await listIdIndex()).find(row => row.id === id)?.path
      return registered && paths.includes(registered) ? [registered] : paths
    },
    read: async path => (await import('@/lib/daily/note-io')).readNote(path),
    stillCurrent: async () => {
      const now = await readyVault()
      return now?.scope.vaultIdentity === scope.vaultIdentity && now.root === root
    },
  }
}
