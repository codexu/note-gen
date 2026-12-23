'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import { onBackButtonPress } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { platform } from '@tauri-apps/plugin-os'

export function mobilePlatform() {
  try {
    return platform()
  } catch {
    return /android/i.test(navigator.userAgent) ? 'android' : 'ios'
  }
}

const BACK_EVENT = 'notegen:android-back'
const TARGETS_CHANGED = 'notegen:back-targets-changed'
const overlaySelector = [
  '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]',
  '[role="listbox"]', '[data-slot="popover-content"]',
].map(selector => selector + '[data-state="open"]').join(', ')
// Exiting portals still own the Radix focus scope until their animation ends.
const closingSelector = ['drawer', 'sheet', 'dialog', 'alert-dialog', 'popover', 'select', 'dropdown-menu']
  .map(slot => `[data-slot="${slot}-content"][data-state="closed"]`).join(', ')
const layerSelector = overlaySelector + ', ' + closingSelector
const targetSelector = layerSelector + ', [data-mobile-dismiss], .mobile-app-shell[inert]'

type BackEvent = { phase: 'start' | 'progress' | 'cancel' | 'commit', progress: number, edge: number }
type BackHandler = {
  onBack: () => void
  preview?: (progress: number, edge: number) => void
}
const handlers = new Set<BackHandler>()

function topMobileLayer() {
  return Array.from(document.querySelectorAll<HTMLElement>(layerSelector)).reverse().find(layer =>
    !layer.closest('[inert], [hidden]') &&
    (layer.dataset.state === 'open' || layer.getAnimations().some(animation => animation.playState === 'running')))
}

export function hasMobileOverlay() {
  return Boolean(topMobileLayer())
}

export function useMobileBack(
  enabled: boolean,
  onBack: () => void,
  preview?: BackHandler['preview'],
  identity?: string,
) {
  const handler = useRef<BackHandler>({ onBack, preview })
  useLayoutEffect(() => {
    handler.current.onBack = onBack
    handler.current.preview = preview
  })
  useLayoutEffect(() => {
    if (!enabled || mobilePlatform() !== 'android') return
    // A replacement file may reuse the same editor and URL. Give each
    // registration its own identity so a stale commit cannot close it.
    const entry: BackHandler = {
      onBack: () => handler.current.onBack(),
      preview: (progress, edge) => handler.current.preview?.(progress, edge),
    }
    handlers.add(entry)
    window.dispatchEvent(new Event(TARGETS_CHANGED))
    return () => {
      handlers.delete(entry)
      window.dispatchEvent(new Event(TARGETS_CHANGED))
    }
  }, [enabled, identity])
}

export function visibleMobileDismiss(root: ParentNode = document) {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-mobile-dismiss]'))
    .find(button => !button.closest('[inert]') && button.getClientRects().length > 0)
}

function backTarget(includeKeyboard = true) {
  const overlay = topMobileLayer()
  const focused = document.activeElement
  if (includeKeyboard && document.documentElement.classList.contains('mobile-keyboard-open')
    && (!overlay || (overlay.dataset.state === 'open' && overlay.contains(focused)))
    && focused instanceof HTMLElement && focused.matches('input, textarea, [contenteditable="true"]')) {
    return focused
  }
  if (overlay) return overlay
  const dismiss = visibleMobileDismiss()
  if (dismiss) return dismiss
  if (document.querySelector('.mobile-app-shell[inert]')) return null
  return Array.from(handlers).at(-1) ?? null
}

type BackTarget = ReturnType<typeof backTarget>

function commitBack(target: BackTarget) {
  if (!target) {
    // Only reached with stale WebView history or a legacy shell.
    void invoke('background_android_task').catch(error => console.error('Failed to background NoteGen:', error))
  } else if (!(target instanceof HTMLElement)) {
    target.onBack()
  } else if (target.matches(closingSelector)) {
    return
  } else if (target.matches(overlaySelector)) {
    // Let Radix handle nested and non-dismissible layers.
    const active = document.activeElement
    const receiver = active && target.contains(active) ? active : target
    receiver.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
    }))
  } else if (target.hasAttribute('data-mobile-dismiss')) {
    target.click()
  } else {
    target.blur()
  }
}

export function useAndroidBack() {
  useEffect(() => {
    if (mobilePlatform() !== 'android') return
    let disposed = false
    let gesture: { target: BackTarget, url: string } | null = null
    let enabled: boolean | undefined
    let legacy: ReturnType<typeof onBackButtonPress> | undefined

    function cancel() {
      const target = gesture?.target
      if (target && !(target instanceof HTMLElement)) target.preview?.(0, 0)
      gesture = null
    }

    function handle(event: Event) {
      const { phase, progress, edge } = (event as CustomEvent<BackEvent>).detail
      if (phase === 'cancel') return cancel()
      if (phase === 'start') {
        cancel()
        gesture = { target: backTarget(), url: location.href }
      }
      if (phase === 'commit') {
        const target = backTarget()
        // A newly opened sheet or another route must never receive an older gesture.
        if (gesture && (gesture.target !== target || gesture.url !== location.href)) return cancel()
        gesture = null
        commitBack(target)
        return
      }
      const target = gesture?.target
      if (target && !(target instanceof HTMLElement) && handlers.has(target)) {
        target.preview?.(progress, edge)
      }
    }

    // Serialize changes so a slow earlier IPC call cannot disable a new detail screen.
    let syncing = false
    async function sync() {
      if (disposed || syncing || legacy) return
      syncing = true
      try {
        while (!disposed) {
          const next = Boolean(backTarget(false))
          if (next === enabled) break
          await invoke('set_android_back_enabled', { enabled: next })
          enabled = next
        }
      } catch {
        if (!disposed) {
          legacy = onBackButtonPress(() => {
            if (!disposed) commitBack(backTarget())
          })
          void legacy.catch(error => console.error('Android back unavailable:', error))
        }
      } finally {
        syncing = false
      }
    }

    function scheduleSync() {
      // Finish registering all panes in this React commit before updating native state.
      queueMicrotask(sync)
    }

    const observer = new MutationObserver(records => {
      if (records.some(record => {
        if (record.type === 'attributes') return true
        return [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(targetSelector) || node.querySelector(targetSelector)))
      })) {
        void sync()
      }
    })
    observer.observe(document.body, {
      subtree: true, childList: true, attributeFilter: ['data-state', 'inert', 'data-mobile-dismiss'],
    })
    window.addEventListener(BACK_EVENT, handle)
    window.addEventListener(TARGETS_CHANGED, scheduleSync)
    window.addEventListener('blur', cancel)
    void sync()
    return () => {
      disposed = true
      cancel()
      observer.disconnect()
      window.removeEventListener(BACK_EVENT, handle)
      window.removeEventListener(TARGETS_CHANGED, scheduleSync)
      window.removeEventListener('blur', cancel)
      void legacy?.then(subscription => subscription.unregister()).catch(() => undefined)
    }
  }, [])
}
