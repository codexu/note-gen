// Compatibility barrel for existing host imports. Plugin authors should import
// the public contract from @notegen/plugin-api instead of this internal module.
export { hostApiVersion as PLUGIN_API_VERSION } from './capabilities'
export * from '@notegen/plugin-api'
export * from '@/lib/plugins/internal-types'
export * from '@/lib/plugins/runtime/protocol'
