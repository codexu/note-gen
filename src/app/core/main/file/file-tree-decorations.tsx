'use client'

import { Fragment, useState } from 'react'
import { Archive, CircleAlert, CircleCheck, CircleDashed, CircleDot, Clock3, CloudCheck, CloudDownload, CloudUpload, Database, HardDrive, History, LibraryBig, LoaderCircle, type LucideIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useWikiWorking } from '@/components/wiki/use-wiki-working'
import { cn } from '@/lib/utils'
import { isWikiFolderPath, isWikiRootFolder } from '@/lib/wiki/path'
import type { WikiTreeProgressStatus } from '@/db/wiki'
import type { FileTreeSyncStatus } from './file-tree-action-policy'
import { useFileTreeWikiProgress } from './use-file-tree-wiki-progress'

export interface FileTreeRagStatus {
  status: 'idle' | 'calculating' | 'indexed'
  indexedCount?: number
}

type StatusAppearance = { icon: LucideIcon; color: string }

const inProgress = { icon: LoaderCircle, color: 'text-info' }
const unorganized = { icon: CircleDashed, color: 'text-background/70' }
const wikiAppearance = {
  ready: { icon: CircleCheck, color: 'text-success' },
  stale: { icon: History, color: 'text-warning' },
  pending: { icon: Clock3, color: 'text-warning' },
  failed: { icon: CircleAlert, color: 'text-destructive' },
  updateFailed: { icon: CircleAlert, color: 'text-destructive' },
  unavailable: { icon: CircleAlert, color: 'text-background/70' },
  archived: { icon: Archive, color: 'text-background/70' },
} satisfies Record<WikiTreeProgressStatus, StatusAppearance>

const wikiPriority = ['failed', 'updateFailed', 'stale', 'pending', 'unavailable', 'ready', 'archived'] as const

const ragAppearance = {
  idle: { icon: CircleDashed, color: 'text-warning' },
  calculating: inProgress,
  indexed: { icon: CircleCheck, color: 'text-success' },
} satisfies Record<FileTreeRagStatus['status'], StatusAppearance>

const syncAppearance = {
  loading: inProgress,
  error: { icon: CircleAlert, color: 'text-destructive' },
  dirty: { icon: CloudUpload, color: 'text-warning' },
  synced: { icon: CloudCheck, color: 'text-success' },
  'local-only': { icon: HardDrive, color: 'text-background/70' },
  'remote-only': { icon: CloudDownload, color: 'text-info' },
} satisfies Record<FileTreeSyncStatus, StatusAppearance>

export function FileTreeDecorations({
  path,
  kind = 'file',
  iconSize,
  rag,
  syncStatus,
  syncTitle,
}: {
  path: string
  kind?: 'file' | 'folder'
  iconSize: string
  rag?: FileTreeRagStatus
  syncStatus: FileTreeSyncStatus
  syncTitle: string
}) {
  const t = useTranslations('article.file.activityStatus')
  const [open, setOpen] = useState(false)
  const supportsWiki = kind === 'folder' || /\.md$/i.test(path)
  const wikiWorking = useWikiWorking(kind === 'folder' && isWikiRootFolder(path) ? undefined : path, kind)
  const { entries, error } = useFileTreeWikiProgress(path, kind, open && supportsWiki)
  const wikiStatus = wikiPriority.find(status => entries?.some(entry => entry.status === status))
  const wikiResult = entries?.map(({ status, count }) => t(`wikiProgress.${status}`, { kind, count })).join(' · ')
  const showWiki = supportsWiki && (kind === 'folder' || !isWikiFolderPath(path) || !entries || entries.length > 0)
  let wikiDetail = wikiResult ?? ''
  let wikiStyle = wikiStatus ? wikiAppearance[wikiStatus] : unorganized
  if (wikiWorking) {
    const updating = kind === 'file' && (wikiStatus === 'ready' || wikiStatus === 'stale' || wikiStatus === 'updateFailed')
    wikiDetail = [kind === 'folder' && wikiResult, t(updating ? 'wikiUpdating' : 'wikiWorking')].filter(Boolean).join(' · ')
    wikiStyle = inProgress
  } else if (error) {
    wikiDetail = t('wikiUnknown')
    wikiStyle = wikiAppearance.unavailable
  } else if (entries?.length === 0) wikiDetail = t('wikiUnorganized')
  else if (!entries && open) wikiDetail = t('wikiLoading')
  const ragWorking = rag?.status === 'calculating'
  const working = wikiWorking || ragWorking || syncStatus === 'loading'
  const failed = syncStatus === 'error'
  const rows = [
    ...(showWiki ? [{ key: 'wiki', label: t('wiki'), detail: wikiDetail, appearance: wikiStyle }] : []),
    ...(rag ? [{
      key: 'rag', label: t('rag'), appearance: ragAppearance[rag.status],
      detail: [
        t(ragWorking ? 'ragWorking' : rag.status === 'indexed' ? 'ragIndexed' : 'ragIdle'),
        ...(rag.indexedCount ? [t('ragIndexedCount', { count: rag.indexedCount })] : []),
      ].join(' · '),
    }] : []),
    { key: 'sync', label: t('sync'), detail: syncTitle, appearance: syncAppearance[syncStatus] },
  ]
  const summary = rows.map(row => row.detail ? `${row.label}: ${row.detail}` : row.label).join('; ')

  // Active work determines the single icon; a simultaneous sync failure
  // colors it and remains explicit in the detail panel.
  const StatusIcon = wikiWorking ? LibraryBig
    : working ? LoaderCircle
      : failed ? CircleAlert
        : syncStatus === 'dirty' ? CloudUpload
          : syncStatus === 'remote-only' ? CloudDownload
            : rag?.status === 'indexed' ? Database
              : syncStatus === 'synced' ? CloudCheck : CircleDot

  return (
    <span className="ml-auto flex min-w-5 shrink-0 items-center justify-end pr-1">
      <Tooltip delayDuration={250} open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="img"
            aria-label={summary}
            data-file-manager-status=""
            title=""
            className={cn(
              'inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring',
              wikiWorking && !failed && 'text-primary',
              failed && 'text-destructive',
            )}
          >
            <StatusIcon
              aria-hidden="true"
              className={cn(iconSize, wikiWorking && 'notegen-wiki-icon', working && !wikiWorking && 'motion-safe:animate-spin')}
              data-wiki-working={wikiWorking || undefined}
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side="right" align="start" sideOffset={8} className="flex w-64 max-w-[calc(100vw-1rem)] flex-col items-stretch gap-2.5 p-3 motion-reduce:animate-none">
          <p className="border-b border-background/15 pb-2 font-medium">{t('title')}</p>
          <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2">
            {rows.map(({ key, label, detail, appearance: { icon: Icon, color } }) => (
              <Fragment key={key}>
                <dt className="break-words font-medium">{label}</dt>
                <dd className={color}>
                  <span className="flex items-start gap-1.5 text-[color:color-mix(in_srgb,currentColor_65%,hsl(var(--background)))]">
                    <Icon aria-hidden="true" className={cn('mt-px size-3.5 shrink-0', Icon === LoaderCircle && 'motion-safe:animate-spin')} />
                    <span className="min-w-0 break-words">{detail}</span>
                  </span>
                </dd>
              </Fragment>
            ))}
          </dl>
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
