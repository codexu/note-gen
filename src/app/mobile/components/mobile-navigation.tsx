'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Store } from '@tauri-apps/plugin-store'
import { Highlighter, MessageSquare, Palette, SquarePen } from 'lucide-react'
import { mobileLaunchRoute, mobileTab, tabRoute, type MobileTab } from '@/lib/mobile-routes'
import { visibleMobileDismiss } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import emitter from '@/lib/emitter'
import useMarkStore from '@/stores/mark'
import useCanvasStore from '@/stores/canvas'

export const tabIcons = { chat: MessageSquare, writing: SquarePen, record: Highlighter, canvas: Palette }
export const tabLabels = { chat: 'chat', writing: 'write', record: 'record', canvas: 'canvas' } as const

type Navigation = {
  settingsPreview: ReactNode
  setSettingsPreview: (preview: ReactNode) => void
  active?: MobileTab
  pending?: MobileTab
  select: (tab: MobileTab) => void
  prefetch: (tab: MobileTab) => void
}
const NavigationContext = createContext<Navigation | null>(null)

export function useMobileNavigation() {
  const navigation = useContext(NavigationContext)
  if (!navigation) throw new Error('Missing mobile navigation provider')
  return navigation
}

function destination(tab: MobileTab) {
  return tabRoute(tab, useMarkStore.getState().activeMarkId, useCanvasStore.getState().activeCanvasId)
}

// Serialize writes in route commit order. A slow earlier store lookup must
// never replace a later destination after rapid tab changes.
let saving = Promise.resolve()
function remember(url: string) {
  saving = saving.then(async () => {
    const store = await Store.load('store.json')
    await store.set('currentPage', url)
  }).catch(error => console.error('Failed to remember the mobile page:', error))
}

export function MobileNavigationProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const path = usePathname()
  const params = useSearchParams()
  const active = mobileTab(path)
  const [switching, startTransition] = useTransition()
  const [settingsPreview, setSettingsPreview] = useState<ReactNode>(null)
  const [requested, setRequested] = useState<MobileTab>()
  const pending = switching ? requested : undefined
  const tappedTab = useRef<MobileTab | null>(null)

  // A swipe already revealed its destination. Fade only explicit tab changes.
  useLayoutEffect(() => {
    const tab = tappedTab.current
    tappedTab.current = null
    if (!tab || tab !== active || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const animation = document.querySelector('.mobile-app-main')?.animate(
      [{ opacity: 0.72 }, { opacity: 1 }], { duration: 130, easing: 'ease-out' },
    )
    return () => animation?.cancel()
  }, [active, path])

  const committed = mobileLaunchRoute(path + '?' + params.toString())

  useEffect(() => {
    if (!active) return
    if (path !== committed.split('?')[0]) {
      router.replace(committed, { scroll: false })
      return
    }
    remember(committed)
  }, [active, committed, path, router])

  const inSettings = path.startsWith('/mobile/setting/pages')
  if (useInputsChanged([path, params.toString()]) && !inSettings && settingsPreview !== null) {
    setSettingsPreview(null)
  }

  useLayoutEffect(() => {
    if (inSettings) return
    const origin = path + window.location.search
    sessionStorage.setItem('mobile-settings-origin', origin)
    if (sessionStorage.getItem('mobile-me-return-url') !== origin) {
      sessionStorage.removeItem('mobile-me-return-url')
      sessionStorage.removeItem('mobile-me-restore-open')
      sessionStorage.removeItem('mobile-me-restore-open-instant')
    }
  }, [inSettings, path, params])

  const select = useCallback((tab: MobileTab) => {
    if (tab === pending) return
    if (!pending && active === tab) {
      // Match system back when a tool, selection or nested panel is open.
      const dismiss = visibleMobileDismiss()
      if (dismiss) return dismiss.click()
      if (tab === 'chat') emitter.emit('mobile-chat-follow')
      else emitter.emit('mobile-tab-reselect', tab)
      return
    }
    const field = document.activeElement
    if (field instanceof HTMLElement && field.matches('input,textarea,[contenteditable="true"]')) field.blur()
    mobileHaptic('selection')
    tappedTab.current = tab
    setRequested(tab)
    startTransition(() => router.replace(destination(tab), { scroll: false }))
  }, [active, pending, router])

  const prefetch = useCallback((tab: MobileTab) => {
    if (tab === active) return
    router.prefetch(destination(tab))
    if (tab === 'writing') void import('../writing/writing-screen').catch(() => {})
    if (tab === 'record') void import('../record/mobile-record-detail').catch(() => {})
    if (tab === 'canvas' && useCanvasStore.getState().activeCanvasId) void import('../canvas/editor/page').catch(() => {})
  }, [active, router])

  return <NavigationContext.Provider value={{ active, pending, select, prefetch, settingsPreview, setSettingsPreview }}>{children}</NavigationContext.Provider>
}

export function useTabReselect(tab: MobileTab, enabled: boolean, handle: () => void) {
  const handler = useRef(handle)
  useLayoutEffect(() => { handler.current = handle })
  useLayoutEffect(() => {
    if (!enabled) return
    const act = (value: MobileTab) => { if (value === tab) handler.current() }
    emitter.on('mobile-tab-reselect', act)
    return () => emitter.off('mobile-tab-reselect', act)
  }, [tab, enabled])
}

export function scrollListToTop(list: HTMLElement | null) {
  list?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
}
