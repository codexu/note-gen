'use client'

import { useEffect } from 'react'
import { revealMobileInput } from './mobile-input'

const KEYBOARD_OPEN_THRESHOLD = 80
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
const EDITOR_SELECTOR = '.ProseMirror, .tiptap-editor .cm-content'

export const MOBILE_VIEWPORT_CHANGE = 'notegen:mobile-viewport-change'

let floatingKeyboard: DOMRectReadOnly | null = null

export function getFloatingKeyboardRect() {
  return floatingKeyboard
}

export function MobileViewport() {
  useEffect(() => {
    const root = document.documentElement
    const body = document.body
    root.classList.add('mobile-app-active')
    body.classList.add('mobile-app-active')

    const viewport = window.visualViewport
    let layoutWidth = window.innerWidth
    let restingHeight = window.innerHeight
    let androidIme: boolean | undefined
    let input: HTMLElement | null = null
    let inputFrame = 0
    let avoidFloating = false
    let visibleTop = 0
    let visibleBottom = 0
    let frame = 0

    const scheduleInput = () => {
      if (!input || inputFrame) return
      inputFrame = requestAnimationFrame(() => {
        inputFrame = 0
        if (input && document.activeElement === input) revealMobileInput(input, visibleTop, visibleBottom)
      })
    }
    const observer = new ResizeObserver(scheduleInput)

    const updateViewport = () => {
      frame = 0
      let height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight)
      if (height <= 0) return
      const active = document.activeElement
      const focused = active instanceof HTMLElement && active.matches(EDITABLE_SELECTOR)
      // The two document editors follow their own selection. A nested formula
      // or diagram textarea still needs the native form-field behavior.
      const field = focused && !active.matches(EDITOR_SELECTOR) ? active : null
      const changedFocus = input !== field
      if (changedFocus) {
        observer.disconnect()
        input = field
        avoidFloating = false
        if (input) observer.observe(input)
      }

      // A rotation or split-screen resize invalidates the old resting height.
      // Only rely on this fallback when the host hasn't reported IME state.
      if (window.innerWidth !== layoutWidth || !focused || androidIme === false) {
        layoutWidth = window.innerWidth
        restingHeight = window.innerHeight
      }
      const occluded = Math.max(0, window.innerHeight - height)
      const resized = Math.max(0, restingHeight - window.innerHeight)
      const docked = androidIme ?? (occluded + resized > KEYBOARD_OPEN_THRESHOLD)
      const keyboardOpen = docked || floatingKeyboard !== null
      let top = Math.max(0, viewport?.offsetTop ?? 0)

      // Use the larger free band only if a floating keyboard covers a form
      // field. Keep that band while editing so the reflow cannot undo itself.
      if (input && floatingKeyboard) {
        const rect = input.getBoundingClientRect()
        const left = viewport?.offsetLeft ?? 0
        const keyboard = floatingKeyboard
        avoidFloating = rect.right > left + keyboard.left && rect.left < left + keyboard.right
          && (avoidFloating || (rect.bottom > top + keyboard.top && rect.top < top + keyboard.bottom))
        if (avoidFloating) {
          const below = height - keyboard.bottom
          if (below > keyboard.top) {
            top += keyboard.bottom
            height = below
          } else {
            height = Math.max(1, keyboard.top)
          }
        }
      } else {
        avoidFloating = false
      }

      // Android has already resized the WebView. WKWebView can instead pan
      // the visual viewport, so its offset belongs only in the shell position.
      root.style.setProperty('--mobile-viewport-height', `${height}px`)
      root.style.setProperty('--mobile-viewport-width', `${viewport?.width ?? window.innerWidth}px`)
      root.style.setProperty('--mobile-viewport-offset-top', `${top}px`)
      root.style.setProperty('--mobile-keyboard-inset', `${docked ? occluded + resized : 0}px`)
      root.classList.toggle('mobile-keyboard-open', keyboardOpen)
      body.classList.toggle('mobile-keyboard-open', keyboardOpen)
      // The title and both formatting rows take about 150px. Collapse
      // the lower row first, then the upper row on very short screens.
      root.classList.toggle('mobile-keyboard-compact', keyboardOpen && height < 240)
      root.classList.toggle('mobile-keyboard-minimal', keyboardOpen && height < 160)
      window.dispatchEvent(new Event(MOBILE_VIEWPORT_CHANGE))

      if (changedFocus || top !== visibleTop || top + height !== visibleBottom) {
        visibleTop = top
        visibleBottom = top + height
        scheduleInput()
      }
    }

    const scheduleUpdate = () => {
      if (!frame) frame = requestAnimationFrame(updateViewport)
    }
    const handleFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(EDITABLE_SELECTOR)) return
      scheduleUpdate()
    }
    const handleInput = (event: Event) => {
      if (input && (event.target === input || event.target === document)) scheduleInput()
    }
    const handleAnimation = (event: AnimationEvent) => {
      if (input && event.target instanceof HTMLElement && event.target.contains(input)) scheduleInput()
    }
    const handleAndroidIme = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'boolean') return
      androidIme = event.detail
      scheduleUpdate()
    }
    const handleFloatingKeyboard = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const rect: DOMRectInit | null = event.detail
      floatingKeyboard = rect ? DOMRectReadOnly.fromRect(rect) : null
      scheduleUpdate()
    }
    const preventInterfacePinchZoom = (event: TouchEvent) => {
      if (event.touches.length < 2) return
      const target = event.target
      if (target instanceof Element && target.closest('.react-flow')) return
      event.preventDefault()
    }

    updateViewport()
    viewport?.addEventListener('resize', scheduleUpdate)
    viewport?.addEventListener('scroll', scheduleUpdate)
    window.addEventListener('resize', scheduleUpdate)
    window.addEventListener('orientationchange', scheduleUpdate)
    window.addEventListener('pageshow', scheduleUpdate)
    window.addEventListener('notegen:android-ime', handleAndroidIme)
    window.addEventListener('notegen:ios-floating-keyboard', handleFloatingKeyboard)
    document.addEventListener('visibilitychange', scheduleUpdate)
    document.addEventListener('touchmove', preventInterfacePinchZoom, { capture: true, passive: false })
    document.addEventListener('focusin', handleFocus)
    document.addEventListener('focusout', handleFocus)
    document.addEventListener('input', handleInput)
    document.addEventListener('compositionend', handleInput)
    document.addEventListener('selectionchange', handleInput)
    document.addEventListener('animationend', handleAnimation)

    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(inputFrame)
      observer.disconnect()
      viewport?.removeEventListener('resize', scheduleUpdate)
      viewport?.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      window.removeEventListener('orientationchange', scheduleUpdate)
      window.removeEventListener('pageshow', scheduleUpdate)
      window.removeEventListener('notegen:android-ime', handleAndroidIme)
      window.removeEventListener('notegen:ios-floating-keyboard', handleFloatingKeyboard)
      document.removeEventListener('visibilitychange', scheduleUpdate)
      document.removeEventListener('touchmove', preventInterfacePinchZoom, { capture: true })
      document.removeEventListener('focusin', handleFocus)
      document.removeEventListener('focusout', handleFocus)
      document.removeEventListener('input', handleInput)
      document.removeEventListener('compositionend', handleInput)
      document.removeEventListener('selectionchange', handleInput)
      document.removeEventListener('animationend', handleAnimation)
      floatingKeyboard = null
      root.classList.remove('mobile-keyboard-open', 'mobile-keyboard-compact', 'mobile-keyboard-minimal', 'mobile-app-active')
      body.classList.remove('mobile-keyboard-open', 'mobile-app-active')
      root.style.removeProperty('--mobile-viewport-height')
      root.style.removeProperty('--mobile-viewport-width')
      root.style.removeProperty('--mobile-viewport-offset-top')
      root.style.removeProperty('--mobile-keyboard-inset')
    }
  }, [])

  return null
}
