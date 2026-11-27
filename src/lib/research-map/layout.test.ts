// ALMNC-96.4（P04）：原生樹布局。純函式：上下樹狀、同一上層的筆記疊成一欄；
// 只有帶座標的紀錄才是使用者位置（拖曳寫的），只有 collapsed 的紀錄不算。
import { describe, expect, it } from 'vitest'
import {
  buildResearchTree, CARD_HEIGHT, CARD_WIDTH, LAYOUT_COLUMN, LAYOUT_ROW, LAYOUT_STACK, layoutResearchGraph, visibleResearchNodes,
} from './layout'
import type { ResearchGraph, ResearchNode } from './types'

const node = (instanceId: string, parentRef?: string, kind: ResearchNode['kind'] = parentRef ? 'question' : 'moc'): ResearchNode =>
  ({ instanceId, refId: instanceId, kind, title: instanceId, ...(parentRef ? { parentRef } : {}) })
const graph = (nodes: ResearchNode[]) => ({ nodes, edges: [], problems: [] }) as unknown as ResearchGraph

const TREE = graph([
  node('m:1'), node('q:a', 'm:1'), node('q:a1', 'q:a'), node('q:a2', 'q:a'), node('q:b', 'm:1'),
])
const at = (column: number, y: number) => ({ x: column * LAYOUT_COLUMN, y, collapsed: false })

function expectNoOverlap(layout: ReturnType<typeof layoutResearchGraph>, ids: string[]) {
  for (const [index, first] of ids.entries()) {
    for (const second of ids.slice(index + 1)) {
      const a = layout[first], b = layout[second]
      const overlaps = Math.abs(a.x! - b.x!) < CARD_WIDTH && Math.abs(a.y! - b.y!) < CARD_HEIGHT
      expect(overlaps, `${first} 和 ${second} 疊在一起`).toBe(false)
    }
  }
}

describe('layoutResearchGraph', () => {
  it('上下樹狀：下層排在下一列，上層置中在下層上方', () => {
    expect(layoutResearchGraph(TREE, {})).toEqual({
      'q:a1': at(0, 2 * LAYOUT_ROW), 'q:a2': at(1, 2 * LAYOUT_ROW),
      'q:a': at(0.5, LAYOUT_ROW), 'q:b': at(2, LAYOUT_ROW),
      'm:1': at(1.25, 0),
    })
  })

  it('同一上層的筆記疊成一欄，筆記再多也不會把圖拉寬', () => {
    const notes = [1, 2, 3, 4].map(n => node(`c:1/n:${n}`, 'c:1', 'note'))
    const layout = layoutResearchGraph(graph([node('m:1'), node('c:1', 'm:1', 'chapter'), ...notes, node('q:a', 'c:1')]), {})

    expect(notes.map(note => layout[note.instanceId])).toEqual(
      [0, 1, 2, 3].map(index => at(0, 2 * LAYOUT_ROW + index * LAYOUT_STACK)),
    )
    expect(layout['q:a']).toEqual(at(1, 2 * LAYOUT_ROW))
    expect(layout['c:1']).toEqual(at(0.5, LAYOUT_ROW))
    expectNoOverlap(layout, Object.keys(layout))
  })

  it('保留使用者位置；拖一個節點不改其他節點的自動位置', () => {
    const moved = { x: 5_000, y: 7_000, collapsed: false }
    const layout = layoutResearchGraph(TREE, { 'q:a': moved })
    const auto = layoutResearchGraph(TREE, {})

    expect(layout['q:a']).toEqual(moved)
    for (const id of ['m:1', 'q:a1', 'q:a2', 'q:b']) expect(layout[id]).toEqual(auto[id])
  })

  it('自動排的節點不疊在使用者擺的卡片上', () => {
    const auto = layoutResearchGraph(TREE, {})
    const pinned = { x: auto['q:b'].x! + 10, y: auto['q:b'].y! + 10, collapsed: false }
    const layout = layoutResearchGraph(TREE, { 'q:a1': pinned })

    expect(layout['q:a1']).toEqual(pinned)
    expect(layout['q:b']).not.toEqual(auto['q:b'])
    expectNoOverlap(layout, Object.keys(layout))
  })

  it('只因折疊寫下的紀錄沒有座標，不算使用者位置：展開收合都照自動排', () => {
    const expanded = layoutResearchGraph(TREE, { 'q:a': { collapsed: false }, 'm:1': { collapsed: false } })
    expect(expanded).toEqual(layoutResearchGraph(TREE, {}))

    const collapsed = layoutResearchGraph(TREE, { 'q:a': { collapsed: true } })
    expect(collapsed['q:a']).toEqual({ ...at(0, LAYOUT_ROW), collapsed: true })
    expect(collapsed['q:b']).toEqual(at(1, LAYOUT_ROW))
    expect(collapsed['m:1']).toEqual(at(0.5, 0))
  })

  it('只有一個座標的壞紀錄不算使用者位置', () => {
    expect(layoutResearchGraph(TREE, { 'q:b': { x: 9, collapsed: false } })).toEqual(layoutResearchGraph(TREE, {}))
  })

  it('折疊的下層不排位置；原有紀錄與對不上的舊鍵都原樣留著', () => {
    const previous = {
      'q:a': { x: 1, y: 2, collapsed: true },
      'q:a2': { x: 9, y: 9, collapsed: false },
      'c:舊章節': { collapsed: true },
    }
    const layout = layoutResearchGraph(TREE, previous)

    expect(layout).toMatchObject(previous)
    expect(layout['c:舊章節']).toEqual({ collapsed: true })
    expect(layout).not.toHaveProperty('q:a1')
    expect(visibleResearchNodes(TREE, previous).map(item => item.instanceId)).toEqual(['m:1', 'q:a', 'q:b'])
  })

  it('不改輸入，同樣輸入得到同樣結果', () => {
    const previous = { 'q:a': { collapsed: false } }
    const first = layoutResearchGraph(TREE, previous)

    expect(previous).toEqual({ 'q:a': { collapsed: false } })
    expect(layoutResearchGraph(TREE, previous)).toEqual(first)
    expect(layoutResearchGraph(TREE, first)).toEqual(first)
  })

  it('循環與找不到上層的節點也有位置，且不會無限走訪', () => {
    const broken = graph([node('m:1'), node('q:x', 'q:y'), node('q:y', 'q:x'), node('q:z', 'q:gone')])
    const layout = layoutResearchGraph(broken, {})

    expect(Object.keys(layout).sort()).toEqual(['m:1', 'q:x', 'q:y', 'q:z'])
    expectNoOverlap(layout, Object.keys(layout))
    expect(buildResearchTree(broken).unplaced).toHaveLength(2)
  })

  it('很深的問題鏈不會撐爆呼叫堆疊', () => {
    const chain = [node('m:1'), ...Array.from({ length: 20_000 }, (_, index) => node(`q:${index + 1}`, index === 0 ? 'm:1' : `q:${index}`))]

    expect(layoutResearchGraph(graph(chain), {})['q:20000']).toEqual(at(0, 20_000 * LAYOUT_ROW))
  })
})
