'use client'

import { useMemo } from 'react'
import { useTranslations } from 'next-intl'
import { BookOpen } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useWikiData } from '@/components/wiki/use-wiki-data'
import { useWikiErrorMessage } from '@/components/wiki/use-wiki-error-message'
import { useWikiNavigation } from '@/components/wiki/use-wiki-navigation'
import { WikiFolderIcon } from '@/components/wiki/wiki-folder-icon'
import { WikiSyncStatusButton } from '@/components/wiki/wiki-sync-notice'
import { isWikiRootFolder } from '@/lib/wiki/path'
import { WIKI_ROOT_FOLDER } from '@/types/wiki'
import { WikiDirectoryFiles } from './wiki-directory-files'
import { WikiKnowledgeGraph } from './wiki-knowledge-graph'
import { WikiMaintenancePlayer } from './wiki-maintenance-player'

type WikiData = NonNullable<ReturnType<typeof useWikiData>['data']>

function WikiOverview({ data, refresh }: { data: WikiData; refresh: () => Promise<void> }) {
  const t = useTranslations('wiki')
  const { openPage } = useWikiNavigation()
  const { context } = data
  const pages = useMemo(() => data.pages.filter(page => page.status !== 'archived'), [data.pages])

  return <>
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          <WikiFolderIcon aria-hidden="true" className="size-5 shrink-0" />{t('folder.title')}
        </h2>
        <WikiSyncStatusButton status={data.syncStatus} allowManual={context.provider !== 'local'} refresh={refresh} />
      </div>
      <Button variant="outline" size="sm" onClick={() => void openPage(undefined, context.id)}>
        <BookOpen data-icon="inline-start" />{t('folder.openIndex')}
      </Button>
    </header>

    <WikiMaintenancePlayer data={data} refresh={refresh} />

    <div className="flex min-h-64 min-w-0 flex-1 flex-col">
      <WikiKnowledgeGraph pages={pages} sources={data.sources} contextId={context.id} receiving={data.syncStatus?.phase === 'syncing'} />
    </div>
  </>
}

export function WikiFolderView({ folderPath }: { folderPath: string }) {
  const t = useTranslations('wiki')
  const errorMessage = useWikiErrorMessage()
  const { data, error, refresh } = useWikiData()
  const path = folderPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const root = isWikiRootFolder(path)
  const feedback = error ? <Alert variant="destructive">
    <AlertTitle>{t('loadFailed')}</AlertTitle><AlertDescription>{errorMessage(error)}</AlertDescription>
  </Alert> : !data ? <p role="status" className="text-sm text-muted-foreground">{t('scopeLoading')}</p> : null

  if (root) return <div className="@container flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
    {feedback}
    {data && <WikiOverview key={data.context.id} data={data} refresh={refresh} />}
  </div>

  const directoryTitle = path === `${WIKI_ROOT_FOLDER}/来源摘要` ? t('folder.summaries')
    : path === `${WIKI_ROOT_FOLDER}/主题` ? t('folder.topics') : path === `${WIKI_ROOT_FOLDER}/备份` ? t('folder.backups') : path.split('/').pop()
  return <ScrollArea className="h-full min-h-0 w-full flex-1">
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6">
      {feedback}
      <header><h2 className="text-xl font-semibold">{directoryTitle}</h2><p className="break-all text-sm text-muted-foreground">{path}/</p></header>
      {data && <WikiDirectoryFiles key={`${data.context.id}:${path}`} path={path} contextId={data.context.id} pages={data.pages} />}
    </div>
  </ScrollArea>
}
