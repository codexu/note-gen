// Fork（almanac ALMNC-96.4）：研究圖圖形的資料。純函式：哪些卡片、放哪裡、哪些線；畫法在圖形元件。
import { buildResearchTree, CARD_HEIGHT, CARD_WIDTH, layoutResearchGraph, visibleResearchNodes, type ResearchTreeItem } from './layout'
import type { ResearchGraph, ResearchLayout, ResearchNode } from './types'

export interface ResearchFlowCard {
  id: string
  position: { x: number, y: number }
  data: {
    kind: ResearchNode['kind']
    title: string
    /** 折疊中藏起來的下層項數；沒折疊是 0。 */
    hidden: number
  }
}

/** dashed：連到引用材料（筆記）的線；問題與章節的關係是實線。 */
export interface ResearchFlowLink { id: string, source: string, target: string, dashed: boolean }

/** 初始畫面最小縮放：再小卡片上的字就讀不到了。要看全圖用「顯示全部」。 */
export const READABLE_ZOOM = 0.75
const VIEW_MARGIN = 16

/** 一打開的視角：放得下就整張置中；放不下就維持可讀的縮放，以領域節點為中心。兩種都貼著上緣。 */
export function initialViewport(
  nodes: readonly ResearchFlowCard[], rootId: string, size: { width: number, height: number },
): { x: number, y: number, zoom: number } {
  if (nodes.length === 0 || size.width <= 0 || size.height <= 0) return { x: 0, y: 0, zoom: 1 }
  const xs = nodes.map(node => node.position.x)
  const ys = nodes.map(node => node.position.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  const width = Math.max(...xs) + CARD_WIDTH - left
  const height = Math.max(...ys) + CARD_HEIGHT - top
  const fit = Math.min((size.width - 2 * VIEW_MARGIN) / width, (size.height - 2 * VIEW_MARGIN) / height, 1)
  const zoom = Math.max(fit, READABLE_ZOOM)
  const root = nodes.find(node => node.id === rootId) ?? nodes[0]
  const fitsAcross = width * zoom <= size.width
  const center = fitsAcross ? left + width / 2 : root.position.x + CARD_WIDTH / 2
  const anchorY = height * zoom <= size.height ? top : root.position.y
  return { x: size.width / 2 - center * zoom, y: VIEW_MARGIN - anchorY * zoom, zoom }
}

/** 每個節點底下總共有幾項。 */
function descendantCounts(graph: ResearchGraph): Map<string, number> {
  const { roots, unplaced } = buildResearchTree(graph)
  const order: ResearchTreeItem[] = [...roots, ...unplaced]
  for (const item of order) order.push(...item.children)
  const counts = new Map<string, number>()
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const { node, children } = order[index]
    counts.set(node.instanceId, children.reduce((sum, child) => sum + 1 + counts.get(child.node.instanceId)!, 0))
  }
  return counts
}

/** overrides 是唯讀稿在畫面上的展開收合，不寫回工作稿。 */
export function researchFlow(
  graph: ResearchGraph, layout: ResearchLayout, overrides: Record<string, boolean> = {},
): { nodes: ResearchFlowCard[], edges: ResearchFlowLink[] } {
  const effective: ResearchLayout = { ...layout }
  for (const [id, collapsed] of Object.entries(overrides)) effective[id] = { ...effective[id], collapsed }
  const positions = layoutResearchGraph(graph, effective)
  const visible = visibleResearchNodes(graph, effective)
  const ids = new Set(visible.map(node => node.instanceId))
  const counts = descendantCounts(graph)
  const nodes = visible.map(({ instanceId, kind, title }): ResearchFlowCard => ({
    id: instanceId,
    position: { x: positions[instanceId].x!, y: positions[instanceId].y! },
    data: { kind, title, hidden: effective[instanceId]?.collapsed ? counts.get(instanceId) ?? 0 : 0 },
  }))
  // 互相繞成一圈的上層仍然畫線（問題清單另外會說明）；上層不存在或被折疊就沒有線。
  const edges = visible.flatMap(({ instanceId, parentRef, kind }): ResearchFlowLink[] =>
    parentRef && ids.has(parentRef) && !effective[parentRef]?.collapsed
      ? [{ id: `${parentRef}>${instanceId}`, source: parentRef, target: instanceId, dashed: kind === 'note' }]
      : [])
  return { nodes, edges }
}
