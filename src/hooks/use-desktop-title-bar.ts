'use client'

import { useLayoutEffect, useState } from 'react'
import { platform } from '@tauri-apps/plugin-os'

export type DesktopPlatform = 'macos' | 'windows' | 'linux'

export function useDesktopTitleBar() {
  const [system, setSystem] = useState<DesktopPlatform>()

  useLayoutEffect(() => {
    try {
      const name = platform()
      if (name !== 'macos' && name !== 'windows' && name !== 'linux') return
      setSystem(name)
    } catch {
      // Browser previews do not have a native window.
    }
  }, [])

  return system
}
