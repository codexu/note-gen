import structuredClonePolyfill from '@ungap/structured-clone'

// Canvas templates clone their defaults as soon as the mobile layout is imported.
if (typeof window.structuredClone !== 'function') {
  window.structuredClone = <T>(value: T) => structuredClonePolyfill(value)
}

// Tauri proxies mobile pages but cannot proxy the HMR WebSocket that Next 16
// waits for before hydration. Leave desktop and application sockets alone.
if (process.env.NODE_ENV === 'development' && (
  window.location.hostname === 'tauri.localhost' ||
  (window.location.protocol === 'tauri:' && window.location.hostname === 'localhost')
)) {
  const devOrigin = `ws://${process.env.TAURI_DEV_HOST}:3456`
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args: ConstructorParameters<typeof WebSocket>, newTarget) {
      const url = args[0]
      if (typeof url === 'string' && /^wss?:\/\/(?:tauri\.)?localhost\/_next\/hmr(?:\?|$)/.test(url)) {
        args[0] = devOrigin + url.slice(url.indexOf('/_next/'))
      }
      return Reflect.construct(target, args, newTarget)
    },
  })
}
