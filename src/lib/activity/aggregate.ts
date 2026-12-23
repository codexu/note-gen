import { format, startOfWeek, subWeeks } from 'date-fns'
import type { ActivityCalendarData, ActivityDaySummary, ActivityHeatmapWeek } from './types'

export function emptyActivityDay(day: string): ActivityDaySummary {
  return { day, totalCount: 0, counts: { record: 0, chat: 0, writing: 0, canvas: 0 } }
}

// Only materialize the cells that fit in this view. Totals and streaks still
// use all active days, including those outside the visible window.
export function buildActivityHeatmap(data: ActivityCalendarData, weekCount: number): ActivityHeatmapWeek[] {
  if (weekCount <= 0) return []
  const firstDay = startOfWeek(subWeeks(data.generatedAt, weekCount - 1), { weekStartsOn: 0 })
  const cursor = new Date(format(firstDay, 'yyyy-MM-dd') + 'T00:00:00Z')
  return Array.from({ length: weekCount }, () => ({
    days: Array.from({ length: 7 }, () => {
      const day = cursor.toISOString().slice(0, 10)
      cursor.setUTCDate(cursor.getUTCDate() + 1)
      return data.days.get(day) ?? emptyActivityDay(day)
    }),
  }))
}
