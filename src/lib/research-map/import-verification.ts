// Fork（almanac ALMNC-96.6／P06 接線 P02-AC5）：啟動時重驗匯入稿。匯入基準只比一次：匯入當下就比得出來的在匯入時定案
// （portable／backup），當下無法判定的才在之後第一次讀得到目標庫的啟動比。
// 通過就記下 verifiedAt，之後使用者正常改筆記也不會再比；失配就凍結成 conflict。
// 凍結沒有解除操作，所以只有確定的結果才寫：無法判定（沒就緒、讀不到、換庫）不凍結也不記，下次啟動再試。
// 這裡只讀筆記；寫的只有研究庫。
import { readFrontmatter } from '@/lib/migration/id-migration'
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
  /** 還是同一個筆記庫、索引仍可讀。讀完之後問；false 代表讀到的東西不能用。 */
  stillCurrent(): Promise<boolean>
}

export interface ImportVerificationDeps {
  repository: Pick<ResearchRepository, 'listImportedScopes' | 'listWorkspaces' | 'getWorkspace' | 'freezeWorkspace' | 'markImportVerified'>
  currentScope(): Promise<ResearchScope>
  /**
   * 等到目前筆記庫可以讀（設定載入完、索引掃描完且屬於這一庫）才回傳。
   * 這次確定讀不了（設定或索引失敗、索引裡一個檔案都沒有）回 null。
   */
  openVault(): Promise<OpenedVault | null>
  now(): number
}

/**
 * 一個基準項目在目標庫現在的樣子。content：讀到那個編號的內容；missing：掃描完的庫裡沒有任何檔案帶這個編號；
 * other-identity：讀到的內容帶著另一個編號；unknown：無法判定。
 */
interface Reading { state: 'content' | 'missing' | 'other-identity' | 'unknown'; version: string | null }

const UNKNOWN: Reading = { state: 'unknown', version: null }

async function readCurrent(id: string, vault: OpenedVault): Promise<Reading> {
  try {
    const paths = await vault.locate(id)
    if (!paths.length) return { state: 'missing', version: null }
    // 多個檔案帶同一個編號又指不出是哪一個（例如同步衝突副本）。
    if (paths.length > 1) return UNKNOWN
    const content = await vault.read(paths[0])
    if (content === null) return UNKNOWN
    const found = readFrontmatter(content)?.id
    if (found === id) return { state: 'content', version: contentVersion(content) }
    // 沒有編號多半是寫到一半或內容還沒到；帶著別的編號才是確定換了身分。
    return typeof found === 'string' && found ? { state: 'other-identity', version: null } : UNKNOWN
  } catch (error) {
    console.warn('[research-map] could not read a baseline file:', id, error)
    return UNKNOWN
  }
}

type Freeze = Pick<ResearchWorkspaceConflict, 'reason' | 'mismatches'>
/** deferred：沒有任何一項確定失配，但也沒辦法全部確認。 */
type Verdict = 'verified' | 'deferred' | Freeze

async function compare(baseline: ResearchBaseline, vault: OpenedVault): Promise<Verdict> {
  const readings = new Map<string, Reading>()
  for (const { id } of [baseline.moc, ...baseline.notes]) readings.set(id, await readCurrent(id, vault))
  const mismatches = researchBaselineMismatches(
    baseline, Object.fromEntries([...readings].map(([id, reading]) => [id, reading.version])))
  if (!mismatches.length) return 'verified'
  if (mismatches.every(item => readings.get(item.id)!.state === 'unknown')) return 'deferred'
  // 凍結時把確認不了的項目也列進去：再匯出時它們沿用原基準，不能趁機換成目前版本。
  const otherIdentity = mismatches.some(item => readings.get(item.id)!.state === 'other-identity')
  return { reason: otherIdentity ? 'version-unreadable' : 'version-mismatch', mismatches }
}

/** 使用者可能剛好在編輯這份稿：版本撞到就用最新版本再凍結；已經凍結就不用做了。 */
async function freeze(workspace: ResearchWorkspace, verdict: Freeze, deps: ImportVerificationDeps): Promise<boolean> {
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
 * 重驗目前筆記庫裡帶匯入來源、沒凍結、還沒驗過的稿，回傳這次凍結的工作稿 id。別的筆記庫的檔案現在讀不到，不碰。
 * 沒有任何待驗的稿時立刻結束，不等索引。無法判定的稿原樣留著，下次啟動再試。
 */
export async function verifyImportedWorkspaces(deps: ImportVerificationDeps): Promise<string[]> {
  const pending = new Set((await deps.repository.listImportedScopes()).map(scope => scope.vaultIdentity))
  for (let attempt = 0; attempt < VAULT_ATTEMPTS; attempt++) {
    if (!pending.size || !pending.has((await deps.currentScope()).vaultIdentity)) return []
    const vault = await deps.openVault()
    if (!vault) return []
    const verdicts: Array<[ResearchWorkspace, Verdict]> = []
    for (const workspace of await deps.repository.listWorkspaces(vault.scope)) {
      const origin = workspace.importOrigin
      if (!origin?.baseline || origin.verifiedAt !== undefined || workspace.conflict) continue
      verdicts.push([workspace, await compare(origin.baseline, vault)])
    }
    // 讀的期間換了庫：剛讀到的可能是別庫的內容，不能凍結，也不能記成驗過。
    if (!await vault.stillCurrent()) continue
    const frozen: string[] = []
    for (const [workspace, verdict] of verdicts) {
      if (verdict === 'verified') await deps.repository.markImportVerified(workspace.scope, workspace.id, deps.now())
      else if (verdict !== 'deferred' && await freeze(workspace, verdict, deps)) frozen.push(workspace.id)
    }
    return frozen
  }
  // 筆記庫一直在換：這次放棄，下次啟動再試。
  return []
}

const normalizeRoot = (root: string) => root.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * 現在就能讀的話回傳目前筆記庫與它的根目錄；還在準備回 'waiting'；這次確定讀不了回 'unavailable'。
 * 索引記的是絕對根，要和絕對根比。索引說好了卻一個檔案都沒有（資料夾沒掛上之類）不能拿來判定檔案不見了。
 */
async function readyVault(): Promise<{ scope: ResearchScope; root: string } | 'waiting' | 'unavailable'> {
  const settings = useSettingsHydrationStore.getState().status
  const indexed = useVaultIndexStore.getState().status
  if (settings === 'error' || indexed === 'error') return 'unavailable'
  if (settings !== 'ready' || indexed !== 'ready') return 'waiting'
  try {
    const scope = await currentResearchScope()
    const root = normalizeRoot(await getWorkspaceAbsolutePath())
    const index = useVaultIndexStore.getState()
    if (index.status !== 'ready' || index.workspace !== root) return 'waiting'
    return index.notes.size ? { scope, root } : 'unavailable'
  } catch {
    return 'waiting'
  }
}

/**
 * 匯入當下讀不到版本的項目裡，哪些是「無法判定」。只有一種是確定的缺檔：目前這一庫的索引掃描完、非空，
 * 而且沒有任何檔案帶這個編號（和啟動重驗同一條規則）。不等索引：匯入是使用者當下的操作，判定不了就留給啟動重驗。
 */
export async function undeterminedTargets(scope: ResearchScope, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const ready = await readyVault()
  if (typeof ready !== 'object' || ready.scope.vaultIdentity !== scope.vaultIdentity) return new Set(ids)
  const vault = openedVault(ready.scope, ready.root)
  const undetermined = new Set<string>()
  for (const id of ids) {
    const paths = await vault.locate(id).catch(() => null)
    if (paths === null || paths.length) undetermined.add(id)
  }
  return await vault.stillCurrent() ? undetermined : new Set(ids)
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
export async function openReadyVault(): Promise<OpenedVault | null> {
  for (;;) {
    const watch = nextVaultChange()
    try {
      const ready = await readyVault()
      if (ready === 'unavailable') return null
      if (ready !== 'waiting') return openedVault(ready.scope, ready.root)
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
      return typeof now === 'object' && now.scope.vaultIdentity === scope.vaultIdentity && now.root === root
    },
  }
}
