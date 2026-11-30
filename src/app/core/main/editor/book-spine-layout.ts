// Fork（almanac ALMNC-101）：V3 並排窗格一律是一列（左到右），書背依這個順序堆在作用中窗格兩側。
// 沿用 classic 的分割樹資料（EditorSplitNode／EditorGroup），只是 V3 不做直向與巢狀分割。
import {
  createEditorGroup,
  getEditorGroupIds,
  type EditorGroupNode,
  type EditorLayoutNode,
  type EditorWorkspaceLayout,
} from './editor-group-layout'

function collectGroupNodes(node: EditorLayoutNode): EditorGroupNode[] {
  return node.type === 'group' ? [node] : node.children.flatMap(collectGroupNodes)
}

function isPaneRow(node: EditorLayoutNode) {
  return node.type === 'group'
    || (node.orientation === 'horizontal' && node.children.every(child => child.type === 'group'))
}

/** 把分割樹攤平成一列水平窗格；已經是一列（或只有一個群組）時原樣回傳同一個物件。 */
export function flattenToPaneRow(layout: EditorWorkspaceLayout): EditorWorkspaceLayout {
  if (isPaneRow(layout.root)) return layout.maximizedGroupId ? { ...layout, maximizedGroupId: undefined } : layout
  const nodes = collectGroupNodes(layout.root)
  if (nodes.length === 1) return { ...layout, root: nodes[0], maximizedGroupId: undefined }
  return {
    ...layout,
    root: {
      type: 'split',
      id: layout.root.id,
      orientation: 'horizontal',
      children: nodes,
      sizes: nodes.map(() => 100 / nodes.length),
    },
    maximizedGroupId: undefined,
  }
}

/** 在 afterGroupId 右邊插入一個只放 tabId 的新窗格，並設為作用中。 */
export function insertPaneAfter(layout: EditorWorkspaceLayout, afterGroupId: string, tabId: string): EditorWorkspaceLayout {
  const row = flattenToPaneRow(layout)
  const nodes = collectGroupNodes(row.root)
  const group = createEditorGroup([tabId])
  const node: EditorGroupNode = { type: 'group', id: `editor-node-${crypto.randomUUID()}`, groupId: group.id }
  const index = nodes.findIndex(item => item.groupId === afterGroupId)
  const children = [...nodes]
  children.splice(index < 0 ? children.length : index + 1, 0, node)
  // 從別的群組移過來的分頁不能同時留在兩處
  const groups = Object.fromEntries(Object.entries(row.groups).map(([id, item]) => {
    if (!item.tabIds.includes(tabId)) return [id, item]
    const tabIds = item.tabIds.filter(existing => existing !== tabId)
    return [id, { ...item, tabIds, activeTabId: item.activeTabId === tabId ? tabIds.at(-1) ?? '' : item.activeTabId }]
  }))
  return {
    ...row,
    root: {
      type: 'split',
      id: row.root.type === 'split' ? row.root.id : `editor-split-${crypto.randomUUID()}`,
      orientation: 'horizontal',
      children,
      sizes: children.map(() => 100 / children.length),
    },
    groups: { ...groups, [group.id]: group },
    activeGroupId: group.id,
    maximizedGroupId: undefined,
  }
}

/** 窗格由左到右的群組 id。 */
export function paneIds(layout: EditorWorkspaceLayout): string[] {
  return getEditorGroupIds(layout.root).filter(id => layout.groups[id])
}
