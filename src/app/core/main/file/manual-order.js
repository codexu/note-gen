/** @typedef {import('@/stores/article').DirTree} DirTree */
/** @typedef {import('./file-selection').FileSelectionEntry} Entry */

/** @param {Entry} source @param {Entry} target @param {number} position */
export function manualDropEdge(source, target, position) {
  const eligible = ({ item }) => item.name && item.isLocale && !item.isEditing && !item.loading
  if (!eligible(source) || !eligible(target) || source.path === target.path) return null
  if (source.item.isDirectory !== target.item.isDirectory) return null
  const parent = path => path.slice(0, path.lastIndexOf('/') + 1)
  if (parent(source.path) !== parent(target.path)) return null

  // Leave the middle of a folder available for the existing move operation.
  if (target.item.isDirectory && position > 0.25 && position < 0.75) return null
  return position < 0.5 ? 'before' : 'after'
}

/** @param {string[]} names @param {string} source @param {string} target @param {'before' | 'after'} edge */
export function moveSibling(names, source, target, edge) {
  if (source === target || !names.includes(source) || !names.includes(target)) return null
  const next = names.filter(name => name !== source)
  next.splice(next.indexOf(target) + Number(edge === 'after'), 0, source)
  return next
}

/** @param {string | null} serialized @returns {Map<string, string[]>} */
export function parseManualOrder(serialized) {
  try {
    const value = JSON.parse(serialized || '{}')
    return new Map(Object.entries(value).filter(([, names]) =>
      Array.isArray(names) && names.every(name => typeof name === 'string')))
  } catch {
    return new Map()
  }
}

/**
 * Keep the store's tree intact. The same names can have different positions in each folder.
 * @param {DirTree[]} tree
 * @param {Map<string, string[]>} order
 * @param {(item: DirTree, path: string) => boolean} fixed
 * @returns {DirTree[]}
 */
export function applyManualOrder(tree, order, fixed) {
  if (!order.size) return tree
  function visit(items, directory) {
    const names = order.get(directory)
    const prefix = directory ? directory + '/' : ''
    const children = items.map(item => item.children?.length
      ? { ...item, children: visit(item.children, prefix + item.name) }
      : item)
    if (!names) return children

    const ranks = new Map(names.map((name, index) => [name, index]))
    const rank = item => ranks.get(item.name) ?? names.length
    // Special folders and temporary rename rows stay in their original slots.
    const movable = item => item.name && !fixed(item, prefix + item.name)
    const sorted = children.filter(movable).sort((a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) || rank(a) - rank(b))
    let index = 0
    return children.map(item => movable(item) ? sorted[index++] : item)
  }
  return visit(tree, '')
}
