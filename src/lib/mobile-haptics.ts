import { invoke } from '@tauri-apps/api/core'

let lastFeedback = -Infinity

export function mobileHaptic(kind: 'selection' | 'pickup' | 'success' | 'error') {
  if (typeof document === 'undefined' || document.hidden) return
  const platform = document.documentElement.dataset.mobilePlatform
  if (platform !== 'ios' && platform !== 'android') return

  // Suppress ticks from jitter around a drop target or refresh threshold.
  const now = performance.now()
  if (kind === 'selection' && now - lastFeedback < 80) return
  lastFeedback = now
  void invoke('mobile_haptic', { kind }).catch(() => {
    // Feedback is optional, including on unsupported devices and older shells.
  })
}
