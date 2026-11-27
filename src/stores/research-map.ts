// 研究圖畫面的狀態（ALMNC-96.3；編輯與儲存是 ALMNC-96.4）。持久資料在 repository；
// 這裡另外保管「還沒存進資料庫的工作稿」，關掉研究圖或重新載入都不能丟。
import { create } from 'zustand'
import type { ReadingPosition } from '@/lib/research-map/reading-position'
import { isResearchMapAvailableNow } from '@/lib/research-map/availability'
import { ResearchError } from '@/lib/research-map/errors'
import { applyQuestionEdit } from '@/lib/research-map/model'
import { projectResearchGraph } from '@/lib/research-map/projection'
import { currentResearchScope } from '@/lib/research-map/scope'
import type { ResearchRepository } from '@/lib/research-map/repository'
import type { ResearchRefusal } from '@/lib/research-map/coordinator'
import type { ExpansionResult } from '@/lib/research-map/expansion'
import type { ResearchProjectionContext } from '@/lib/research-map/proposal-adapter'
import type { FrozenResearchInput, QuestionEdit, ResearchScope, ResearchScopeSnapshot, ResearchWorkspace, SelectedMaterial } from '@/lib/research-map/types'
import { useUiModeStore } from '@/lib/fork-ui'
import useSettingStore from '@/stores/setting'
import { showDomainPage } from '@/lib/sidebar-v3/domain-page'
import { defaultResearchLoadDeps, loadResearchMap, type ResearchLoadDeps, type ResearchLoadFailure, type ResearchMapData } from '@/lib/research-map/load'

export type ResearchMapView =
  | { status: 'loading' }
  | { status: 'ready', data: ResearchMapData }
  | { status: 'error', reason: ResearchLoadFailure }

export type ResearchSaveFailure = 'conflict' | 'frozen' | 'db' | 'unknown'

/** 比資料庫新的工作稿。存成功就移除。 */
export interface ResearchDraft {
  workspace: ResearchWorkspace
  /** 資料庫裡目前的版本；null＝還沒建立。 */
  persistedRevision: number | null
  /** null＝正在儲存。 */
  failure: ResearchSaveFailure | null
}

/** 使用者看到材料時的筆記庫、工作稿與版本；寫入前三者都要和現在一致。 */
export interface ResearchDraftTarget { vaultIdentity: string, workspaceId: string, revision: number }

/** 一次子題建議（P07）。建議只放在記憶體：關掉研究圖還在，使用者確認前不寫進任何工作稿。 */
export interface ResearchExpansion {
  target: { vaultIdentity: string, workspaceId: string, nodeId: string, question: string }
  outcome: { status: 'running' } | ExpansionResult
}

/** 建議要加進去的工作稿和問題是否還是當初那一個。 */
export function expansionTargetMatches(workspace: ResearchWorkspace, target: ResearchExpansion['target']): boolean {
  return workspace.id === target.workspaceId && workspace.scope.vaultIdentity === target.vaultIdentity
    && workspace.questions.find(item => item.id === target.nodeId)?.text === target.question
}

export type ResearchSelectionSave =
  | { status: 'saved', workspace: ResearchWorkspace }
  /** 筆記庫或工作稿已經不是使用者看到的那一份：沒有寫入任何東西。 */
  | { status: 'stale' }
  /** 寫入失敗，修改留在未儲存草稿裡。 */
  | { status: 'unsaved' }

interface ResearchMapState {
  /** P08：這次啟動的送出對帳完成了哪一個研究範圍快照（epoch）；null＝研究卡先不顯示。 */
  reconciledEpoch: number | null
  /** P08：有撤回沒做完：研究卡整批收起來，下次對帳完成才恢復。 */
  holdResearchCards: () => void
  /** P08：工作台投影研究卡用的筆記庫身分快照。 */
  scopeSnapshot: ResearchScopeSnapshot
  /** P08：這一輪的送出對帳沒有完成（失敗，或途中有撤回沒做完）；畫面提供重試。 */
  reconcileFailed: boolean
  /**
   * P08：重新解析研究範圍並對帳。第一個 await 之前就先讓舊快照失效；晚到的結果（期間又開了新的一輪、
   * 或設定已經改變）一律丟掉。
   */
  refreshResearchScope: (deps: ResearchScopeDeps) => Promise<void>
  visible: boolean
  mocId: string | null
  /** 從哪個領域頁開的；返回時回到那裡。 */
  originDomainId: string | null
  /** 大綱與圖形共用的選取（節點 instanceId）。 */
  selectedId: string | null
  view: ResearchMapView
  /** 開研究圖當下領域頁捲到哪裡。returning 只有按返回後才是 true，走別的路離開就不還原。 */
  reading: { domainId: string, position: ReadingPosition, returning: boolean } | null
  /** 以筆記庫＋領域為鍵；只存在記憶體。 */
  drafts: Record<string, ResearchDraft>
  /** 使用者在同一領域的多份工作稿裡選了哪一份（同樣以筆記庫＋領域為鍵）。 */
  chosen: Record<string, string>
  /** 唯讀工作稿的展開收合只影響畫面，不寫入。 */
  viewCollapsed: Record<string, boolean>
  /** 使用者確認過的研究輸入。P05／P06 從這裡接手；工作稿一改就作廢。 */
  frozenInput: FrozenResearchInput | null
  /** 讓確認內容作廢的拒絕原因（面板已經收起，原因要留得下來）。 */
  spentRefusal: ResearchRefusal | null
  /** 研究紀錄需要重讀時加一（發起被拒絕時沒有任務狀態變化可跟）。 */
  runsVersion: number
  expansion: ResearchExpansion | null
  /** 用確認過的輸入開始研究。成功就清掉確認內容；回 null 是成功。 */
  startFrozenResearch: (mode: FrozenResearchInput['mode']) => Promise<ResearchRefusal | null>
  /** 用確認過的輸入請模型建議子題。回傳值只代表「沒能發起」的原因；結果放在 expansion。 */
  startExpansion: () => Promise<ResearchRefusal | null>
  cancelExpansion: () => void
  dismissExpansion: () => void
  /** 使用者確認：把勾選的建議寫進工作稿。這是建議唯一會改到圖的地方。 */
  addSuggestions: (texts: readonly string[]) => Promise<'added' | 'stale' | 'unsaved'>
  hide: () => void
  /** 收起研究圖並回到來源領域。 */
  returnToDomain: () => void
  /** 領域頁重新出現時取走要還原的位置（只給一次）。 */
  takeReadingPosition: (domainId: string) => ReadingPosition | null
  select: (instanceId: string) => void
  /** 載入或重試目前的領域。晚到的結果（又載入一次、畫面關了、換了筆記庫）一律丟棄。 */
  load: (deps?: ResearchLoadDeps) => Promise<void>
  /** 套用一個問題編輯並儲存。唯讀或不合法的編輯回 false；儲存失敗也回 false，但草稿會留著。 */
  edit: (edit: QuestionEdit) => Promise<boolean>
  setCollapsed: (instanceId: string, collapsed: boolean) => Promise<void>
  /** 記下選取的材料並儲存。expected 和目前的筆記庫或工作稿不符就拒絕。 */
  saveSelectedMaterials: (materials: SelectedMaterial[], expected: ResearchDraftTarget) => Promise<ResearchSelectionSave>
  /** 只接受屬於目前畫面上這一庫、這一份、這一版的輸入；不符回 false。 */
  setFrozenInput: (input: FrozenResearchInput | null) => boolean
  retrySave: () => Promise<boolean>
  /** 丟掉目前領域的未儲存草稿，改讀資料庫。呼叫前要先讓使用者確認。 */
  discardDraft: () => Promise<void>
  chooseWorkspace: (workspaceId: string) => Promise<void>
}

/** P08：研究範圍快照依賴的設定。任何一項改變，舊快照就不能再用。 */
export const researchSettingsKey = (workspacePath: string, flag: unknown, uiMode: string) => JSON.stringify([workspacePath, flag === true, uiMode])

export function currentResearchSettingsKey(): string {
  const { workspacePath, almanacResearchMapV1 } = useSettingStore.getState()
  return researchSettingsKey(workspacePath, almanacResearchMapV1, useUiModeStore.getState().mode)
}

/**
 * 同步投影要的研究狀態。快照還沒就緒、或是為別的設定解析的（換庫後還沒被標成失效也算），就沒有研究範圍：
 * 研究卡全部不顯示。原始的 workspacePath 不能代替解析過的筆記庫身分。
 */
export function researchProjectionContext(
  snapshot: ResearchScopeSnapshot, reconciledEpoch: number | null, settingsKey: string,
): ResearchProjectionContext {
  return snapshot.status === 'ready' && snapshot.settingsKey === settingsKey && snapshot.scope
    ? { currentResearchScope: snapshot.scope, reconciliationReady: reconciledEpoch === snapshot.epoch }
    : { currentResearchScope: null, reconciliationReady: false }
}

export interface ResearchScopeDeps {
  available(): boolean
  scope(): Promise<ResearchScope>
  indexReady(scope: ResearchScope): Promise<boolean>
  reconcile(scope: ResearchScope): Promise<unknown>
}

export const researchDraftKey = (scope: ResearchScope, mocId: string) => `${scope.vaultIdentity}\n${mocId}`

const researchRuntime = () => import('@/lib/research-map/runtime')
const refusalOf = (error: unknown): ResearchRefusal => (error as { reason?: ResearchRefusal }).reason ?? 'start-failed'
/** 這些拒絕已經用掉這份確認內容（run 記下了結果），再送只會得到同一個拒絕：要重新確認。 */
const SPENT: ReadonlySet<ResearchRefusal> = new Set(['budget-exhausted', 'start-failed'])
/** 進行中的子題建議；一次只有一個。 */
let expanding: AbortController | undefined

let sequence = 0
/** 研究卡被整批收起的次數：對帳途中發生過，那次對帳完成也不放出來。 */
let cardHolds = 0
/** 每個草稿鍵的儲存排隊：同一份工作稿不能同時寫兩次。 */
const saving = new Map<string, Promise<boolean>>()

async function researchRepository(): Promise<ResearchRepository> {
  const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([import('@/lib/research-map/repository'), import('@/db/research-map')])
  return createResearchRepository(researchDbDeps)
}

function saveFailure(error: unknown): ResearchSaveFailure {
  if (!(error instanceof ResearchError)) return 'unknown'
  if (error.code === 'STALE_REVISION') return 'conflict'
  if (error.code === 'WORKSPACE_FROZEN') return 'frozen'
  return error.code === 'DB_ERROR' ? 'db' : 'unknown'
}

/** 換掉畫面上的工作稿，graph 用同一份快照重新投影。 */
function withWorkspace(data: ResearchMapData, workspace: ResearchWorkspace): ResearchMapData {
  return { ...data, workspace, graph: projectResearchGraph(workspace, data.graph.moc, data.resolveNote) }
}

export const useResearchMapStore = create<ResearchMapState>((set, get) => {
  /** 畫面上開著的可寫稿正好是 expected 指的那一份時回它的資料。 */
  const matching = (expected: ResearchDraftTarget) => {
    const data = get().visible ? editable() : null
    return data && data.scope.vaultIdentity === expected.vaultIdentity && data.workspace.id === expected.workspaceId
      && data.workspace.revision === expected.revision ? data : null
  }

  /** 目前畫面上可寫的資料；唯讀或還沒載入好是 null。 */
  const editable = () => {
    const { view } = get()
    return view.status === 'ready' && !view.data.conflict ? view.data : null
  }

  const putDraft = (key: string, draft: ResearchDraft | null) => set(state => {
    const drafts = { ...state.drafts }
    if (draft) drafts[key] = draft
    else delete drafts[key]
    return { drafts }
  })

  /** 工作稿落庫後更新畫面資料：它現在有 id、也出現在版本清單裡。 */
  const markPersisted = (key: string, saved: ResearchWorkspace) => set(state => {
    const chosen = { ...state.chosen, [key]: saved.id }
    const { view } = state
    if (view.status !== 'ready' || view.data.workspace.id !== saved.id) return { chosen }
    const others = view.data.workspaces.filter(item => item.id !== saved.id)
    const current = view.data.workspaces.find(item => item.id === saved.id)
    return {
      chosen,
      view: {
        status: 'ready',
        data: {
          ...view.data, workspaceId: saved.id,
          workspaces: [{ id: saved.id, kind: current?.kind ?? 'local', updatedAt: saved.updatedAt }, ...others],
        },
      },
    }
  })

  const persist = (key: string): Promise<boolean> => {
    const run = async () => {
      const draft = get().drafts[key]
      // 排在前面的那次已經把最新版本存好了。
      if (!draft) return true
      const target = draft.workspace
      try {
        const repo = await researchRepository()
        if (draft.persistedRevision === null) await repo.createWorkspace(target)
        else await repo.saveWorkspace(target.scope, target, draft.persistedRevision)
      } catch (error) {
        console.warn('[research-map] save failed:', error)
        const latest = get().drafts[key]
        if (latest) putDraft(key, { ...latest, failure: saveFailure(error) })
        return false
      }
      const latest = get().drafts[key]
      if (latest) putDraft(key, latest.workspace === target ? null : { ...latest, persistedRevision: target.revision, failure: null })
      markPersisted(key, target)
      return true
    }
    const result = (saving.get(key) ?? Promise.resolve(true)).then(run)
    saving.set(key, result)
    return result
  }

  /** 先把新版本放上畫面（草稿即時生效），再存。 */
  const commit = (data: ResearchMapData, workspace: ResearchWorkspace): Promise<boolean> => {
    const key = researchDraftKey(data.scope, data.workspace.mocId)
    const draft = get().drafts[key]
    const persistedRevision = draft ? draft.persistedRevision : data.workspaceId === null ? null : data.workspace.revision
    putDraft(key, { workspace, persistedRevision, failure: null })
    const next = withWorkspace(data, workspace)
    set(state => ({
      view: { status: 'ready', data: next },
      frozenInput: null,
      selectedId: next.graph.nodes.some(node => node.instanceId === state.selectedId) ? state.selectedId : null,
    }))
    return persist(key)
  }

  const edit: ResearchMapState['edit'] = async change => {
    const data = editable()
    if (!data) return false
    let workspace: ResearchWorkspace
    try {
      workspace = applyQuestionEdit(data.workspace, change, data.workspace.revision, Date.now(), data.graph.moc, data.resolveNote)
    } catch (error) {
      console.warn('[research-map] edit rejected:', error)
      return false
    }
    return commit(data, workspace)
  }

  return {
    reconciledEpoch: null,
    holdResearchCards: () => {
      cardHolds += 1
      set({ reconciledEpoch: null, reconcileFailed: true })
    },
    scopeSnapshot: { status: 'invalid', settingsKey: '', epoch: 0 },
    reconcileFailed: false,
    refreshResearchScope: async deps => {
      const settingsKey = currentResearchSettingsKey()
      const epoch = get().scopeSnapshot.epoch + 1
      set({ scopeSnapshot: { status: 'loading', settingsKey, epoch }, reconciledEpoch: null, reconcileFailed: false })
      const latest = () => get().scopeSnapshot.epoch === epoch && currentResearchSettingsKey() === settingsKey
      const invalid = () => {
        if (latest()) set({ scopeSnapshot: { status: 'invalid', settingsKey, epoch } })
      }
      let scope: ResearchScope
      try {
        if (!deps.available()) return invalid()
        scope = await deps.scope()
        if (!latest()) return
        if (!await deps.indexReady(scope)) return invalid()
      } catch (error) {
        console.warn('[research-map] resolve research scope failed:', error)
        return invalid()
      }
      if (!latest()) return
      set({ scopeSnapshot: { status: 'ready', scope, settingsKey, epoch } })
      const holds = cardHolds
      try {
        await deps.reconcile(scope)
      } catch (error) {
        console.warn('[research-map] outbox reconcile failed:', error)
        if (latest()) set({ reconcileFailed: true })
        return
      }
      if (latest() && cardHolds === holds) set({ reconciledEpoch: epoch })
    },
    visible: false,
    mocId: null,
    originDomainId: null,
    selectedId: null,
    view: { status: 'loading' },
    reading: null,
    drafts: {},
    chosen: {},
    viewCollapsed: {},
    frozenInput: null,
    runsVersion: 0,
    spentRefusal: null,
    expansion: null,
    startFrozenResearch: async mode => {
      const frozen = get().frozenInput
      if (!frozen) return null
      let refusal: ResearchRefusal | null = null
      try {
        // 原樣送出確認過的那一份；重送同一份會拿回原本的任務。
        await (await researchRuntime()).startResearch({ ...frozen, mode, intent: 'research' })
      } catch (error) {
        console.warn('[research-map] start research failed:', error)
        refusal = refusalOf(error)
      }
      set(state => {
        const spent = refusal !== null && SPENT.has(refusal)
        const used = state.frozenInput === frozen && (!refusal || spent)
        return { runsVersion: state.runsVersion + 1, ...(used ? { frozenInput: null, spentRefusal: spent ? refusal : null } : {}) }
      })
      return refusal
    },
    startExpansion: async () => {
      const frozen = get().frozenInput
      if (!frozen || get().expansion?.outcome.status === 'running') return null
      const controller = new AbortController()
      expanding = controller
      const target = {
        vaultIdentity: frozen.scope.vaultIdentity, workspaceId: frozen.workspaceId, nodeId: frozen.nodeId, question: frozen.question,
      }
      const pending: ResearchExpansion = { target, outcome: { status: 'running' } }
      set({ expansion: pending })
      try {
        const outcome = await (await researchRuntime()).expandResearchQuestion(frozen, controller.signal)
        // 使用者已經捨棄或換了一次：這次的結果沒有人要。
        if (expanding !== controller) return null
        set(state => ({
          expansion: { target, outcome },
          ...(outcome.status === 'ready' && state.frozenInput === frozen ? { frozenInput: null } : {}),
        }))
        return null
      } catch (error) {
        console.warn('[research-map] expand question failed:', error)
        if (expanding !== controller) return null
        set({ expansion: null })
        return refusalOf(error)
      }
    },
    cancelExpansion: () => expanding?.abort(),
    dismissExpansion: () => {
      expanding?.abort()
      expanding = undefined
      set({ expansion: null })
    },
    addSuggestions: async texts => {
      const { expansion } = get()
      if (expansion?.outcome.status !== 'ready') return 'stale'
      const { target, outcome } = expansion
      const accepted = outcome.suggestions.filter(item => texts.includes(item.text))
      const current = await currentResearchScope().catch(() => null)
      // 從這裡到寫入之間不能再有 await。
      const data = get().visible && current?.vaultIdentity === target.vaultIdentity ? editable() : null
      if (get().expansion !== expansion || !data || !accepted.length || !expansionTargetMatches(data.workspace, target)) return 'stale'
      let workspace = data.workspace
      try {
        const apply = (change: QuestionEdit) => {
          workspace = applyQuestionEdit(workspace, change, workspace.revision, Date.now(), data.graph.moc, data.resolveNote)
        }
        for (const suggestion of accepted) {
          apply({ type: 'add', question: { id: `q:${crypto.randomUUID()}`, ...suggestion, origin: 'suggested' } })
        }
        // 折疊中的上層加了東西要展開，不然看起來像沒發生。
        const layout = workspace.layout[target.nodeId]
        if (layout?.collapsed) apply({ type: 'set-layout', id: target.nodeId, layout: { ...layout, collapsed: false } })
      } catch (error) {
        console.warn('[research-map] add suggestions rejected:', error)
        return 'stale'
      }
      set({ expansion: null })
      return await commit(data, workspace) ? 'added' : 'unsaved'
    },
    hide: () => {
      sequence += 1
      set({ visible: false })
    },
    returnToDomain: () => {
      const { originDomainId, reading, hide } = get()
      hide()
      if (reading) set({ reading: { ...reading, returning: true } })
      showDomainPage(originDomainId)
    },
    takeReadingPosition: domainId => {
      const { reading } = get()
      if (!reading?.returning || reading.domainId !== domainId) return null
      set({ reading: null })
      return reading.position
    },
    select: selectedId => set({ selectedId }),
    load: async (deps = defaultResearchLoadDeps) => {
      const { visible, mocId } = get()
      if (!visible || !mocId) return
      const current = ++sequence
      set({ view: { status: 'loading' }, viewCollapsed: {}, frozenInput: null, spentRefusal: null })
      // 儲存中的先做完再讀（它們不會 reject）：不然可能讀到舊版本，卻剛好又看不到草稿。
      if (saving.size > 0) await Promise.all(saving.values())
      let view: ResearchMapView = await loadResearchMap(mocId, deps, scope => get().chosen[researchDraftKey(scope, mocId)])
      if (view.status === 'ready') {
        const scope = await deps.scope().catch(() => null)
        if (scope?.vaultIdentity !== view.data.scope.vaultIdentity) view = { status: 'error', reason: 'scope-changed' }
      }
      if (current !== sequence) return
      if (view.status === 'ready') {
        // 有未儲存的草稿就以它為準：資料庫裡的是舊版本。
        const draft = get().drafts[researchDraftKey(view.data.scope, mocId)]
        if (draft) {
          view = {
            status: 'ready',
            data: {
              ...withWorkspace(view.data, draft.workspace),
              workspaceId: draft.persistedRevision === null ? null : draft.workspace.id,
              conflict: Boolean(draft.workspace.conflict),
            },
          }
        }
      }
      set({ view })
    },
    edit,
    setCollapsed: async (instanceId, collapsed) => {
      const { view } = get()
      if (view.status !== 'ready') return
      if (view.data.conflict) {
        set(state => ({ viewCollapsed: { ...state.viewCollapsed, [instanceId]: collapsed } }))
        return
      }
      // 只改 collapsed：拖曳定過位的保留座標，沒定過位的不寫座標（自動位置不能變成使用者位置）。
      await edit({ type: 'set-layout', id: instanceId, layout: { ...view.data.workspace.layout[instanceId], collapsed } })
    },
    saveSelectedMaterials: async (materials, expected) => {
      // 畫面資料可能還沒跟上筆記庫切換，另外問目前的筆記庫；讀不到就當不符。
      const current = await currentResearchScope().catch(() => null)
      // 從這裡到寫入之間不能再有 await。
      const data = current?.vaultIdentity === expected.vaultIdentity ? matching(expected) : null
      if (!data) return { status: 'stale' }
      const workspace: ResearchWorkspace = {
        ...data.workspace, selectedMaterials: materials, revision: data.workspace.revision + 1, updatedAt: Date.now(),
      }
      return await commit(data, workspace) ? { status: 'saved', workspace } : { status: 'unsaved' }
    },
    setFrozenInput: input => {
      if (input && !matching({ vaultIdentity: input.scope.vaultIdentity, workspaceId: input.workspaceId, revision: input.inputRevision })) return false
      set({ frozenInput: input, spentRefusal: null })
      return true
    },
    retrySave: async () => {
      const { view, drafts } = get()
      if (view.status !== 'ready') return false
      const key = researchDraftKey(view.data.scope, view.data.workspace.mocId)
      const draft = drafts[key]
      if (!draft) return true
      putDraft(key, { ...draft, failure: null })
      return persist(key)
    },
    discardDraft: async () => {
      const { view } = get()
      if (view.status !== 'ready') return
      const key = researchDraftKey(view.data.scope, view.data.workspace.mocId)
      putDraft(key, null)
      await get().load()
    },
    chooseWorkspace: async workspaceId => {
      const { view, drafts } = get()
      if (view.status !== 'ready') return
      const key = researchDraftKey(view.data.scope, view.data.workspace.mocId)
      // 有沒存好的草稿時不能換稿：換掉就看不到它了。
      if (drafts[key]) return
      set(state => ({ chosen: { ...state.chosen, [key]: workspaceId }, selectedId: null }))
      await get().load()
    },
  }
})

/** 開啟某個領域的研究圖。研究圖不可用（classic、非桌面、旗標關閉）時什麼都不做。 */
export async function openResearchMap(
  input: { mocId: string, originDomainId: string | null, position?: ReadingPosition },
  deps?: ResearchLoadDeps,
): Promise<void> {
  if (!isResearchMapAvailableNow()) return
  const { mocId, originDomainId, position } = input
  const reading = originDomainId && position ? { domainId: originDomainId, position, returning: false } : null
  useResearchMapStore.setState({ visible: true, mocId, originDomainId, reading, selectedId: null, view: { status: 'loading' } })
  await useResearchMapStore.getState().load(deps)
}
