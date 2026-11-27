'use client'

// Fork（almanac ALMNC-96.4）：研究圖的 React Flow 葉子元件。唯讀圖，只能拖曳定位：不能連線、改線或刪除。
// 不重用 canvas-editor、CanvasDocument 或 stores/canvas；資料來自 researchFlow，拖曳走 store 的 set-layout。
// 鍵盤不進圖（節點與線都不可聚焦）：鍵盤路徑是文字大綱。沒有任何動畫。
import { useEffect, useMemo, useRef } from 'react'
import {
  Background, Handle, Position, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow, type Edge, type Node, type NodeProps,
} from '@xyflow/react'
// React Flow 的樣式已由 app/globals.css 引入；這裡不要再 import 一次：重複引入會讓啟動時的每日筆記自動開啟
// 明顯變晚（量到的慢啟動比例從約 8% 升到 45%），使用者剛點開的畫面會被蓋掉。
import { useTranslations } from 'next-intl'
import { useTheme } from 'next-themes'
import { initialViewport, researchFlow, type ResearchFlowCard } from '@/lib/research-map/flow'
import { CARD_HEIGHT, CARD_WIDTH } from '@/lib/research-map/layout'
import type { ResearchMapData } from '@/lib/research-map/load'
import { cn } from '@/lib/utils'
import { useResearchMapStore } from '@/stores/research-map'
import { BUTTON } from './research-ui'

type CardNode = Node<ResearchFlowCard['data'] & { selected: boolean }, 'research'>

function ResearchCard({ data }: NodeProps<CardNode>) {
  const t = useTranslations('researchMap')
  const meta = [data.kind === 'note' ? t('graph.material') : t(`kind.${data.kind}`), ...(data.hidden ? [t('graph.hidden', { count: data.hidden })] : [])]
  return (
    <div
      title={data.title}
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT }}
      className={cn(
        // 邊框用 --faint：--line 在畫布上（尤其暗色）幾乎看不出卡片邊界。
        'flex cursor-pointer flex-col justify-center gap-1 rounded-(--r-md) border border-faint bg-bg px-3 text-left text-ink',
        data.kind === 'note' && 'border-dashed',
        data.selected && 'ring-2 ring-ink',
      )}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} className="opacity-0" />
      <span className={cn('line-clamp-2 text-ui-compact leading-4 [overflow-wrap:anywhere]', data.kind !== 'note' && 'font-semibold')}>{data.title}</span>
      <span className="truncate text-ui-numeric leading-4 text-muted-ink">{meta.join(' · ')}</span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="opacity-0" />
    </div>
  )
}

const nodeTypes = { research: ResearchCard }

function Controls({ selectedId }: { selectedId: string | null }) {
  const t = useTranslations('researchMap.graph')
  const { fitView, zoomIn, zoomOut } = useReactFlow()
  return (
    // 放在畫布上方而不是浮在上面：窄的時候才不會蓋住卡片。一般捲動留給頁面，縮放用按鈕或雙指。
    <div className="flex flex-wrap gap-1">
      <button type="button" className={BUTTON} onClick={() => void zoomIn()}>{t('zoomIn')}</button>
      <button type="button" className={BUTTON} onClick={() => void zoomOut()}>{t('zoomOut')}</button>
      <button type="button" className={BUTTON} onClick={() => void fitView({ padding: 0.15, maxZoom: 1 })}>{t('fitAll')}</button>
      <button type="button" className={BUTTON} disabled={!selectedId} onClick={() => void fitView({ padding: 0.15, maxZoom: 1, nodes: [{ id: selectedId! }] })}>
        {t('fitSelected')}
      </button>
    </div>
  )
}

function Flow({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap.graph')
  const { resolvedTheme } = useTheme()
  const frame = useRef<HTMLDivElement>(null)
  const selectedId = useResearchMapStore(state => state.selectedId)
  const overrides = useResearchMapStore(state => state.viewCollapsed)
  const select = useResearchMapStore(state => state.select)
  const edit = useResearchMapStore(state => state.edit)
  const flow = useMemo(() => researchFlow(data.graph, data.workspace.layout, overrides), [data.graph, data.workspace.layout, overrides])
  const computed = useMemo(() => flow.nodes.map((node): CardNode => ({
    id: node.id, type: 'research', position: node.position, width: CARD_WIDTH, height: CARD_HEIGHT,
    data: { ...node.data, selected: node.id === selectedId },
  })), [flow, selectedId])
  const edges = useMemo(() => flow.edges.map((link): Edge => ({
    id: link.id, source: link.source, target: link.target, type: 'smoothstep',
    style: { stroke: 'var(--muted-ink)', strokeWidth: 1, strokeDasharray: link.dashed ? '4 4' : undefined },
  })), [flow])
  // 拖曳中的位置先放在 React Flow 的本地狀態；工作稿一變就以算出來的為準。
  const [nodes, setNodes, onNodesChange] = useNodesState(computed)
  useEffect(() => setNodes(computed), [computed, setNodes])
  const selectedOnGraph = computed.some(node => node.id === selectedId) ? selectedId : null

  const drop = (id: string, position: { x: number, y: number }) => {
    const current = computed.find(node => node.id === id)?.position
    const x = Math.round(position.x)
    const y = Math.round(position.y)
    if (data.conflict || !current || (x === Math.round(current.x) && y === Math.round(current.y))) return
    void edit({ type: 'set-layout', id, layout: { x, y, collapsed: data.workspace.layout[id]?.collapsed ?? false } })
  }

  return (
    <>
      <Controls selectedId={selectedOnGraph} />
      <div ref={frame} role="group" aria-label={t('canvas')} className="min-h-0 flex-1 overflow-hidden rounded-(--r-md) border border-line bg-bg">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => select(node.id)}
          onNodeDragStop={(_, node) => drop(node.id, node.position)}
          nodeDragThreshold={4}
          nodesDraggable={!data.conflict}
          nodesConnectable={false}
          edgesReconnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          disableKeyboardA11y
          deleteKeyCode={null}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          minZoom={0.1}
          maxZoom={1.5}
          onInit={instance => {
            const size = { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 }
            void instance.setViewport(initialViewport(flow.nodes, `m:${data.workspace.mocId}`, size))
          }}
          colorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
          style={{ background: 'transparent' }}
        >
          <Background gap={18} color="var(--line)" />
        </ReactFlow>
      </div>
    </>
  )
}

export function ResearchGraphCanvas({ data }: { data: ResearchMapData }) {
  return (
    <ReactFlowProvider>
      <Flow data={data} />
    </ReactFlowProvider>
  )
}
