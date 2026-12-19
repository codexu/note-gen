'use client'

import { useMemo } from 'react'
import type { DragEndEvent } from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import useSettingStore, { type RecordToolbarItem } from '@/stores/setting'

export function useRecordToolbarOrder(include: (item: RecordToolbarItem) => boolean) {
  const config = useSettingStore(state => state.recordToolbarConfig)
  const save = useSettingStore(state => state.setRecordToolbarConfig)
  const ordered = useMemo(() => [...config].sort((a, b) => a.order - b.order), [config])
  const items = useMemo(() => ordered.filter(include), [ordered, include])

  function reorder({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const from = items.findIndex(item => item.id === active.id)
    const to = items.findIndex(item => item.id === over.id)
    if (from < 0 || to < 0) return
    // Only the rendered items move. Preserve slots for hidden and unknown tools.
    const moved = arrayMove(items, from, to)
    let index = 0
    void save(ordered.map((item, order) => ({
      ...(include(item) ? moved[index++] : item),
      order,
    })))
  }

  return { items, reorder }
}
