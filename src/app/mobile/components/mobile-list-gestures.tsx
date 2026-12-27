'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowDown } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { hasMobileOverlay } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { Spinner } from '@/components/ui/spinner'
import { useSyncActivity } from '@/stores/sync-activity'
import { MobileNotice } from './mobile-feedback'

const PULL = 64
const PULL_RATIO = 0.65
const SWIPE = 72
const HOLD = 420
const BACK_EDGE = 32

export function reservedTouch(touch: Touch) {
  return touch.clientX <= BACK_EDGE || touch.clientX >= window.innerWidth - 24
}

type Props = {
  list: RefObject<HTMLDivElement | null>
  identity: string
  enabled: boolean
  kind: 'files' | 'records' | 'canvas'
  busy?: boolean
  refresh: () => Promise<void>
  select?: (key: string) => void
}

// One recognizer per list, no per-row listeners or list renders during movement.
// File holds belong to useFileDrag, which may promote the hold to a drag.
export function MobileListGestures({ list, identity, enabled, kind, busy, refresh, select }: Props) {
  const t = useTranslations('mobileGestures')
  const anchor = useRef<HTMLDivElement>(null)
  const [pullPhase, setPullPhase] = useState<'pull' | 'release' | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const offline = useSyncActivity(state => state.offline)
  const [failed, setFailed] = useState(false)
  const retry = useRef<(() => void) | undefined>(undefined)
  const running = useRef(false)
  const latest = useRef({ busy, refresh, select, t })
  useLayoutEffect(() => { latest.current = { busy, refresh, select, t } })

  if (useInputsChanged([enabled, kind, identity, list]) && failed) setFailed(false)

  useEffect(() => {
    const root = list.current
    if (!root || !enabled) return
    let disposed = false
    let tracking: AbortController | null = null
    let moveTouch: ((event: TouchEvent) => void) | null = null
    let timer = 0
    let frame = 0
    let pendingOffset = 0
    let mode: 'pending' | 'pull' | 'swipe' | 'hold' = 'pending'
    let row: HTMLElement | null = null
    let armed = false
    let ticked = false
    let direction = 0
    let suppressUntil = 0

    function reset() {
      tracking?.abort()
      tracking = null
      moveTouch = null
      clearTimeout(timer)
      if (row && mode === 'hold') delete row.dataset.holding
      if (row && mode === 'swipe') {
        delete row.dataset.gesture
        delete row.dataset.armed
        row.style.removeProperty('--row-offset')
        row.removeAttribute('data-action-label')
      }
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      if (mode === 'pull') {
        anchor.current?.style.removeProperty('--pull-distance')
        anchor.current?.style.removeProperty('--pull-opacity')
        setPullPhase(null)
      }
      row = null
      armed = false
      ticked = false
      direction = 0
      mode = 'pending'
    }

    // Keep movement out of React and batch DOM writes at the display rate.
    function paintGesture() {
      frame = 0
      if (mode === 'pull' && anchor.current) {
        anchor.current.style.setProperty('--pull-distance', pendingOffset + 'px')
        anchor.current.style.setProperty('--pull-opacity', String(Math.max(0, Math.min(1, (pendingOffset - 12) / 24))))
      } else if (mode === 'swipe' && row) {
        row.style.setProperty('--row-offset', direction * pendingOffset + 'px')
        row.toggleAttribute('data-armed', armed)
      }
    }

    async function runRefresh() {
      if (disposed || running.current || latest.current.busy) return
      setFailed(false)
      running.current = true
      setRefreshing(true)
      const start = performance.now()
      try {
        await latest.current.refresh()
        if (!disposed && performance.now() - start > 450) mobileHaptic('success')
      } catch (error) {
        if (!disposed) {
          mobileHaptic('error')
          setFailed(true)
        }
        console.error('Mobile list refresh failed:', error)
      } finally {
        running.current = false
        setRefreshing(false)
      }
    }

    retry.current = runRefresh

    function start(event: TouchEvent) {
      reset()
      suppressUntil = 0
      if (!root || event.touches.length !== 1 || event.defaultPrevented || running.current
        || !(event.target instanceof Element) || !root.contains(event.target)
        || event.target.closest('input, textarea, select, a, [contenteditable], [role="checkbox"], [role="slider"], [data-row-actions], [data-swipe-back-ignore]')
        || hasMobileOverlay()) return
      const first = event.touches[0]
      if (reservedTouch(first)) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return
      const canPull = root.scrollTop <= 0 && !latest.current.busy
      row = event.target.closest<HTMLElement>('[data-gesture-row]')
      if (!row && !canPull) return
      const key = row?.dataset.gestureRow
      const controller = new AbortController()
      tracking = controller
      const signal = controller.signal
      const originX = first.clientX
      const originY = first.clientY

      if (row && kind !== 'files') {
        timer = window.setTimeout(() => {
          if (!row?.isConnected || row.dataset.gestureRow !== key || hasMobileOverlay()) return reset()
          mode = 'hold'
          row.dataset.holding = ''
          mobileHaptic('pickup')
        }, HOLD)
      }

      function move(e: TouchEvent) {
        const touch = e.touches[0]
        if (!root || e.defaultPrevented || e.touches.length !== 1 || touch.identifier !== first.identifier
          || (row && (!row.isConnected || row.dataset.gestureRow !== key || (kind === 'files' && row.querySelector('[data-held]'))))) return reset()
        const dx = touch.clientX - originX
        const dy = touch.clientY - originY
        const x = Math.abs(dx)
        const y = Math.abs(dy)
        if (mode === 'pending') {
          if (Math.hypot(x, y) < 8) return
          clearTimeout(timer)
          if (row && (dx < 0 || latest.current.select) && x > y * 1.4) {
            mode = 'swipe'
            direction = Math.sign(dx)
            row.dataset.gesture = direction > 0 ? 'select' : 'menu'
            row.dataset.actionLabel = latest.current.t(direction > 0 ? 'select' : 'more')
          } else if (canPull && dy > x * 1.35 && root.scrollTop <= 0) {
            mode = 'pull'
            setPullPhase('pull')
          } else return reset()
        }
        if (!e.cancelable) return reset()
        e.preventDefault()
        if (mode === 'hold') {
          if (Math.hypot(x, y) > 14) reset()
          return
        }
        const pulling = mode === 'pull'
        const amount = Math.max(0, pulling ? dy * PULL_RATIO : dx * direction)
        const threshold = pulling ? PULL : SWIPE
        const offset = Math.min(threshold, amount) + Math.min(28, Math.max(0, amount - threshold) * 0.22)
        const next = amount >= threshold
        if (next && !ticked) {
          mobileHaptic('selection')
          ticked = true
        } else if (amount < threshold - 12) ticked = false
        if (pulling && armed !== next) setPullPhase(next ? 'release' : 'pull')
        armed = next
        pendingOffset = offset
        if (!frame) frame = requestAnimationFrame(paintGesture)
      }

      function end(e: TouchEvent) {
        const touch = e.changedTouches[0]
        if (mode === 'pending' || e.defaultPrevented || e.touches.length || touch?.identifier !== first.identifier
          || hasMobileOverlay() || (row && (!row.isConnected || row.dataset.gestureRow !== key))) return reset()
        if (e.cancelable) e.preventDefault()
        suppressUntil = performance.now() + 420
        const dx = touch.clientX - originX
        const dy = touch.clientY - originY
        const pull = mode === 'pull' && armed && dy * PULL_RATIO >= PULL && dy > Math.abs(dx)
        const swipe = mode === 'swipe' && armed && dx * direction >= SWIPE && Math.abs(dx) > Math.abs(dy)
        const selectRow = swipe && direction > 0
        const menu = (mode === 'hold' && Math.hypot(dx, dy) <= 14) || (swipe && !selectRow)
        const trigger = row?.querySelector<HTMLButtonElement>('[data-row-actions]')
        reset()
        if (pull) void runRefresh()
        else if (selectRow && key) latest.current.select?.(key)
        else if (menu) trigger?.click()
      }

      moveTouch = move
      root.addEventListener('touchend', end, { passive: false, signal })
      root.addEventListener('touchcancel', reset, { signal })
      document.addEventListener('touchstart', e => {
        if (e.touches.length > 1) reset()
      }, { capture: true, passive: true, signal })
    }

    function scroll() { if (tracking && mode !== 'pull') reset() }
    function suppress(e: MouseEvent) {
      if (e.detail && performance.now() < suppressUntil) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    function context(e: MouseEvent) {
      if (row || performance.now() < suppressUntil) e.preventDefault()
    }
    // WebViews decide whether scrolling can be cancelled before the first move.
    function handleMove(event: TouchEvent) { moveTouch?.(event) }
    root.addEventListener('touchmove', handleMove, { passive: false })
    root.addEventListener('touchstart', start, { passive: true })
    root.addEventListener('scroll', scroll)
    root.addEventListener('click', suppress, true)
    root.addEventListener('contextmenu', context)
    document.addEventListener('visibilitychange', reset)
    window.addEventListener('blur', reset)
    window.addEventListener('orientationchange', reset)
    return () => {
      disposed = true
      retry.current = undefined
      reset()
      root.removeEventListener('touchmove', handleMove)
      root.removeEventListener('touchstart', start)
      root.removeEventListener('scroll', scroll)
      root.removeEventListener('click', suppress, true)
      root.removeEventListener('contextmenu', context)
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('blur', reset)
      window.removeEventListener('orientationchange', reset)
    }
  }, [enabled, kind, identity, list])

  const phase = enabled ? (refreshing ? 'refreshing' : pullPhase) : null
  return (
    <>
      <div ref={anchor} className="mobile-refresh-anchor"
        data-moving={!!pullPhase || undefined} data-refreshing={phase === 'refreshing' || undefined}>
        <div className="mobile-refresh-indicator" role="status">
          {phase && <>
            {phase === 'refreshing' ? <Spinner /> : <ArrowDown className={phase === 'release' ? 'rotate-180' : ''} />}
            {t(phase)}
          </>}
        </div>
      </div>
      {enabled && failed && <MobileNotice title={t(`${kind}Failed`)}
        busy={busy} offline={offline}
        onRetry={() => retry.current?.()} onDismiss={() => setFailed(false)} />}
    </>
  )
}
