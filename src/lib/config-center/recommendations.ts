import { Store } from '@tauri-apps/plugin-store'
import { fetchConfigCenterConfig } from './client'
import { isRecord } from './recommendation-fields'

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function createRecommendationLoader<Config extends object, Item>(
  key: 'recommendedSkills' | 'recommendedMcpServers',
  builtin: unknown,
  normalize: (payload: unknown) => Config | null,
  entries: (config: Config) => Item[],
) {
  const cacheKey = key + 'Cache'
  let pending: Promise<Item[]> | null = null

  async function load(): Promise<Item[]> {
    let store: Store | undefined
    let cached: Config | null = null
    let version: number | undefined
    try {
      store = await Store.load('store.json')
      const cache = await store.get<unknown>(cacheKey)
      if (isRecord(cache) && isVersion(cache.versionCode)) {
        cached = normalize(cache.content)
        if (cached) version = cache.versionCode
      }
    } catch (error) {
      console.warn(key, 'Failed to read cache', error)
    }

    try {
      const result = await fetchConfigCenterConfig(key, version)
      if (result.status === 'updated') {
        const content = normalize(result.payload)
        if (!content || !isVersion(result.versionCode)) throw new Error('Invalid recommendations')
        if (store) {
          try {
            await store.set(cacheKey, { versionCode: result.versionCode, content })
            await store.save()
          } catch (error) {
            console.warn(key, 'Failed to save cache', error)
          }
        }
        return entries(content)
      }
    } catch (error) {
      console.warn(key, 'Failed to fetch recommendations', error)
    }

    // A published empty list intentionally clears the recommendations.
    const fallback = cached ?? normalize(builtin)
    return fallback ? entries(fallback) : []
  }

  return () => {
    pending ??= load().finally(() => { pending = null })
    return pending
  }
}
