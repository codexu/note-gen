'use client'

import { format } from 'date-fns'
import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'

import { backfillActivityEvents } from '@/db/activity'
import { loadActivityCalendarData } from '@/lib/activity'
import { emptyActivityDay } from '@/lib/activity/aggregate'
import type { ActivityCalendarData, ActivityDaySummary } from '@/lib/activity/types'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'

// The event log is shared by all calendar views. Keep the last successful
// snapshot visible while refreshing, even if the drawer closes mid-request.
const useCalendar = create<{
  data: ActivityCalendarData | null
  loading: boolean
}>(() => ({ data: null, loading: true }))

let reading = false
let invalidated = false

async function refreshCalendar(afterWrite = false) {
  if (reading) {
    if (afterWrite) invalidated = true
    return
  }
  reading = true
  useCalendar.setState({ loading: true })
  try {
    do {
      invalidated = false
      try {
        useCalendar.setState({ data: await loadActivityCalendarData() })
      } catch (error) {
        console.error('Failed to load activity counts:', error)
      }
    } while (invalidated)
  } finally {
    reading = false
    useCalendar.setState({ loading: false })
  }
}

let historyTask: Promise<void> | undefined
let historyKey: string | undefined

async function reconcileHistory(workspace: string, force = false): Promise<void> {
  const key = JSON.stringify([workspace, format(new Date(), 'yyyy-MM-dd')])
  if (historyTask) {
    if (historyKey === key) return historyTask
    await historyTask
    if (workspace !== useSettingStore.getState().workspacePath) return
    return reconcileHistory(workspace, force)
  }
  if (!force && historyKey === key) return
  historyKey = key
  historyTask = backfillActivityEvents(() => { void refreshCalendar(true) }, force)
    .then(complete => {
      if (!complete) historyKey = undefined
    })
    .catch(error => {
      historyKey = undefined
      console.error('Failed to backfill activity history:', error)
    })
    .finally(() => { historyTask = undefined })
  return historyTask
}

export function useActivityData(active = true, settled = true) {
  const { data, loading } = useCalendar()
  const [selection, setSelection] = useState<string>()
  const workspace = useSettingStore(state => state.workspacePath)
  const ready = useSettingsHydrationStore(state => state.status === 'ready')

  useEffect(() => {
    if (active) void refreshCalendar()
  }, [active, workspace])

  const hasData = data !== null
  useEffect(() => {
    if (!active || !hasData || !ready || !settled) return
    void reconcileHistory(workspace)
  }, [active, hasData, ready, settled, workspace])

  const selectedDay = useMemo(() => {
    if (!selection) return data?.latestDay
    return data?.days.get(selection) ?? emptyActivityDay(selection)
  }, [data, selection])

  function refreshActivity() {
    void refreshCalendar()
    if (ready) void reconcileHistory(workspace, true)
  }

  return {
    data, selectedDay, loading, refreshActivity,
    setSelectedDay: (day: ActivityDaySummary) => setSelection(day.day),
  }
}
