import { addDays, parseISO } from 'date-fns'

import { getActivityDayCounts, getActivityEventsInRange } from '@/db/activity'
import type { ActivityCalendarData, ActivityDaySummary, ActivityEntry } from './types'

export async function loadActivityDayEntries(day: string): Promise<ActivityEntry[]> {
  // Local midnight to local midnight also covers 23- and 25-hour days.
  const start = parseISO(day)
  const events = await getActivityEventsInRange(start.getTime(), addDays(start, 1).getTime())
  return events.map(event => ({
    id: `${event.source}-${event.id}`,
    source: event.source,
    timestamp: event.createdAt,
    title: event.title,
    description: event.description ?? undefined,
    path: event.path ?? undefined,
    tagId: event.tagId ?? undefined,
  }))
}

export async function loadActivityCalendarData(): Promise<ActivityCalendarData> {
  const rows = await getActivityDayCounts()
  const days = new Map<string, ActivityDaySummary>()
  const totals = {
    totalCount: 0,
    activeDays: rows.length,
    recordCount: 0,
    chatCount: 0,
    writingCount: 0,
    canvasCount: 0,
  }

  for (const { day, record, chat, writing, canvas } of rows) {
    const totalCount = record + chat + writing + canvas
    totals.totalCount += totalCount
    totals.recordCount += record
    totals.chatCount += chat
    totals.writingCount += writing
    totals.canvasCount += canvas
    days.set(day, { day, totalCount, counts: { record, chat, writing, canvas } })
  }

  return { generatedAt: Date.now(), days, totals, latestDay: days.get(rows[0]?.day) }
}
