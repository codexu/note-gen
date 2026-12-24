'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Spinner } from '@/components/ui/spinner'
import { Progress } from '@/components/ui/progress'
import type { SyncEstimate } from '@/lib/sync/sync-progress'

export function SyncProgress({ estimate, completed = false, paused = false }: {
  estimate: SyncEstimate | null
  completed?: boolean
  paused?: boolean
}) {
  const t = useTranslations('settings.sync.switchPlan')
  const [expiredAt, setExpiredAt] = useState(0)
  const sampledAt = estimate?.sampledAt
  const rate = !paused && !completed && estimate?.rate
  useEffect(() => {
    if (!rate || !sampledAt) return
    const timer = setTimeout(() => setExpiredAt(sampledAt), Math.max(0, sampledAt + 15_000 - Date.now()))
    return () => clearTimeout(timer)
  }, [rate, sampledAt])
  if (!estimate && !completed) return <div className="flex items-center gap-2 text-xs text-muted-foreground">
    <Spinner />{t('estimating')}
  </div>
  const percent = completed ? 100 : Math.floor(estimate?.percent ?? 0)
  const seconds = rate && estimate && expiredAt < estimate.sampledAt
    ? Math.ceil((100 - estimate.percent) / rate) : 0
  const eta = seconds <= 0 || seconds > 86400 ? t('estimating')
    : seconds < 60 ? t('remainingSeconds', { count: seconds })
    : seconds < 3600 ? t('remainingMinutes', { count: Math.ceil(seconds / 60) })
    : t('remainingHours', { count: Math.ceil(seconds / 3600) })
  return <div className="flex w-full min-w-0 flex-col gap-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs tabular-nums">
      <span className="font-medium">{t('overallProgress')} {percent}%</span>
      {!paused && !completed && <span className="text-muted-foreground">{eta}</span>}
    </div>
    <Progress value={percent} aria-label={t('overallProgress')} />
  </div>
}
