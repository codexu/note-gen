'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  Loader2,
  RefreshCw,
  Settings,
  UploadCloud,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { cn } from '@/lib/utils'
import { restoreCurrentRemoteContent, usePlatformSwitchStore } from '@/stores/sync-platform-switch'
import { useSyncActivity, syncErrorText } from '@/stores/sync-activity'
import {
  getAutoDataSyncState,
  ignoreAutoDataSyncFailure,
  retryAutoDataSync,
  subscribeAutoDataSyncState,
  type AutoDataSyncPhase,
  type AutoDataSyncState,
} from '@/lib/sync/auto-data-sync-queue'

interface RecordSyncStatusBannerProps {
  settingsHref?: string
  onSettingsClick?: () => void
  compact?: boolean
  showWaitingProvider?: boolean
  className?: string
}

type BannerTone = 'neutral' | 'success' | 'warning' | 'danger'

const SUCCESS_VISIBLE_DURATION = 2_000

export function RestoreRemoteButton({ disabled, onStart, className }: {
  disabled?: boolean
  onStart?: () => void
  className?: string
}) {
  const t = useTranslations('settings.sync.switchPlan')
  const offline = useSyncActivity(state => state.offline)
  const switching = usePlatformSwitchStore(state => Boolean(state.platform))
  const [starting, setStarting] = useState(false)
  async function restore() {
    setStarting(true)
    try {
      onStart?.()
      await restoreCurrentRemoteContent()
    } catch (error) {
      toast({ title: t('restoreFailed'), description: syncErrorText(error), variant: 'destructive' })
    } finally {
      setStarting(false)
    }
  }
  return (
    <Button type="button" size="sm" variant="outline" className={className}
      disabled={disabled || offline || switching || starting} onClick={() => void restore()}>
      <DownloadCloud data-icon="inline-start" aria-hidden="true" />
      {t('restoreRemote')}
    </Button>
  )
}

export function IgnoreSyncFailureButton({ failedAt }: { failedAt: number | null }) {
  const t = useTranslations('syncOverview')
  const [busy, setBusy] = useState(false)
  async function ignore() {
    setBusy(true)
    try {
      await ignoreAutoDataSyncFailure(failedAt)
    } catch {
      toast({ title: t('failed'), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button type="button" variant="outline" disabled={busy} aria-busy={busy}
      title={t('ignoreHint')} onClick={() => void ignore()}>
      {t('ignoreFailure')}
    </Button>
  )
}

function getToneClassName(tone: BannerTone) {
  switch (tone) {
    case 'success':
      return 'border-primary/20 bg-primary/5 text-foreground'
    case 'warning':
      return 'border-border bg-muted/50 text-foreground'
    case 'danger':
      return 'border-destructive/30 bg-destructive/10 text-danger-text'
    case 'neutral':
    default:
      return 'border-border bg-muted/35 text-foreground'
  }
}

function getIcon(phase: AutoDataSyncPhase, showSuccess: boolean) {
  if (showSuccess) {
    return <CheckCircle2 className="size-4 shrink-0" />
  }

  switch (phase) {
    case 'checking_remote':
      return <Loader2 className="size-4 shrink-0 animate-spin" />
    case 'uploading':
      return <UploadCloud className="size-4 shrink-0" />
    case 'downloading':
      return <DownloadCloud className="size-4 shrink-0" />
    case 'conflict':
    case 'failed':
      return <AlertTriangle className="size-4 shrink-0" />
    case 'waiting_provider':
      return <Settings className="size-4 shrink-0" />
    case 'idle':
    default:
      return <CheckCircle2 className="size-4 shrink-0" />
  }
}

function getTone(phase: AutoDataSyncPhase, showSuccess: boolean): BannerTone {
  if (showSuccess) {
    return 'success'
  }

  if (phase === 'failed' || phase === 'conflict') {
    return 'danger'
  }

  if (phase === 'waiting_provider') {
    return 'warning'
  }

  return 'neutral'
}

function getBannerTitle(
  phase: AutoDataSyncPhase,
  showSuccess: boolean,
  t: ReturnType<typeof useTranslations>
) {
  if (showSuccess) {
    return t('synced')
  }

  if (phase === 'uploading') {
    return t('uploadingRecords')
  }

  if (phase === 'downloading') {
    return t('downloading')
  }

  return t(phase)
}

export function RecordSyncStatusBanner({
  settingsHref,
  onSettingsClick,
  compact = false,
  showWaitingProvider = false,
  className,
}: RecordSyncStatusBannerProps) {
  const t = useTranslations('record.syncStatus')
  const tSyncError = useTranslations('settings.sync.switchPlan')
  const router = useRouter()
  const [syncState, setSyncState] = useState<AutoDataSyncState>(getAutoDataSyncState())
  const [showSuccess, setShowSuccess] = useState(false)
  const lastCompletedAtRef = useRef<number | null>(syncState.lastCompletedAt)

  useEffect(() => subscribeAutoDataSyncState(setSyncState), [])

  useEffect(() => {
    if (syncState.lastCompletedAt === lastCompletedAtRef.current) return
    lastCompletedAtRef.current = syncState.lastCompletedAt
    const manualSuccess = syncState.lastCompletedDomain === 'records' && syncState.lastCompletedMode === 'manual'
    setShowSuccess(manualSuccess)
    if (!manualSuccess) return
    const timer = window.setTimeout(() => setShowSuccess(false), SUCCESS_VISIBLE_DURATION)
    return () => window.clearTimeout(timer)
  }, [syncState.lastCompletedAt, syncState.lastCompletedDomain, syncState.lastCompletedMode])

  const phase = syncState.phase
  const shouldShow = useMemo(() => {
    if (phase === 'idle') return showSuccess
    // Automatic activity stays in the sync panel without moving the record list.
    if (syncState.syncMode !== 'manual' && !['failed', 'conflict', 'waiting_provider'].includes(phase)) return false
    if (!syncState.affectedDomains.includes('records') && phase !== 'waiting_provider') {
      return false
    }

    if (phase === 'waiting_provider' && !showWaitingProvider) {
      return false
    }

    if (phase === 'uploading' && syncState.currentDomain === 'settings') {
      return false
    }

    return true
  }, [phase, showSuccess, showWaitingProvider, syncState.affectedDomains, syncState.currentDomain, syncState.syncMode])

  if (!shouldShow) {
    return null
  }

  const tone = getTone(phase, phase === 'idle' && showSuccess)
  const isBusy = phase === 'uploading' || phase === 'downloading'
  const title = getBannerTitle(phase, phase === 'idle' && showSuccess, t)
  const description = syncState.lastError && formatSyncDataError(syncState.lastError, tSyncError)

  return (
    <div
      role={phase === 'failed' || phase === 'conflict' ? 'alert' : 'status'}
      className={cn(
        'border-y px-3 py-2',
        getToneClassName(tone),
        className
      )}
    >
      <div className={cn('flex min-w-0 items-center gap-2', compact ? 'text-xs' : 'text-sm')}>
        {getIcon(phase, phase === 'idle' && showSuccess)}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{title}</div>
          {description && !compact ? (
            <div className="truncate text-xs opacity-80">{description}</div>
          ) : null}
        </div>
        {isBusy ? <Loader2 className="size-3.5 shrink-0 animate-spin opacity-80" /> : null}
        {phase === 'failed' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => void retryAutoDataSync('records')}
          >
            <RefreshCw data-icon="inline-start" />
            {t('retry')}
          </Button>
        ) : null}
        {(phase === 'failed' || phase === 'waiting_provider') && (onSettingsClick || settingsHref) ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => onSettingsClick ? onSettingsClick() : settingsHref && router.push(settingsHref)}
          >
            <Settings data-icon="inline-start" />
            {t('settings')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
