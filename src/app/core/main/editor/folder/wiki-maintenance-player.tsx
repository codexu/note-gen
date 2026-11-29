'use client'

import { useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { CircleAlert, CircleCheck, Clock3, FolderSearch, Inbox, ListOrdered, LoaderCircle, Pause, Play, Power, RefreshCw, Settings2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ActivityShineBorder } from '@/components/ui/shine-border'
import { useWikiActionScope } from '@/components/wiki/use-wiki-action-scope'
import type { useWikiData } from '@/components/wiki/use-wiki-data'
import { useWikiErrorMessage } from '@/components/wiki/use-wiki-error-message'
import { getWikiTaskTitle, WikiTaskList } from '@/components/wiki/wiki-task-list'
import { cn } from '@/lib/utils'
import { assertWikiContextCurrent } from '@/lib/wiki/context'
import { estimateWikiScope, pauseWikiQueue, resumeWikiQueue, retryAllFailedWikiJobs, retryWikiJob, startWikiCompilation } from '@/lib/wiki/queue'
import { isWikiSourceSelected } from '@/lib/wiki/settings'
import { useWikiActivityStore } from '@/stores/wiki-activity'
import { isWikiNoteScope, wikiJobNeedsBackup, type WikiJob } from '@/types/wiki'
import { WikiMaintenanceSettings } from './wiki-maintenance-settings'

type WikiData = NonNullable<ReturnType<typeof useWikiData>['data']>
type GuardedRun = (action: (isCurrent: () => boolean) => Promise<void | 'empty-source'>) => Promise<void>
type Section = 'settings' | 'queue' | 'issues'

function TaskDetails({ data, busy, run, jobs, issues }: {
  data: WikiData
  busy: boolean
  run: GuardedRun
  jobs: WikiJob[]
  issues: boolean
}) {
  const t = useTranslations('wiki')
  const [limit, setLimit] = useState(10)
  const contextId = data.context.id
  const retryResumesQueue = issues && data.settings.enabled && data.settings.started && data.settings.paused
    && (data.retryableFailedCount > 0 || jobs.some(job => job.status === 'failed' && wikiJobNeedsBackup(job)))

  return <div className="flex flex-col gap-3 [&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-description]]:break-words">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium">{t(issues ? 'folder.issues' : 'folder.pendingTasks')}</h3>
      {issues && data.settings.enabled && data.retryableFailedCount > 1 && (
        <Button variant="outline" size="sm" disabled={busy}
          onClick={() => void run(() => retryAllFailedWikiJobs(contextId))}>
          <RefreshCw data-icon="inline-start" />{t('retryAll')}
        </Button>
      )}
    </div>
    {retryResumesQueue && <p className="text-sm text-muted-foreground">{t('folder.player.retryResumesQueue')}</p>}
    {jobs.length ? <WikiTaskList jobs={jobs.slice(0, limit)} data={data} busy={busy}
      onRetry={job => void run(() => retryWikiJob(job.id, { expectedContextId: contextId }))}
      onRebuild={job => void run(() => retryWikiJob(job.id, { overwriteEdited: true, expectedContextId: contextId }))} />
      : <p role="status" className="text-sm text-muted-foreground">{t(issues ? 'folder.player.clear' : 'noTasks')}</p>}
    {jobs.length > limit && <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>
      {t('folder.showMore')}
    </Button>}
  </div>
}

export function WikiMaintenancePlayer({ data, refresh }: { data: WikiData; refresh: () => Promise<void> }) {
  const t = useTranslations('wiki')
  const errorMessage = useWikiErrorMessage()
  const { jobs, settings, context } = data
  const { busy, beginAction } = useWikiActionScope(context.id)
  const [section, setSection] = useState<Section | null>(null)
  const detailsId = useId()
  const active = useWikiActivityStore(state => state.active?.contextId === context.id
    && state.active.workspaceKey === context.workspaceKey ? state.active : null)
  const activeJob = active ? jobs.find(job => job.id === active.jobId) : undefined
  const currentTitle = activeJob && getWikiTaskTitle(activeJob, data)
  const issues = jobs.filter(job => job.status === 'failed' || (job.status === 'paused' && job.stage === 'waiting-source'))
  if (section === 'issues' && issues.length === 0) setSection(null)
  // Runtime activity ends before the asynchronous job snapshot refreshes.
  const queue = jobs.filter(job => job.status !== 'failed' && !(job.status === 'paused' && job.stage === 'waiting-source'))
    .map(job => {
      if (job.id === active?.jobId) return { ...job, status: 'running' as const }
      if (job.status === 'running') return { ...job, status: 'pending' as const }
      return job
    })
    .sort((a, b) => Number(b.id === active?.jobId) - Number(a.id === active?.jobId))
  const needsSetup = !settings.enabled || (!settings.started && !settings.scopes.some(scope =>
    scope.enabled && scope.effect !== 'exclude' && isWikiNoteScope(scope)))
  const monitoring = settings.enabled && settings.started && !settings.paused
  const actionLabel = t(!settings.started ? 'start' : monitoring ? 'pause' : 'resume')
  const ActionIcon = monitoring ? Pause : Play
  const settingsLabel = t(needsSetup ? 'folder.player.configure' : 'folder.maintenanceSettings')
  const working = monitoring && active !== null

  async function run(action: Parameters<GuardedRun>[0]) {
    if (busy) return
    const operation = beginAction()
    try {
      await assertWikiContextCurrent(context.id)
      if (!operation.isCurrent()) return
      const result = await action(operation.isCurrent)
      if (result === 'empty-source' && operation.isCurrent()) toast.info(t('errors.WIKI_EMPTY_SOURCE'))
      if (operation.isCurrent()) await refresh()
    } catch (cause) {
      if (operation.isCurrent()) toast.error(t('failed'), { description: errorMessage(cause) })
    } finally { operation.finish() }
  }

  function toggleSection(next: Section) {
    setSection(current => current === next ? null : next)
  }

  function toggleMaintenance() {
    if (settings.started) {
      void run(() => monitoring ? pauseWikiQueue(context.id) : resumeWikiQueue({ unpause: true, expectedContextId: context.id }))
      return
    }
    void run(async isCurrent => {
      const scope = await estimateWikiScope(context.id)
      if (!isCurrent()) return
      if (!scope.selectedCount) {
        setSection('settings')
        toast.info(t('folder.emptySelection'))
        return
      }
      await startWikiCompilation(context.id)
    })
  }

  function getStatus() {
    const neutral = 'bg-muted text-muted-foreground'
    const info = 'bg-info/10 text-info-foreground'
    const warning = 'bg-warning/10 text-warning-foreground'
    if (!settings.enabled) return { label: t('folder.player.disabled'), icon: Power, tone: neutral }
    if (!settings.started) {
      return needsSetup
        ? { label: t('scopeEmpty'), icon: FolderSearch, tone: neutral }
        : { label: t('folder.player.ready'), icon: Play, tone: info }
    }
    if (settings.paused) return { label: t('folder.player.paused'), icon: Pause, tone: warning }
    if (active) {
      const fallback = active.jobId.startsWith('source:') ? t('sourceTask') : t('topicTask')
      return { label: t('folder.workingOn', { title: currentTitle || fallback }), icon: LoaderCircle, tone: info }
    }
    if (queue.length) return { label: t('folder.player.queued'), icon: Clock3, tone: warning }
    if (issues.length) return { label: t('folder.player.needsAttention', { count: issues.length }), icon: CircleAlert, tone: 'bg-destructive/10 text-destructive' }
    const sources = data.sources.filter(state => state.sourceType === 'article'
      && state.status !== 'deleted' && state.status !== 'excluded' && isWikiSourceSelected(state.source, settings))
    const completed = sources.length > 0 && sources.every(state => state.status === 'ready')
    return completed
      ? { label: t('folder.player.completed'), icon: CircleCheck, tone: 'bg-success/10 text-success-foreground' }
      : { label: t('folder.player.idle'), icon: Inbox, tone: neutral }
  }

  const { label: status, icon: StatusIcon, tone } = getStatus()
  return <section aria-label={t('folder.maintenanceTitle')} className="relative min-w-0 shrink-0 rounded-xl border bg-muted/30">
    {working && <ActivityShineBorder />}
    <div className="flex min-w-0 flex-wrap items-center gap-2 p-2.5 @sm:gap-3 @sm:px-4">
      <span aria-hidden="true" className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', tone)}>
        <StatusIcon className={cn('size-5', working && 'motion-safe:animate-spin')} />
      </span>
      <p role="status" className="min-w-16 flex-1 truncate text-sm font-medium" title={status}>{status}</p>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {!needsSetup && <Button variant="ghost" size="sm" aria-label={actionLabel} title={actionLabel} disabled={busy} onClick={toggleMaintenance}>
          <ActionIcon aria-hidden="true" />
          <span className="hidden @lg:inline">{actionLabel}</span>
        </Button>}
        {(['queue', 'issues'] as const).map(kind => {
          const isIssue = kind === 'issues'
          const count = isIssue ? issues.length : queue.length
          if (isIssue && count === 0) return null
          const TaskIcon = isIssue ? CircleAlert : ListOrdered
          const label = t(isIssue ? 'folder.player.issues' : 'folder.player.queue')
          return <Button key={kind} variant="ghost" size="sm" aria-expanded={section === kind} aria-controls={detailsId}
            aria-label={`${label} · ${count}`} title={`${label} · ${count}`} disabled={!count && section !== kind}
            className={cn('gap-1 tabular-nums', isIssue && 'text-destructive')} onClick={() => toggleSection(kind)}>
            <TaskIcon data-icon="inline-start" />
            <span className="hidden @lg:inline">{label}</span>{count}
          </Button>
        })}
        <Button variant="ghost" size="sm" aria-expanded={section === 'settings'} aria-controls={detailsId}
          aria-label={settingsLabel} title={settingsLabel} onClick={() => toggleSection('settings')}>
          <Settings2 aria-hidden="true" />
          <span className="hidden @lg:inline">{settingsLabel}</span>
        </Button>
      </div>
    </div>
    <div id={detailsId} hidden={!section} className="max-h-[50dvh] overflow-y-auto overscroll-contain rounded-b-xl border-t bg-background/60 p-3 @sm:p-4">
      {section === 'settings' && <WikiMaintenanceSettings data={data} busy={busy} run={run} />}
      {(section === 'issues' || section === 'queue') && <TaskDetails key={section} data={data} busy={busy} run={run}
        jobs={section === 'issues' ? issues : queue} issues={section === 'issues'} />}
    </div>
  </section>
}
