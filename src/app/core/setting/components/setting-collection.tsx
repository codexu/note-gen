'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { useTranslations } from 'next-intl'
import { Ellipsis, Pencil, Search, SearchX, Trash2, X } from 'lucide-react'
import { toast } from '@/hooks/use-toast'
import { ResponsiveActionMenu } from '@/components/responsive-action-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

interface CollectionTabsProps {
  label: string
  value: string
  onChange: (value: string) => void
  tabs: { value: string; label: string; count?: number }[]
  actions?: ReactNode
  children: ReactNode
}

export function CollectionTabs({ label, value, onChange, tabs, actions, children }: CollectionTabsProps) {
  return (
    <Tabs value={value} onValueChange={onChange} className="setting-collection @container min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList
          aria-label={label}
          className="max-w-full shrink-0 flex-wrap data-[orientation=horizontal]:h-auto"
        >
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className="h-auto min-h-6 flex-auto">
              {tab.label}
              {tab.count !== undefined && <Badge variant="secondary">{tab.count}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
        {actions && <div className="setting-collection-actions ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <TabsContent value={value} className="flex min-w-0 flex-col gap-4">
        {children}
      </TabsContent>
    </Tabs>
  )
}

export function CollectionSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  const t = useTranslations('settings.collection')
  const mobile = useIsMobileApp()
  return (
    <InputGroup className="min-w-36 flex-1">
      <InputGroupAddon>
        <Search />
      </InputGroupAddon>
      <InputGroupInput
        role="searchbox" enterKeyHint="search" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onKeyDown={event => {
          if (!mobile || event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          event.currentTarget.blur()
        }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {value && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs" aria-label={t('clear')} onPointerDown={event => event.preventDefault()} onClick={() => onChange('')}>
            <X />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

export function CollectionEmpty({
  icon,
  title,
  description,
  onClear,
}: {
  icon?: ReactNode
  title?: string
  description?: string
  onClear?: () => void
}) {
  const t = useTranslations('settings.collection')
  return (
    <Empty className="border py-10">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon ?? <SearchX />}</EmptyMedia>
        <EmptyTitle>{title ?? t('noMatches')}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {onClear && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onClear}>
            {t('reset')}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

interface CollectionRowProps {
  icon: ReactNode
  title: string
  onOpen: () => void
  description?: ReactNode
  titleBadge?: ReactNode
  multiline?: boolean
  badges?: ReactNode
  actions?: ReactNode
}

export function CollectionRow({
  icon,
  title,
  description,
  badges,
  titleBadge,
  multiline,
  onOpen,
  actions,
}: CollectionRowProps) {
  return (
    <Item variant="outline" size="sm" className="setting-collection-row relative min-w-0 flex-nowrap">
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="max-w-full line-clamp-none">
          <Button
            variant="link"
            size="sm"
            aria-haspopup="dialog"
            onClick={onOpen}
            className="h-auto min-w-0 shrink px-0 text-left after:absolute after:inset-0"
          >
            {multiline ? (
              <span className="line-clamp-2 whitespace-normal break-words">{title}</span>
            ) : (
              <span className="truncate">{title}</span>
            )}
          </Button>
          {titleBadge}
        </ItemTitle>
        {description && <ItemDescription className="break-words">{description}</ItemDescription>}
        {badges && <div className="flex min-w-0 flex-wrap items-center gap-1.5">{badges}</div>}
      </ItemContent>
      {actions && <ItemActions className="relative shrink-0 gap-1.5">{actions}</ItemActions>}
    </Item>
  )
}

export function CollectionSheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <SheetContent className="gap-0 [&>button.absolute]:top-[calc(env(safe-area-inset-top)+0.75rem)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="shrink-0 gap-1.5 border-b px-5 py-5 pr-12">
          <SheetTitle className="break-words">{title}</SheetTitle>
          <SheetDescription className="break-words">{description}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-5">
          {children}
        </div>
        {footer && (
          <SheetFooter className="shrink-0 flex-row flex-wrap items-center justify-end border-t px-5">
            {footer}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}

export function CollectionEditMenu({
  title,
  onEdit,
  onDelete,
}: {
  title: string
  onEdit: () => void
  onDelete?: () => Promise<void>
}) {
  const t = useTranslations('settings.collection')
  const common = useTranslations('common')
  const [confirming, setConfirming] = useState(false)
  const more = t('more', { name: title })
  return (
    <>
      <ResponsiveActionMenu
        title={more}
        trigger={
          <Button variant="ghost" size="icon" aria-label={more}>
            <Ellipsis />
          </Button>
        }
        items={[
          { key: 'edit', label: common('edit'), icon: <Pencil />, onSelect: onEdit },
          ...(onDelete
            ? [
                {
                  key: 'delete',
                  label: common('delete'),
                  icon: <Trash2 />,
                  destructive: true,
                  separatorBefore: true,
                  onSelect: () => setConfirming(true),
                },
              ]
            : []),
        ]}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{t('deleteTitle', { name: title })}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteHint')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{common('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                void onDelete?.().catch((error) =>
                  toast({ description: String(error), variant: 'destructive' }),
                )
              }
            >
              {common('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
