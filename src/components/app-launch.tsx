'use client'

import Image from 'next/image'
import { usePathname } from 'next/navigation'
import { createContext, useContext, useLayoutEffect, useReducer, useState, type ReactNode } from 'react'

type LaunchPhase = 'loading' | 'prompt' | 'ready'
const LaunchContext = createContext<((phase: LaunchPhase) => void) | null>(null)

export function useAppLaunchReady(ready: boolean) {
  const setPhase = useContext(LaunchContext)
  useLayoutEffect(() => {
    if (ready) setPhase?.('ready')
  }, [ready, setPhase])
}

export function useAppLaunchPrompt(visible: boolean) {
  const setPhase = useContext(LaunchContext)
  useLayoutEffect(() => {
    setPhase?.(visible ? 'prompt' : 'loading')
  }, [visible, setPhase])
}

// Keep one surface across locale loading, the lock check and the initial route
// replacement. Ordinary tab switches never remount this provider.
export function AppLaunchProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const main = pathname === '/' || pathname.startsWith('/core/') || pathname.startsWith('/mobile/')
  // An unlock prompt temporarily replaces the loader. Once the shell is
  // ready, route changes and later settings reloads must never bring it back.
  const [phase, setPhase] = useReducer(
    (current: LaunchPhase, next: LaunchPhase) => current === 'ready' ? current : next,
    'loading',
  )
  const ready = phase !== 'loading'
  const [hidden, setHidden] = useState(false)

  if (!ready && hidden) setHidden(false)

  useLayoutEffect(() => {
    if (!ready) return
    const timer = window.setTimeout(() => setHidden(true), 180)
    return () => window.clearTimeout(timer)
  }, [ready])

  return (
    <LaunchContext.Provider value={main ? setPhase : null}>
      {children}
      {main && !hidden && (
        <div role="status" aria-busy={!ready} aria-hidden={ready}
          className="app-launch fixed inset-0 z-[45] place-items-center bg-background"
          data-ready={ready || undefined}>
          <div className="app-launch-brand relative">
            <Image src="/app-icon.png" alt="NoteGen" width={68} height={68} loading="eager"
              className="rounded-2xl dark:invert" />
            <div aria-hidden className="app-launch-track absolute inset-x-1 -bottom-6 h-0.5 overflow-hidden rounded-full bg-foreground/10" />
          </div>
        </div>
      )}
    </LaunchContext.Provider>
  )
}
