'use client'

import { useLayoutEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { platform } from '@tauri-apps/plugin-os'

export type DesktopPlatform = 'macos' | 'windows' | 'linux'

function alignMacWindowControls() {
  let frame = 0
  const align = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const height = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--title-bar-height'))
      if (Number.isFinite(height)) {
        void invoke('center_window_controls', { height }).catch(error => {
          console.warn('Failed to align macOS window controls', error)
        })
      }
    })
  }
  align()
  window.addEventListener('resize', align)
  window.addEventListener('focus', align)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', align)
    window.removeEventListener('focus', align)
  }
}

export function useDesktopTitleBar() {
  const [system, setSystem] = useState<DesktopPlatform>()

  useLayoutEffect(() => {
    try {
      const name = platform()
      if (name !== 'macos' && name !== 'windows' && name !== 'linux') return
      setSystem(name)
      if (name === 'macos') return alignMacWindowControls()
    } catch {
      // Browser previews do not have a native window.
    }
  }, [])

  return system
}
