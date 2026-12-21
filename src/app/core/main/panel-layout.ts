import type { Layout } from 'react-resizable-panels'
import type { Panel, SidebarState } from '@/stores/sidebar'

const ids = ['left', 'center', 'right'] as const
const storagePrefix = 'react-resizable-panels:main-layout:'
const defaults = { left: 320, right: 400 }
const minimum = { left: 320, center: 400, right: 280 }

export function visiblePanelKey(state: Pick<SidebarState, 'leftSidebarVisible' | 'centerPanelVisible' | 'rightSidebarVisible'>) {
  return [
    state.leftSidebarVisible && 'left',
    state.centerPanelVisible && 'center',
    state.rightSidebarVisible && 'right',
  ].filter(Boolean).join('-')
}

export function panelKey(layout: Layout) {
  return ids.filter(id => layout[id] > 0).join('-')
}

function validSizes(sizes: unknown): sizes is number[] {
  return Array.isArray(sizes) && sizes.length === ids.length &&
    sizes.every(size => Number.isFinite(size) && size >= 0) &&
    Math.abs(sizes.reduce((sum, size) => sum + size, 0) - 100) < 0.1
}

export function saveLayout(key: string, layout: Layout) {
  const sizes = ids.map(id => layout[id])
  if (validSizes(sizes) && panelKey(layout) === key) {
    localStorage.setItem(storagePrefix + key, JSON.stringify(sizes))
  }
}

function readLayout(key: string, allowCollapsed = false): Layout | undefined {
  const raw = localStorage.getItem(storagePrefix + key)
  if (!raw) return
  try {
    const sizes: unknown = JSON.parse(raw)
    if (validSizes(sizes)) {
      const [left, center, right] = sizes
      const layout = { left, center, right }
      if (panelKey(layout) === key || (allowCollapsed && ids.every(id => !layout[id] || key.includes(id)))) return layout
    }
  } catch {
    // A damaged entry should only affect this combination of panels.
  }
}

// Older versions saved zero-width panels under the expanded combination.
export function migrateCollapsedLayout(key: string) {
  const layout = readLayout(key, true)
  if (!layout || (!layout.center && !layout.right) || panelKey(layout) === key) return
  const collapsedKey = panelKey(layout)
  if (!readLayout(collapsedKey)) saveLayout(collapsedKey, layout)
  localStorage.removeItem(storagePrefix + key)
  return {
    leftSidebarVisible: layout.left > 0,
    centerPanelVisible: layout.center > 0,
    rightSidebarVisible: layout.right > 0,
  }
}

export function getPanelLayout(key: string, width: number, reset?: { side: 'left' | 'right'; current: Layout }) {
  const visible = ids.filter(id => key.includes(id))
  const min = {
    left: Math.min(40, minimum.left * 100 / width),
    center: Math.min(50, minimum.center * 100 / width),
    right: Math.min(40, minimum.right * 100 / width),
  }
  const total = visible.reduce((sum, id) => sum + min[id], 0)
  if (total > 99) for (const id of visible) min[id] *= 99 / total

  const saved = reset?.current ?? readLayout(key)
  const layout = { left: 0, center: 0, right: 0 }
  // Keep the opposite sidebar fixed on reset. The editor takes the remainder.
  const fill: Panel = visible.includes('center') ? 'center' : 'right'
  let remaining = 100
  const sides = reset?.side === 'left' ? ['right', 'left'] as const : ['left', 'right'] as const
  for (const id of sides) {
    if (!visible.includes(id) || id === fill) continue
    const reserved = visible.reduce((sum, other) =>
      other !== id && layout[other] === 0 ? sum + min[other] : sum, 0)
    const preferred = saved && reset?.side !== id ? saved[id] : defaults[id] * 100 / width
    layout[id] = Math.max(min[id], Math.min(preferred, remaining - reserved))
    remaining -= layout[id]
  }
  layout[fill] = remaining
  return { layout, min }
}
