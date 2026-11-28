'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { RefreshCw } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import type { WikiSyncStatus } from '@/types/wiki'
import { useWikiErrorMessage } from './use-wiki-error-message'

export function WikiSyncNotice({ status, allowManual, refresh }: {
  status: WikiSyncStatus | null
  allowManual: boolean
  refresh: () => Promise<void>
}) {
  const t = useTranslations('wiki')
  const syncError = useTranslations('settings.sync.switchPlan')
  const errorMessage = useWikiErrorMessage()
  const [busy, setBusy] = useState(false)
  const [lastFailure, setLastFailure] = useState<{ message: string; at: number } | null>(null)
  const localError = lastFailure && lastFailure.at > (status?.completedAt ?? 0) ? lastFailure.message : null
  const phase = busy || status?.phase === 'syncing' ? 'syncing' : localError ? 'failed' : status?.phase
  if (!phase || (phase === 'idle' && !allowManual)) return null

  async function synchronize() {
    setBusy(true)
    setLastFailure(null)
    try {
      const { syncWikiNow } = await import('@/lib/wiki/sync')
      await syncWikiNow()
    } catch (error) {
      setLastFailure({ message: error instanceof Error ? error.message : String(error), at: Date.now() })
    } finally {
      try { await refresh() } finally { setBusy(false) }
    }
  }

  const action = <Button variant={phase === 'failed' || phase === 'manual' ? 'outline' : 'ghost'} size="sm"
    className="w-fit self-start" onClick={() => void synchronize()}>
    <RefreshCw data-icon="inline-start" />
    {t(phase === 'failed' ? 'retrySync' : 'syncNow')}
  </Button>
  if (phase === 'idle') return action
  const title = { failed: 'syncFailed', syncing: 'syncInProgress', waiting: 'syncWaiting', manual: 'syncManual' } as const
  return <Alert variant={phase === 'failed' ? 'destructive' : 'default'} role={phase === 'failed' ? 'alert' : 'status'}>
    {phase === 'syncing' && <Spinner aria-hidden="true" className="motion-reduce:animate-none" />}
    <AlertTitle>{t(title[phase])}</AlertTitle>
    <AlertDescription className="flex flex-col gap-2">
      {phase === 'syncing' && status?.phase === 'syncing' && status.total !== undefined && status.checked !== undefined &&
        <span>{t('syncProgress', { checked: status.checked, total: status.total })}</span>}
      {phase === 'failed' && <span>{formatSyncDataError(errorMessage(localError || status?.error || ''), syncError)}</span>}
      {(phase === 'failed' || phase === 'waiting') && Boolean(status?.paths?.length) && <ul className="list-disc pl-4">
        {status?.paths?.map(path => <li key={path} className="break-all">{path}</li>)}
      </ul>}
      {phase !== 'syncing' && action}
    </AlertDescription>
  </Alert>
}
