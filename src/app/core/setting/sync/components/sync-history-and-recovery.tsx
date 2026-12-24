'use client'

import dynamic from 'next/dynamic'
import { History, ArchiveRestore } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'

import { RestoreRemoteButton } from '@/components/record-sync-status-banner'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { useSyncActivity, syncErrorText } from '@/stores/sync-activity'
import { usePlatformSwitchStore } from '@/stores/sync-platform-switch'

const NoteRecoveryHistory = dynamic(() => import('@/app/core/main/note-recovery-history').then(module => module.NoteRecoveryHistory))

export function SyncHistoryAndRecovery() {
  const t = useTranslations('settings.sync')
  const a = useTranslations('syncOverview.activity')
  const locale = useLocale()
  const scope = useSyncActivity(state => state.scope)
  const history = useSyncActivity(state => state.history)
  const managedFolder = useSyncActivity(state => state.managedFolder)
  const switching = usePlatformSwitchStore(state => Boolean(state.platform))

  return <>
    {!managedFolder && <AccordionItem value="history">
      <AccordionTrigger className="items-center justify-start gap-3 py-3.5 hover:no-underline">
        <History aria-hidden className="mx-2 size-4 text-muted-foreground" />
        {a('recent')}
      </AccordionTrigger>
      <AccordionContent>
        {history.length ? <ol className="max-h-64 divide-y overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere]">
          {history.map((item, index) => <li key={index} className="space-y-1 py-2">
            <div>{item.path}</div>
            <div className="text-muted-foreground">
              {a(item.action)} · {a(item.phase)} · {new Date(item.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
            </div>
            {item.error && <div className="select-text">{syncErrorText(item.error)}</div>}
          </li>)}
        </ol> : <span className="text-muted-foreground">{t('noFileActivity')}</span>}
      </AccordionContent>
    </AccordionItem>}
    <AccordionItem value="recovery">
      <AccordionTrigger className="items-center justify-start gap-3 py-3.5 hover:no-underline">
        <ArchiveRestore aria-hidden className="mx-2 size-4 text-muted-foreground" />
        {t('recoveryTools')}
      </AccordionTrigger>
      <AccordionContent className="space-y-4">
        {!managedFolder && scope && <NoteRecoveryHistory key={scope} scope={scope} disabled={switching} />}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1">
            <div className="font-medium">{t('restoreFromRemote')}</div>
            <div className="text-xs leading-relaxed text-muted-foreground">{t('restoreFromRemoteHint')}</div>
          </div>
          <RestoreRemoteButton className="max-sm:w-full" />
        </div>
      </AccordionContent>
    </AccordionItem>
  </>
}
