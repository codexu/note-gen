'use client'

import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import { mobilePlatform, useAndroidBack } from '@/hooks/use-mobile-back'
import { revealMobileInput } from './mobile-input'

const KEYBOARD_OPEN_THRESHOLD = 80
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
const EDITOR_SELECTOR = '.ProseMirror, .tiptap-editor .cm-content'

export const MOBILE_VIEWPORT_CHANGE = 'notegen:mobile-viewport-change'

let floatingKeyboard: DOMRectReadOnly | null = null
let typingEditor: HTMLElement | null = null
let dockedEditor: HTMLElement | null = null
let visibleBottom = 0

export function getMobileViewportBottom() {
  return visibleBottom
}

function followsKeyboardMotion() {
  return !!document.getElementById('mobile-chat') || !!dockedEditor?.isConnected
    || !!document.activeElement?.matches(EDITOR_SELECTOR)
}

export function getFloatingKeyboardRect() {
  return floatingKeyboard
}

function subscribeViewportChange(notify: () => void) {
  window.addEventListener(MOBILE_VIEWPORT_CHANGE, notify)
  return () => window.removeEventListener(MOBILE_VIEWPORT_CHANGE, notify)
}

function skipViewportSubscription() {
  return () => undefined
}

function noKeyboard() {
  return false
}

// On tablets the other pane can own the keyboard. Only attach an input
// accessory to the editor which actually has the native selection.
export function useMobileEditorInput(root: RefObject<HTMLElement | null>, active: boolean) {
  return useSyncExternalStore(
    active ? subscribeViewportChange : skipViewportSubscription,
    () => {
      if (!active || !root.current) return false
      // UIKit can blur its editor at the start of dismissal. Keep the same
      // accessory mounted until its keyboard reaches the bottom.
      const field = document.activeElement
      if (!field?.matches(EDITABLE_SELECTOR)) return !!dockedEditor && root.current.contains(dockedEditor)
      return field.matches(EDITOR_SELECTOR) && root.current.contains(field)
        && (field === typingEditor || document.documentElement.classList.contains('mobile-keyboard-open'))
    },
    noKeyboard,
  )
}

export function MobileViewport() {
  useAndroidBack()
  useLayoutEffect(() => {
    const root = document.documentElement
    const body = document.body
    root.dataset.mobilePlatform = mobilePlatform()
    root.classList.add('mobile-app-active')
    body.classList.add('mobile-app-active')

    const viewport = window.visualViewport
    const ios = root.dataset.mobilePlatform === 'ios'
    let wasDocked = false
    let settling = false
    let layoutWidth = window.innerWidth
    let restingHeight = window.innerHeight
    let androidIme: boolean | undefined
    let iosDocked: { top: number, width: number, height: number, presentedTop?: number } | null = null
    let releasedFrame: { width: number, height: number } | null = null
    let trackingMotion = false
    let followingComposer = false
    let input: HTMLElement | null = null
    let inputFrame = 0
    let avoidFloating = false
    let visibleTop = 0
    let frame = 0
    let settleTimer = 0
    let previousGeometry = ''
    let previousFocus: Element | null = null
    let previousKeyboard: DOMRectReadOnly | null = null

    const scheduleInput = () => {
      // The composer already follows the keyboard. Defer multiline caret
      // measurement (which creates a DOM mirror) until the motion finishes.
      if (!input || inputFrame || followingComposer) return
      inputFrame = requestAnimationFrame(() => {
        inputFrame = 0
        if (!followingComposer && input && document.activeElement === input) revealMobileInput(input, visibleTop, visibleBottom)
      })
    }
    const observer = new ResizeObserver(scheduleInput)

    const updateViewport = () => {
      frame = 0
      let height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight)
      if (height <= 0) return
      // WKWebView can report the final visual viewport before an opening
      // animation, or keep the old one throughout dismissal. Use one source
      // throughout the motion, and reject samples captured before a rotation.
      const nativeFrame = iosDocked ?? releasedFrame
      const matchesWindow = nativeFrame && Math.abs(nativeFrame.width - window.innerWidth) < 2
        && Math.abs(nativeFrame.height - window.innerHeight) < 2
      const presentedTop = trackingMotion && !floatingKeyboard && matchesWindow ? iosDocked?.presentedTop : undefined
      if (presentedTop !== undefined && presentedTop > 0 && presentedTop <= window.innerHeight) {
        height = presentedTop
      } else if (!floatingKeyboard && matchesWindow && releasedFrame) {
        height = window.innerHeight
      } else if (matchesWindow && iosDocked && iosDocked.top > 0) {
        height = Math.min(height, iosDocked.top)
      }
      const active = document.activeElement
      const focused = active instanceof HTMLElement && active.matches(EDITABLE_SELECTOR)
      // The two document editors follow their own selection. A nested formula
      // or diagram textarea still needs the native form-field behavior.
      const field = focused && !active.matches(EDITOR_SELECTOR) ? active : null
      const wasFollowingComposer = followingComposer
      followingComposer = presentedTop !== undefined && field?.id === 'onboarding-chat-composer'
      const changedFocus = input !== field
      if (changedFocus) {
        observer.disconnect()
        input = field
        avoidFloating = false
        if (input) {
          observer.observe(input)
          const layer = input.closest('[role="dialog"], [role="alertdialog"]')
          if (layer) {
            observer.observe(layer)
            layer.querySelectorAll('[data-slot$="-header"], [data-slot$="-footer"], [data-slot="drawer-scroll-area"]')
              .forEach(element => observer.observe(element))
          }
        }
      }

      // Blur can precede the final keyboard frame. Keep the pre-keyboard
      // height until the WebView has finished resizing, unless the width changed.
      const widthChanged = window.innerWidth !== layoutWidth
      const dismissing = ios && wasDocked && settling && !widthChanged
      if (widthChanged || (!focused && !dismissing) || androidIme === false) {
        layoutWidth = window.innerWidth
        restingHeight = window.innerHeight
      }
      const occluded = Math.max(0, window.innerHeight - height)
      const resized = Math.max(0, restingHeight - window.innerHeight)
      let top = Math.max(0, viewport?.offsetTop ?? 0)
      // The opening threshold filters small viewport changes. Reusing it on
      // dismissal would show the tab bar up to 80px above its resting position.
      const docked = androidIme ?? (occluded + resized > KEYBOARD_OPEN_THRESHOLD
        || (presentedTop !== undefined && occluded > 1)
        || (dismissing && (occluded + resized > 1 || top > 1)))
      wasDocked = docked
      const keyboardOpen = docked || floatingKeyboard !== null
      const previousEditor = dockedEditor
      if (!ios || !docked || floatingKeyboard || field) {
        dockedEditor = null
      } else if (focused && active.matches(EDITOR_SELECTOR)) {
        dockedEditor = active
      } else if (!dockedEditor?.isConnected || dockedEditor.closest('[inert], [aria-hidden="true"]')) {
        dockedEditor = null
      }
      // Once the IME opens, its dismissal must hide the accessory even if
      // Android leaves focus in the document.
      if (keyboardOpen || active !== typingEditor) typingEditor = null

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

      const inset = docked ? occluded + resized : 0
      const geometry = [height, viewport?.width ?? window.innerWidth, top, inset, keyboardOpen].join('/')
      if (wasFollowingComposer && !followingComposer) scheduleInput()
      if (active === previousFocus && geometry === previousGeometry && previousKeyboard === floatingKeyboard
        && previousEditor === dockedEditor) return
      previousFocus = active
      previousGeometry = geometry
      previousKeyboard = floatingKeyboard

      // Android has already resized the WebView. WKWebView can instead pan
      // the visual viewport, so its offset belongs only in the shell position.
      root.style.setProperty('--mobile-viewport-height', `${height}px`)
      root.style.setProperty('--mobile-viewport-width', `${viewport?.width ?? window.innerWidth}px`)
      root.style.setProperty('--mobile-viewport-offset-top', `${top}px`)
      root.style.setProperty('--mobile-keyboard-inset', `${inset}px`)
      root.toggleAttribute('data-docked-keyboard', docked)
      root.classList.toggle('mobile-keyboard-open', keyboardOpen)
      body.classList.toggle('mobile-keyboard-open', keyboardOpen)
      // Protect the editable area when a landscape keyboard leaves little space.
      root.classList.toggle('mobile-keyboard-compact', keyboardOpen && height < 240)
      root.classList.toggle('mobile-keyboard-minimal', keyboardOpen && height < 160)
      if (changedFocus || top !== visibleTop || top + height !== visibleBottom) {
        visibleTop = top
        visibleBottom = top + height
        scheduleInput()
      }
      window.dispatchEvent(new Event(MOBILE_VIEWPORT_CHANGE))
    }

    const scheduleUpdate = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(updateViewport)
    }
    // A WebView can report the final pan or size after the last focus/resize
    // event. Read the geometry once more without forcing a scroll or blur.
    const settleViewport = () => {
      settling = true
      scheduleUpdate()
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settling = false
        trackingMotion = false
        releasedFrame = null
        // A suspended WebView can miss the display link's final sample.
        if (iosDocked?.presentedTop !== undefined) {
          iosDocked = iosDocked.top < iosDocked.height ? { ...iosDocked, presentedTop: undefined } : null
        }
        scheduleUpdate()
        scheduleInput()
      }, 320)
    }
    const handleFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(EDITABLE_SELECTOR)) return
      if (event.type === 'focusin') {
        releasedFrame = null
        if (event.target.id !== 'onboarding-chat-composer' && !event.target.matches(EDITOR_SELECTOR)) {
          trackingMotion = false
        }
      }
      if (event.type === 'focusout' && event.target === typingEditor) {
        typingEditor = null
        previousGeometry = ''
      }
      settleViewport()
    }
    // Hardware keyboards don't resize the viewport. Wait for actual input
    // so restoring a selection or scrolling doesn't bring up the toolbar.
    const handleBeforeInput = (event: Event) => {
      const field = event.target
      if (typingEditor || root.classList.contains('mobile-keyboard-open')
        || !(field instanceof HTMLElement) || field !== document.activeElement
        || !field.matches(EDITOR_SELECTOR)) return
      typingEditor = field
      previousGeometry = ''
      scheduleUpdate()
    }
    const handleInput = (event: Event) => {
      if (input && (event.target === input || event.target === document)) scheduleInput()
    }
    const handleAnimation = (event: AnimationEvent | TransitionEvent) => {
      if (input && event.target instanceof HTMLElement && event.target.contains(input)) scheduleInput()
    }
    const handleAndroidIme = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'boolean') return
      androidIme = event.detail
      settleViewport()
    }
    const handleDockedKeyboard = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      // Preserve ownership through the last sample even if the editor
      // already blurred and its toolbar has just left the screen.
      const following = trackingMotion || followsKeyboardMotion()
      const moving = event.detail?.presentedTop !== undefined
      if (moving && !following
        && iosDocked?.top === event.detail.top && iosDocked?.width === event.detail.width
        && iosDocked?.height === event.detail.height) return
      // Keep the final position until the browser catches up. The settle
      // pass also releases it if WebKit omits the last resize event.
      releasedFrame = !event.detail && following && iosDocked?.presentedTop !== undefined ? iosDocked : null
      trackingMotion = ios && following && moving
      iosDocked = event.detail
      settleViewport()
    }
    const handleFloatingKeyboard = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const rect: DOMRectInit | null = event.detail
      const next = rect ? DOMRectReadOnly.fromRect(rect) : null
      if (next?.x === floatingKeyboard?.x && next?.y === floatingKeyboard?.y
        && next?.width === floatingKeyboard?.width && next?.height === floatingKeyboard?.height) return
      floatingKeyboard = next
      scheduleUpdate()
    }
    const preventInterfacePinchZoom = (event: TouchEvent) => {
      if (event.touches.length < 2) return
      const target = event.target
      if (target instanceof Element && target.closest('.react-flow')) return
      event.preventDefault()
    }

    // Keep single-finger scrolling off the blocking document touchmove path.
    const trackTouches = (event: TouchEvent) => {
      if (event.touches.length >= 2) {
        document.addEventListener('touchmove', preventInterfacePinchZoom, { capture: true, passive: false })
      } else {
        document.removeEventListener('touchmove', preventInterfacePinchZoom, true)
      }
    }
    const visibility = () => {
      previousGeometry = ''
      if (!document.hidden) return settleViewport()
      window.clearTimeout(settleTimer)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(inputFrame)
      frame = inputFrame = 0
      document.removeEventListener('touchmove', preventInterfacePinchZoom, true)
    }

    updateViewport()
    viewport?.addEventListener('resize', settleViewport)
    viewport?.addEventListener('scroll', scheduleUpdate)
    window.addEventListener('resize', settleViewport)
    window.addEventListener('orientationchange', settleViewport)
    window.addEventListener('pageshow', settleViewport)
    window.addEventListener('notegen:android-ime', handleAndroidIme)
    window.addEventListener('notegen:ios-docked-keyboard', handleDockedKeyboard)
    window.addEventListener('notegen:ios-floating-keyboard', handleFloatingKeyboard)
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('touchstart', trackTouches, { capture: true, passive: true })
    document.addEventListener('touchend', trackTouches, { capture: true, passive: true })
    document.addEventListener('touchcancel', trackTouches, { capture: true, passive: true })
    document.addEventListener('focusin', handleFocus)
    document.addEventListener('focusout', handleFocus)
    document.addEventListener('beforeinput', handleBeforeInput, true)
    document.addEventListener('input', handleInput)
    document.addEventListener('compositionend', handleInput)
    document.addEventListener('selectionchange', handleInput)
    document.addEventListener('animationend', handleAnimation)
    document.addEventListener('transitionend', handleAnimation)

    return () => {
      window.clearTimeout(settleTimer)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(inputFrame)
      observer.disconnect()
      viewport?.removeEventListener('resize', settleViewport)
      viewport?.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', settleViewport)
      window.removeEventListener('orientationchange', settleViewport)
      window.removeEventListener('pageshow', settleViewport)
      window.removeEventListener('notegen:android-ime', handleAndroidIme)
      window.removeEventListener('notegen:ios-docked-keyboard', handleDockedKeyboard)
      window.removeEventListener('notegen:ios-floating-keyboard', handleFloatingKeyboard)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('touchstart', trackTouches, true)
      document.removeEventListener('touchend', trackTouches, true)
      document.removeEventListener('touchcancel', trackTouches, true)
      document.removeEventListener('touchmove', preventInterfacePinchZoom, { capture: true })
      document.removeEventListener('focusin', handleFocus)
      document.removeEventListener('focusout', handleFocus)
      document.removeEventListener('beforeinput', handleBeforeInput, true)
      document.removeEventListener('input', handleInput)
      document.removeEventListener('compositionend', handleInput)
      document.removeEventListener('selectionchange', handleInput)
      document.removeEventListener('animationend', handleAnimation)
      document.removeEventListener('transitionend', handleAnimation)
      root.removeAttribute('data-docked-keyboard')
      delete root.dataset.mobilePlatform
      floatingKeyboard = null
      dockedEditor = null
      visibleBottom = 0
      typingEditor = null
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
