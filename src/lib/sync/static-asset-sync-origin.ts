import { Store } from '@tauri-apps/plugin-store'

import type { S3Config, WebDAVConfig } from '@/types/sync'

import { getCurrentSyncContext } from './sync-context'

const STATIC_IMAGE_PATH_PATTERN = /\.(?:jpe?g|png|gif|bmp|webp|svg)$/i
const pathOperationLocks = new Map<string, Promise<void>>()

function normalizeStaticAssetPath(path: string): string {
  return path.replace(/\\/g, '/')
}

async function getStaticAssetOperationKey(path: string, provider?: string): Promise<string> {
  const context = await getCurrentSyncContext(provider)
  let target = context.repo

  if (context.provider === 's3') {
    const store = await Store.load('store.json')
    const config = await store.get<S3Config>('s3SyncConfig')
    target = JSON.stringify([
      config?.endpoint || '',
      config?.region || '',
      config?.bucket || '',
      config?.pathPrefix || '',
    ])
  } else if (context.provider === 'webdav') {
    const store = await Store.load('store.json')
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    target = JSON.stringify([
      config?.url || '',
      config?.username || '',
      config?.pathPrefix || '',
    ])
  }

  return JSON.stringify([context.workspaceKey, context.provider, target, path])
}

export async function withStaticAssetSyncLock<T>(
  path: string,
  operation: () => Promise<T>,
): Promise<T> {
  const normalizedPath = normalizeStaticAssetPath(path)
  if (!STATIC_IMAGE_PATH_PATTERN.test(normalizedPath)) return await operation()

  const key = await getStaticAssetOperationKey(normalizedPath)
  const previous = pathOperationLocks.get(key) ?? Promise.resolve()
  let release: () => void = () => {}
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  const tail = previous.catch(() => {}).then(() => current)
  pathOperationLocks.set(key, tail)

  await previous.catch(() => {})
  try {
    return await operation()
  } finally {
    release()
    if (pathOperationLocks.get(key) === tail) {
      pathOperationLocks.delete(key)
    }
  }
}
