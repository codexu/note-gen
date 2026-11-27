'use client'

// Fork（almanac ALMNC-96.4）：從研究圖開原筆記；大綱和右側面板共用。失敗只掛在開的那一則上。
import { useState } from 'react'
import { openResearchNote } from '@/lib/research-map/open'
import type { ResearchScope } from '@/lib/research-map/types'
import { useResearchMapStore } from '@/stores/research-map'

export type ResearchOpenFailure = 'not-found' | 'failed'

export function useOpenResearchNote(scope: ResearchScope) {
  const [failed, setFailed] = useState<{ noteId: string, reason: ResearchOpenFailure } | null>(null)
  const open = async (noteId: string) => {
    setFailed(null)
    const openedFrom = useResearchMapStore.getState().mocId
    // 研究圖還開著、而且還是同一個領域；筆記庫有沒有換由 openResearchNote 比對 scope。
    const result = await openResearchNote(scope, noteId, undefined, () => {
      const state = useResearchMapStore.getState()
      return state.visible && state.mocId === openedFrom
    })
    if (result === 'not-found' || result === 'failed') setFailed({ noteId, reason: result })
  }
  return { open, failureOf: (noteId: string | undefined) => failed && failed.noteId === noteId ? failed.reason : null }
}
