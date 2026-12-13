'use client'

import { useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { CircleAlert, Cloud, CloudCheck, HardDrive, RefreshCw } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { captureWikiWorkspaceGuard, getWikiWorkspaceRevision } from '@/lib/wiki/context'
import type { WikiSyncStatus } from '@/types/wiki'
import { useWikiErrorMessage } from './use-wiki-error-message'

interface WikiSyncProps {
  status: WikiSyncStatus | null
  allowManual: boolean
  refresh: () => Promise<void>
}

const pendingSyncs = new Map<number, Promise<void>>()

// The folder and the settings dialog can both request a sync for the same workspace.
function requestManualSync() {
  const revision = getWikiWorkspaceRevision()
  const pending = pendingSyncs.get(revision)
  if (pending) return pending
  const isCurrent = captureWikiWorkspaceGuard()
  const request = import('@/lib/wiki/sync').then(async ({ syncWikiNow }) => {
    if (isCurrent()) await syncWikiNow()
  }).finally(() => pendingSyncs.delete(revision))
  pendingSyncs.set(revision, request)
  return request
}

function useWikiSync({ status, allowManual, refresh }: WikiSyncProps) {
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; at: number } | null>(null)
  const localError = failure && failure.at > (status?.completedAt ?? 0) ? failure.message : null
  const phase = busy || status?.phase === 'syncing' ? 'syncing' : localError ? 'failed' : status?.phase
  const canSync = allowManual && phase !== 'syncing'

  async function synchronize() {
    if (!canSync || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setFailure(null)
    const isCurrent = captureWikiWorkspaceGuard()
    const recordError = (cause: unknown) => {
      if (isCurrent()) setFailure({ message: cause instanceof Error ? cause.message : String(cause), at: Date.now() })
    }
    try {
      await requestManualSync()
    } catch (cause) {
      recordError(cause)
    } finally {
      try {
        if (isCurrent()) await refresh()
      } catch (cause) {
        recordError(cause)
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    }
  }

  return { phase, canSync, synchronize, error: localError || status?.error } as const
}

type WikiSyncState = ReturnType<typeof useWikiSync>

function SyncAction({ sync }: { sync: WikiSyncState }) {
  const t = useTranslations('wiki')
  if (!sync.canSync) return null
  return <Button variant={sync.phase === 'failed' || sync.phase === 'manual' ? 'outline' : 'ghost'} size="sm"
    className="w-fit self-start" onClick={() => void sync.synchronize()}>
    <RefreshCw data-icon="inline-start" />
    {t(sync.phase === 'failed' || sync.phase === 'waiting' ? 'retrySync' : 'syncNow')}
  </Button>
}

function SyncDetails({ status, sync }: { status: WikiSyncStatus | null; sync: WikiSyncState }) {
  const t = useTranslations('wiki')
  const syncError = useTranslations('settings.sync.switchPlan')
  const errorMessage = useWikiErrorMessage()
  const { phase, error } = sync
  return <>
    {phase === 'syncing' && status?.phase === 'syncing' && status.total !== undefined && status.checked !== undefined &&
      <span>{t('syncProgress', { checked: status.checked, total: status.total })}</span>}
    {phase === 'failed' && error && <span className="break-words">{formatSyncDataError(errorMessage(error), syncError)}</span>}
    {phase === 'waiting' && status?.missingPages && <span>{t('syncMissingPages')}</span>}
    {(phase === 'failed' || phase === 'waiting') && Boolean(status?.paths?.length) && <ul className="list-disc pl-4">
      {status?.paths?.map(path => <li key={path} className="break-all">{path}</li>)}
    </ul>}
  </>
}

const noticeTitles = { failed: 'syncFailed', syncing: 'syncInProgress', waiting: 'syncWaiting', manual: 'syncManual' } as const

export function WikiSyncNotice(props: WikiSyncProps) {
  const t = useTranslations('wiki')
  const sync = useWikiSync(props)
  const { phase } = sync
  if (!phase || (phase === 'idle' && !props.allowManual)) return null
  if (phase === 'idle') return <SyncAction sync={sync} />
  return <Alert variant={phase === 'failed' ? 'destructive' : 'default'} role={phase === 'failed' ? 'alert' : 'status'}>
    {phase === 'syncing' && <Spinner aria-hidden="true" className="motion-reduce:animate-none" />}
    <AlertTitle>{t(noticeTitles[phase])}</AlertTitle>
    <AlertDescription className="flex flex-col gap-2">
      <SyncDetails status={props.status} sync={sync} />
      <SyncAction sync={sync} />
    </AlertDescription>
  </Alert>
}

export function WikiSyncStatusButton(props: WikiSyncProps) {
  const t = useTranslations('wiki')
  const locale = useLocale()
  const sync = useWikiSync(props)
  const { status, allowManual } = props
  const synced = allowManual && sync.phase === 'idle' && status?.complete === true
  const phase = !allowManual ? 'local'
    : synced ? 'synced' : sync.phase || 'unknown'
  const label = t(`folder.sync.${phase}`)
  const Icon = phase === 'local' ? HardDrive : phase === 'synced' ? CloudCheck : phase === 'failed' ? CircleAlert : Cloud
  const checkedAt = synced && status?.completedAt && Number.isFinite(status.completedAt)
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(status.completedAt) : null

  return <Popover>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="sm" aria-label={`${t('folder.sync.label')} · ${label}`}>
        {phase === 'syncing' ? <Spinner data-icon="inline-start" className="motion-reduce:animate-none" />
          : <Icon data-icon="inline-start" className={phase === 'failed' ? 'text-destructive' : undefined} />}
        {label}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} aria-label={t('folder.sync.label')}
      className="max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto p-4">
      <PopoverHeader><PopoverTitle>{t('folder.sync.label')}</PopoverTitle></PopoverHeader>
      <div role="status" className="flex flex-col gap-2 text-sm text-muted-foreground">
        <p>{phase === 'local' ? t('folder.sync.localDescription') : phase === 'manual' ? t('syncManual') : label}</p>
        {checkedAt && <span>{t('folder.sync.lastCheck', { time: checkedAt })}</span>}
        {allowManual && <SyncDetails status={status} sync={sync} />}
      </div>
      <SyncAction sync={sync} />
    </PopoverContent>
  </Popover>
}
