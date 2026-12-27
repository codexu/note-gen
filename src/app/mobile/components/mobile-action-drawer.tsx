'use client'

import { cloneElement, isValidElement, Fragment, type ComponentProps, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'

import { useTranslations } from 'next-intl'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { toast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'

type MenuAction = () => void | Promise<void>

export type MobileActionDrawerItem = {
  key: string
  label: string
  icon?: ReactNode
  disabled?: boolean
  destructive?: boolean
  selected?: boolean
  separatorBefore?: boolean
} & (
  | { onSelect: MenuAction, afterClose?: never }
  | { afterClose: MenuAction, onSelect?: never }
)

interface MobileActionDrawerProps {
  title: string
  trigger: ReactNode
  deferMount?: boolean
  items: MobileActionDrawerItem[] | (() => MobileActionDrawerItem[])
  renderExtraItems?: (dismiss: () => void) => ReactNode
}

export function MobileActionDrawer({
  title,
  trigger,
  deferMount,
  items,
  renderExtraItems,
}: MobileActionDrawerProps) {
  const t = useTranslations('common')
  const [open, setOpen] = useState<boolean | null>(deferMount ? null : false)
  const [pendingKey, setPendingKey] = useState<string | null>(null)

  const afterClose = useRef<MenuAction | null>(null)
  const pending = useRef(false)
  const session = useRef(0)

  // FocusScope also emits close autofocus when a route or a list row is removed.
  useLayoutEffect(() => () => {
    afterClose.current = null
    session.current++
  }, [])

  function reportFailure(error: unknown) {
    console.error('Mobile action failed:', error)
    mobileHaptic('error')
    toast({ title: t('error'), mobile: true, variant: 'destructive' })
  }

  async function selectItem(item: MobileActionDrawerItem) {
    if (pending.current || afterClose.current) return
    mobileHaptic('selection')
    if (item.afterClose) {
      afterClose.current = item.afterClose
      setOpen(false)
      return
    }

    pending.current = true
    const current = session.current
    setPendingKey(item.key)
    try {
      await item.onSelect()
      if (session.current === current) setOpen(false)
    } catch (error) {
      reportFailure(error)
    } finally {
      pending.current = false
      setPendingKey(null)
    }
  }

  function changeOpen(next: boolean) {
    if (next) {
      session.current++
      afterClose.current = null
    }
    setOpen(next)
  }

  // List rows only pay for Vaul's portal, focus scope and listeners after first use.
  if (open === null && isValidElement<ComponentProps<'button'>>(trigger)) {
    return cloneElement(trigger, {
      'aria-haspopup': 'dialog',
      'aria-expanded': false,
      onClick: event => {
        trigger.props.onClick?.(event)
        // No previous session or pending action exists before the first mount.
        if (!event.defaultPrevented) setOpen(true)
      },
    })
  }

  return (
    <Drawer open={open ?? false} onOpenChange={changeOpen}>
      <DrawerTrigger asChild>{trigger}</DrawerTrigger>
      <DrawerContent aria-describedby={undefined} onCloseAutoFocus={async event => {
        const next = afterClose.current
        afterClose.current = null
        if (!next) return
        event.preventDefault()
        try {
          await next()
        } catch (error) {
          reportFailure(error)
        }
      }}>
        <DrawerHeader>
          <DrawerTitle className="line-clamp-2 wrap-anywhere">{title}</DrawerTitle>
        </DrawerHeader>
        <div className="mobile-panel-options mobile-action-options flex flex-col" aria-busy={pendingKey !== null}>
          {renderExtraItems?.(() => setOpen(false))}
          {(typeof items === 'function' ? items() : items).map((item) => (
            <Fragment key={item.key}>
              {item.separatorBefore ? <Separator className="my-1" /> : null}
              <Button
                type="button"
                variant="ghost"
                aria-pressed={item.selected}
                aria-busy={pendingKey === item.key}
                disabled={item.disabled || pendingKey !== null}
                className={cn(
                  'h-auto min-h-12 w-full justify-start gap-3 px-3 py-3 text-left text-base whitespace-normal active:bg-muted',
                  item.destructive && 'text-danger-text hover:text-danger-text active:text-danger-text',
                )}
                onClick={() => void selectItem(item)}
              >
                {item.icon}
                <span className="min-w-0 wrap-anywhere">{item.label}</span>
                {pendingKey === item.key ? <Loader2 className="ml-auto animate-spin" aria-hidden="true" /> : null}
                {item.selected && pendingKey !== item.key ? <Check className="ml-auto" aria-hidden="true" /> : null}
              </Button>
            </Fragment>
          ))}
        </div>
        <DrawerFooter className="border-t px-3 pt-2">
          <DrawerClose asChild>
            <Button type="button" variant="ghost" className="min-h-12 text-base">
              {pendingKey ? t('close') : t('cancel')}
            </Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
