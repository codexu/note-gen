export const mobileTabs = ['chat', 'writing', 'record', 'canvas'] as const
export type MobileTab = typeof mobileTabs[number]

export function mobileTab(path: string): MobileTab | undefined {
  if (path === '/mobile/record/detail') return 'record'
  if (path === '/mobile/canvas/editor') return 'canvas'
  return mobileTabs.find(tab => path === '/mobile/' + tab)
}

export function tabRoute(tab: MobileTab, markId: number | null, canvasId: string | null) {
  if (tab === 'record' && markId && Number.isSafeInteger(markId) && markId > 0) {
    return '/mobile/record/detail?id=' + markId
  }
  if (tab === 'canvas' && canvasId) return '/mobile/canvas/editor?id=' + encodeURIComponent(canvasId)
  return '/mobile/' + tab
}

// Only durable destinations belong in the launch state. Drop transient query
// parameters (including searches) and fall back to the collection for bad IDs.
export function mobileLaunchRoute(url?: string | null) {
  const [path, query] = (url || '').split('?')
  const tab = mobileTab(path)
  if (!tab) return '/mobile/chat'
  const id = new URLSearchParams(query).get('id')
  if (path === '/mobile/record/detail') return tabRoute(tab, Number(id), null)
  if (path === '/mobile/canvas/editor') return tabRoute(tab, null, id?.trim() || null)
  return '/mobile/' + tab
}
