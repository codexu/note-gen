"use client"

import { hasMobileOverlay } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { swipeTransition } from '@/lib/mobile-swipe'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useShallow } from 'zustand/react/shallow'
import { useSyncActivity } from '@/stores/sync-activity'
import { useMobileSearch } from '@/stores/mobile-search'
import { MobileGlobalSearchField } from './mobile-global-search'
import { X } from "lucide-react"
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, type PanInfo } from "framer-motion"
import { useTranslations } from "next-intl"
import { usePathname } from "next/navigation"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import dynamic from 'next/dynamic'
import { Skeleton } from '@/components/ui/skeleton'
import { useSharedSelfHostedSyncStatus } from "@/contexts/self-hosted-sync-status"
import { supportsMobileUpdatePrompt } from "@/app/mobile/components/mobile-update-prompt"
import { MobileUserAvatar } from './mobile-user-avatar'
import { Button } from "@/components/ui/button"
import { ShineBorder } from "@/components/ui/shine-border"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import useSyncStore from "@/stores/sync"
import useSettingStore from "@/stores/setting"
import useUpdateStore from "@/stores/update"
import { cn } from "@/lib/utils"
import {
  getAutoDataSyncState,
  subscribeAutoDataSyncState,
  type AutoDataSyncState,
} from "@/lib/sync/auto-data-sync-queue"

const MobileMePage = dynamic(
  () => import('../setting/components/mobile-me-page').then(module => module.MobileMePage),
  { ssr: false, loading: () => <Skeleton className="mx-3 mt-3 h-32" /> },
)

const MOBILE_ME_RESTORE_OPEN_KEY = "mobile-me-restore-open"
const MOBILE_ME_RESTORE_INSTANT_KEY = "mobile-me-restore-open-instant"
const SYNC_INDICATOR_HIDE_DELAY = 500

export function MobileMeSheet({ active = true, edgeEnabled = true }: { active?: boolean; edgeEnabled?: boolean }) {
  const pathname = usePathname()
  const common = useTranslations('common')
  const reduceMotion = useReducedMotion()
  const tNavigation = useTranslations("navigation")
  const tSync = useTranslations("syncOverview")
  // Cached tabs only need the indicator when they become active again.
  const { saveFailed, storageError, transferBusy, transferFailed } = useSyncActivity(useShallow(state => {
    let saveFailed = false
    let transferBusy = false
    let transferFailed = false
    if (active) {
      for (const status of state.saves.values()) {
        if (status === 'failed') {
          saveFailed = true
          break
        }
      }
      for (const item of state.libraryTransfers.values()) {
        if (item.errors.length) transferFailed = true
        else transferBusy = true
      }
      for (const item of state.files.values()) {
        if (item.phase === 'syncing') transferBusy = true
        if (item.phase === 'failed' || item.phase === 'conflict') transferFailed = true
        if (transferBusy && transferFailed) break
      }
    }
    return { saveFailed, storageError: active && state.storageError, transferBusy, transferFailed }
  }))
  const [open, setOpen] = useState(false)
  const [instantRestore, setInstantRestore] = useState(false)
  const [autoDataSyncState, setAutoDataSyncState] = useState<AutoDataSyncState>(
    getAutoDataSyncState()
  )
  const [showSyncIndicator, setShowSyncIndicator] = useState(false)
  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const selfHostedStatus = useSharedSelfHostedSyncStatus()
  const runtimeSyncing = useSyncStore(state => state.selfHostedSyncRunning)
  const autoRecordSyncEnabled = useSettingStore(state => state.autoRecordSyncEnabled)
  const autoConversationSyncEnabled = useSettingStore(state => state.autoConversationSyncEnabled)
  const mobileUpdate = useUpdateStore(state => state.mobileUpdate)
  const [updatesEnabled] = useState(supportsMobileUpdatePrompt)
  const hasMobileUpdate = Boolean(mobileUpdate && updatesEnabled)
  const [settingsSearchHost, setSettingsSearchHost] = useState<HTMLDivElement | null>(null)
  const [settled, setSettled] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const shell = useRef<HTMLElement | null>(null)
  const width = useRef(0)
  const progress = useMotionValue(0)
  const drag = useRef<{ opening: boolean; start: number } | null>(null)
  const suppressClick = useRef(false)
  const ignorePan = useRef(false)

  // Move the two adjacent surfaces in the same frame. The shell owns the
  // top and bottom bars, and its vertical offset still follows the keyboard.
  const paint = useCallback((value: number) => {
    const page = shell.current
    const sidebar = panel.current
    if (!page || !sidebar) return
    const offset = value * width.current
    sidebar.style.transform = `translate3d(${offset - width.current}px, 0, 0)`
    if (offset === 0) page.style.removeProperty('transform')
    else page.style.transform = `translate3d(${offset}px, var(--mobile-viewport-offset-top, 0px), 0)`
  }, [])
  useMotionValueEvent(progress, 'change', paint)

  const attachPanel = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const page = trigger.current?.closest<HTMLElement>('.mobile-app-shell')
      ?? document.querySelector<HTMLElement>('.mobile-app-shell')
    if (!page) return
    panel.current = node
    shell.current = page
    const measure = () => {
      width.current = node.getBoundingClientRect().width
      paint(progress.get())
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
      page.style.removeProperty('transform')
      panel.current = null
      shell.current = null
    }
  }, [paint, progress])

  const avatarUrl = useSyncStore(state => {
    switch (primaryBackupMethod) {
      case 'github': return state.userInfo?.avatar_url
      case 'gitee': return state.giteeUserInfo?.avatar_url
      case 'gitlab': return state.gitlabUserInfo?.avatar_url
      case 'gitea': return state.giteaUserInfo?.avatar_url
      default: return undefined
    }
  })

  useEffect(() => subscribeAutoDataSyncState(setAutoDataSyncState), [])

  const syncing = useMemo(() => (
    primaryBackupMethod === 'selfHosted' ? runtimeSyncing || selfHostedStatus.progress !== null
      : primaryBackupMethod !== 'local' && (transferBusy
      || autoDataSyncState.phase === 'checking_remote'
      || autoDataSyncState.phase === 'uploading'
      || autoDataSyncState.phase === 'downloading')
  ), [autoDataSyncState.phase, transferBusy, primaryBackupMethod, runtimeSyncing, selfHostedStatus.progress])
  const syncIssue = useMemo(() => {
    if (saveFailed || selfHostedStatus.pendingSetupProfileId) return true
    if (primaryBackupMethod === 'local') return false
    if (primaryBackupMethod === 'selfHosted') return selfHostedStatus.error
      || selfHostedStatus.reauthenticationRequired || selfHostedStatus.reviewRequired
      || selfHostedStatus.offline || selfHostedStatus.serviceAvailable === false
      || selfHostedStatus.blockedCount > 0 || selfHostedStatus.conflictCount > 0
      || selfHostedStatus.engineErrors.length > 0 || selfHostedStatus.loaded && selfHostedStatus.bindingRequired
    const recordProblem = autoRecordSyncEnabled
      && (autoDataSyncState.phase === 'waiting_provider'
        || (autoDataSyncState.affectedDomains.includes('records')
          && (autoDataSyncState.phase === 'failed' || autoDataSyncState.phase === 'conflict')))
    const conversationProblem = autoConversationSyncEnabled
      && autoDataSyncState.affectedDomains.includes('conversations')
      && (autoDataSyncState.phase === 'failed' || autoDataSyncState.phase === 'conflict')
    const settingsProblem = autoDataSyncState.affectedDomains.includes('settings')
      && (autoDataSyncState.phase === 'failed' || autoDataSyncState.phase === 'conflict')
    return settingsProblem || storageError || transferFailed || recordProblem || conversationProblem
  }, [
    transferFailed,
    autoConversationSyncEnabled,
    autoDataSyncState.affectedDomains,
    autoDataSyncState.phase,
    autoRecordSyncEnabled,
    saveFailed,
    storageError,
    primaryBackupMethod,
    selfHostedStatus,
  ])

  const indicator = hasMobileUpdate || syncIssue
  const syncLabel = saveFailed ? tSync('activity.saveFailed')
    : syncIssue ? tSync('mobile.attention') : syncing ? tSync('syncing') : ''

  if (useInputsChanged([primaryBackupMethod, syncing], true)) {
    if (primaryBackupMethod === 'local') setShowSyncIndicator(false)
    else if (syncing) setShowSyncIndicator(true)
  }
  useEffect(() => {
    if (primaryBackupMethod === 'local' || syncing) return
    const timer = window.setTimeout(
      () => setShowSyncIndicator(false),
      SYNC_INDICATOR_HIDE_DELAY,
    )
    return () => window.clearTimeout(timer)
  }, [primaryBackupMethod, syncing])

  const settle = useCallback((expand: boolean, immediate = false, velocity = 0) => {
    drag.current = null
    progress.stop()
    const target = expand ? 1 : 0
    const remaining = Math.abs(target - progress.get())
    const finish = () => {
      setSettled(expand)
      if (!expand) setOpen(false)
    }
    if (immediate || reduceMotion || remaining < 0.002) {
      progress.jump(target)
      finish()
      return
    }
    animate(progress, target, {
      ...swipeTransition(target - progress.get(), velocity),
      onComplete: finish,
    })
  }, [progress, reduceMotion])

  const openSheet = useCallback((instant = false) => {
    setInstantRestore(instant)
    setOpen(true)
    settle(true, instant)
  }, [settle])

  function closeSheet() {
    settle(false)
  }

  function dismissSheet() {
    settle(false, true)
  }

  // Keep the current frame visible until the settings route takes over.
  function rememberSheetBeforeNavigation() {
    window.sessionStorage.setItem('mobile-me-return-url', window.location.pathname + window.location.search)
    window.sessionStorage.setItem(MOBILE_ME_RESTORE_OPEN_KEY, 'true')
  }

  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node
    if (!node) return
    if (!active || pathname.startsWith('/mobile/setting')) {
      settle(false, true)
      return
    }
    // Restore the two surfaces before paint when returning from a detail.
    if (sessionStorage.getItem(MOBILE_ME_RESTORE_OPEN_KEY) !== 'true'
      || sessionStorage.getItem('mobile-me-return-url') !== pathname + window.location.search) return
    const instant = sessionStorage.getItem(MOBILE_ME_RESTORE_INSTANT_KEY) === 'true'
    sessionStorage.removeItem(MOBILE_ME_RESTORE_OPEN_KEY)
    sessionStorage.removeItem(MOBILE_ME_RESTORE_INSTANT_KEY)
    sessionStorage.removeItem('mobile-me-return-url')
    openSheet(instant)
  }, [active, pathname, openSheet, settle])

  useLayoutEffect(() => () => progress.stop(), [progress])

  function beginPan(opening: boolean, info: PanInfo) {
    const dx = info.offset.x
    if (Math.abs(dx) <= Math.abs(info.offset.y) * 1.35) return
    if (opening) {
      if (dx <= 0 || hasMobileOverlay()) return
      width.current = Math.min(window.innerWidth * 0.88, 360)
      setInstantRestore(false)
      setOpen(true)
    } else if (ignorePan.current || (dx >= 0 && progress.get() === 1)) return
    progress.stop()
    drag.current = { opening, start: progress.get() }
    suppressClick.current = !opening
    movePan(info)
  }

  function movePan(info: PanInfo) {
    if (!drag.current || !width.current) return
    progress.set(Math.max(0, Math.min(1, drag.current.start + info.offset.x / width.current)))
  }

  function endPan(event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) {
    if (!drag.current) return
    const { opening, start } = drag.current
    const cancelled = event.type.endsWith('cancel')
    const size = Math.max(1, width.current)
    const distance = start + info.offset.x / size
    const reversing = info.velocity.x * info.offset.x < 0
    const flick = Math.abs(info.velocity.x) >= (reversing ? 260 : 550) && Math.abs(info.offset.x) > 16
    const expand = cancelled ? !opening : flick ? info.velocity.x > 0
      : opening ? distance >= 0.25 : distance > 0.75
    if (expand === opening) mobileHaptic('selection')
    settle(expand, false, cancelled ? 0 : info.velocity.x / size)
  }

  return (
    <>
      {active && edgeEnabled && (
        <motion.div
          aria-hidden
          className="mobile-me-edge fixed inset-y-0 left-0 z-40 w-4 touch-pan-y"
          onPanStart={(_, info) => beginPan(true, info)}
          onPan={(_, info) => movePan(info)}
          onPanEnd={endPan}
        />
      )}

      <Sheet open={open} onOpenChange={next => next ? openSheet() : closeSheet()}>
        <SheetTrigger asChild>
          <Button
            ref={attachTrigger}
            variant="ghost"
            size="icon"
            aria-label={[tNavigation("me"), syncLabel].filter(Boolean).join(' · ')}
            aria-busy={syncing}
            className="relative rounded-full transition-transform duration-150 motion-safe:active:scale-95"
          >
            <span className={cn("relative flex size-8 items-center justify-center rounded-full", showSyncIndicator && reduceMotion && "ring-2 ring-primary")}>
              {active && showSyncIndicator && !reduceMotion && (
                <ShineBorder
                  borderWidth={2}
                  duration={5}
                  shineColor={["#FF6B6B", "#4ECDC4", "#45B7D1", "#FFA07A"]}
                  className="rounded-full"
                />
              )}
              <MobileUserAvatar src={avatarUrl} className="size-7" />
            </span>
            <span
              aria-hidden
              className={cn(
                "absolute right-0.5 top-0.5 size-2 rounded-full bg-destructive ring-2 ring-background",
                !indicator && "hidden"
              )}
            />
          </Button>
        </SheetTrigger>

        <SheetContent
          side="left"
          showCloseButton={false}
          onOpenAutoFocus={event => {
            // Opening the sidebar must not activate its first search field.
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={event => {
            if (!active || pathname.startsWith('/mobile/setting') || useMobileSearch.getState().session) event.preventDefault()
          }}
          overlayClassName="mobile-me-sheet-overlay"
          className={cn(
            "mobile-me-sheet-content gap-0 overflow-hidden border-0 bg-transparent p-0 shadow-none",
            "data-[side=left]:border-r-0"
          )}
        >
          <motion.div
            className="relative size-full min-h-0 touch-pan-y"
            onPointerDownCapture={event => {
              suppressClick.current = false
              ignorePan.current = event.target instanceof Element && !!event.target.closest(
                'input, textarea, [contenteditable], [role="slider"], [role="switch"], [data-swipe-back-ignore], .overflow-x-auto'
              )
            }}
            onClickCapture={event => {
              if (!suppressClick.current || !event.detail) return
              event.preventDefault()
              event.stopPropagation()
            }}
            onPanStart={(_, info) => beginPan(false, info)}
            onPan={(_, info) => movePan(info)}
            onPanEnd={endPan}
          >
            <button type="button" tabIndex={-1} aria-label={common('close')}
              className="absolute inset-0 size-full bg-transparent [-webkit-tap-highlight-color:transparent]" onClick={closeSheet} />
            <div ref={attachPanel} className="mobile-me-sheet-surface relative flex h-full min-h-0 flex-col overflow-hidden border-r">
              <SheetTitle className="sr-only">{tNavigation("me")}</SheetTitle>
              <SheetDescription className="sr-only">{tNavigation("me")}</SheetDescription>

              <div className="mobile-me-sheet-body relative flex min-h-0 flex-1 flex-col pt-[var(--mobile-safe-top)]">
                <div className="flex shrink-0 items-center gap-1 pl-3 pr-1 py-2">
                  <div ref={setSettingsSearchHost} className="mobile-settings-search-host min-w-0 flex-1 empty:hidden" />
                  <MobileGlobalSearchField onOpen={dismissSheet} />
                  <Button type="button" variant="ghost" size="icon" aria-label={common('close')} onClick={closeSheet}>
                    <X aria-hidden />
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <MobileMePage
                    embedded
                    settled={settled}
                    settingsSearchHost={settingsSearchHost}
                    restoring={instantRestore}
                    onNavigate={rememberSheetBeforeNavigation}
                    onDismiss={dismissSheet}
                  />
                </div>
              </div>
            </div>
          </motion.div>
        </SheetContent>
      </Sheet>
    </>
  )
}
