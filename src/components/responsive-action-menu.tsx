'use client'

import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'

export type ResponsiveActionMenuItem = {
  key: string
  label: ReactNode
  icon?: ReactNode
  end?: ReactNode
  onSelect: () => void | Promise<void>
  disabled?: boolean
  destructive?: boolean
  selected?: boolean
  separatorBefore?: boolean
  keepOpen?: boolean
  deferUntilClose?: boolean
  multiline?: boolean
  groupLabel?: ReactNode
}

interface ResponsiveActionMenuProps {
  title: string
  trigger: ReactNode
  items: ResponsiveActionMenuItem[]
  desktopAlign?: 'start' | 'center' | 'end'
  desktopClassName?: string
}

export function ResponsiveActionMenu({
  title,
  trigger,
  items,
  desktopAlign = 'end',
  desktopClassName,
}: ResponsiveActionMenuProps) {
  const isMobile = useIsMobileApp()
  const [open, setOpen] = useState(false)
  const [pendingKey, setPendingKey] = useState<string | null>(null)

  const afterClose = useRef<ResponsiveActionMenuItem['onSelect'] | null>(null)
  useLayoutEffect(() => () => { afterClose.current = null }, [])

  if (!isMobile) {
    return (
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align={desktopAlign} className={desktopClassName}
          onCloseAutoFocus={event => {
            // A menu action may already have moved focus into a child dialog.
            const active = document.activeElement
            if (active?.closest('[role="dialog"], [role="alertdialog"]') &&
                event.currentTarget instanceof HTMLElement && !event.currentTarget.contains(active)) {
              event.preventDefault()
            }
          }}>
          <DropdownMenuGroup>
            {items.map(item => (
              <Fragment key={item.key}>
                {item.separatorBefore ? <DropdownMenuSeparator /> : null}
                {item.groupLabel ? <DropdownMenuLabel>{item.groupLabel}</DropdownMenuLabel> : null}
                <DropdownMenuItem
                  className={cn(item.multiline && 'gap-4 px-3 py-3')}
                  disabled={item.disabled}
                  variant={item.destructive ? 'destructive' : 'default'}
                  onSelect={event => {
                    if (item.keepOpen) event.preventDefault()
                    void item.onSelect()
                  }}
                >
                  {item.icon}
                  <span className={cn(item.multiline ? 'min-w-0 flex-1 whitespace-normal break-words' : 'truncate')}>{item.label}</span>
                  {item.end}
                  {item.multiline ? (
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      {item.selected ? <Check aria-hidden="true" /> : null}
                    </span>
                  ) : item.selected ? <Check className="ml-auto" aria-hidden="true" /> : null}
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <Drawer open={open} onOpenChange={next => {
      if (next) afterClose.current = null
      setOpen(next)
    }}>
      <DrawerTrigger asChild>{trigger}</DrawerTrigger>
      <DrawerContent onCloseAutoFocus={event => {
        const action = afterClose.current
        afterClose.current = null
        if (!action) return
        // Hand focus to the picker only once the menu has released it.
        event.preventDefault()
        void action()
      }}>
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
        </DrawerHeader>
        <div className="flex flex-col px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          {items.map(item => (
            <Fragment key={item.key}>
              {item.separatorBefore ? <Separator className="my-1" /> : null}
              {item.groupLabel ? (
                <div className="px-3 py-1 text-xs font-medium text-muted-foreground" role="heading" aria-level={3}>
                  {item.groupLabel}
                </div>
              ) : null}
              <Button
                type="button"
                variant={item.destructive ? 'destructive' : 'ghost'}
                disabled={item.disabled || pendingKey !== null}
                aria-pressed={item.selected}
                className={cn(
                  'h-12 w-full justify-start px-3',
                  item.multiline && 'h-auto min-h-12 gap-4 py-3',
                  item.destructive && 'mt-2',
                )}
                onClick={async () => {
                  if (afterClose.current) return
                  if (item.deferUntilClose) {
                    afterClose.current = item.onSelect
                    setOpen(false)
                    return
                  }
                  setPendingKey(item.key)
                  try {
                    await item.onSelect()
                    if (!item.keepOpen) setOpen(false)
                  } finally {
                    setPendingKey(null)
                  }
                }}
              >
                {item.icon}
                <span className={cn(item.multiline ? 'min-w-0 flex-1 whitespace-normal break-words text-left' : 'truncate')}>{item.label}</span>
                {item.end}
                {pendingKey === item.key ? <Loader2 className="ml-auto animate-spin" aria-hidden="true" /> : null}
                {item.multiline ? (
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {item.selected ? <Check data-icon="inline-end" aria-hidden="true" /> : null}
                  </span>
                ) : item.selected ? <Check className="ml-auto" aria-hidden="true" /> : null}
              </Button>
            </Fragment>
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
