import type { SyncItem } from '@/stores/sync-activity'
import { Store } from '@tauri-apps/plugin-store'

import { getGiteaConnection } from '@/lib/sync/gitea-connection'
import { getOptionalSyncRepoName } from '@/lib/sync/repo-utils'
import type { SelfHostedFileStatus } from '@/lib/self-hosted-sync/file-tree-status'
import type { DirTree } from '@/stores/article'
import {
  SYNC_PLATFORMS,
  type CloudFolderConfig,
  type S3Config,
  type SyncPlatform,
  type WebDAVConfig,
} from '@/types/sync'

export type FileTreeSyncStatus = 'loading' | 'error' | 'dirty' | 'synced' | 'local-only' | 'remote-only'
export type SyncConfigurationReason =
  | 'missing-credentials'
  | 'missing-repository'
  | 'unsupported-platform'
  | 'reauthentication-required'

export function validateFileTreeName(name: string): 'empty' | 'invalid' | null {
  const trimmed = name.trim()
  if (!trimmed) return 'empty'
  if (trimmed === '.' || trimmed === '..' || /[\\/\0-\x1f]/.test(trimmed)) return 'invalid'
  return null
}

export function getFileTreeSyncStatus(item: DirTree): FileTreeSyncStatus {
  return resolveFileTreeSyncStatus(item, item.children?.map(getFileTreeSyncStatus) ?? [])
}

function resolveFileTreeSyncStatus(
  item: DirTree,
  childStatuses: FileTreeSyncStatus[],
  official?: { status: SelfHostedFileStatus | undefined },
): FileTreeSyncStatus {
  if (item.loading) return 'loading'
  if (official) {
    if (official.status === 'error' || childStatuses.includes('error')) return 'error'
    if (official.status === 'dirty' || childStatuses.includes('dirty')) return 'dirty'
    if (!item.isLocale) return 'remote-only'
    if (official.status === 'synced' || childStatuses.includes('synced')) return 'synced'
    return 'local-only'
  }
  if (item.syncError || childStatuses.includes('error')) return 'error'
  if (
    (item.isLocale && item.sha && item.syncDirty)
    || childStatuses.includes('dirty')
  ) return 'dirty'
  if (
    item.isLocale
    && (Boolean(item.sha) || childStatuses.some(status => status === 'synced' || status === 'remote-only'))
  ) return 'synced'
  if (item.isLocale) return 'local-only'
  return 'remote-only'
}

// Mobile requests individual visible branches. The desktop tree collects
// the same statuses for every node in a single traversal.
export function resolveBranchSyncStatus(
  item: DirTree,
  path: string,
  official?: ReadonlyMap<string, SelfHostedFileStatus>,
  transfers?: ReadonlyMap<string, SyncItem>,
  statuses?: Map<string, FileTreeSyncStatus>,
): FileTreeSyncStatus {
  const children = item.children?.map(child =>
    resolveBranchSyncStatus(child, path + '/' + child.name, official, transfers, statuses)) ?? []
  const phase = !official && transfers?.get(path)?.phase
  const status = phase === 'conflict' || phase === 'failed' ? 'error'
    : phase === 'queued' ? 'dirty' : phase === 'syncing' ? 'loading'
    : phase === 'synced' && item.isLocale && !item.syncDirty ? 'synced'
    : resolveFileTreeSyncStatus(item, children, official && {
      status: official.get(path.normalize('NFC')),
    })
  statuses?.set(path, status)
  return status
}

export function buildFileTreeSyncStatusMap(
  tree: DirTree[],
  official?: ReadonlyMap<string, SelfHostedFileStatus>,
  transfers?: ReadonlyMap<string, SyncItem>,
) {
  const statuses = new Map<string, FileTreeSyncStatus>()
  tree.forEach(item => resolveBranchSyncStatus(item, item.name, official, transfers, statuses))
  return statuses
}

export async function getSyncConfiguration(): Promise<{
  configured: boolean
  platform: SyncPlatform
  reason?: SyncConfigurationReason
}> {
  const store = await Store.load('store.json')
  const storedPlatform = await store.get<string>('primaryBackupMethod') ?? 'github'
  const platform = SYNC_PLATFORMS.find(candidate => candidate === storedPlatform)
  if (!platform) {
    return { platform: 'github', configured: false, reason: 'unsupported-platform' }
  }
  if (platform === 'local') {
    return { platform, configured: false }
  }

  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    return {
      platform,
      configured: Boolean(config?.accessKeyId && config.secretAccessKey && config.region && config.bucket),
    }
  }

  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    return {
      platform,
      configured: Boolean(config?.url && config.username && config.password),
    }
  }

  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    return { platform, configured: Boolean(config?.path) }
  }

  if (platform === 'selfHosted') {
    const { getDb, initAllDatabases } = await import('@/db')
    await initAllDatabases()
    const database = await getDb()
    const profiles = await database.select<Array<{
      id: string
      state: 'connected' | 'reauthentication-required'
    }>>(
      `select id, state from self_hosted_sync_profiles
       where state in ('connected', 'reauthentication-required')
       order by state = 'connected' desc, updated_at desc, id limit 1`
    )
    const profile = profiles[0]
    const { selfHostedSessionNeedsLogin } = await import('@/lib/self-hosted-sync/profile')
    if (profile && (profile.state === 'reauthentication-required' || await selfHostedSessionNeedsLogin(profile.id))) {
      console.info('[self-hosted-sync] availability.reauthentication-required', { profileId: profile.id })
      return { platform, configured: false, reason: 'reauthentication-required' }
    }
    const profileId = profile?.state === 'connected' ? profile.id : undefined
    if (!profileId) {
      console.info('[self-hosted-sync] availability.no-connected-profile')
      return { platform, configured: false, reason: 'missing-credentials' }
    }
    try {
      console.info('[self-hosted-sync] availability.prepare-workspace', { profileId })
      const { ensureDefaultLibraryForCurrentWorkspace } = await import('@/lib/self-hosted-sync/workspaces')
      await ensureDefaultLibraryForCurrentWorkspace(profileId, '我的工作区')
    } catch (error) {
      console.warn('[self-hosted-sync] availability.prepare-workspace-failed', { profileId, error })
      return { platform, configured: false, reason: 'missing-credentials' }
    }
    const { getCurrentWorkspaceRoot } = await import('@/lib/self-hosted-sync/workspaces')
    const localRoot = await getCurrentWorkspaceRoot()
    const rows = await database.select<Array<{ total: number }>>(
      `select count(*) as total from self_hosted_workspace_bindings b
       join self_hosted_sync_profiles p on p.id = b.profile_id and p.state = 'connected'
       where b.workspace_type = 'library' and b.local_root = $1 and b.binding_state = 'bound' and b.profile_id = $2`,
      [localRoot, profileId]
    )
    const configured = (rows[0]?.total ?? 0) > 0
    console.info('[self-hosted-sync] availability.result', { profileId, configured })
    return { platform, configured }
  }

  const credentials = {
    github: ['accessToken', 'githubUsername'],
    gitee: ['giteeAccessToken', 'giteeUsername'],
    gitlab: ['gitlabAccessToken', 'gitlabUsername'],
  }
  const [token, username] = platform === 'gitea'
    ? await getGiteaConnection().then(connection => [connection.token, connection.username])
    : await Promise.all(credentials[platform].map(key => store.get<string>(key)))

  if (!token?.trim() || !username?.trim()) {
    return { platform, configured: false, reason: 'missing-credentials' }
  }

  const repo = await getOptionalSyncRepoName(platform)
  return repo
    ? { platform, configured: true }
    : { platform, configured: false, reason: 'missing-repository' }
}
