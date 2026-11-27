// Fork（almanac ALMNC-96.4）：研究圖的樹狀結構與原生樹布局。純函式；文字大綱和之後的圖形共用同一套樹。
import type { ResearchGraph, ResearchLayout, ResearchNode } from './types'

export interface ResearchTreeItem { node: ResearchNode, children: ResearchTreeItem[] }

/** 卡片尺寸與間距：圖形元件畫的卡片必須是這個大小，布局才不會重疊。 */
export const CARD_WIDTH = 180
export const CARD_HEIGHT = 72
export const LAYOUT_COLUMN = 208
export const LAYOUT_ROW = 128
/** 同一上層的筆記上下疊放的間距。 */
export const LAYOUT_STACK = 88

/**
 * 依 parentRef 排成樹。每個節點只排一次：從根走不到的（上層不存在、互相繞成一圈）另外放進 unplaced，
 * 有 visited 擋著，資料再壞也不會無限往下走。
 */
export function buildResearchTree(graph: ResearchGraph): { roots: ResearchTreeItem[], unplaced: ResearchTreeItem[] } {
  const childrenOf = new Map<string, ResearchNode[]>()
  for (const node of graph.nodes) {
    if (node.parentRef) childrenOf.set(node.parentRef, [...childrenOf.get(node.parentRef) ?? [], node])
  }
  const visited = new Set<string>()
  const take = (start: ResearchNode): ResearchTreeItem => {
    const root: ResearchTreeItem = { node: start, children: [] }
    visited.add(start.instanceId)
    const queue = [root]
    for (const item of queue) {
      for (const child of childrenOf.get(item.node.instanceId) ?? []) {
        if (visited.has(child.instanceId)) continue
        visited.add(child.instanceId)
        const next: ResearchTreeItem = { node: child, children: [] }
        item.children.push(next)
        queue.push(next)
      }
    }
    return root
  }
  const roots = graph.nodes.filter(node => !node.parentRef).map(take)
  const unplaced: ResearchTreeItem[] = []
  const ids = new Set(graph.nodes.map(node => node.instanceId))
  // 先放上層根本不存在的（子項目會跟著排在下面），剩下的就是繞圈的。
  for (const node of graph.nodes) if (!visited.has(node.instanceId) && !ids.has(node.parentRef ?? '')) unplaced.push(take(node))
  for (const node of graph.nodes) if (!visited.has(node.instanceId)) unplaced.push(take(node))
  return { roots, unplaced }
}

/** 帶座標的紀錄才是使用者位置（拖曳寫的）。只因折疊寫下的紀錄沒有座標，位置照自動排。 */
export function pinnedPosition(entry: ResearchLayout[string] | undefined): { x: number, y: number } | null {
  return entry?.x === undefined || entry.y === undefined ? null : { x: entry.x, y: entry.y }
}

interface Placed { item: ResearchTreeItem, parent: Placed | null, y: number, minX: number, maxX: number, x: number, shown: Placed[] }

/** 前序走訪看得到的節點（折疊節點的下層不進來）。用堆疊走，很深的問題鏈不會撐爆呼叫堆疊。 */
function visibleTree(graph: ResearchGraph, layout: ResearchLayout): Placed[] {
  const { roots, unplaced } = buildResearchTree(graph)
  const order: Placed[] = []
  const wrap = (item: ResearchTreeItem, parent: Placed | null): Placed => ({ item, parent, y: 0, x: 0, minX: Infinity, maxX: -Infinity, shown: [] })
  const pending = [...roots, ...unplaced].map(item => wrap(item, null)).reverse()
  while (pending.length > 0) {
    const current = pending.pop()!
    order.push(current)
    if (layout[current.item.node.instanceId]?.collapsed) continue
    // 筆記排在前面：它們共用一欄。
    const children = current.item.children
    const sorted = [...children.filter(child => child.node.kind === 'note'), ...children.filter(child => child.node.kind !== 'note')]
    current.shown = sorted.map(child => wrap(child, current))
    for (let index = current.shown.length - 1; index >= 0; index -= 1) pending.push(current.shown[index])
  }
  return order
}

export function visibleResearchNodes(graph: ResearchGraph, layout: ResearchLayout): ResearchNode[] {
  return visibleTree(graph, layout).map(placed => placed.item.node)
}

/** 上下樹狀的自動位置：葉子依序佔欄、同一上層的筆記疊成一欄、上層置中在下層上方。 */
function autoPositions(order: readonly Placed[]): Map<Placed, { x: number, y: number }> {
  let column = 0
  const noteColumns = new Map<Placed, { x: number, count: number }>()
  for (const placed of order) {
    const { parent } = placed
    placed.y = parent ? parent.y + LAYOUT_ROW : 0
    if (parent && placed.item.node.kind === 'note' && placed.shown.length === 0) {
      const stack = noteColumns.get(parent) ?? { x: column++ * LAYOUT_COLUMN, count: 0 }
      noteColumns.set(parent, stack)
      placed.x = stack.x
      placed.y += stack.count++ * LAYOUT_STACK
    } else if (placed.shown.length === 0) {
      placed.x = column++ * LAYOUT_COLUMN
    }
  }
  // 倒著走就是下層先算完。
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const placed = order[index]
    if (placed.shown.length > 0) placed.x = (placed.minX + placed.maxX) / 2
    const { parent } = placed
    if (parent) {
      parent.minX = Math.min(parent.minX, placed.x)
      parent.maxX = Math.max(parent.maxX, placed.x)
    }
  }
  return new Map(order.map(placed => [placed, { x: placed.x, y: placed.y }]))
}

/**
 * 回傳每個看得到的節點的座標。previous 裡帶座標的是使用者位置，原樣保留；其他每次現算（算出來的不寫回工作稿），
 * 拖一個節點不會改到其他節點，只有被使用者卡片蓋到的才往下讓。
 * previous 的鍵即使目前對不上任何節點也原樣留著（章節改名之類的情況不能弄丟使用者位置）。
 */
export function layoutResearchGraph(graph: ResearchGraph, previous: ResearchLayout): ResearchLayout {
  const layout: ResearchLayout = Object.fromEntries(Object.entries(previous).map(([id, value]) => [id, { ...value }]))
  const order = visibleTree(graph, previous)
  const pinned = order.flatMap(placed => pinnedPosition(previous[placed.item.node.instanceId]) ?? [])
  for (const [placed, auto] of autoPositions(order)) {
    const id = placed.item.node.instanceId
    if (pinnedPosition(previous[id])) continue
    let { y } = auto
    while (pinned.some(other => Math.abs(other.x - auto.x) < CARD_WIDTH && Math.abs(other.y - y) < CARD_HEIGHT)) y += LAYOUT_STACK
    layout[id] = { x: auto.x, y, collapsed: previous[id]?.collapsed ?? false }
  }
  return layout
}
