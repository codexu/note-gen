'use client'

import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Menu } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { DesktopMenuEntry } from './desktop-menu-items'

interface MenuProps {
  items: DesktopMenuEntry[]
  run: (id: string) => void
}

function MenuRows({ items, run }: MenuProps) {
  return items.map((item, index) => {
    if (!item) return <DropdownMenuSeparator key={index} />
    const Icon = item.icon
    if ('items' in item) {
      return (
        <DropdownMenuSub key={item.text}>
          <DropdownMenuSubTrigger className="h-8 gap-2 px-2">
            <Icon />{item.text}
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent sideOffset={4} alignOffset={-4} collisionPadding={8}
              className="max-h-(--radix-dropdown-menu-content-available-height) min-w-42 overflow-y-auto">
              <MenuRows items={item.items} run={run} />
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      )
    }
    const { id, disabled } = item
    return (
      <DropdownMenuItem key={id} onSelect={() => run(id)} disabled={disabled} className="h-8 gap-2 whitespace-nowrap px-2">
        <Icon />{item.text}
        {item.shortcut && <DropdownMenuShortcut className="pl-4 tracking-normal">Ctrl+{item.shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    )
  })
}

export function DesktopMenuDropdown({ items, run }: MenuProps) {
  const t = useTranslations('desktopMenu')
  const [open, setOpen] = useState(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  const previousRange = useRef<Range | null>(null)
  const selected = useRef<string | null>(null)

  useEffect(() => {
    // Editing and Ctrl+W are already handled by the focused editor and tab bar.
    const keydown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.defaultPrevented) return
      const key = event.key.toLowerCase()
      const id = key === 'n' ? (event.shiftKey ? 'new-folder' : 'new-note')
        : !event.shiftKey && key === 'o' ? 'workspace-menu-open'
        : !event.shiftKey && key === ',' ? 'settings' : null
      if (!id || desktopShortcutBlocked(event)) return
      event.preventDefault()
      if (!event.repeat) run(id)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [run])

  function select(id: string) {
    selected.current = id
    // Clipboard commands must run in the original user gesture.
    if (!['cut', 'copy', 'paste', 'selectAll', 'editor-undo', 'editor-redo'].includes(id)) return
    const target = previousFocus.current
    if (target?.isConnected) target.focus({ preventScroll: true })
    const range = previousRange.current
    if (range?.commonAncestorContainer.isConnected && ['cut', 'copy', 'paste'].includes(id)) {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    selected.current = null
    run(id)
  }

  return (
    <div className="flex shrink-0 items-center pl-2" data-tauri-drag-region="false">
      <DropdownMenu modal={false} open={open} onOpenChange={nextOpen => {
        // Capture before Radix moves focus to the first menu item.
        if (nextOpen) {
          selected.current = null
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          const selection = window.getSelection()
          previousRange.current = !previousFocus.current?.matches('input,textarea') && selection?.rangeCount && !selection.isCollapsed
            ? selection.getRangeAt(0).cloneRange() : null
        }
        setOpen(nextOpen)
      }}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label={t('main')}>
                <Menu className="size-[18px]" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('main')}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" sideOffset={5} className="min-w-43"
          onCloseAutoFocus={event => {
            const id = selected.current
            if (!id) {
              if (document.activeElement === previousFocus.current) event.preventDefault()
              return
            }
            selected.current = null
            event.preventDefault()
            run(id)
          }}>
          <MenuRows items={items} run={select} />
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="ml-1.5 h-4 w-px bg-border" />
    </div>
  )
}
