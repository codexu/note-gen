import { Store } from '@tauri-apps/plugin-store'

import { getOptionalSyncRepoName } from './repo-utils'
import { getGiteaConnection } from './gitea-connection'
import { getWebDAVPathMoveIdentity } from './path-move-configuration'
import type { CloudFolderConfig, WebDAVConfig } from '@/types/sync'

const GIT_SYNC_PROVIDERS = ['github', 'gitee', 'gitlab', 'gitea'] as const
type GitSyncProvider = typeof GIT_SYNC_PROVIDERS[number]

function normalizeWorkspacePath(path: string) {
  return path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
}

function isGitSyncProvider(provider: string): provider is GitSyncProvider {
  return GIT_SYNC_PROVIDERS.includes(provider as GitSyncProvider)
}

export async function getCurrentSyncContext(target?: string) {
  const store = await Store.load('store.json')
  const workspacePath = normalizeWorkspacePath(await store.get<string>('workspacePath') || '')
  const provider = target ?? (await store.get<string>('primaryBackupMethod') || 'github')
  let repo = ''
  const giteaScope = provider === 'gitea' ? (await getGiteaConnection()).repositoryScope : ''
  if (isGitSyncProvider(provider)) {
    repo = await getOptionalSyncRepoName(provider)
    if (giteaScope) repo = JSON.stringify([repo, giteaScope])
  } else if (provider === 'cloudFolder') {
    repo = (await store.get<CloudFolderConfig>('cloudFolderSyncConfig'))?.path || ''
  } else if (provider === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (config?.url?.trim()) repo = getWebDAVPathMoveIdentity(config)
  }

  return {
    workspacePath,
    workspaceKey: workspacePath || '__default__',
    provider,
    repo,
    allowLegacyMetadata: !giteaScope,
  }
}

export function syncMetadataKey(context: { workspaceKey: string; provider?: string; repo: string }, path: string) {
  return JSON.stringify([context.workspaceKey, context.provider || 'github', context.repo, path])
}

export async function getSyncMetadataKey(path: string, target?: string) {
  return syncMetadataKey(await getCurrentSyncContext(target), path)
}

// Both single-file sync and platform switches update the same two maps.
// Serialize their read/modify/write operations, including after a failed save.
let metadataWrite: Promise<void> = Promise.resolve()

export function queueFileMetadataWrite(write: () => Promise<void>) {
  const operation = metadataWrite.then(write)
  metadataWrite = operation.catch(() => undefined)
  return operation
}

export function saveVerifiedFileMetadata(
  context: Awaited<ReturnType<typeof getCurrentSyncContext>>,
  files: readonly { path: string; sha?: string }[],
  assertCurrent: () => Promise<void>,
  retired?: { key: string; version: string },
) {
  return queueFileMetadataWrite(async () => {
    const store = await Store.load('store.json')
    const shas = await store.get<Record<string, string>>('syncedFileShas') || {}
    const times = await store.get<Record<string, number>>('lastSyncTimes') || {}
    const verifiedAt = Date.now()
    let changedShas = false
    if (retired && shas[retired.key] === retired.version) {
      shas[retired.key] = ''
      delete times[retired.key]
      changedShas = true
    }
    for (const file of files) {
      const key = syncMetadataKey(context, file.path)
      if (file.sha && shas[key] !== file.sha) {
        shas[key] = file.sha
        changedShas = true
      }
      times[key] = verifiedAt
    }
    await assertCurrent()
    if (changedShas) await store.set('syncedFileShas', shas)
    await store.set('lastSyncTimes', times)
    await store.save()
  })
}
