'use client'

import { invoke } from "@tauri-apps/api/core"
import { useEffect } from "react"
import { useMobilePreview } from "@/stores/mobile-preview"

type MobileAppearance = {
  fontScale?: number
  reduceTransparency?: boolean
  increaseContrast?: boolean
}

function shouldUseDarkIcons(red: number, green: number, blue: number) {
  const toLinear = (value: number) => {
    const channel = value / 255
    return channel <= 0.03928
      ? channel / 12.92
      : Math.pow((channel + 0.055) / 1.055, 2.4)
  }

  const luminance = 0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue)
  return (luminance + 0.05) / 0.05 > 1.05 / (luminance + 0.05)
}

export function MobileStatusBar() {
  useEffect(() => {
    const root = document.documentElement
    const shell = document.querySelector('.mobile-app-shell') ?? document.body
    let lastColor = ''
    let frame = 0
    let revision = 0

    const syncBars = () => {
      frame = 0
      if (document.hidden) return
      const background = useMobilePreview.getState().session ? 'rgb(0, 0, 0)' : getComputedStyle(shell).backgroundColor
      const match = background.match(/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/)
      if (!match) return

      const rgb = match.slice(1).map(Number)
      const color = '#' + rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')
      if (color === lastColor) return
      lastColor = color
      const darkIcons = shouldUseDarkIcons(rgb[0], rgb[1], rgb[2])

      let meta = document.querySelector('meta[name="theme-color"]')
      if (!meta) {
        meta = document.createElement('meta')
        meta.setAttribute('name', 'theme-color')
        document.head.appendChild(meta)
      }
      meta.setAttribute('content', color)

      const request = ++revision
      void invoke<MobileAppearance>('set_mobile_system_bars', {
        statusBarColor: color,
        navigationBarColor: color,
        lightStatusBar: darkIcons,
        lightNavigationBar: darkIcons,
      }).then(preferences => {
        if (request !== revision || !preferences) return
        const scale = preferences.fontScale
        if (scale && Number.isFinite(scale)) {
          root.style.setProperty('--mobile-type-scale', String(Math.min(1.6, Math.max(0.9, scale))))
        }
        root.toggleAttribute('data-reduce-transparency', !!preferences.reduceTransparency)
        root.toggleAttribute('data-increase-contrast', !!preferences.increaseContrast)
      }).catch((error) => {
        if (request === revision) lastColor = ''
        console.debug('Failed to sync mobile system bars:', error)
      })
    }

    const scheduleSync = () => {
      if (!frame) frame = requestAnimationFrame(syncBars)
    }
    const onVisibilityChange = () => {
      if (document.hidden) return
      lastColor = ''
      scheduleSync()
    }

    // Plugin themes and custom CSS can change the background without toggling dark mode.
    const observer = new MutationObserver(scheduleSync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    observer.observe(document.head, { childList: true, characterData: true, subtree: true })
    document.head.addEventListener('load', scheduleSync, true)
    const unsubscribe = useMobilePreview.subscribe(scheduleSync)
    window.addEventListener('notegen:appearance', onVisibilityChange)
    window.addEventListener('pageshow', onVisibilityChange)
    document.addEventListener('visibilitychange', onVisibilityChange)
    scheduleSync()

    return () => {
      revision++
      observer.disconnect()
      unsubscribe()
      window.removeEventListener('notegen:appearance', onVisibilityChange)
      window.removeEventListener('pageshow', onVisibilityChange)
      root.style.removeProperty('--mobile-type-scale')
      root.removeAttribute('data-reduce-transparency')
      root.removeAttribute('data-increase-contrast')
      document.head.removeEventListener('load', scheduleSync, true)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancelAnimationFrame(frame)
    }
  }, [])

  return null
}
