// OpenUI 1.2.0 auto-imports a CDN widget in development. Set its guard before
// evaluating the SDK. Use a dynamic import so bundling preserves that order.
Reflect.set(globalThis, Symbol.for('openui.devtools.autoMount'), true)

export const {
  buildMessage,
  createLibrary,
  createParser,
  defineAction,
  defineComponent,
  parseMessage,
  Renderer,
  useIsStreaming,
  useTriggerAction,
} = await import('@openuidev/react-lang')

export type { OpenUIError, RendererProps } from '@openuidev/react-lang'
