'use client'

import { memo } from 'react'
import type { FileTreeSyncStatus } from '@/app/core/main/file/file-tree-action-policy'
import { imageFile } from '@/stores/mobile-preview'
import { FileImage, BookOpen, Check, ChevronDown, ChevronRight, FileText, Folder, LoaderCircle, MoreVertical } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { BrowserEntry } from './types'
import { MobileActionDrawer, type MobileActionDrawerItem } from '@/app/mobile/components/mobile-action-drawer'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { WikiMenuItems } from '@/components/wiki/wiki-menu-items'
import { cn } from '@/lib/utils'

interface EntryListItemProps {
  entry: BrowserEntry
  isActive: boolean
  onOpen: (entry: BrowserEntry) => void
  getActions: (entry: BrowserEntry) => MobileActionDrawerItem[]
  syncStatus: FileTreeSyncStatus
  meta?: { modifiedAt?: string; size?: number }
  getSubtitle: (entry: BrowserEntry, status: FileTreeSyncStatus, meta?: EntryListItemProps['meta']) => string
  selected?: boolean
  isDragging: boolean
  isDropTarget: boolean
}

export const EntryListItem = memo(function EntryListItem({
  entry,
  isActive,
  onOpen,
  getActions,
  syncStatus,
  meta,
  getSubtitle,
  selected,
  isDragging,
  isDropTarget,
}: EntryListItemProps) {
  const tActions = useTranslations('settings.collection')
  const tWiki = useTranslations('wiki')
  const wikiEligible = (entry.type === 'folder' || entry.name.toLowerCase().endsWith('.md'))
    && !entry.relativePath.split('/').some(segment => segment.startsWith('.'))
  const movable = entry.isLocale && !entry.isLoading && !entry.isSymlink
  const selecting = selected !== undefined
  const subtitle = getSubtitle(entry, syncStatus, meta)

  return (
    <div
      data-gesture-row={!selecting && !entry.isLoading ? entry.relativePath : undefined}
      data-file-drop={movable && entry.type === 'folder' ? entry.relativePath : undefined}
      className={cn(
        'relative rounded-xl px-2 py-1.5',
        !isDragging && !isDropTarget && !isActive && 'mobile-file-row',
        isActive && 'bg-accent text-accent-foreground',
        selected && 'bg-primary/10',
        isDragging && 'opacity-40',
        isDropTarget && 'bg-primary/10 ring-2 ring-inset ring-primary',
      )}
    >
      <div data-gesture-surface="" className="flex items-center gap-1">
        <button
          type="button"
          data-file-path={!entry.isLoading && !selecting ? entry.relativePath : undefined}
          data-movable={movable ? '' : undefined}
          role={selecting ? 'checkbox' : undefined}
          aria-checked={selected}
          disabled={entry.isLoading}
          onClick={() => onOpen(entry)}
          aria-current={isActive && !selecting ? 'page' : undefined}
          aria-busy={entry.isLoading}
          className="flex min-w-0 flex-1 select-none items-center gap-3 rounded-lg text-left active:bg-muted data-held:bg-accent [-webkit-touch-callout:none]"
        >
          {selecting && (
            <span className={cn('grid size-5 shrink-0 place-items-center rounded-full border border-muted-foreground', selected && 'border-primary bg-primary text-primary-foreground')}>
              {selected && <Check className="size-3.5" />}
            </span>
          )}
          {entry.isLoading ? (
            <LoaderCircle className="size-5 shrink-0 animate-spin text-muted-foreground" />
          ) : entry.type === 'folder' ? (
            <Folder className="size-5 shrink-0 text-primary" />
          ) : imageFile.test(entry.name) ? (
            <FileImage className="size-5 shrink-0 text-muted-foreground" />
          ) : (
            <FileText className="size-5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate mobile-file-name font-medium">{entry.name}</span>
            {subtitle && <span className="mt-0.5 block truncate mobile-caption text-muted-foreground">{subtitle}</span>}
          </span>
          {!selecting && entry.type === 'folder' && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
        </button>
        {!selecting && <MobileActionDrawer deferMount
          title={entry.name}
          renderExtraItems={wikiEligible ? dismiss => <Collapsible>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" className="h-12 w-full justify-start px-3">
                <BookOpen />{tWiki('wikiTitle')}<ChevronDown className="ml-auto" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="ml-4 border-l pl-1">
              <WikiMenuItems variant="drawer" kind={entry.type === 'folder' ? 'article-folder' : 'article'}
                id={entry.relativePath} label={entry.name} local={entry.isLocale} onDismiss={dismiss} />
            </CollapsibleContent>
          </Collapsible> : undefined}
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0"
              aria-label={tActions('more', { name: entry.name })}
              onClick={(event) => event.stopPropagation()}
              data-row-actions
              data-file-actions
              data-vaul-no-drag
            >
              <MoreVertical />
            </Button>
          }
          items={() => getActions(entry)}
        />}
      </div>
    </div>
  )
})
