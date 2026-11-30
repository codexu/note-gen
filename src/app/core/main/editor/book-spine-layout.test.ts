import { describe, expect, it } from 'vitest'
import { createEditorWorkspaceLayout, getEditorGroupIds, splitEditorGroup } from './editor-group-layout'
import { flattenToPaneRow, insertPaneAfter } from './book-spine-layout'

describe('book-spine layout', () => {
  it('單一群組或已是單列時原樣回傳', () => {
    const single = createEditorWorkspaceLayout([])
    expect(flattenToPaneRow(single)).toBe(single)
    const row = splitEditorGroup(single, single.activeGroupId, 'right', 'b')
    expect(flattenToPaneRow(row)).toBe(row)
  })

  it('巢狀或直向分割攤平成一列，窗格順序與分頁都保留', () => {
    const first = createEditorWorkspaceLayout([{ id: 'a', path: 'a.md', name: 'a', isFolder: false }])
    const second = splitEditorGroup(first, first.activeGroupId, 'down', 'b')
    const third = splitEditorGroup(second, second.activeGroupId, 'right', 'c')
    const flat = flattenToPaneRow(third)
    expect(flat.root.type).toBe('split')
    if (flat.root.type !== 'split') return
    expect(flat.root.orientation).toBe('horizontal')
    expect(flat.root.children.every(child => child.type === 'group')).toBe(true)
    expect(getEditorGroupIds(flat.root)).toEqual(getEditorGroupIds(third.root))
    expect(flat.groups).toEqual(third.groups)
  })

  it('在作用中窗格右邊插入新窗格並成為作用中', () => {
    const first = createEditorWorkspaceLayout([])
    const row = splitEditorGroup(first, first.activeGroupId, 'right', 'b')
    const next = insertPaneAfter({ ...row, activeGroupId: first.activeGroupId }, first.activeGroupId, 'n')
    const ids = getEditorGroupIds(next.root)
    expect(ids).toHaveLength(3)
    expect(ids[0]).toBe(first.activeGroupId)
    expect(ids[1]).toBe(next.activeGroupId)
    expect(next.groups[next.activeGroupId].tabIds).toEqual(['n'])
    expect(ids[2]).toBe(row.activeGroupId)
  })
})
