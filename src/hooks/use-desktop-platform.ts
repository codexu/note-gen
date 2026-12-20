import { platform } from '@tauri-apps/plugin-os'
import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}
const unknown = () => 'unknown' as const

function readPlatform() {
  try {
    const name = platform()
    if (name === 'macos' || name === 'windows' || name === 'linux') return name
  } catch {
    // Browser previews have no native platform.
  }
  return unknown()
}

export function useDesktopPlatform() {
  return useSyncExternalStore(subscribe, readPlatform, unknown)
}
