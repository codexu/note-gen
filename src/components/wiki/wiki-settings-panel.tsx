'use client'

import { useTranslations } from 'next-intl'
import { usePathname } from 'next/navigation'
import { BookOpen, Pause, Play, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { updateWikiSettings } from '@/lib/wiki/settings'
import { assertWikiContextCurrent } from '@/lib/wiki/context'
import { pauseWikiQueue, resumeWikiQueue, retryAllFailedWikiJobs, retryWikiJob } from '@/lib/wiki/queue'
import type { useWikiData } from './use-wiki-data'
import { useWikiErrorMessage } from './use-wiki-error-message'
import { WikiTaskList } from './wiki-task-list'
import { WikiSyncNotice } from './wiki-sync-notice'
import { KnowledgeSettingCard } from './knowledge-setting-card'
import { WikiAdvancedSettings } from './wiki-advanced-settings'
import { useWikiActionScope } from './use-wiki-action-scope'

export function WikiSettingsPanel({ state, onShowMore }: { state: ReturnType<typeof useWikiData>; onShowMore: () => void }) {
  const t = useTranslations('wiki')
  const mobileRoute = usePathname().startsWith('/mobile')
  const errorMessage = useWikiErrorMessage()
  const { data, error, loading, refresh } = state
  const { busy, beginAction } = useWikiActionScope(data?.context.id ?? 'loading')

  async function run(action: () => Promise<unknown>) {
    if (!data) return
    const operation = beginAction()
    try {
      await assertWikiContextCurrent(data.context.id)
      if (!operation.isCurrent()) return
      const result = await action()
      if (result === 'empty-source' && operation.isCurrent()) toast.info(t('errors.WIKI_EMPTY_SOURCE'))
      if (operation.isCurrent()) await refresh()
    } catch (cause) {
      if (operation.isCurrent()) toast.error(t('failed'), { description: errorMessage(cause) })
    } finally { operation.finish() }
  }

  if (loading || !data) return <KnowledgeSettingCard
    title={t('wikiTitle')} description={t('wikiDescription')} icon={BookOpen} label={t('defaultMode')}
    actions={<Switch aria-label={t('enabled')} checked={false} disabled />}
  >
    {error ? <Alert variant="destructive"><AlertDescription>{t('loadFailed')}: {errorMessage(error)}</AlertDescription></Alert> : null}
  </KnowledgeSettingCard>

  const { settings, context, jobs, failedCount } = data
  const failedJobs = jobs.filter(job => job.status === 'failed')
  const activeJobs = jobs.filter(job => job.status !== 'failed')
  const retry = (job: (typeof jobs)[number]) => run(() => retryWikiJob(job.id, { expectedContextId: context.id }))
  const rebuild = (job: (typeof jobs)[number]) => run(() => retryWikiJob(job.id, { overwriteEdited: true, expectedContextId: context.id }))
  return <KnowledgeSettingCard
    title={t('wikiTitle')}
    description={t('wikiDescription')}
    icon={BookOpen}
    label={t('defaultMode')}
    enabled={settings.enabled}
    actions={<Switch aria-label={t('enabled')} checked={settings.enabled} disabled={busy} onCheckedChange={value => void run(() => updateWikiSettings({ enabled: value }, context.id))} />}
  >
    {settings.enabled ? <>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">{t(mobileRoute ? 'folderManagementMobileHint' : 'folderManagementHint')}</p>
        {settings.started ? <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{t(settings.paused ? 'statuses.paused' : 'automaticMaintenance')}</Badge>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => settings.paused ? resumeWikiQueue({ unpause: true, expectedContextId: context.id }) : pauseWikiQueue(context.id))}>{settings.paused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}{settings.paused ? t('resume') : t('pause')}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('foregroundNotice')}</p>
        </> : null}
        {failedJobs.length > 0 && <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t('failedTasks', { count: failedCount })}</h3>
            {data.retryableFailedCount > 0 && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void run(() => retryAllFailedWikiJobs(context.id))}>
              <RefreshCw data-icon="inline-start" />{t('retryAll')}
            </Button>}
          </div>
          <WikiTaskList jobs={failedJobs} data={data} busy={busy} onRetry={retry} onRebuild={rebuild} />
          {failedCount > failedJobs.length && <Button variant="ghost" size="sm" onClick={onShowMore}>{t('folder.showMore')}</Button>}
        </section>}
      </div>
      <WikiAdvancedSettings
        settings={settings} contextId={context.id} busy={busy} label={t('wikiAdvanced')}
        onUpdate={patch => run(() => updateWikiSettings(patch, context.id))}
      >
        {activeJobs.length ? <WikiTaskList jobs={activeJobs} data={data} busy={busy} onRetry={retry} />
          : !failedJobs.length && <p className="text-sm text-muted-foreground">{t('noTasks')}</p>}
        <p className="text-xs text-muted-foreground">{t('syncNotice')}</p>
      </WikiAdvancedSettings>
    </> : null}
    <WikiSyncNotice key={context.id} status={data.syncStatus} allowManual={context.provider !== 'local'} refresh={refresh} />
  </KnowledgeSettingCard>
}
