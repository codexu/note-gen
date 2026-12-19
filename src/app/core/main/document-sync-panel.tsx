'use client'

import { ArrowDownToLine, ArrowUpFromLine, Ellipsis, FileText, RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Item, ItemContent, ItemDescription, ItemFooter, ItemMedia, ItemTitle } from '@/components/ui/item'
import { cn } from '@/lib/utils'
import { useSyncActivity } from '@/stores/sync-activity'
import type { DocumentSyncController } from '@/stores/document-sync'

export function DocumentSyncPanel({
  document,
  disabled,
  onBeforeAction,
}: {
  document: DocumentSyncController
  disabled: boolean
  onBeforeAction: () => void
}) {
  const t = useTranslations('syncOverview')
  const a = useTranslations('syncOverview.activity')
  const phase = useSyncActivity(state => state.files.get(document.path)?.phase)
  const save = useSyncActivity(state => state.saves.get(document.path))
  const conflict = phase === 'conflict' || document.phase === 'conflict'
  const failed = save === 'failed' || phase === 'failed' || document.phase === 'error'
  const busy = disabled || document.busy || document.phase === 'checking' || phase === 'syncing' || save === 'failed'
  const status = save === 'failed' ? a('saveFailed') : conflict ? t('document.conflict')
    : failed ? t('document.failed') : document.phase === 'update-available' ? t('document.update')
    : document.phase === 'syncing' || phase === 'syncing' ? t('syncing')
    : phase === 'queued' ? a('queued') : document.phase === 'checking' ? t('checking')
    : phase === 'synced' && save !== 'saving' ? a(document.provider === 'cloudFolder' ? 'folderDone' : 'synced') : null

  function run(action: () => Promise<void>) {
    onBeforeAction()
    void action()
  }

  return (
    <Item variant="muted" size="xs" className="min-w-0" role="region" aria-label={t('document.title')}>
      <ItemMedia variant="icon" className="text-muted-foreground">
        <FileText aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemDescription>{t('document.title')}{save && save !== 'idle' && save !== 'failed' && ' · ' + a(save)}</ItemDescription>
        <ItemTitle className="w-full min-w-0">
          <span className="truncate" title={document.path}>{document.path.split('/').pop()}</span>
        </ItemTitle>
      </ItemContent>
      {status && <ItemFooter>
        <Badge variant={failed ? 'destructive'
          : conflict || document.phase === 'update-available' ? 'warning' : 'secondary'}
          className="max-w-full" title={status ?? undefined}>
          <span className="truncate">{status}</span>
        </Badge>
      </ItemFooter>}
      <ItemFooter>
        <Button
          type="button"
          className="min-w-0 flex-1"
          disabled={busy}
          aria-busy={document.busy}
          onClick={() => run(conflict
            ? async () => document.resolveConflict()
            : document.sync)}
        >
          <RefreshCw data-icon="inline-start" aria-hidden="true" className={cn(document.busy && 'animate-spin')} />
          <span className="min-w-0 truncate">{t(conflict ? 'document.resolve' : 'document.sync')}</span>
        </Button>
        {!conflict && <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon" disabled={busy}
              aria-label={t('document.more')} title={t('document.more')}>
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" sideOffset={6} className="w-56 max-w-[calc(100vw-2rem)]">
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={busy} onSelect={() => run(document.push)}>
                <ArrowUpFromLine aria-hidden="true" />
                {t('document.upload')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={() => run(document.pull)}>
                <ArrowDownToLine aria-hidden="true" />
                {t('document.download')}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>}
      </ItemFooter>
    </Item>
  )
}
