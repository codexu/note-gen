// Yield the first paint and avoid starting optional work while the WebView is suspended.
export function onForegroundIdle(run: () => void) {
  let frame: number | undefined
  let idle: number | undefined
  let timer: number | undefined

  function cancelPending() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (idle !== undefined) window.cancelIdleCallback(idle)
    if (timer !== undefined) clearTimeout(timer)
    frame = idle = timer = undefined
  }

  function dispose() {
    cancelPending()
    document.removeEventListener('visibilitychange', schedule)
  }

  function start() {
    if (document.hidden) return
    dispose()
    run()
  }

  function schedule() {
    cancelPending()
    if (document.hidden) return
    frame = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(start, { timeout: 1500 })
      } else {
        timer = window.setTimeout(start, 80)
      }
    })
  }

  document.addEventListener('visibilitychange', schedule)
  schedule()
  return dispose
}
