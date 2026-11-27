// 研究圖畫面的狀態（ALMNC-96.3）。只放目前看哪個領域、載入結果與選取；持久資料仍在 repository。
import { create } from 'zustand'
import type { ReadingPosition } from '@/lib/research-map/reading-position'
import { isResearchMapAvailableNow } from '@/lib/research-map/availability'
import { showDomainPage } from '@/lib/sidebar-v3/domain-page'
import { defaultResearchLoadDeps, loadResearchMap, type ResearchLoadDeps, type ResearchLoadFailure, type ResearchMapData } from '@/lib/research-map/load'

export type ResearchMapView =
  | { status: 'loading' }
  | { status: 'ready', data: ResearchMapData }
  | { status: 'error', reason: ResearchLoadFailure }

interface ResearchMapState {
  visible: boolean
  mocId: string | null
  /** 從哪個領域頁開的；返回時回到那裡。 */
  originDomainId: string | null
  /** 大綱與圖形共用的選取（節點 instanceId）。 */
  selectedId: string | null
  view: ResearchMapView
  /** 開研究圖當下領域頁捲到哪裡。returning 只有按返回後才是 true，走別的路離開就不還原。 */
  reading: { domainId: string, position: ReadingPosition, returning: boolean } | null
  hide: () => void
  /** 收起研究圖並回到來源領域。 */
  returnToDomain: () => void
  /** 領域頁重新出現時取走要還原的位置（只給一次）。 */
  takeReadingPosition: (domainId: string) => ReadingPosition | null
  select: (instanceId: string) => void
  /** 載入或重試目前的領域。晚到的結果（又載入一次、畫面關了、換了筆記庫）一律丟棄。 */
  load: (deps?: ResearchLoadDeps) => Promise<void>
}

let sequence = 0

export const useResearchMapStore = create<ResearchMapState>((set, get) => ({
  visible: false,
  mocId: null,
  originDomainId: null,
  selectedId: null,
  view: { status: 'loading' },
  reading: null,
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
    set({ view: { status: 'loading' } })
    let view: ResearchMapView = await loadResearchMap(mocId, deps)
    if (view.status === 'ready') {
      const scope = await deps.scope().catch(() => null)
      if (scope?.vaultIdentity !== view.data.scope.vaultIdentity) view = { status: 'error', reason: 'scope-changed' }
    }
    if (current === sequence) set({ view })
  },
}))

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
