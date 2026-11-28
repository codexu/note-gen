import { useLayoutEffect } from 'react'
import { create } from 'zustand'

const useRecordTabRetentionStore = create<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map())
const noRetainedTabs: ReadonlySet<string> = new Set()

export function useRetainedRecordTabs(groupId: string) {
  return useRecordTabRetentionStore(groups => groups.get(groupId) ?? noRetainedTabs)
}

export function useRetainRecordTab(groupId: string | undefined, tabId: string | undefined, retain: boolean) {
  useLayoutEffect(() => {
    if (!groupId || !tabId || !retain) return
    useRecordTabRetentionStore.setState(groups => {
      const next = new Map(groups)
      next.set(groupId, new Set([...(groups.get(groupId) ?? []), tabId]))
      return next
    }, true)
    return () => {
      useRecordTabRetentionStore.setState(groups => {
        const next = new Map(groups)
        const tabs = new Set(groups.get(groupId))
        tabs.delete(tabId)
        if (tabs.size) next.set(groupId, tabs)
        else next.delete(groupId)
        return next
      }, true)
    }
  }, [groupId, tabId, retain])
}

export type RecordTabCloseGuard = () => 'dirty' | 'saving' | null

const guardsByGroup = new Map<string, Map<string, RecordTabCloseGuard>>()

export function registerRecordTabCloseGuard(groupId: string, tabId: string, read: RecordTabCloseGuard) {
  const group = guardsByGroup.get(groupId) ?? new Map<string, RecordTabCloseGuard>()
  const guard = () => read()
  guardsByGroup.set(groupId, group)
  group.set(tabId, guard)

  return () => {
    if (group.get(tabId) !== guard) return
    group.delete(tabId)
    if (!group.size) guardsByGroup.delete(groupId)
  }
}

export function getRecordTabCloseGuards(groupId: string, tabIds: readonly string[]) {
  const group = guardsByGroup.get(groupId)
  if (!group) return []

  return tabIds.flatMap(tabId => {
    const guard = group.get(tabId)
    return guard ? [guard] : []
  })
}
