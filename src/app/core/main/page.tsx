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
import type { GroupImperativeHandle } from 'react-resizable-panels'
import { getPanelLayout, panelKey, saveLayout, visiblePanelKey } from './panel-layout'
import { restoreEditorWindows } from '@/lib/editor-windows'
import { MainStatusBar } from './main-status-bar'
import { useWorkspaceFileWatcher } from './file/use-workspace-file-watcher'

function canMeasureLayout() {
  return !document.hidden && window.innerWidth > 0 && window.innerHeight > 0
}

function ResizableWrapper() {
  const {
    leftSidebarVisible, centerPanelVisible, rightSidebarVisible, initSidebarState, setPanelVisibility,
    showCenterPanel: revealEditorPanel,
  } = useSidebarStore()
  const groupRef = useRef<GroupImperativeHandle>(null)
  const [width, setWidth] = useState(() => window.innerWidth || 1360)
  const layoutKey = visiblePanelKey({ leftSidebarVisible, centerPanelVisible, rightSidebarVisible })
  const { layout, min } = getPanelLayout(layoutKey, width)
  const restoreLayout = useCallback(() => {
    if (!canMeasureLayout() || !groupRef.current) return
    const current = groupRef.current.getLayout()
    if (!['left', 'center', 'right'].every(id => Number.isFinite(current[id]))) return
    groupRef.current.setLayout(getPanelLayout(layoutKey, width).layout)
  }, [layoutKey, width])

  useLayoutEffect(restoreLayout, [restoreLayout])

  useEffect(() => {
    void restoreEditorWindows()
    void initSidebarState()
  }, [initSidebarState])

  useEffect(() => {
    let frame: number | undefined
    const measure = () => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (!canMeasureLayout()) return
        if (width !== window.innerWidth) setWidth(window.innerWidth)
        else restoreLayout()
      })
    }
    window.addEventListener('focus', measure)
    window.addEventListener('resize', measure)
    document.addEventListener('visibilitychange', measure)
    return () => {
      window.removeEventListener('focus', measure)
      window.removeEventListener('resize', measure)
      document.removeEventListener('visibilitychange', measure)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [width, restoreLayout])

  function resetSidebar(side: 'left' | 'right') {
    const group = groupRef.current
    if (!group || !canMeasureLayout()) return
    const current = group.getLayout()
    if (!current[side] || panelKey(current) !== layoutKey) return
    const target = getPanelLayout(layoutKey, width, { side, current })
    saveLayout(layoutKey, group.setLayout(target.layout))
  }

  const revealLeftPanel = useCallback(async () => {
    const sidebar = useSidebarStore.getState()
    if (!sidebar.leftSidebarVisible) await sidebar.toggleLeftSidebar()
  }, [])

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
  }, [])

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

    // 左侧面板
    panels.push(
      <ResizablePanel
        key="left"
        id="left"
        inert={!leftSidebarVisible}
        tabIndex={-1}
        defaultSize={`${layout.left}%`}
        minSize={`${min.left}%`}
        collapsible={true}
        collapsedSize="0%"
      >
        <LeftSidebar />
      </ResizablePanel>
    )

    panels.push(
      <ResizableHandle
        key="handle-left-center"
        withHandle
        disableDoubleClick
        onDoubleClick={() => resetSidebar('left')}
        collapsed={!leftSidebarVisible}
        expandDirection="right"
        onClick={!leftSidebarVisible ? revealLeftPanel : undefined}
      />
    )

    // 中间面板
    panels.push(
      <ResizablePanel
        key="center"
        id="center"
        inert={!centerPanelVisible}
        tabIndex={-1}
        defaultSize={`${layout.center}%`}
        minSize={`${min.center}%`}
        collapsible={!centerPanelVisible || rightSidebarVisible}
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

    panels.push(
      <ResizableHandle
        key="handle-center-right"
        withHandle
        disableDoubleClick
        onDoubleClick={() => resetSidebar('right')}
        collapsed={!rightSidebarVisible}
        expandDirection="left"
        collapsedTriggerClassName="top-12 bottom-0"
        className={centerPanelVisible ? undefined : 'hidden'}
        onClick={!rightSidebarVisible ? revealRightPanel : undefined}
      />
    )

    // 右侧面板
    panels.push(
      <ResizablePanel
        key="right"
        id="right"
        inert={!rightSidebarVisible}
        tabIndex={-1}
        defaultSize={`${layout.right}%`}
        minSize={`${min.right}%`}
        collapsible={!rightSidebarVisible || centerPanelVisible}
        collapsedSize="0%"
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
        onLayoutChanged={(next, { isUserInteraction, requestedLayout }) => {
          if (!isUserInteraction || !canMeasureLayout()) return
          if (!next.center && !next.right) {
            restoreLayout()
            return
          }
          if (panelKey(next) !== layoutKey) {
            // A collapse changes the combination, not its last expanded widths.
            void setPanelVisibility({
              leftSidebarVisible: next.left > 0,
              centerPanelVisible: next.center > 0,
              rightSidebarVisible: next.right > 0,
            })
            return
          }
          saveLayout(layoutKey, requestedLayout && panelKey(requestedLayout) === layoutKey ? requestedLayout : next)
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
