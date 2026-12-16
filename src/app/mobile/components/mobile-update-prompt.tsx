'use client'

import { useEffect, useRef } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { platform } from '@tauri-apps/plugin-os'
import useSettingStore from '@/stores/setting'
import useUpdateStore, { ANDROID_DOWNLOAD_URL } from '@/stores/update'

// App Store and TestFlight manage iOS updates independently.
export function supportsMobileUpdatePrompt() {
  return platform() === 'android'
}

export async function openMobileUpdatePage() {
  if (supportsMobileUpdatePrompt()) await openUrl(ANDROID_DOWNLOAD_URL)
}

export function MobileUpdateChecker() {
  const version = useSettingStore((state) => state.version)
  const { checkForMobileUpdates, initUpdateStore } = useUpdateStore()
  const checkedVersionRef = useRef('')

  useEffect(() => {
    if (!version || checkedVersionRef.current === version) return

    if (!supportsMobileUpdatePrompt()) return

    checkedVersionRef.current = version

    async function checkOnLaunch() {
      try {
        await initUpdateStore()
        await checkForMobileUpdates(version)
      } catch (error) {
        console.error('[MobileUpdateChecker] Failed to check for updates:', error)
      }
    }

    void checkOnLaunch()
  }, [checkForMobileUpdates, initUpdateStore, version])

  return null
}
