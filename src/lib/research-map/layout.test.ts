// ALMNC-96.4（P04）：原生樹布局。純函式：保留使用者位置、折疊的下層不佔位。
import { describe, expect, it } from 'vitest'
import { buildResearchTree, LAYOUT_COLUMN, LAYOUT_ROW, layoutResearchGraph } from './layout'
import type { ResearchGraph, ResearchNode } from './types'

const node = (instanceId: string, parentRef?: string): ResearchNode => ({
  instanceId, refId: instanceId, kind: parentRef ? 'question' : 'moc', title: instanceId, ...(parentRef ? { parentRef } : {}),
})
const graph = (nodes: ResearchNode[]) => ({ nodes, edges: [], problems: [] }) as unknown as ResearchGraph

const TREE = graph([
  node('m:1'), node('q:a', 'm:1'), node('q:a1', 'q:a'), node('q:a2', 'q:a'), node('q:b', 'm:1'),
])
const at = (column: number, row: number) => ({ x: column * LAYOUT_COLUMN, y: row * LAYOUT_ROW, collapsed: false })

describe('layoutResearchGraph', () => {
  it('依深度分欄、依大綱順序分列', () => {
    expect(layoutResearchGraph(TREE, {})).toEqual({
      'm:1': at(0, 0), 'q:a': at(1, 1), 'q:a1': at(2, 2), 'q:a2': at(2, 3), 'q:b': at(1, 4),
    })
  })

  it('保留使用者位置，新節點不疊在上面', () => {
    const moved = { x: 5, y: 7, collapsed: false }
    const taken = at(2, 2)
    const layout = layoutResearchGraph(TREE, { 'q:a': moved, 'q:b': taken })

    expect(layout['q:a']).toEqual(moved)
    expect(layout['q:b']).toEqual(taken)
    expect(layout['q:a1']).not.toMatchObject({ x: taken.x, y: taken.y })
    const positions = Object.values(layout).map(({ x, y }) => `${x}:${y}`)
    expect(new Set(positions).size).toBe(positions.length)
  })

  it('折疊的下層不排位置也不佔列；原有位置與對不上的舊鍵都留著', () => {
    const previous = {
      'q:a': { x: 1, y: 2, collapsed: true },
      'q:a2': { x: 9, y: 9, collapsed: false },
      'c:舊章節': { x: 3, y: 4, collapsed: true },
    }
    const layout = layoutResearchGraph(TREE, previous)

    expect(layout).toMatchObject(previous)
    expect(layout).not.toHaveProperty('q:a1')
    expect(layout['q:b']).toEqual(at(1, 1))
  })

  it('不改輸入，同樣輸入得到同樣結果', () => {
    const previous = { 'q:a': { x: 1, y: 2, collapsed: false } }
    const first = layoutResearchGraph(TREE, previous)

    expect(previous).toEqual({ 'q:a': { x: 1, y: 2, collapsed: false } })
    expect(layoutResearchGraph(TREE, previous)).toEqual(first)
    expect(layoutResearchGraph(TREE, first)).toEqual(first)
  })

  it('循環與找不到上層的節點也有位置，且不會無限走訪', () => {
    const broken = graph([node('m:1'), node('q:x', 'q:y'), node('q:y', 'q:x'), node('q:z', 'q:gone')])

    expect(Object.keys(layoutResearchGraph(broken, {})).sort()).toEqual(['m:1', 'q:x', 'q:y', 'q:z'])
    expect(buildResearchTree(broken).unplaced).toHaveLength(2)
  })
})
