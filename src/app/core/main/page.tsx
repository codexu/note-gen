'use client'

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { LeftSidebar } from "./left-sidebar"
import { EditorLayout } from './editor/editor-layout'
import emitter from '@/lib/emitter'
import { usePluginUiStore } from '@/lib/plugins/ui-registry'
import { PluginRightSidebar } from '@/components/plugins/plugin-right-sidebar'
import dynamic from 'next/dynamic'
import { useSidebarStore } from "@/stores/sidebar"
import { useCallback, useEffect, useLayoutEffect, useState, useRef } from 'react'
import { Store } from '@tauri-apps/plugin-store'
import type { GroupImperativeHandle, Layout, PanelImperativeHandle } from 'react-resizable-panels'
import { restoreEditorWindows } from '@/lib/editor-windows'
import { MainStatusBar } from './main-status-bar'
import { useWorkspaceFileWatcher } from './file/use-workspace-file-watcher'

function canMeasureLayout() {
  return !document.hidden && window.innerWidth > 0 && window.innerHeight > 0
}

const panelIds = ['left', 'center', 'right'] as const

function saveLayout(layoutKey: string, layout: Layout) {
  if (!canMeasureLayout()) return
  const sizes = panelIds.map(id => layout[id])
  if (!sizes.every(Number.isFinite)) return
  localStorage.setItem(`react-resizable-panels:main-layout:${layoutKey}`, JSON.stringify(sizes))
}

function getDefaultLayout(layoutKey: string): number[] {
  const storageKey = `react-resizable-panels:main-layout:${layoutKey}`
  const layout = localStorage.getItem(storageKey);
  
  if (layout) {
    try {
      const parsed: unknown = JSON.parse(layout)
      const visible = layoutKey.split('-')
      if (Array.isArray(parsed) && parsed.length === panelIds.length
        && parsed.every((size, index) => Number.isFinite(size) && size >= 0
          && (size === 0 || visible.includes(panelIds[index])))
        && Math.abs(parsed.reduce((sum, size) => sum + size, 0) - 100) < 0.1) {
        return parsed
      }
      localStorage.removeItem(storageKey);
    } catch (e) {
      console.error('Failed to parse layout:', e);
    }
  }
  
  // 根据布局组合返回默认值，但始终返回3个面板的尺寸
  switch (layoutKey) {
    case 'left-center-right':
      return [20, 50, 30]
    case 'left-center':
      return [30, 70, 0] // 右侧折叠
    case 'center-right':
      return [0, 60, 40] // 左侧折叠
    case 'left-right':
      return [50, 0, 50] // 中间折叠
    case 'left':
      return [100, 0, 0] // 只有左侧
    case 'center':
      return [0, 100, 0] // 只有中间
    case 'right':
      return [0, 0, 100] // 只有右侧
    default:
      return [30, 40, 30] // 默认三等分
  }
}

function ResizableWrapper() {
  const { 
    leftSidebarVisible, 
    centerPanelVisible, 
    rightSidebarVisible, 
    initSidebarState,
  } = useSidebarStore()
  
  const groupRef = useRef<GroupImperativeHandle>(null)
  const leftPanelRef = useRef<PanelImperativeHandle>(null)
  const centerPanelRef = useRef<PanelImperativeHandle>(null)
  const rightPanelRef = useRef<PanelImperativeHandle>(null)
  
  const MIN_LEFT_SIDEBAR_WIDTH_PX = 320
  const MIN_RIGHT_SIDEBAR_WIDTH_PX = 280
  const MIN_EDITOR_WIDTH_PX = 400
  const [minLeftSidebarSize, setMinLeftSidebarSize] = useState(24)
  const [minRightSidebarSize, setMinRightSidebarSize] = useState(20)
  const [minEditorSize, setMinEditorSize] = useState(30)
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(!leftSidebarVisible)
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(!rightSidebarVisible)

  useEffect(() => {
    void restoreEditorWindows()
  }, [])
  
  // 使用稳定的 layoutKey 用于存储，但不作为 React key
  const visiblePanels = [
    leftSidebarVisible && 'left',
    centerPanelVisible && 'center',
    rightSidebarVisible && 'right'
  ].filter(Boolean)
  const layoutKey = visiblePanels.join('-')
  
  const restoreLayout = useCallback(() => {
    if (!canMeasureLayout() || !groupRef.current) return
    const current = groupRef.current.getLayout()
    if (!panelIds.every(id => Number.isFinite(current[id]))) return

    // defaultSize 只用于初始化，窗口恢复时需要更新已挂载的面板组。
    const [left, center, right] = getDefaultLayout(layoutKey)
    const applied = groupRef.current.setLayout({ left, center, right })
    // 窄窗口下，库会把低于最小宽度一半的面板吸附到零。
    if (left > 0 && applied.left === 0) leftPanelRef.current?.expand()
    if (center > 0 && applied.center === 0) centerPanelRef.current?.expand()
    if (right > 0 && applied.right === 0) rightPanelRef.current?.expand()
  }, [layoutKey])

  // 等面板库应用新的最小宽度后再恢复，避免沿用缩小窗口时的临时比例。
  useLayoutEffect(() => {
    restoreLayout()
  }, [restoreLayout, minLeftSidebarSize, minEditorSize, minRightSidebarSize])

  const calculateMinSizes = () => {
    // Windows 最小化时可能上报零尺寸，保留上一次有效的面板约束。
    if (!canMeasureLayout()) return

    const windowWidth = window.innerWidth
    const preferredSizes = {
      left: Math.min(Math.max(18, (MIN_LEFT_SIDEBAR_WIDTH_PX / windowWidth) * 100), 40),
      center: Math.min(Math.max(25, (MIN_EDITOR_WIDTH_PX / windowWidth) * 100), 50),
      right: Math.min(Math.max(15, (MIN_RIGHT_SIDEBAR_WIDTH_PX / windowWidth) * 100), 40),
    }
    const visibleMinimumTotal = (
      (leftSidebarVisible ? preferredSizes.left : 0)
      + (centerPanelVisible ? preferredSizes.center : 0)
      + (rightSidebarVisible ? preferredSizes.right : 0)
    )
    const scale = visibleMinimumTotal > 99 ? 99 / visibleMinimumTotal : 1

    setMinLeftSidebarSize(preferredSizes.left * (leftSidebarVisible ? scale : 1))
    setMinEditorSize(preferredSizes.center * (centerPanelVisible ? scale : 1))
    setMinRightSidebarSize(preferredSizes.right * (rightSidebarVisible ? scale : 1))
  }

  // 初始化侧边栏状态
  useEffect(() => {
    initSidebarState()
  }, [initSidebarState])

  // 窗口或可见面板变化时，重新平衡各面板的最小宽度
  useEffect(() => {
    let frame: number | undefined = window.requestAnimationFrame(() => {
      frame = undefined
      calculateMinSizes()
    })
    const scheduleMeasure = () => {
      if (frame !== undefined) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        calculateMinSizes()
        restoreLayout()
      })
    }

    window.addEventListener('focus', scheduleMeasure)
    window.addEventListener('resize', scheduleMeasure)
    document.addEventListener('visibilitychange', scheduleMeasure)
    return () => {
      window.removeEventListener('focus', scheduleMeasure)
      window.removeEventListener('resize', scheduleMeasure)
      document.removeEventListener('visibilitychange', scheduleMeasure)
      if (frame !== undefined) window.cancelAnimationFrame(frame)
    }
  }, [centerPanelVisible, leftSidebarVisible, rightSidebarVisible, restoreLayout])

  const actualLayout = getDefaultLayout(layoutKey)

  // 分隔条拖到零后，点击展开也属于用户主动修改布局。
  const expandPanel = useCallback((panel: PanelImperativeHandle | null) => {
    if (!panel?.isCollapsed() || !groupRef.current) return
    panel.expand()
    saveLayout(layoutKey, groupRef.current.getLayout())
  }, [layoutKey])

  const revealLeftPanel = useCallback(async () => {
    const sidebar = useSidebarStore.getState()
    if (!sidebar.leftSidebarVisible) await sidebar.toggleLeftSidebar()
    else expandPanel(leftPanelRef.current)
  }, [expandPanel])

  const revealEditorPanel = useCallback(async () => {
    const sidebar = useSidebarStore.getState()
    if (!sidebar.centerPanelVisible) await sidebar.showCenterPanel()
    else expandPanel(centerPanelRef.current)
  }, [expandPanel])

  const [organizing, setOrganizing] = useState(false)
  useEffect(() => {
    const showDraft = (visible: boolean) => {
      setOrganizing(visible)
      if (visible) void revealEditorPanel()
    }
    emitter.on('organize-editor-visible', showDraft)
    emitter.on('reveal-editor-panel', revealEditorPanel)
    return () => {
      emitter.off('organize-editor-visible', showDraft)
      emitter.off('reveal-editor-panel', revealEditorPanel)
    }
  }, [revealEditorPanel])

  const revealRightPanel = useCallback(async () => {
    const sidebar = useSidebarStore.getState()
    if (!sidebar.rightSidebarVisible) await sidebar.toggleRightSidebar()
    else expandPanel(rightPanelRef.current)
  }, [expandPanel])

  useEffect(() => {
    const revealChat = () => {
      usePluginUiStore.getState().setActiveRightView(null)
      void revealRightPanel()
    }
    emitter.on('reveal-chat-panel', revealChat)
    return () => emitter.off('reveal-chat-panel', revealChat)
  }, [revealRightPanel])

  // 根据可见面板数量动态构建布局
  const renderLayout = () => {
    const panels = []
    let index = 0

    // 左侧面板
    panels.push(
      <ResizablePanel
        key="left"
        id="left"
        panelRef={leftPanelRef}
        defaultSize={`${actualLayout[index++]}%`}
        minSize={`${minLeftSidebarSize}%`}
        collapsible={true}
        collapsedSize="0%"
        onResize={(size) => setLeftPanelCollapsed(size.asPercentage < 0.1)}
      >
        <LeftSidebar />
      </ResizablePanel>
    )

    // 左侧和中间之间的分隔条
    // 当中间面板可见时显示；当中间面板不可见但左右都可见时也显示（作为左右分隔条）
    const shouldShowLeftHandle = centerPanelVisible || rightSidebarVisible
    const isLeftHandleCollapsed = leftPanelCollapsed || !leftSidebarVisible
    panels.push(
      <ResizableHandle
        key="handle-left-center"
        withHandle
        collapsed={isLeftHandleCollapsed}
        expandDirection="right"
        className={shouldShowLeftHandle ? undefined : 'hidden'}
        onClick={isLeftHandleCollapsed ? revealLeftPanel : undefined}
      />
    )

    // 中间面板
    panels.push(
      <ResizablePanel
        key="center"
        id="center"
        panelRef={centerPanelRef}
        defaultSize={`${actualLayout[index++]}%`}
        minSize={`${minEditorSize}%`}
        collapsible={true}
        collapsedSize="0%"
      >
        <div className="relative h-full min-h-0 w-full">
          <div inert={organizing} className={organizing ? 'invisible h-full' : 'h-full'}>
            <EditorLayout
              revealEditorPanel={revealEditorPanel}
              revealRecordPanel={revealLeftPanel}
              revealAgentPanel={revealRightPanel}
            />
          </div>
          <div id="organize-editor-host" className="absolute inset-0 empty:hidden" />
        </div>
      </ResizablePanel>
    )

    // 中间和右侧之间的分隔条
    // 中间面板可见时作为右侧边界；仅左侧可见时保留右侧折叠句柄
    const shouldShowRightHandle = centerPanelVisible
      || (!centerPanelVisible && leftSidebarVisible && !rightSidebarVisible)
    const isRightHandleCollapsed = rightPanelCollapsed || !rightSidebarVisible
    panels.push(
      <ResizableHandle
        key="handle-center-right"
        withHandle
        collapsed={isRightHandleCollapsed}
        expandDirection="left"
        collapsedTriggerClassName="top-12 bottom-0"
        className={shouldShowRightHandle ? undefined : 'hidden'}
        onClick={isRightHandleCollapsed ? revealRightPanel : undefined}
      />
    )

    // 右侧面板
    panels.push(
      <ResizablePanel
        key="right"
        id="right"
        panelRef={rightPanelRef}
        defaultSize={`${actualLayout[index++]}%`}
        minSize={`${minRightSidebarSize}%`}
        collapsible={true}
        collapsedSize="0%"
        onResize={(size) => setRightPanelCollapsed(size.asPercentage < 0.1)}
      >
        <PluginRightSidebar />
      </ResizablePanel>
    )

    return panels
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ResizablePanelGroup
        orientation="horizontal"
        groupRef={groupRef}
        onLayoutChanged={(layout, { isUserInteraction }) => {
          if (isUserInteraction) saveLayout(layoutKey, layout)
        }}
        className="min-h-0 flex-1"
      >
        {renderLayout()}
      </ResizablePanelGroup>
      <MainStatusBar />
    </div>
  )
}

function Page() {
  useWorkspaceFileWatcher()
  useEffect(() => {
    // 保存当前页面路径
    async function saveCurrentPage() {
      const store = await Store.load('store.json')
      await store.set('currentPage', '/core/main')
      await store.save()
    }
    saveCurrentPage()
  }, [])

  return <ResizableWrapper />
}

export default dynamic(() => Promise.resolve(Page), { ssr: false })
