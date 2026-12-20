'use client'

import { useLayoutEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useDesktopPlatform } from '@/hooks/use-desktop-platform'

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
  const system = useDesktopPlatform()

  useLayoutEffect(() => {
    if (system === 'macos') return alignMacWindowControls()
  }, [system])

  return system === 'unknown' ? undefined : system
}
