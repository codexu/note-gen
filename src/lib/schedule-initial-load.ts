/** Start the initial request after subscriptions and their cleanup are installed.
 * A discarded mount must not start a second request. In-flight requests still
 * use the caller's own cancellation or revision checks. */
export function scheduleInitialLoad(load: () => Promise<unknown>) {
  let cancelled = false
  queueMicrotask(() => {
    if (!cancelled) void load()
  })
  return () => { cancelled = true }
}
