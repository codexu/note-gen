'use client'

import { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { MobileDrafts } from '@/app/core/main/chat/chat-input'
import type { ReadingPositions } from '@/app/core/main/chat/use-mobile-chat-scroll'
import useSettingStore from '@/stores/setting'
import { listTextSizes } from './text-size-context'

type Session = { drafts: MobileDrafts, positions: ReadingPositions }
const textSizeKey = 'notegen.mobile.chatTextSize'
const subscribe = () => () => {}
const defaultSize = () => 'sm'

function readTextSize() {
  try {
    const saved = window.localStorage.getItem(textSizeKey)
    if (saved && listTextSizes.has(saved)) return saved
  } catch {
    // Storage can be unavailable in a WebView.
  }
  return defaultSize()
}

const SessionContext = createContext<(Session & {
  textSize: string
  setTextSize: (size: string) => void
}) | null>(null)

// Keep only the unsent material and reading anchors, not an offscreen chat
// tree, clipboard listener or composer. Never serialize attachments to disk.
export function MobileChatSessionProvider({ children }: { children: ReactNode }) {
  const workspace = useSettingStore(state => state.workspacePath)
  const [state, setState] = useState(() => ({ workspace, session: newSession() }))
  if (state.workspace !== workspace) setState({ workspace, session: newSession() })

  // History can render before the shared settings store finishes loading.
  // Use the server default during hydration, then prefer the current session's choice.
  const savedSize = useSyncExternalStore(subscribe, readTextSize, defaultSize)
  const [sessionSize, setSize] = useState<string>()
  const textSize = sessionSize ?? savedSize

  const value = useMemo(() => ({
    ...state.session,
    textSize,
    setTextSize(size: string) {
      if (!listTextSizes.has(size)) return
      setSize(size)
      try {
        window.localStorage.setItem(textSizeKey, size)
      } catch {
        // The selection still applies for the current session.
      }
    },
  }), [state.session, textSize])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

function newSession(): Session {
  return { drafts: new Map(), positions: new Map() }
}

export function useMobileChatSession() {
  return useContext(SessionContext)
}
