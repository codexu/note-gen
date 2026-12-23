'use client'

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SwipeBack, type SwipeBackHandle } from "@/components/ui/swipe-back";
import { MobileSettingActionOutlet, SettingLayoutProvider } from "@/app/core/setting/components/setting-base";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MobileBackButton } from "@/components/mobile-back-button";
import { useMobileSplitView } from '@/hooks/use-mobile'
import { useMobileNavigation } from '../../components/mobile-navigation'
import { captureBackPreview } from '../../components/back-preview'
import { SettingTab } from '../components/setting-tab'
import { SettingInputBar, SettingSections } from '../components/setting-tools'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { mobileTab } from '@/lib/mobile-routes'
import { cn } from '@/lib/utils'

// Keep a separate position for each settings section across drawer visits.
const positions = new Map<string, number>()

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const router = useRouter()
  const { settingsPreview } = useMobileNavigation()
  const pathname = usePathname()
  const pane = useRef<HTMLDivElement>(null)
  const [indexPreview, setIndexPreview] = useState<ReturnType<typeof captureBackPreview>>(null)
  const fromIndex = useSearchParams().get('from') === 'index'
  const tablet = useMobileSplitView()
  const t = useTranslations('common')
  const settingsT = useTranslations('settings')
  const swipeBackRef = useRef<SwipeBackHandle>(null)
  const anchor = pathname.split('/').filter(Boolean).at(-1) ?? ''
  const split = tablet && anchor !== 'pages'
  const preview = fromIndex && anchor !== 'pages' ? indexPreview : settingsPreview
  const title = anchor === 'pages'
    ? settingsT('title')
    : anchor === 'ai'
    ? settingsT('ai.menuTitle')
    : settingsT(`${anchor}.title`)

  const handleSwipeBack = useCallback(() => {
    const field = document.activeElement
    if (field instanceof HTMLElement && pane.current?.contains(field)) field.blur()
    if (fromIndex && anchor !== 'pages') {
      router.replace('/mobile/setting/pages', { scroll: false })
      return
    }
    const returnUrl = window.sessionStorage.getItem('mobile-me-return-url')
    const restoreSheet = window.sessionStorage.getItem('mobile-me-restore-open') === 'true'
    const origin = window.sessionStorage.getItem('mobile-settings-origin')
    if (restoreSheet && returnUrl && returnUrl === origin && mobileTab(returnUrl.split('?')[0])) {
      window.sessionStorage.setItem('mobile-me-restore-open-instant', 'true')
      router.replace(returnUrl, { scroll: false })
      return
    }
    router.replace(origin && mobileTab(origin.split('?')[0]) ? origin : '/mobile/setting', { scroll: false })
  }, [anchor, fromIndex, router])

  useLayoutEffect(() => {
    const root = pane.current
    if (!root) return
    const top = positions.get(pathname) ?? 0
    const restore = () => { root.scrollTop = top }
    restore()
    const observer = new ResizeObserver(() => {
      if (root.scrollTop < top) restore()
      if (root.scrollTop >= top) observer.disconnect()
    })
    if (root.firstElementChild && root.scrollTop < top) observer.observe(root.firstElementChild)
    const stop = () => observer.disconnect()
    const save = () => positions.set(pathname, Math.max(0, root.scrollTop))
    root.addEventListener('pointerdown', stop)
    root.addEventListener('wheel', stop)
    root.addEventListener('scroll', save)
    return () => {
      stop()
      root.removeEventListener('pointerdown', stop)
      root.removeEventListener('wheel', stop)
      root.removeEventListener('scroll', save)
    }
  }, [pathname])

  useEffect(() => {
    document.body.classList.add('mobile-settings-open')
    return () => document.body.classList.remove('mobile-settings-open')
  }, [])

  return (
    <SettingLayoutProvider mobile>
      <div className={cn('mobile-setting-screen size-full min-w-0', split && 'mobile-split-view mobile-settings-split')}>
        {split && (
          <aside className="overflow-y-auto overscroll-contain px-3 pb-[calc(1rem+var(--mobile-safe-bottom))]">
            <h2 className="px-2 pt-4 text-xl font-semibold">{settingsT('title')}</h2>
            <SettingTab current={anchor} fromIndex={fromIndex} />
          </aside>
        )}
        <SwipeBack ref={swipeBackRef} onBack={handleSwipeBack} backIdentity={pathname}
          inPlace={split || !preview} backdrop={split ? null : preview}>
          <div className="flex h-full min-w-0 flex-col bg-background"
            onClickCapture={event => {
              if (anchor === 'pages' && event.target instanceof Element && event.target.closest('[data-setting-target]')) {
                setIndexPreview(captureBackPreview(event.currentTarget))
              }
            }}>
            <header className="mobile-setting-header mobile-page-header grid grid-cols-[var(--mobile-control)_minmax(0,1fr)_var(--mobile-control)] items-center">
              <MobileBackButton onClick={() => swipeBackRef.current?.back()} label={t('back')} />
              <h1 className="mobile-page-title min-w-0 truncate text-center">{title}</h1>
              <MobileSettingActionOutlet>
                <SettingSections key={pathname} pane={pane} />
              </MobileSettingActionOutlet>
            </header>
            <div ref={pane} className="mobile-settings-detail min-h-0 flex-1 overflow-y-auto overscroll-contain"
              onClick={event => {
                if (event.defaultPrevented || !(event.target instanceof Element)) return
                const target = event.target
                if (target.closest('[role="switch"]:not(:disabled)')) {
                  mobileHaptic('selection')
                  return
                }
                if (target.closest('button, input, a, label, textarea, select, [role="button"], [role="link"], [contenteditable]')) return
                const item = target.closest('[data-slot="item"]')
                if (!item || !pane.current?.contains(item) || window.getSelection()?.isCollapsed === false) return
                const control = item.querySelector<HTMLButtonElement>(
                  item.parentElement?.classList.contains('mobile-setting-choices')
                    ? ':scope > [data-slot="item-actions"] > button'
                    : ':scope > [data-slot="item-actions"] > button:is([role="switch"], [data-mobile-select]:only-child)'
                )
                if (control && !control.disabled && item.querySelectorAll('button, input:not([type="hidden"],[aria-hidden="true"]), a, textarea, select').length === 1) {
                  control.click()
                }
              }}>
              <div className="mobile-detail-surface mx-auto min-w-0 max-w-3xl p-4 pb-[calc(1.25rem+var(--mobile-safe-bottom))] sm:p-5 sm:pb-[calc(1.5rem+var(--mobile-safe-bottom))]">
                {children}
              </div>
            </div>
            <SettingInputBar key={pathname} pane={pane} />
          </div>
        </SwipeBack>
      </div>
    </SettingLayoutProvider>
  )
}
