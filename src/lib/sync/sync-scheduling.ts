import { isMobileDevice } from '@/lib/check'
import { listen } from '@tauri-apps/api/event'

let lastInput = 0
let generating = false
let slowUntil = 0
let slowReads = 0

// A slow link can be reported as Wi-Fi. Adapt only to complete, nontrivial
// transfers; a single slow metadata request is not a bandwidth sample.
export function observeSyncTransfer(bytes: number | undefined, started: number) {
  const elapsed = Date.now() - started
  if (!bytes || bytes < 256 * 1024 || elapsed < 250) return
  slowReads = bytes / elapsed < 256 ? slowReads + 1 : 0
  if (slowReads >= 2) noteSyncCongestion()
}

export function largeSyncTransfer(bytes: number | undefined) {
  return (bytes ?? 0) >= (isMobileDevice() ? 8 : 32) * 1024 ** 2
}

export function noteSyncInput() {
  lastInput = Date.now()
}

export function setSyncGenerationBusy(busy: boolean) {
  generating = busy
}

export function noteSyncCongestion() {
  slowUntil = Date.now() + 60_000
}

export function syncInteractionDelay() {
  return Math.max(0, lastInput + 2_500 - Date.now())
}

export function isSyncHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

let lastChange = 0
let lastWake = 0
let lowBattery = false
let observed: { scope: string; provider: string; repo: string; data: string; at: number; covers: (path: string) => boolean } | undefined

// Only passive readers share observations. They never replace a file receipt,
// a fresh comparison before writing, or the metadata used by a manual restore.
export function rememberInventory(
  scope: string, provider: string, repo: string, data: string, changed: boolean, covers: (path: string) => boolean,
) {
  observed = { scope, provider, repo, data, covers, at: Date.now() }
  if (changed) noteRemoteChange()
}

export function forgetInventory() {
  observed = undefined
}

export function noteRemoteChange() {
  lastChange = Date.now()
}

export function recentInventory(scope: string | null) {
  if (!observed || !scope || scope !== observed.scope) return
  const age = Date.now() - observed.at
  if (age >= 0 && age < passiveCheckDelay() + 10_000) return observed
}

type Battery = EventTarget & { charging: boolean; level: number }
function monitorBattery() {
  let disposed = false
  let battery: Battery | undefined
  const update = () => { lowBattery = !!battery && !battery.charging && battery.level <= 0.2 }
  const device = navigator as Navigator & { getBattery?: () => Promise<Battery> }
  void device.getBattery?.().then(value => {
    if (disposed) return
    battery = value
    update()
    value.addEventListener('chargingchange', update)
    value.addEventListener('levelchange', update)
  }).catch(() => { /* Some WebViews expose no battery information. */ })
  return () => {
    disposed = true
    battery?.removeEventListener('chargingchange', update)
    battery?.removeEventListener('levelchange', update)
    lowBattery = false
  }
}

const catchUpListeners = new Set<() => void>()
export function onSyncCatchUp(check: () => void) {
  catchUpListeners.add(check)
  return () => { catchUpListeners.delete(check) }
}

const foregroundListeners = new Set<() => void>()
let stopForeground: (() => void) | undefined

export function onSyncForeground(wake: () => void) {
  foregroundListeners.add(wake)
  stopForeground ??= watchForeground()
  return () => {
    foregroundListeners.delete(wake)
    if (!foregroundListeners.size) {
      stopForeground?.()
      stopForeground = undefined
    }
  }
}

// Desktop focus and native resume don't always change WebView visibility.
// Coalesce the events fired by the same foreground transition.
function watchForeground() {
  let disposed = false
  let unlisten: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout>
  const stopBattery = monitorBattery()
  const followUps: ReturnType<typeof setTimeout>[] = []
  const clearFollowUps = () => { for (const id of followUps.splice(0)) clearTimeout(id) }
  const catchUp = () => {
    clearFollowUps()
    if (isSyncHidden()) return
    lastWake = Date.now()
    for (const delay of [5_000, 15_000]) {
      followUps.push(setTimeout(() => {
        if (isSyncHidden() || navigator.onLine === false || constrained()) return
        for (const check of catchUpListeners) check()
      }, delay))
    }
  }
  catchUp()
  let lastResume = 0
  const resume = () => {
    clearTimeout(timer)
    if (isSyncHidden()) { lastResume = 0; clearFollowUps(); return }
    if (!disposed && !isSyncHidden()) timer = setTimeout(() => {
      if (disposed || isSyncHidden()) return
      const now = Date.now()
      if (now >= lastResume && now - lastResume < 800) return
      lastResume = now
      catchUp()
      for (const wake of foregroundListeners) wake()
    }, 150)
  }
  window.addEventListener('online', catchUp)
  window.addEventListener('pageshow', resume)
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', resume)
  void listen('self-hosted-app-resumed', resume).then(stop => {
    if (disposed) stop()
    else unlisten = stop
  }).catch(() => { /* Browser lifecycle events remain available. */ })
  return () => {
    disposed = true
    clearTimeout(timer)
    clearFollowUps()
    stopBattery()
    window.removeEventListener('online', catchUp)
    unlisten?.()
    window.removeEventListener('pageshow', resume)
    window.removeEventListener('focus', resume)
    document.removeEventListener('visibilitychange', resume)
  }
}

function constrained() {
  const connection = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    : undefined
  return isSyncHidden() || lowBattery || generating || Date.now() < slowUntil
    || connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? '')
}

export function syncReadLimit(maximum: number) {
  if (constrained() || syncInteractionDelay()) return 1
  return Math.min(maximum, isMobileDevice() ? 2 : 3)
}

// Passive polling only. Explicit operations and version checks before a write
// must never be delayed or share a previous observation.
export function passiveCheckDelay(minimum = 0) {
  const mobile = isMobileDevice()
  const now = Date.now()
  const idle = now - Math.max(lastWake, lastChange)
  const interval = constrained() || syncInteractionDelay() ? (mobile ? 180 : 90)
    : now - lastChange < 30_000 ? (mobile ? 10 : 5)
    : idle >= 600_000 ? (mobile ? 120 : 60)
    : idle >= 120_000 ? (mobile ? 60 : 30)
    : (mobile ? 30 : 15)
  return Math.max(minimum, interval * 1000)
}

export function inventoryCheckDelay(flat: boolean, pending: boolean) {
  if (pending) return constrained() ? 5_000 : 500
  // A single request can enumerate a whole bucket.
  return passiveCheckDelay(flat ? 30_000 : 0)
}
