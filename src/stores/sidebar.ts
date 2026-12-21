import { migrateCollapsedLayout, visiblePanelKey } from '@/app/core/main/panel-layout'
import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'


export interface SidebarState {
  fileSidebarVisible: boolean
  toggleFileSidebar: () => Promise<void>
  showFileSidebar: () => Promise<void>
  noteSidebarVisible: boolean
  toggleNoteSidebar: () => Promise<void>
  showNoteSidebar: () => Promise<void>
  leftSidebarVisible: boolean
  sidebarSearchFocusRequest: number
  requestSidebarSearchFocus: () => Promise<void>
  toggleLeftSidebar: () => Promise<void>
  centerPanelVisible: boolean
  toggleCenterPanel: () => Promise<void>
  showCenterPanel: () => Promise<void>
  rightSidebarVisible: boolean
  toggleRightSidebar: () => Promise<void>
  leftSidebarTab: string
  setLeftSidebarTab: (tab: string) => Promise<void>
  setPanelVisibility: (visibility: PanelVisibility) => Promise<void>
  initSidebarState: () => Promise<void>
}

export type Panel = 'left' | 'center' | 'right'

type PanelVisibility = Pick<SidebarState, 'leftSidebarVisible' | 'centerPanelVisible' | 'rightSidebarVisible'>

export function canTogglePanel(state: PanelVisibility, panel: Panel) {
  // The editor or the right panel must stay open. The left sidebar alone
  // cannot host a document or conversation.
  if (panel === 'center') return !state.centerPanelVisible || state.rightSidebarVisible
  if (panel === 'right') return !state.rightSidebarVisible || state.centerPanelVisible
  return !state.leftSidebarVisible || state.centerPanelVisible || state.rightSidebarVisible
}

export const BUILT_IN_LEFT_SIDEBAR_TABS = ['files', 'notes', 'canvases', 'outline'] as const
export type BuiltInLeftSidebarTab = typeof BUILT_IN_LEFT_SIDEBAR_TABS[number]

const builtInLeftSidebarTabs = new Set<string>(BUILT_IN_LEFT_SIDEBAR_TABS)
const PLUGIN_ID_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
const SAFE_PLUGIN_VIEW_ID_PATTERN = /^[^\u0000-\u001f\u007f]{3,220}$/

export function isBuiltInLeftSidebarTab(tab: string): tab is BuiltInLeftSidebarTab {
  return builtInLeftSidebarTabs.has(tab)
}

function normalizeLeftSidebarTab(value: unknown): string {
  if (typeof value !== 'string') return 'files'
  if (isBuiltInLeftSidebarTab(value)) return value
  const separator = value.indexOf(':')
  if (separator < 0) return 'files'
  const pluginId = value.slice(0, separator)
  const viewId = value.slice(separator + 1)
  return pluginId.length <= 160
    && PLUGIN_ID_PATTERN.test(pluginId)
    && SAFE_PLUGIN_VIEW_ID_PATTERN.test(viewId)
    ? value
    : 'files'
}

// 从 localStorage 获取初始状态
const getInitialState = () => {
  if (typeof window === 'undefined') return { left: true, center: true, right: true, tab: 'files' }
  
  const leftState = localStorage.getItem('leftSidebarVisible')
  const centerState = localStorage.getItem('centerPanelVisible')
  const rightState = localStorage.getItem('rightSidebarVisible')
  const leftTab = localStorage.getItem('leftSidebarTab')
  const normalizedLeftTab = normalizeLeftSidebarTab(leftTab)
  if (leftTab !== null && leftTab !== normalizedLeftTab) {
    localStorage.setItem('leftSidebarTab', normalizedLeftTab)
  }
  
  return {
    left: leftState !== null ? leftState === 'true' : true,
    center: centerState !== 'false' || rightState === 'false',
    right: rightState !== null ? rightState === 'true' : true,
    tab: normalizedLeftTab,
  }
}

const initialState = getInitialState()

export const useSidebarStore = create<SidebarState>((set, get) => ({
  fileSidebarVisible: true,
  toggleFileSidebar: async () => {
    set((state) => ({
      fileSidebarVisible: !state.fileSidebarVisible
    }))
    const store = await Store.load('store.json')
    store.set('fileSidebarVisible', !store.get('fileSidebarVisible'))
  },
  showFileSidebar: async () => {
    set({ fileSidebarVisible: true })
    const store = await Store.load('store.json')
    store.set('fileSidebarVisible', true)
  },
  noteSidebarVisible: true,
  toggleNoteSidebar: async () => {
    set((state) => ({
      noteSidebarVisible: !state.noteSidebarVisible
    }))
    const store = await Store.load('store.json')
    store.set('noteSidebarVisible', !store.get('noteSidebarVisible'))
  },
  showNoteSidebar: async () => {
    set({ noteSidebarVisible: true })
    const store = await Store.load('store.json')
    store.set('noteSidebarVisible', true)
  },
  leftSidebarVisible: initialState.left,
  sidebarSearchFocusRequest: 0,
  centerPanelVisible: initialState.center,
  rightSidebarVisible: initialState.right,
  setPanelVisibility: async ({ leftSidebarVisible, centerPanelVisible, rightSidebarVisible }) => {
    if (!centerPanelVisible && !rightSidebarVisible) return
    const visibility = { leftSidebarVisible, centerPanelVisible, rightSidebarVisible }
    const keys = (['leftSidebarVisible', 'centerPanelVisible', 'rightSidebarVisible'] as const)
      .filter(key => visibility[key] !== get()[key])
    if (!keys.length) return
    set(visibility)
    for (const key of keys) localStorage.setItem(key, String(visibility[key]))
    const store = await Store.load('store.json')
    await Promise.all(keys.map(key => store.set(key, get()[key])))
    await store.save()
  },
  requestSidebarSearchFocus: async () => {
    const tab = get().leftSidebarTab
    const leftSidebarTab = isBuiltInLeftSidebarTab(tab) && tab !== 'outline' ? tab : 'files'
    const reveal = get().setPanelVisibility({ ...get(), leftSidebarVisible: true })
    set(state => ({ sidebarSearchFocusRequest: state.sidebarSearchFocusRequest + 1 }))
    await Promise.all([reveal, get().setLeftSidebarTab(leftSidebarTab)])
  },
  toggleLeftSidebar: async () => {
    const state = get()
    if (canTogglePanel(state, 'left')) await state.setPanelVisibility({ ...state, leftSidebarVisible: !state.leftSidebarVisible })
  },
  showCenterPanel: () => get().setPanelVisibility({ ...get(), centerPanelVisible: true }),
  toggleCenterPanel: async () => {
    const state = get()
    if (canTogglePanel(state, 'center')) await state.setPanelVisibility({ ...state, centerPanelVisible: !state.centerPanelVisible })
  },
  toggleRightSidebar: async () => {
    const state = get()
    if (canTogglePanel(state, 'right')) await state.setPanelVisibility({ ...state, rightSidebarVisible: !state.rightSidebarVisible })
  },
  leftSidebarTab: initialState.tab,
  setLeftSidebarTab: async (tab: string) => {
    const normalizedTab = normalizeLeftSidebarTab(tab)
    set({ leftSidebarTab: normalizedTab })
    localStorage.setItem('leftSidebarTab', normalizedTab)
    const store = await Store.load('store.json')
    await store.set('leftSidebarTab', normalizedTab)
    await store.save()
  },
  initSidebarState: async () => {
    const before = get()
    const store = await Store.load('store.json')
    const leftState = await store.get<boolean>('leftSidebarVisible')
    const centerState = await store.get<boolean>('centerPanelVisible')
    const rightState = await store.get<boolean>('rightSidebarVisible')
    const storedLeftTab = await store.get<unknown>('leftSidebarTab')
    
    const current = get()
    if (before === current && !current.sidebarSearchFocusRequest) {
      const rightSidebarVisible = rightState ?? current.rightSidebarVisible
      const visibility = {
        leftSidebarVisible: leftState ?? current.leftSidebarVisible,
        centerPanelVisible: (centerState ?? current.centerPanelVisible) || !rightSidebarVisible,
        rightSidebarVisible,
      }
      const migrated = migrateCollapsedLayout(visiblePanelKey(visibility))
      const panels = migrated ?? visibility
      set(panels)
      for (const [key, value] of Object.entries(panels)) localStorage.setItem(key, String(value))
      if (migrated) {
        await Promise.all(Object.entries(migrated).map(([key, value]) => store.set(key, value)))
        await store.save()
      }
    }
    if (storedLeftTab != null && before.leftSidebarTab === get().leftSidebarTab && !get().sidebarSearchFocusRequest) {
      const leftTab = normalizeLeftSidebarTab(storedLeftTab)
      set({ leftSidebarTab: leftTab })
      localStorage.setItem('leftSidebarTab', leftTab)
      if (storedLeftTab !== leftTab) {
        await store.set('leftSidebarTab', leftTab)
        await store.save()
      }
    }
  },
}))
