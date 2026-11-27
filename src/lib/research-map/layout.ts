// Fork（almanac ALMNC-96.4）：研究圖的樹狀結構與原生樹布局。純函式；文字大綱和之後的圖形共用同一套樹。
import type { ResearchGraph, ResearchLayout, ResearchNode } from './types'

export interface ResearchTreeItem { node: ResearchNode, children: ResearchTreeItem[] }

/** 一層往右一欄、大綱順序往下一列。 */
export const LAYOUT_COLUMN = 260
export const LAYOUT_ROW = 72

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

/**
 * previous 裡有的節點原樣保留；沒有的才排位置，並避開已被佔用的座標。
 * previous 的鍵即使目前對不上任何節點也留著（章節改名之類的情況不能弄丟使用者位置）。
 * 折疊節點的下層不排位置、不佔列。
 */
export function layoutResearchGraph(graph: ResearchGraph, previous: ResearchLayout): ResearchLayout {
  const layout: ResearchLayout = Object.fromEntries(Object.entries(previous).map(([id, value]) => [id, { ...value }]))
  const taken = new Set(Object.values(previous).map(({ x, y }) => `${x}:${y}`))
  const { roots, unplaced } = buildResearchTree(graph)
  let row = 0
  const pending = [...roots, ...unplaced].reverse().map(item => ({ item, depth: 0 }))
  // 用堆疊做前序走訪：很深的問題鏈不會撐爆呼叫堆疊。
  while (pending.length > 0) {
    const { item, depth } = pending.pop()!
    const id = item.node.instanceId
    if (!Object.hasOwn(previous, id)) {
      const x = depth * LAYOUT_COLUMN
      while (taken.has(`${x}:${row * LAYOUT_ROW}`)) row += 1
      layout[id] = { x, y: row * LAYOUT_ROW, collapsed: false }
      taken.add(`${x}:${row * LAYOUT_ROW}`)
      row += 1
    }
    if (layout[id].collapsed) continue
    for (let index = item.children.length - 1; index >= 0; index -= 1) pending.push({ item: item.children[index], depth: depth + 1 })
  }
  return layout
}
