'use client'

import { useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Drawer, DrawerContent, DrawerTitle } from './ui/drawer'
import { WorkspaceSearch } from './workspace-search'

interface SearchDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mobile?: boolean
}

export function SearchDialog({ open, onOpenChange, mobile = false }: SearchDialogProps) {
  const t = useTranslations()
  const pathname = usePathname()
  const container = useRef<HTMLDivElement>(null)
  const isMobile = mobile || pathname.startsWith('/mobile')
  function focusInput() {
    container.current?.querySelector('input')?.focus()
  }

  // Radix handles Escape in the capture phase. Leave it to the input while
  // composing or clearing a query, including on mobile with a hardware keyboard.
  function handleEscape(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || event.target instanceof HTMLInputElement) event.preventDefault()
  }

  const content = open && <WorkspaceSearch mobile={isMobile} onClose={() => onOpenChange(false)} />
  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} onAnimationEnd={visible => { if (visible) focusInput() }}>
        <DrawerContent ref={container} onEscapeKeyDown={handleEscape} className="h-[88vh]">
          <DrawerTitle className="sr-only">{t('search.placeholder')}</DrawerTitle>
          <div className="flex min-h-0 flex-1 flex-col px-2 pb-3">{content}</div>
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent ref={container} showCloseButton={false} onEscapeKeyDown={handleEscape}
        className="flex h-[56vh] flex-col gap-0 overflow-hidden p-1 sm:max-w-2xl">
        <DialogTitle className="sr-only">{t('search.placeholder')}</DialogTitle>
        {content}
      </DialogContent>
    </Dialog>
  )
}
