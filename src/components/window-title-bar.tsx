'use client'

import { type ReactNode, useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { DesktopPlatform } from '@/hooks/use-desktop-title-bar'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

function WindowControls() {
  const t = useTranslations()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const appWindow = getCurrentWindow()
    let disposed = false
    let frame = 0
    const refresh = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        void appWindow.isMaximized().then(value => {
          if (!disposed) setMaximized(value)
        }).catch(error => console.error('Failed to read window state', error))
      })
    }
    refresh()
    const unlisten = appWindow.onResized(refresh)
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      void unlisten.then(dispose => dispose())
    }
  }, [])

  const controls = [
    { label: t('desktopMenu.minimize'), Icon: Minus, run: () => getCurrentWindow().minimize() },
    { label: t(maximized ? 'common.restoreWindow' : 'common.maximizeWindow'), Icon: maximized ? Copy : Square, run: () => getCurrentWindow().toggleMaximize() },
    { label: t('common.close'), Icon: X, run: () => getCurrentWindow().close() },
  ]
  return (
    <div className="flex h-full shrink-0 items-center" data-tauri-drag-region="false">
      {controls.map(({ label, Icon, run }) => (
        <Button key={label} variant="ghost" size="icon" aria-label={label} title={label}
          className="h-full w-12 rounded-none active:not-aria-[haspopup]:translate-y-0 last:hover:bg-destructive last:hover:text-destructive-foreground max-[600px]:w-9"
          onClick={() => { void run().catch(error => console.error('Window action failed', error)) }}>
          <Icon />
        </Button>
      ))}
    </div>
  )
}

export function WindowTitleBar({ system, className, children }: {
  system?: DesktopPlatform
  className?: string
  children: ReactNode
}) {
  return (
    <header
      className={cn(
        'flex h-[var(--title-bar-height)] shrink-0 select-none items-center bg-background inset-shadow-[0_-1px] inset-shadow-border',
        system === 'macos' && 'pl-[70px]',
        className,
      )}
      data-tauri-drag-region
    >
      {children}
      {(system === 'windows' || system === 'linux') && <WindowControls />}
    </header>
  )
}
