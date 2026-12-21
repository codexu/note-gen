import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { useEffect, useState } from 'react'
import emitter from '@/lib/emitter'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { resolveToolbarShortcutIndex } from '@/lib/toolbar-shortcuts'
import type { RecordToolbarItem } from '@/stores/setting'

export function useToolbarShortcuts(
  platform: 'macos' | 'windows' | 'linux',
  items: RecordToolbarItem[],
) {
  const [pressed, setPressed] = useState(false)
  const setupVisible = useInitialSetupStore(state => state.visible)

  useEffect(() => {
    if (setupVisible) return
    const updateModifier = (event: KeyboardEvent) => {
      setPressed(platform === 'macos' ? event.metaKey : event.altKey)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      updateModifier(event)
      if (event.defaultPrevented || event.isComposing) return
      const index = resolveToolbarShortcutIndex(event, platform, Math.min(items.length, 9))
      if (index === null || desktopShortcutBlocked(event)) return
      event.preventDefault()
      emitter.emit(`toolbar-shortcut-${items[index].id}`)
    }
    const reset = () => setPressed(false)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', updateModifier)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', updateModifier)
      window.removeEventListener('blur', reset)
    }
  }, [items, platform, setupVisible])

  return pressed && !setupVisible
}
