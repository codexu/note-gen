// Sonner is portalled outside the active Radix focus scope. Using an
// action or dismissing a toast should leave the underlying layer open.
export function keepLayerForToast<T extends Event>(handler?: (event: T) => void) {
  return (event: T) => {
    if (event.target instanceof Element && event.target.closest('.mobile-app-active [data-sonner-toast]')) {
      event.preventDefault()
      return
    }
    handler?.(event)
  }
}
