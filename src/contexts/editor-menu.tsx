'use client'

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'

type Section = 'document' | 'history' | 'push' | 'pull'
type Sections = Partial<Record<Section, ReactNode>>

// One set of controls per editor. Keep sync listeners and conflict dialogs alive
// while closed, but render the controls inside the drawer's focus and gesture scope.
export const EditorMenuContext = createContext<StoreApi<Sections> | null>(null)

export function EditorMenuProvider({ children }: { children: ReactNode }) {
  const [menu] = useState(() => createStore<Sections>(() => ({})))
  return <EditorMenuContext.Provider value={menu}>{children}</EditorMenuContext.Provider>
}

export function EditorMenuSlot({ name, children }: { name: Section, children: ReactNode }) {
  const menu = useContext(EditorMenuContext)
  useLayoutEffect(() => {
    if (!menu) return
    menu.setState({ [name]: children })
    return () => menu.setState({ [name]: undefined })
  }, [menu, name, children])
  return menu ? null : children
}

export function EditorMenuContents({ dismiss }: { dismiss: () => void }) {
  const menu = useContext(EditorMenuContext)
  if (!menu) throw new Error('Missing editor menu provider')
  const sections = useStore(menu)
  return (
    <div className="mobile-document-menu" onClick={event => {
      if (event.target instanceof Element && event.target.closest('[data-editor-switch-mode]')) dismiss()
    }}>
      {sections.document}
      {sections.history}
      {sections.push}
      {sections.pull}
    </div>
  )
}
