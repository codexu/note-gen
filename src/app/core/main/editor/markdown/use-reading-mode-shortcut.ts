'use client'

import { useEffect, type RefObject } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { keyboardEventMatchesShortcut } from '@/lib/editor-shortcut-utils'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import useEditorShortcutStore from '@/stores/editor-shortcut'
import { useSidebarStore } from '@/stores/sidebar'

export function useReadingModeShortcut(
  container: RefObject<HTMLElement | null>,
  workspace: string,
  path: string,
  source: boolean,
  enabled: boolean,
) {
  const shortcut = useEditorShortcutStore(state => state.shortcuts.find(item => item.id === 'toggleReadingMode')?.value)
  const t = useTranslations('editor.readingMode')

  useEffect(() => {
    if (!enabled || !shortcut || !path) return

    // Entering reading mode blurs Tiptap, so its keymap cannot switch back.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!keyboardEventMatchesShortcut(event, shortcut) || desktopShortcutBlocked(event)
        || !useSidebarStore.getState().centerPanelVisible) return

      const input = container.current?.querySelector<HTMLElement>(source ? '.cm-content' : '.ProseMirror')
      const state = useEditorReadingStore.getState()
      const reading = state.readOnlyFiles[readingKey(workspace, path)]
      if (!input || (event.target !== input && !(reading && event.target === document.body))) return

      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (!state.setReadOnly(workspace, path, !reading)) {
        toast({ title: t('busy'), variant: 'destructive' })
      } else if (reading) {
        input.focus({ preventScroll: true })
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [container, enabled, path, shortcut, source, t, workspace])
}
