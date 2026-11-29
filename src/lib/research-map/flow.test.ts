// ALMNC-96.4：研究圖圖形的資料（節點、邊）。純函式；React Flow 只負責畫。
import { describe, expect, it } from 'vitest'
import { initialViewport, READABLE_ZOOM, researchFlow } from './flow'
import { CARD_HEIGHT, CARD_WIDTH, layoutResearchGraph } from './layout'
import type { ResearchGraph, ResearchNode } from './types'

const node = (instanceId: string, kind: ResearchNode['kind'], parentRef?: string): ResearchNode =>
  ({ instanceId, refId: instanceId, kind, title: `標題 ${instanceId}`, ...(parentRef ? { parentRef } : {}) })
const NODES = [
  node('m:1', 'moc'), node('c:1', 'chapter', 'm:1'), node('c:1/n:1', 'note', 'c:1'),
  node('q:1', 'question', 'c:1'), node('q:2', 'question', 'q:1'), node('q:3', 'question', 'q:2'), node('q:9', 'question', 'q:gone'),
]
const GRAPH = { nodes: NODES, edges: [], problems: [] } as unknown as ResearchGraph

describe('researchFlow', () => {
  it('每個看得到的節點一張卡，位置來自 layoutResearchGraph', () => {
    const layout = { 'q:1': { x: 40, y: 50, collapsed: false } }
    const flow = researchFlow(GRAPH, layout)
    const positions = layoutResearchGraph(GRAPH, layout)

    expect(flow.nodes.map(item => item.id).sort()).toEqual(NODES.map(item => item.instanceId).sort())
    for (const item of flow.nodes) expect(item.position).toEqual({ x: positions[item.id].x, y: positions[item.id].y })
    expect(flow.nodes.find(item => item.id === 'q:1')?.position).toEqual({ x: 40, y: 50 })
    expect(flow.nodes.find(item => item.id === 'c:1/n:1')?.data).toMatchObject({ kind: 'note', title: '標題 c:1/n:1' })
  })

  it('問題和章節用實線，筆記（引用材料）用虛線；找不到上層的沒有線', () => {
    const edges = researchFlow(GRAPH, {}).edges

    expect(edges.map(edge => [edge.source, edge.target, edge.dashed])).toEqual(expect.arrayContaining([
      ['m:1', 'c:1', false], ['c:1', 'q:1', false], ['q:1', 'q:2', false], ['c:1', 'c:1/n:1', true],
    ]))
    expect(edges.some(edge => edge.target === 'q:9')).toBe(false)
    expect(edges).toHaveLength(5)
  })

  it('折疊的下層不畫，折疊的卡片標出藏了幾項', () => {
    const flow = researchFlow(GRAPH, { 'q:1': { collapsed: true } })

    expect(flow.nodes.map(item => item.id)).not.toEqual(expect.arrayContaining(['q:2']))
    expect(flow.nodes.some(item => item.id === 'q:3')).toBe(false)
    expect(flow.nodes.find(item => item.id === 'q:1')?.data.hidden).toBe(2)
    expect(flow.edges.some(edge => edge.source === 'q:1')).toBe(false)
  })

  it('畫面上的展開收合覆寫（唯讀稿）蓋過儲存的折疊狀態', () => {
    const layout = { 'q:1': { collapsed: true } }

    expect(researchFlow(GRAPH, layout, { 'q:1': false }).nodes.some(item => item.id === 'q:3')).toBe(true)
    expect(researchFlow(GRAPH, {}, { 'c:1': true }).nodes.some(item => item.id === 'q:1')).toBe(false)
    expect(layout).toEqual({ 'q:1': { collapsed: true } })
  })
})

describe('initialViewport', () => {
  const card = (id: string, x: number, y: number) => ({ id, position: { x, y }, data: { kind: 'question' as const, title: id, hidden: 0 } })
  const screenBox = (view: { x: number, y: number, zoom: number }, position: { x: number, y: number }) => ({
    left: position.x * view.zoom + view.x, top: position.y * view.zoom + view.y,
    right: (position.x + CARD_WIDTH) * view.zoom + view.x, bottom: (position.y + CARD_HEIGHT) * view.zoom + view.y,
  })

  it('整張放得下就不超過原寸，水平置中、貼著上緣', () => {
    const nodes = [card('m:1', 100, 0), card('q:1', 100, 128)]
    const view = initialViewport(nodes, 'm:1', { width: 800, height: 600 })

    expect(view.zoom).toBe(1)
    const root = screenBox(view, nodes[0].position)
    expect((root.left + root.right) / 2).toBe(400)
    expect(root.top).toBeGreaterThanOrEqual(0)
    expect(root.top).toBeLessThan(40)
  })

  it('放不下時不縮到看不清：維持可讀的縮放，領域節點水平置中且看得到', () => {
    const nodes = [card('m:1', 2_000, 0), ...Array.from({ length: 20 }, (_, index) => card(`q:${index}`, index * 208, 128 + index * 100))]
    const view = initialViewport(nodes, 'm:1', { width: 370, height: 480 })

    expect(view.zoom).toBe(READABLE_ZOOM)
    const root = screenBox(view, { x: 2_000, y: 0 })
    expect((root.left + root.right) / 2).toBe(185)
    expect(root.top).toBeGreaterThanOrEqual(0)
    expect(root.bottom).toBeLessThanOrEqual(480)
  })

  it('沒有節點或量不到畫布時回原點', () => {
    expect(initialViewport([], 'm:1', { width: 370, height: 480 })).toEqual({ x: 0, y: 0, zoom: 1 })
    expect(initialViewport([card('m:1', 0, 0)], 'm:1', { width: 0, height: 0 })).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})
