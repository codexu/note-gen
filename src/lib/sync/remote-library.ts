import emitter from '@/lib/emitter'
import { UploadBody } from './upload-body'
import { workspaceMoveHash } from './move-content'
import { captureFileSyncWorkspaceGuard, fileSyncContentHash, fileSyncProofInvalidated, getFileSyncProofKey, recordFileSyncProof, recordStreamedAssetProof } from './file-sync-proof'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { decodeSyncText, isSyncTextPath, sameFileBytes } from './file-content'
import { WIKI_ROOT_FOLDER } from '@/types/wiki'
import { UploadCancelled, type ConfirmOverwrite, type RemoteWriteCondition } from './write-condition'
import { mutateFileConditionally as mutateGitlabFileConditionally } from './gitlab'
import { syncReadLimit, largeSyncTransfer, observeSyncTransfer } from './sync-scheduling'
import { retrySyncRead, mapSyncReads } from './sync-recovery'
import { replaceSyncSnapshot } from './guarded-local-write'
import type { RemoteDirectoryEntry } from './directory-listing'
import { exists, mkdir, readDir, readFile, lstat } from '@tauri-apps/plugin-fs'
import { dirname } from '@tauri-apps/api/path'
import { Store } from '@tauri-apps/plugin-store'
import { assertSyncableWorkspaceFile, isBM25CacheFile } from '@/config/sync-exclusions'
import { deleteFile as deleteGithubFile, getDirectoryFiles as getGithubDirectoryFiles, getFiles as getGithubFiles, uploadFile as uploadGithubFile } from './github'
import { deleteFile as deleteGiteeFile, getDirectoryFiles as getGiteeDirectoryFiles, getFiles as getGiteeFiles, streamGiteeBlob, uploadFile as uploadGiteeFile } from './gitee'
import { deleteFile as deleteGitlabFile, getFileContent as getGitlabFileContent, getDirectoryFiles as getGitlabDirectoryFiles, uploadFile as uploadGitlabFile } from './gitlab'
import { deleteFile as deleteGiteaFile, getFileContent as getGiteaFileContent, getDirectoryFiles as getGiteaDirectoryFiles, uploadFile as uploadGiteaFile } from './gitea'
import { isOneDriveConfig, oneDriveMoveDigest } from './onedrive'
import { s3Delete, s3MoveDigest, s3DownloadBytes, s3HeadObject, s3ListObjects, s3Upload } from './s3'
import { webdavDelete, webdavMoveDigest, webdavDownloadBytes, webdavHeadObject, webdavListObjects, webdavUpload } from './webdav'
import {
  androidCloudFolderWorkspaceDelete,
  androidCloudFolderWorkspaceDownloadBytes,
  androidCloudFolderWorkspaceHead,
  androidCloudFolderWorkspaceList,
  androidCloudFolderWorkspaceUpload,
  cloudFolderDelete,
  cloudFolderDownloadBytes,
  cloudFolderHeadObject,
  cloudFolderListObjects,
  cloudFolderUpload,
  supportsCloudFolderWorkspace,
} from './cloud-folder'
import { ensureDirectoryExists, getLocalRecordedSha, pullRemoteFile, setLocalRecordedSha } from './auto-sync'
import { getSyncMetadataKey } from './sync-context'
import { getDataSyncRepoName, getSyncRepoName } from './repo-utils'
import { getFilePathOptions } from '@/lib/workspace'
import { decodeBase64ToBytes, getRemoteFileContent } from './remote-file'
import type { CloudFolderConfig, S3Config, SyncPlatform, WebDAVConfig } from '@/types/sync'
import { recordSyncTiming } from './sync-timing'
import { prepareWorkspacePathUpload, retryWorkspacePathMoves } from './workspace-path-moves'
import { captureWorkspaceRemoteWriteGuard } from './workspace-remote-write-guard'
import { getCurrentEditorWorkspaceRoot, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
import { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'
import useSettingStore from '@/stores/setting'
import { withStaticAssetSyncLock } from './static-asset-sync-origin'

const MARKDOWN_FILE_PATTERN = /\.md$/i
const ONE_DRIVE_FILE_TRANSFER_CONCURRENCY = 3
const pendingLocalLibraryDownloads = new Map<string, Promise<boolean>>()
type LibraryTarget = Awaited<ReturnType<typeof captureLibraryTarget>>

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<void>,
  sizeOf: (item: T) => number | undefined,
): Promise<void> {
  // Admit small files concurrently, drain outstanding work before one
  // memory-intensive transfer. Re-evaluate the device budget each wave.
  for (let index = 0; index < items.length;) {
    const batch: Promise<void>[] = []
    const slots = syncReadLimit(concurrency)
    while (index < items.length && batch.length < slots) {
      const item = items[index]
      const bytes = sizeOf(item)
      const exclusive = bytes === undefined || largeSyncTransfer(bytes)
      if (exclusive && batch.length) break
      const start = Date.now()
      batch.push(task(item, index++).then(() => observeSyncTransfer(bytes, start)))
      if (exclusive) break
    }
    const completed = await Promise.allSettled(batch)
    for (const result of completed) if (result.status === 'rejected') throw result.reason
  }
}

const STATIC_ASSET_CONTENT_TYPES: Record<string, string> = {
  bmp: 'image/bmp',
  css: 'text/css; charset=utf-8',
  gif: 'image/gif',
  html: 'text/html; charset=utf-8',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
}

export type RemoteLibraryOptions = {
  includeStaticAssets?: boolean
  /** Optional workspace subtree; avoids listing unrelated note directories. */
  folderPath?: string
  platform?: SyncPlatform
  scope?: RemoteRepositoryScope
  onListProgress?: (path: string, files: number) => void
  onDirectoryListed?: (path: string, treeVersion?: string) => void
  gitWalk?: ReturnType<typeof createGitInventoryWalk>
}

export type RemoteRepositoryScope = 'workspace' | 'data'

type GitRemoteEntry = {
  name?: string
  path?: string
  type?: string
  sha?: string
  size?: number
}

// Owned by a single switch attempt. Only immutable, successfully listed
// subtrees can survive a walk. Repository metadata and branch roots cannot.
export type GitTreeCache = Map<string, GitRemoteEntry[]>

export function createGitInventoryWalk(trees: GitTreeCache = new Map()) {
  return { trees, requests: new Map<string, Map<string, Promise<unknown>>>() }
}

export type RemoteLibraryFile = {
  path: string
  sha: string
  size?: number
  modifiedAt?: string
}

export type LocalLibraryFile = {
  path: string
  name: string
}

export type PullAllProgress = {
  phase: 'listing' | 'downloading' | 'uploading' | 'uploaded' | 'completed'
  current: number
  completed?: number
  processedBytes?: number
  totalBytes?: number
  total: number
  path?: string
  sha?: string
}

export type PullAllResult = {
  total: number
  downloaded: number
  skipped: number
  failed: Array<{ path: string; message: string }>
}

export type UploadAllResult = {
  total: number
  uploaded: number
  skipped: number
  failed: Array<{ path: string; message: string }>
}

async function getPlatform(store: Store): Promise<SyncPlatform> {
  return await store.get<SyncPlatform>('primaryBackupMethod') || 'github'
}

async function getFileTransferConcurrency(readOnly = false): Promise<number> {
  const store = await Store.load('store.json')
  if (await getPlatform(store) !== 'cloudFolder') return readOnly ? 2 : 1
  const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
  return config?.provider === 'oneDrive' ? ONE_DRIVE_FILE_TRANSFER_CONCURRENCY : 1
}

async function getGitRepository(
  platform: Exclude<SyncPlatform, 'local' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'>,
  scope: RemoteRepositoryScope,
) {
  return scope === 'data'
    ? getDataSyncRepoName(platform)
    : getSyncRepoName(platform)
}

function isLibraryPath(path: string, options: RemoteLibraryOptions): boolean {
  if (path.endsWith('/')) return false
  if (options.scope === 'data') return path.startsWith('.data/') && !path.split('/').includes('..')
  if (!path || isBM25CacheFile(path) || path.startsWith('.') || path.split('/').some(part => part.startsWith('.'))) {
    return false
  }
  const folder = options.folderPath?.replace(/^\/+|\/+$/g, '')
  if (folder && !path.startsWith(`${folder}/`)) return false
  return options.includeStaticAssets === true || MARKDOWN_FILE_PATTERN.test(path)
}

export function getRemoteContentType(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() || ''
  return STATIC_ASSET_CONTENT_TYPES[extension] || 'application/octet-stream'
}

async function listGitRemoteFiles(
  store: Store,
  platform: Exclude<SyncPlatform, 'local' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'>,
  options: RemoteLibraryOptions
): Promise<RemoteLibraryFile[]> {
  const repo = await getGitRepository(platform, options.scope || 'workspace')
  const walk = platform === 'github' || platform === 'gitee' ? options.gitWalk : undefined
  const owner = walk ? await store.get<string>(`${platform}Username`) : undefined
  const repository = JSON.stringify([platform, owner, repo])
  const directoryCache = walk?.requests.get(repository) ?? new Map<string, Promise<unknown>>()
  walk?.requests.set(repository, directoryCache)
  const queue: Array<{ path: string; sha?: string }> = [{ path: options.folderPath?.replace(/^\/+|\/+$/g, '') || '' }]
  const visited = new Set<string>()
  const files: RemoteLibraryFile[] = []

  const readDirectory = async (path: string) => {
    switch (platform) {
      case 'github':
        return getGithubDirectoryFiles({ path, repo, cache: directoryCache })
      case 'gitee':
        return getGiteeDirectoryFiles({ path, repo, cache: directoryCache })
      case 'gitlab':
        return getGitlabDirectoryFiles({ path, repo })
      case 'gitea':
        return getGiteaDirectoryFiles({ path, repo })
    }
  }

  for (let index = 0; index < queue.length; index++) {
    const { path, sha } = queue[index]
    if (visited.has(path)) continue
    visited.add(path)
    // Each child SHA comes from its parent in the current walk, starting
    // with a fresh default branch. Never trust a path alone or a weak ID.
    const key = walk && path && sha && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha) && !/^0+$/.test(sha)
      ? JSON.stringify([repository, path, sha]) : undefined
    let entries = key && walk ? walk.trees.get(key) : undefined
    if (!entries) {
      options.onListProgress?.(path, files.length)
      try {
        const listed = await readDirectory(path)
        if (!Array.isArray(listed)) throw new Error('Invalid remote directory response')
        entries = listed
      } catch (error) {
        // A retry needs a new root and must not reuse a rejected promise.
        walk?.requests.delete(repository)
        throw error
      }
      if (key) walk?.trees.set(key, entries)
    }
    options.onDirectoryListed?.(path, sha)
    for (const entry of entries) {
      const entryPath = entry.path || (path ? `${path}/${entry.name || ''}` : entry.name || '')
      if (!entryPath || (options.scope !== 'data' && entryPath.split('/').some(part => part.startsWith('.')))) continue

      if (entry.type === 'dir' || entry.type === 'tree') {
        if (options.scope !== 'data' || entryPath === '.data' || entryPath.startsWith('.data/')) {
          queue.push({ path: entryPath, sha: entry.sha })
        }
        continue
      }

      if (isLibraryPath(entryPath, options)) {
        files.push({
          path: entryPath,
          sha: entry.sha || '',
          size: entry.size,
        })
      }
    }
  }

  return files
}

async function listObjectStorageFiles(
  store: Store,
  platform: 's3' | 'webdav',
  options: RemoteLibraryOptions
): Promise<RemoteLibraryFile[]> {
  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (!config) throw new Error('S3 未配置')
    const folder = options.folderPath?.replace(/^\/+|\/+$/g, '')
    const dataPrefix = folder?.startsWith('.data/') && !folder.split('/').includes('..') ? `${folder}/` : '.data/'
    const objects = await s3ListObjects(config, options.scope === 'data' ? dataPrefix : folder ? `${folder}/` : '')
    return objects
      .filter(object => isLibraryPath(object.key, options))
      .map(object => ({
        path: object.key,
        sha: object.etag,
        size: object.size,
        modifiedAt: object.lastModified,
      }))
  }

  const config = await store.get<WebDAVConfig>('webdavSyncConfig')
  if (!config) throw new Error('WebDAV 未配置')
  const queue = [options.folderPath?.replace(/^\/+|\/+$/g, '') || '']
  const visited = new Set<string>()
  const files: RemoteLibraryFile[] = []

  while (queue.length > 0) {
    const path = queue.shift() || ''
    if (visited.has(path)) continue
    visited.add(path)
    options.onListProgress?.(path, files.length)
    const objects = await webdavListObjects(config, path)
    options.onDirectoryListed?.(path)

    for (const object of objects) {
      const relativeObjectPath = object.key.replace(/^\/+/, '')
      const objectPath = path
        ? `${path}/${relativeObjectPath}`.replace(/\/$/, '')
        : relativeObjectPath.replace(/\/$/, '')

      if (object.key.endsWith('/')) {
        if (options.scope !== 'data' || objectPath === '.data' || objectPath.startsWith('.data/')) queue.push(objectPath)
      } else if (isLibraryPath(objectPath, options)) {
        files.push({
          path: objectPath,
          sha: object.etag,
          size: object.size,
          modifiedAt: object.lastModified,
        })
      }
    }
  }

  return files
}

async function listRemoteLibraryFilesRaw(options: RemoteLibraryOptions): Promise<RemoteLibraryFile[]> {
  const store = await Store.load('store.json')
  const platform = options.platform ?? await getPlatform(store)
  if (platform === 'selfHosted' || platform === 'local') return []
  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!config?.path) throw new Error('Cloud folder is not configured')
    if (options.scope !== 'data' && !supportsCloudFolderWorkspace(config)) return []
    return (await (options.scope === 'data' ? cloudFolderListObjects(config, '.data/') : androidCloudFolderWorkspaceList(config)))
      .filter(object => isLibraryPath(object.key, options))
      .map(object => ({
        path: object.key,
        sha: object.etag,
        size: object.size,
        modifiedAt: new Date(object.modifiedAt).toISOString(),
      }))
      .sort((left, right) => left.path.localeCompare(right.path))
  }
  const files = platform === 's3' || platform === 'webdav'
    ? await listObjectStorageFiles(store, platform, options)
    : await listGitRemoteFiles(store, platform, options)

  return files.sort((left, right) => left.path.localeCompare(right.path))
}

export async function listRemoteLibraryFiles(options: RemoteLibraryOptions = {}): Promise<RemoteLibraryFile[]> {
  const startedAt = Date.now()
  try {
    const files = await listRemoteLibraryFilesRaw(options)
    recordSyncTiming('workspaceList', startedAt, { files: files.length, success: true })
    return files
  } catch (error) {
    recordSyncTiming('workspaceList', startedAt, { success: false })
    throw error
  }
}

export async function isLocalLibraryFile(path: string): Promise<boolean> {
  const pathOptions = await getFilePathOptions(path)
  return pathOptions.baseDir
    ? await exists(pathOptions.path, { baseDir: pathOptions.baseDir })
    : await exists(pathOptions.path)
}

export async function ensureLocalLibraryFile(path: string): Promise<boolean> {
  const isCurrent = captureFileSyncWorkspaceGuard()
  if (await isLocalLibraryFile(path)) return isCurrent()
  try {
    const checkDeletion = captureDownloadDeletionGuard(path)
    const target = await captureLibraryTarget()
    if (!isCurrent()) return false
    const key = await fileSyncContentHash(JSON.stringify([target.identity, target.workspaceRoot, path]))
    const pending = pendingLocalLibraryDownloads.get(key)
    if (pending) return (await pending) && isCurrent()
    const download = downloadLibraryFile(path, target, checkDeletion, true).then(() => true).catch(() => false)
      .finally(() => { pendingLocalLibraryDownloads.delete(key) })
    pendingLocalLibraryDownloads.set(key, download)
    return (await download) && isCurrent()
  } catch { return false }
}

export async function pullAllRemoteLibraryFiles(
  options: RemoteLibraryOptions = {},
  onProgress?: (progress: PullAllProgress) => void
): Promise<PullAllResult> {
  const target = await captureLibraryTarget(options.platform)
  await retryWorkspacePathMoves()
  const startedAt = Date.now()
  onProgress?.({ phase: 'listing', current: 0, total: 0 })
  const files = await listRemoteLibraryFiles({ ...options, platform: target.platform })
  await target.assertCurrent()
  const result = await pullRemoteLibraryFiles(files, target, onProgress)
  recordSyncTiming('workspacePullAll', startedAt, {
    total: result.total,
    downloaded: result.downloaded,
    skipped: result.skipped,
    failed: result.failed.length,
  })
  return result
}

export async function pullRemoteLibraryFolder(
  folderPath: string,
  onProgress?: (progress: PullAllProgress) => void
): Promise<PullAllResult> {
  const target = await captureLibraryTarget()
  await retryWorkspacePathMoves()
  onProgress?.({ phase: 'listing', current: 0, total: 0 })
  const normalizedFolderPath = folderPath.replace(/^\/+|\/+$/g, '')
  const files = (await listRemoteLibraryFiles({ includeStaticAssets: true, platform: target.platform }))
    .filter(file => file.path.startsWith(`${normalizedFolderPath}/`))
  await target.assertCurrent()
  // “下载文件夹”是用户明确发起的远端覆盖操作。已有本地文件也要
  // 重新下载，否则界面显示完成却无法取得远端更新。
  return await pullRemoteLibraryFiles(files, target, onProgress, { overwriteExisting: true })
}

async function pullRemoteLibraryFiles(
  files: RemoteLibraryFile[],
  target: LibraryTarget,
  onProgress?: (progress: PullAllProgress) => void,
  options: { overwriteExisting?: boolean } = {}
): Promise<PullAllResult> {
  const result: PullAllResult = { total: files.length, downloaded: 0, skipped: 0, failed: [] }
  const ordered = [...files].sort((a, b) => Number(isSyncTextPath(b.path)) - Number(isSyncTextPath(a.path))
    || (a.size ?? 0) - (b.size ?? 0))
  const guarded = ordered.map(file => ({ file, checkDeletion: captureDownloadDeletionGuard(file.path) }))
  const concurrency = await getFileTransferConcurrency(true)
  let started = 0, processedBytes = 0
  const totalBytes = files.every(file => file.size !== undefined) ? files.reduce((sum, file) => sum + (file.size ?? 0), 0) : undefined

  await runWithConcurrency(guarded, concurrency, async ({ file, checkDeletion }) => {
    started += 1
    onProgress?.({
      phase: 'downloading', current: started, total: files.length, path: file.path,
      completed: result.downloaded + result.skipped + result.failed.length, processedBytes, totalBytes,
    })

    try {
      await withStaticAssetSyncLock(file.path, async () => {
        if (!options.overwriteExisting && await isLocalLibraryFile(file.path)) {
          result.skipped += 1
          return
        }

        const written = await downloadLibraryFileToDisk(file.path, target, {
          checkDeletion, onlyIfMissing: !options.overwriteExisting, listedVersion: file.sha, size: file.size,
        })
        if (written) result.downloaded += 1
        else result.skipped += 1
      })
    } catch (error) {
      result.failed.push({
        path: file.path,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    processedBytes += file.size ?? 0
    onProgress?.({ phase: 'downloading', current: started, total: files.length, path: file.path,
      completed: result.downloaded + result.skipped + result.failed.length, processedBytes, totalBytes })
  }, item => item.file.size)

  await target.assertCurrent()
  // Existing files skipped by a bulk download can predate the local Wiki catalog.
  if (files.some(file => MARKDOWN_FILE_PATTERN.test(file.path))) {
    emitter.emit('workspace-file-changed', { kind: 'rescan', path: WIKI_ROOT_FOLDER, workspaceRoot: target.workspaceRoot })
  }
  onProgress?.({ phase: 'completed', current: files.length, total: files.length })
  return result
}

// A repair never writes over a local asset, even if a watcher or another
// process creates it between the metadata request and the native write.
export async function recoverMissingImage(path: string, current: () => boolean) {
  assertSyncableWorkspaceFile(path)
  const checkDeletion = captureDownloadDeletionGuard(path)
  const target = await captureLibraryTarget()
  const version = await getRemoteFileMetadata(path, 'workspace', target.platform)
  if (!version || !normalizeRemoteVersion(version.version) || version.size === 0 || !current()) return false
  const guard = () => {
    checkDeletion()
    if (!current()) throw new Error('SYNC_LOCAL_BUSY')
  }
  guard()
  return withStaticAssetSyncLock(path, async () => downloadLibraryFileToDisk(path, target, {
    checkDeletion: guard, onlyIfMissing: true, listedVersion: version.version, repair: version,
  }))
}

export async function downloadRemoteLibraryFile(path: string): Promise<void> {
  const checkDeletion = captureDownloadDeletionGuard(path)
  checkDeletion()
  return downloadLibraryFile(path, await captureLibraryTarget(), checkDeletion, false)
}

function captureDownloadDeletionGuard(path: string) {
  const workspacePath = useSettingStore.getState().workspacePath || ''
  const deletionRevision = getFileDeletionRevision(path, workspacePath)
  const deleting = isFileDeletionPending(path, workspacePath)
  return () => {
    if (deleting || isFileDeletionPending(path, workspacePath)
      || getFileDeletionRevision(path, workspacePath) !== deletionRevision) throw new Error('The file was deleted during download')
  }
}

async function downloadLibraryFile(
  path: string, target: LibraryTarget, checkDeletion: () => void, onlyIfMissing: boolean,
): Promise<void> {
  await retryWorkspacePathMoves(path)
  await withStaticAssetSyncLock(path, async () => {
    await downloadLibraryFileToDisk(path, target, { checkDeletion, onlyIfMissing })
  })
  await target.assertCurrent()
}

async function captureLibraryTarget(requestedPlatform?: SyncPlatform) {
  const isCurrent = captureFileSyncWorkspaceGuard()
  const store = await Store.load('store.json')
  const platform = await getPlatform(store)
  if (requestedPlatform && requestedPlatform !== platform) throw new Error('SYNC_SWITCH_STALE')
  const { targetIdentity } = await import('./platform-switch-plan')
  const identity = await targetIdentity(platform)
  const workspaceRoot = await getCurrentEditorWorkspaceRoot()
  const assertCurrent = async () => {
    if (!isCurrent() || await store.get('platformSwitchRecovery') || await getPlatform(store) !== platform
      || await targetIdentity(platform) !== identity || !isCurrent()) throw new Error('SYNC_SWITCH_STALE')
  }
  await assertCurrent()
  return { platform, workspaceRoot, identity, isCurrent, assertCurrent }
}

async function downloadLibraryFileToDisk(
  path: string, target: LibraryTarget,
  options: { checkDeletion: () => void; onlyIfMissing: boolean; listedVersion?: string; size?: number; repair?: { version: string; size?: number } },
) {
  options.checkDeletion()
  await target.assertCurrent()
  const resolvedPathOptions = await getFilePathOptions(path)
  if (!target.isCurrent()) throw new Error('SYNC_SWITCH_STALE')
  const previous = !options.onlyIfMissing && await exists(resolvedPathOptions.path, { baseDir: resolvedPathOptions.baseDir })
    ? await readFile(resolvedPathOptions.path, { baseDir: resolvedPathOptions.baseDir }) : null
  // Capture the accepted version for binary files as well. Flat inventories
  // use scoped paths to find attachment-only folders after a restart.
  const metadataKey = await getSyncMetadataKey(path, target.platform)
  const previousVersion = await getLocalRecordedSha(path, metadataKey)
  const proofKey = await getFileSyncProofKey(path, target.platform).catch(() => null)
  const expectedSize = options.repair?.size ?? options.size
  const canStage = !previous && proofKey && !MARKDOWN_FILE_PATTERN.test(path)
    && (expectedSize === undefined || expectedSize >= 8 * 1024 ** 2)
  const gitee = canStage && target.platform === 'gitee'
    ? await getRemoteFileMetadata(path, 'workspace', target.platform) : null
  const size = expectedSize ?? gitee?.size
  if (canStage && proofKey
    && ((gitee && size !== undefined && size >= 8 * 1024 ** 2) || target.platform === 's3' || target.platform === 'webdav' || (target.platform === 'cloudFolder'
      && (await (await Store.load('store.json')).get<CloudFolderConfig>('cloudFolderSyncConfig'))?.provider === 'oneDrive'))) {
    // Exclusive create only. An existing destination must still go through
    // the normal snapshot comparison and overwrite policy.
    const body = await retrySyncRead(async () => {
      const staged = await UploadBody.open(size ?? 0)
      try {
        options.checkDeletion()
        await target.assertCurrent()
        if (gitee && size !== undefined) {
          if ((options.repair && options.repair.version !== gitee.version)
            || (gitee.size !== undefined && gitee.size !== size)) throw new Error('SYNC_INDEX_CHANGED')
          await streamGiteeBlob(await getSyncRepoName('gitee'), gitee.version, size, chunk => {
            options.checkDeletion()
            if (!target.isCurrent()) throw new Error('SYNC_SWITCH_STALE')
            return staged.append(chunk)
          })
          return { staged, version: gitee.version }
        }
        const file = await remoteAttachmentDigest(path, target.platform, chunk => staged.append(chunk))
        if (!file || file.content.hash !== staged.hash || file.content.byteLength !== staged.byteLength
          || (options.repair && (!staged.byteLength || normalizeRemoteVersion(file.etag) !== normalizeRemoteVersion(options.repair.version)
            || (size !== undefined && size !== staged.byteLength)))) throw new Error('SYNC_INDEX_CHANGED')
        await target.assertCurrent()
        options.checkDeletion()
        return { staged, version: file.etag }
      } catch (error) {
        await staged.close()
        throw error
      }
    })
    try {
      return await runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
        if (await exists(resolvedPathOptions.path, { baseDir: resolvedPathOptions.baseDir })) {
          if (options.onlyIfMissing) return false
          throw new Error('SYNC_SWITCH_STALE')
        }
        if ((options.repair || gitee) && (await getRemoteFileMetadata(path, 'workspace', target.platform))?.version !== (options.repair?.version ?? body.version)) {
          throw new Error('SYNC_INDEX_CHANGED')
        }
        await target.assertCurrent()
        options.checkDeletion()
        if (await fileSyncProofInvalidated(proofKey) || hasQueuedSave() || !target.isCurrent()) throw new Error('SYNC_SWITCH_STALE')
        await body.staged.install(target.workspaceRoot, path)
        if (await workspaceMoveHash(target.workspaceRoot, path) !== body.staged.hash) throw new Error('SYNC_SWITCH_STALE')
        await target.assertCurrent()
        options.checkDeletion()
        if (hasQueuedSave() || proofKey !== await getFileSyncProofKey(path, target.platform)) throw new Error('SYNC_SWITCH_STALE')
        if (normalizeRemoteVersion(body.version)) {
          await setLocalRecordedSha(path, body.version, metadataKey, previousVersion)
          if (await getLocalRecordedSha(path, metadataKey) === body.version) {
            await recordStreamedAssetProof(proofKey, body.staged.hash, body.version, target.isCurrent)
          }
        }
        return true
      }, target.workspaceRoot)
    } finally { await body.staged.close() }
  }
  const file = await retrySyncRead(async () => {
    options.checkDeletion()
    await target.assertCurrent()
    return downloadRemoteBytesWithVersion(path, 'workspace', target.platform)
  }, target.isCurrent)
  const markdown = MARKDOWN_FILE_PATTERN.test(path)
  let version = file.version
  if (proofKey && ['github', 'gitee', 'gitlab', 'gitea'].includes(target.platform)) {
    // GitLab's raw response has no blob ID. A listing determines the object
    // format only; the accepted version must always describe these exact bytes.
    const sample = version || options.listedVersion
      || (await getRemoteFileMetadata(path, 'workspace', target.platform).catch(() => null))?.version
    if (sample && /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(sample)) {
      const hash = await gitBlobVersion(file.content, sample.length)
      if (version && normalizeRemoteVersion(version) !== hash) throw new Error('SYNC_SWITCH_STALE')
      version = hash
    } else {
      version = undefined
    }
  }
  if (options.repair) {
    if (!proofKey || !file.content.length || normalizeRemoteVersion(version) !== normalizeRemoteVersion(options.repair.version)
      || (options.repair.size !== undefined && options.repair.size !== file.content.length)) throw new Error('SYNC_INDEX_CHANGED')
    const latest = await getRemoteFileMetadata(path, 'workspace', target.platform)
    if (!latest || latest.version !== options.repair.version) throw new Error('SYNC_INDEX_CHANGED')
  }
  if (markdown && previous && !sameFileBytes(previous, file.content)) {
    if (!proofKey) throw new Error('SYNC_SWITCH_STALE')
    const { keepNoteSnapshot } = await import('./note-recovery')
    await keepNoteSnapshot(path, proofKey, previous, 'local', target.isCurrent)
  }
  const written = await saveLocalBytes(path, file.content, {
    workspaceRoot: target.workspaceRoot,
    resolvedPathOptions, previous, onlyIfMissing: options.onlyIfMissing,
    beforeWrite: async () => {
      await target.assertCurrent()
      options.checkDeletion()
    },
    isCurrent: () => {
      try { options.checkDeletion(); return target.isCurrent() }
      catch { return false }
    },
    afterWrite: proofKey ? async () => {
      try {
        await target.assertCurrent()
        if (proofKey !== await getFileSyncProofKey(path, target.platform)) return
        options.checkDeletion()
        if (isSyncTextPath(path) || normalizeRemoteVersion(version)) {
          // Never replace a newer acknowledgement or infer a version from a later listing.
          const accepted = normalizeRemoteVersion(version) ? version : undefined
          await setLocalRecordedSha(path, accepted ?? '', metadataKey, previousVersion)
          if (await getLocalRecordedSha(path, metadataKey) !== (accepted ?? null)) return
        }
        await recordFileSyncProof(proofKey, file.content, version, target.isCurrent, path)
      } catch (error) { console.warn('Unable to record downloaded file:', error) }
    } : undefined,
  })
  if (written && markdown && target.isCurrent()) {
    emitter.emit('workspace-file-changed', { kind: 'changed', path, workspaceRoot: target.workspaceRoot })
  }
  return written
}

export async function uploadAllLocalLibraryFiles(
  options: RemoteLibraryOptions = {},
  onProgress?: (progress: PullAllProgress) => void
): Promise<UploadAllResult> {
  const startedAt = Date.now()
  onProgress?.({ phase: 'listing', current: 0, total: 0 })
  const files = await collectLocalLibraryFiles('', options)
  const result = await uploadLocalLibraryFiles(files, onProgress)
  recordSyncTiming('workspaceUploadAll', startedAt, {
    total: result.total,
    uploaded: result.uploaded,
    failed: result.failed.length,
  })
  return result
}

type FolderUpload = {
  target: LibraryTarget
  confirm: (path: string) => Promise<boolean>
  assets: Map<string, 'handled' | 'failed'>
}

export async function uploadLocalLibraryFolder(
  folderPath: string,
  onProgress?: (progress: PullAllProgress) => void,
  chooseOverwrite?: (path: string) => Promise<boolean>,
): Promise<UploadAllResult> {
  onProgress?.({ phase: 'listing', current: 0, total: 0 })
  const target = await captureLibraryTarget()
  const files = await collectLocalLibraryFiles(folderPath, { includeStaticAssets: true })
  await target.assertCurrent()
  // Share the pending dialog too, so concurrent conflicts cannot prompt twice.
  let decision: Promise<boolean> | undefined
  const batch: FolderUpload | undefined = chooseOverwrite ? {
    target,
    assets: new Map(),
    confirm: async path => {
      await target.assertCurrent()
      const accepted = await (decision ??= chooseOverwrite(path))
      await target.assertCurrent()
      return accepted
    },
  } : undefined
  return uploadLocalLibraryFiles(files, onProgress, batch)
}

export async function uploadLocalLibraryFile(path: string, confirmOverwrite?: ConfirmOverwrite): Promise<string> {
  return uploadLibraryFile(path, confirmOverwrite)
}

async function uploadLibraryFile(path: string, confirmOverwrite?: ConfirmOverwrite, batch?: FolderUpload): Promise<string> {
  return withStaticAssetSyncLock(path, async () => {
    await batch?.target.assertCurrent()
    await prepareWorkspacePathUpload(path)
    const platform = await getPlatform(await Store.load('store.json'))
    const { streamLargeAsset, uploadWorkspaceAsset } = await import('./guarded-workspace-upload')
    await batch?.target.assertCurrent()
    const streamed = await streamLargeAsset(path, platform, batch?.target.isCurrent, confirmOverwrite)
    if (streamed) return streamed
    const pathOptions = await getFilePathOptions(path)
    const content = pathOptions.baseDir
      ? await readFile(pathOptions.path, { baseDir: pathOptions.baseDir })
      : await readFile(pathOptions.path)

    return uploadWorkspaceAsset(path, content, platform, batch?.target.isCurrent, {
      confirmOverwrite,
      syncReferences: MARKDOWN_FILE_PATTERN.test(path) ? async () => {
        const { syncReferencedAssets } = await import('./static-asset-sync-queue')
        await syncReferencedAssets(path, decodeSyncText(path, content), false, batch?.assets)
      } : undefined,
    })
  })
}

async function uploadLocalLibraryFiles(
  files: Array<{ path: string; name: string }>,
  onProgress?: (progress: PullAllProgress) => void,
  batch?: FolderUpload,
): Promise<UploadAllResult> {
  const result: UploadAllResult = { total: files.length, uploaded: 0, skipped: 0, failed: [] }
  const concurrency = await getFileTransferConcurrency()
  let started = 0
  let completed = 0

  const ordered = await mapSyncReads(files, async file => {
    let size: number | undefined
    try {
      const options = await getFilePathOptions(file.path)
      size = (await lstat(options.path, { baseDir: options.baseDir })).size
    } catch { /* Recheck and report this file individually at transfer time. */ }
    return { ...file, size }
  })
  ordered.sort((a, b) => Number(isSyncTextPath(b.path)) - Number(isSyncTextPath(a.path))
    || (a.size ?? Infinity) - (b.size ?? Infinity))
  const transfer = async (file: typeof ordered[number]) => {
    started += 1
    onProgress?.({ phase: 'uploading', current: started, completed, total: files.length, path: file.path })

    let sha = ''
    try {
      sha = await uploadLibraryFile(file.path, batch ? () => batch.confirm(file.path) : undefined, batch)
      result.uploaded += 1
    } catch (error) {
      if (batch && error instanceof UploadCancelled) {
        result.skipped += 1
        return
      }
      if (batch && !MARKDOWN_FILE_PATTERN.test(file.path)) batch.assets.set(file.path, 'failed')
      result.failed.push({
        path: file.path,
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (batch && !MARKDOWN_FILE_PATTERN.test(file.path) && !batch.assets.has(file.path)) {
        batch.assets.set(file.path, 'handled')
      }
      completed += 1
      if (sha) {
        onProgress?.({
          phase: 'uploaded',
          current: completed,
          total: files.length,
          path: file.path,
          sha,
        })
      }
    }
  }
  // Finish attachments first. A note must not re-enqueue a skipped image.
  const groups = batch
    ? [ordered.filter(file => !MARKDOWN_FILE_PATTERN.test(file.path)), ordered.filter(file => MARKDOWN_FILE_PATTERN.test(file.path))]
    : [ordered]
  for (const group of groups) {
    await runWithConcurrency(group, concurrency, transfer, file => file.size)
  }

  onProgress?.({ phase: 'completed', current: files.length, total: files.length })
  return result
}

async function collectLocalLibraryFiles(
  folderPath: string,
  options: RemoteLibraryOptions
): Promise<Array<{ path: string; name: string }>> {
  const files: Array<{ path: string; name: string }> = []
  const pathOptions = await getFilePathOptions(folderPath)
  const entries = pathOptions.baseDir
    ? await readDir(pathOptions.path, { baseDir: pathOptions.baseDir })
    : await readDir(pathOptions.path)

  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name.startsWith('.') || entry.isSymlink) {
      continue
    }

    const entryPath = folderPath ? `${folderPath}/${entry.name}` : entry.name
    if (entry.isDirectory) {
      files.push(...await collectLocalLibraryFiles(entryPath, options))
    } else if (entry.isFile && isLibraryPath(entryPath, options)) {
      files.push({ path: entryPath, name: entry.name })
    }
  }

  return files
}

export async function listLocalLibraryFiles(
  options: RemoteLibraryOptions = {},
): Promise<LocalLibraryFile[]> {
  return await collectLocalLibraryFiles('', options)
}

export async function saveLocalBytes(
  path: string,
  content: Uint8Array,
  options: {
    platform?: SyncPlatform
    workspaceRoot?: string
    resolvedPathOptions?: Awaited<ReturnType<typeof getFilePathOptions>>
    onlyIfMissing?: boolean
    previous?: Uint8Array | null
    beforeWrite?: () => void | Promise<void>
    afterWrite?: () => Promise<void>
    isCurrent?: () => boolean
  } = {},
): Promise<boolean> {
  const workspaceRoot = options.workspaceRoot ?? await getCurrentEditorWorkspaceRoot()
  return runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
    if (isFileDeletionPending(path)) throw new Error('The file is being deleted')
    const { resolvedPathOptions } = options
    if (!resolvedPathOptions) {
      await ensureDirectoryExists(path)
    }
    const pathOptions = resolvedPathOptions ?? await getFilePathOptions(path)
    if (resolvedPathOptions) {
      const parentPath = await dirname(pathOptions.path)
      if (pathOptions.baseDir) {
        await mkdir(parentPath, { baseDir: pathOptions.baseDir, recursive: true })
      } else {
        await mkdir(parentPath, { recursive: true })
      }
    }
    if (options.onlyIfMissing && await exists(pathOptions.path, { baseDir: pathOptions.baseDir })) return false
    await options.beforeWrite?.()
    if (isFileDeletionPending(path)) throw new Error('The file is being deleted')
    const previous = options.previous !== undefined ? options.previous
      : !options.onlyIfMissing && await exists(pathOptions.path, { baseDir: pathOptions.baseDir })
        ? await readFile(pathOptions.path, { baseDir: pathOptions.baseDir }) : null
    await replaceSyncSnapshot(workspaceRoot, path, previous, content, () => !isFileDeletionPending(path) && !hasQueuedSave() && (options.isCurrent?.() ?? true))
    if (options.afterWrite) {
      const installed = await readFile(pathOptions.path, { baseDir: pathOptions.baseDir })
      if (hasQueuedSave() || !sameFileBytes(installed, content)) throw new Error('SYNC_SWITCH_STALE')
      await options.afterWrite()
    }
    return true
  }, workspaceRoot)
}

async function downloadRemoteBytesRaw(
  path: string,
  scope: RemoteRepositoryScope = 'workspace',
  target?: SyncPlatform,
  onVersion?: (version: string) => void,
): Promise<Uint8Array> {
  const store = await Store.load('store.json')
  const platform = target ?? await getPlatform(store)

  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    const file = config ? await s3DownloadBytes(config, path) : null
    if (!file) throw new Error('S3 下载失败')
    onVersion?.(file.etag)
    return file.content
  }

  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    const file = config ? await webdavDownloadBytes(config, path) : null
    if (!file) throw new Error('WebDAV 下载失败')
    onVersion?.(file.etag)
    return file.content
  }

  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    const file = config?.path
      ? scope === 'workspace' && supportsCloudFolderWorkspace(config)
        ? await androidCloudFolderWorkspaceDownloadBytes(config, path)
        : scope === 'data'
          ? await cloudFolderDownloadBytes(config, path)
          : null
      : null
    if (!file) throw new Error('云盘文件夹下载失败')
    onVersion?.(file.etag)
    return file.content
  }

  if (platform === 'selfHosted' || platform === 'local') {
    throw new Error('当前同步方式不支持远端工作区下载')
  }

  const repo = await getGitRepository(platform, scope)
  let file: unknown
  switch (platform) {
    case 'github':
      file = await getGithubFiles({ path, repo })
      break
    case 'gitee':
      file = await getGiteeFiles({ path, repo })
      break
    case 'gitlab':
      file = await getGitlabFileContent({ path, repo })
      break
    case 'gitea':
      file = await getGiteaFileContent({ path, repo })
      break
  }

  if (file && typeof file === 'object' && 'sha' in file && typeof file.sha === 'string') onVersion?.(file.sha)
  return decodeBase64ToBytes(getRemoteFileContent(file, path))
}

/** Check content at the new path without materializing a second attachment. */
export async function remoteAttachmentDigest(path: string, platform: SyncPlatform, sink?: (chunk: Uint8Array) => Promise<void>) {
  assertSyncableWorkspaceFile(path)
  const store = await Store.load('store.json')
  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (config) return s3MoveDigest(config, path, sink)
  }
  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (config) return webdavMoveDigest(config, path, sink)
  }
  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (config?.path && supportsCloudFolderWorkspace(config)) {
      if (isOneDriveConfig(config)) return oneDriveMoveDigest(config, path, sink)
      if (sink) throw new Error('SYNC_SWITCH_STALE')
      // The Android Documents provider computes SHA-256 during this fresh listing.
      const file = await androidCloudFolderWorkspaceHead(config, path)
      return file && { etag: file.etag, content: { hash: file.etag, byteLength: file.size } }
    }
  }
  throw new Error('SYNC_SWITCH_STALE')
}

export async function downloadRemoteBytes(
  path: string, scope: RemoteRepositoryScope = 'workspace', platform?: SyncPlatform,
): Promise<Uint8Array> {
  return (await downloadRemoteBytesWithVersion(path, scope, platform)).content
}

export async function downloadRemoteBytesWithVersion(
  path: string,
  scope: RemoteRepositoryScope = 'workspace',
  platform?: SyncPlatform,
): Promise<{ content: Uint8Array; version?: string }> {
  if (scope === 'workspace') assertSyncableWorkspaceFile(path)
  const startedAt = Date.now()
  try {
    let version: string | undefined
    const content = await downloadRemoteBytesRaw(path, scope, platform, value => { version = value })
    recordSyncTiming('fileDownload', startedAt, {
      path,
      scope,
      bytes: content.byteLength,
      success: true,
    })
    return { content, version }
  } catch (error) {
    recordSyncTiming('fileDownload', startedAt, {
      path,
      scope,
      success: false,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

// A passive comparison may share an in-flight parent read with sibling
// notes, never a completed listing or a pre-write verification.
const readingParents = new Map<string, Promise<RemoteDirectoryEntry[]>>()

async function getGitRemoteFileMetadata(
  platform: Exclude<SyncPlatform, 'local' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'>,
  path: string, repo: string,
  check?: { directories: Map<string, RemoteDirectoryEntry[]>; requests: Map<string, Promise<unknown>> },
  directory = false, passiveScope?: string,
): Promise<{ version: string; size?: number } | null> {
  const parent = path.split('/').slice(0, -1).join('/')
  let files = check?.directories.get(parent)
  if (!files) {
    const list = async () => {
      switch (platform) {
        case 'github': return getGithubDirectoryFiles({ path: parent, repo, cache: check?.requests })
        case 'gitee': return getGiteeDirectoryFiles({ path: parent, repo, cache: check?.requests })
        case 'gitlab': return getGitlabDirectoryFiles({ path: parent, repo })
        case 'gitea': return getGiteaDirectoryFiles({ path: parent, repo })
      }
    }
    if (passiveScope && !check) {
      const key = JSON.stringify([passiveScope, platform, repo, parent])
      const pending = readingParents.get(key) ?? list().finally(() => readingParents.delete(key))
      readingParents.set(key, pending)
      files = await pending
    } else files = await list()
    if (!Array.isArray(files) || (check && files.some(entry =>
      !entry.name || entry.name.includes('/') || entry.path !== (parent ? parent + '/' : '') + entry.name))) {
      throw new Error('Invalid remote directory response')
    }
    check?.directories.set(parent, files)
  }
  const entry = files.find(file => file.path === path)
  if (directory) {
    if (entry && (entry.type !== 'dir' || entry.special)) throw new Error('Remote path is not a directory')
    return entry ? { version: entry.sha } : null
  }
  if (check && entry && (entry.type === 'dir' || entry.special)) throw new Error('Remote path is not a regular file')
  return entry && entry.type !== 'dir' ? { version: entry.sha || '', size: entry.size } : null
}

// One fresh walk per candidate, independent of the discovery listing.
// Both names of a rename in the same directory share the same response.
export async function workspacePathCheck(
  platform: Exclude<SyncPlatform, 'local' | 'selfHosted'>, scope: RemoteRepositoryScope = 'workspace',
): Promise<(path: string, directory?: boolean, renamedTo?: string) => Promise<{ version: string; size?: number } | null>> {
  if (platform === 's3' || platform === 'webdav' || platform === 'cloudFolder') {
    // A HEAD on a prefix cannot tell whether the folder has children.
    // Share fresh listings only within this short verification batch.
    const directories = new Map<string, Promise<string[]>>()
    const list = async (parent: string) => {
      const store = await Store.load('store.json')
      if (platform === 's3') {
        const config = await store.get<S3Config>('s3SyncConfig')
        if (!config) throw new Error('SYNC_SWITCH_STALE')
        return (await s3ListObjects(config, parent)).map(file => file.key)
      }
      if (platform === 'webdav') {
        const config = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (!config) throw new Error('SYNC_SWITCH_STALE')
        return (await webdavListObjects(config, parent)).map(file => parent ? parent + '/' + file.key : file.key)
      }
      const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      if (!config?.path || !supportsCloudFolderWorkspace(config)) throw new Error('SYNC_SWITCH_STALE')
      return (await androidCloudFolderWorkspaceList(config, parent)).map(file => file.key.replaceAll('\\', '/'))
    }
    return async (path: string, directory = false, renamedTo?: string) => {
      if (!directory) return getRemoteFileMetadata(path, scope, platform)
      const parent = platform === 'webdav' || renamedTo ? path.substring(0, path.lastIndexOf('/')) : path
      const listing = directories.get(parent) ?? list(parent)
      directories.set(parent, listing)
      const folder = path.normalize('NFC').toLowerCase()
      if (renamedTo) {
        // On case-insensitive servers a HEAD on the old name also finds the
        // new one. Only the exact, sole spelling in the parent proves a rename.
        const aliases = new Set<string>()
        for (const key of await listing) {
          const name = key.split('/').slice(0, path.split('/').length).join('/')
          if (name.normalize('NFC').toLowerCase() === folder) aliases.add(name)
        }
        return aliases.size === 1 && aliases.has(renamedTo) ? null : { version: '' }
      }
      const present = (await listing).some(key => {
        const name = key.normalize('NFC').toLowerCase()
        return name === folder || name.startsWith(folder + '/')
      })
      return present ? { version: '' } : null
    }
  }
  const repo = await getGitRepository(platform, scope)
  const check = { directories: new Map<string, RemoteDirectoryEntry[]>(), requests: new Map<string, Promise<unknown>>() }
  return (path: string, directory = false) => getGitRemoteFileMetadata(platform, path, repo, check, directory)
}

async function getExistingRemoteSha(platform: Exclude<SyncPlatform, 'local' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'>, path: string, repo: string) {
  return (await getGitRemoteFileMetadata(platform, path, repo))?.version
}

function getUploadedRemoteVersion(response: unknown): string {
  if (!response || typeof response !== 'object') return ''

  const responseRecord = response as Record<string, unknown>
  const wrappedData = 'data' in responseRecord ? responseRecord.data : responseRecord
  if (!wrappedData || typeof wrappedData !== 'object') return ''

  const dataRecord = wrappedData as Record<string, unknown>
  const contentData = dataRecord.content
  if (contentData && typeof contentData === 'object') {
    const contentSha = (contentData as Record<string, unknown>).sha
    if (typeof contentSha === 'string') return contentSha
  }

  for (const key of ['sha', 'id', 'commit_id'] as const) {
    const value = dataRecord[key]
    if (typeof value === 'string') return value
  }

  return ''
}

async function uploadRemoteContentRaw(
  path: string,
  content: string | Uint8Array,
  message: string,
  contentType?: string,
  scope: RemoteRepositoryScope = 'workspace',
  condition?: RemoteWriteCondition,
  target?: SyncPlatform,
  suppliedBeforeWrite?: () => Promise<void>,
): Promise<string> {
  const store = await Store.load('store.json')
  const platform = target ?? await getPlatform(store)
  // Platform-switch recovery owns its explicit target and version checks.
  const switchingTarget = target !== undefined && Boolean(await store.get('platformSwitchRecovery'))
  // A manual editor push supplies its own canonical-content guard; that
  // snapshot may legitimately precede the debounced disk save.
  const capturedGuard = scope === 'workspace' && !switchingTarget
    ? await captureWorkspaceRemoteWriteGuard(path, platform, true, suppliedBeforeWrite ? undefined : content) : undefined
  const beforeWrite = capturedGuard || suppliedBeforeWrite ? async () => {
    await capturedGuard?.()
    await suppliedBeforeWrite?.()
  } : undefined

  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    const result = config ? await s3Upload(config, path, content, undefined, contentType, condition, beforeWrite) : null
    if (!result) throw new Error('S3 上传失败')
    return result.etag || `uploaded:${path}`
  }

  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    const result = config ? await webdavUpload(config, path, content, undefined, contentType, condition, beforeWrite) : null
    if (!result) throw new Error('WebDAV 上传失败')
    return result.etag || `uploaded:${path}`
  }

  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (condition && scope !== 'workspace' && config?.provider !== 'oneDrive') throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
    const result = config?.path
      ? scope === 'workspace' && supportsCloudFolderWorkspace(config)
        ? await androidCloudFolderWorkspaceUpload(config, path, content, condition, beforeWrite)
        : scope === 'data'
          ? await cloudFolderUpload(config, path, content, condition)
          : null
      : null
    if (!result) throw new Error('云盘文件夹上传失败')
    return result.etag
  }

  if (platform === 'selfHosted' || platform === 'local') {
    throw new Error('当前同步方式不支持远端工作区上传')
  }

  const repo = await getGitRepository(platform, scope)
  const sha = condition ? condition.version || undefined : await getExistingRemoteSha(platform, path, repo)
  const filename = path.split('/').pop() || path
  let response: unknown

  switch (platform) {
    case 'github':
      response = await uploadGithubFile({ file: content, filename, path, repo, sha, message, guarded: Boolean(condition), beforeWrite })
      break
    case 'gitee':
      response = await uploadGiteeFile({ file: content, filename, path, repo, sha, message, guarded: Boolean(condition), beforeWrite })
      break
    case 'gitlab':
      if (condition) {
        await mutateGitlabFileConditionally(path, repo, condition, typeof content === 'string' ? new TextEncoder().encode(content) : content, beforeWrite)
        return '' // The final listing supplies the new blob version.
      }
      response = await uploadGitlabFile({ file: content, filename, path, repo, sha, message, beforeWrite })
      break
    case 'gitea':
      response = await uploadGiteaFile({ file: content, filename, path, repo, sha, message, guarded: Boolean(condition), beforeWrite })
      break
  }

  if (!response) throw new Error(`${platform} 上传失败`)
  return getUploadedRemoteVersion(response) || sha || `uploaded:${path}`
}

async function uploadRemoteContent(
  path: string,
  content: string | Uint8Array,
  message: string,
  contentType?: string,
  scope: RemoteRepositoryScope = 'workspace',
  condition?: RemoteWriteCondition,
  target?: SyncPlatform,
  beforeWrite?: () => Promise<void>,
): Promise<string> {
  if (scope === 'workspace') assertSyncableWorkspaceFile(path)
  const startedAt = Date.now()
  const bytes = typeof content === 'string'
    ? new TextEncoder().encode(content).byteLength
    : content.byteLength
  try {
    const version = await uploadRemoteContentRaw(path, content, message, contentType, scope, condition, target, beforeWrite)
    recordSyncTiming('fileUpload', startedAt, { path, scope, bytes, success: true })
    return version
  } catch (error) {
    recordSyncTiming('fileUpload', startedAt, { path, scope, bytes, success: false })
    throw error
  }
}

export async function uploadRemoteText(path: string, content: string, message: string, beforeWrite?: () => Promise<void>): Promise<string> {
  return await uploadRemoteContent(path, content, message, undefined, 'workspace', undefined, undefined, beforeWrite)
}

/** Keep attachment existence checks create-only when backed by OneDrive. */
export async function getOneDriveCreateOnlyCondition(): Promise<RemoteWriteCondition | undefined> {
  const store = await Store.load('store.json')
  if (await getPlatform(store) !== 'cloudFolder') return undefined
  return (await store.get<CloudFolderConfig>('cloudFolderSyncConfig'))?.provider === 'oneDrive' ? { version: null } : undefined
}

export async function uploadRemoteBytes(
  path: string,
  content: Uint8Array,
  message: string,
  contentType: string,
  scope: RemoteRepositoryScope = 'workspace',
  condition?: RemoteWriteCondition,
  target?: SyncPlatform,
  beforeWrite?: () => Promise<void>,
): Promise<string> {
  return await uploadRemoteContent(path, content, message, contentType, scope, condition, target, beforeWrite)
}

export async function downloadRemoteText(path: string): Promise<string> {
  return await pullRemoteFile(path)
}

async function remoteFileExistsRaw(
  path: string,
  scope: RemoteRepositoryScope = 'workspace',
): Promise<boolean> {
  const store = await Store.load('store.json')
  const platform = await getPlatform(store)

  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    return config ? Boolean(await s3HeadObject(config, path)) : false
  }

  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    return config ? Boolean(await webdavHeadObject(config, path)) : false
  }

  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!config?.path) return false
    if (scope === 'workspace' && supportsCloudFolderWorkspace(config)) {
      return Boolean(await androidCloudFolderWorkspaceHead(config, path))
    }
    return scope === 'data' ? Boolean(await cloudFolderHeadObject(config, path)) : false
  }

  if (platform === 'selfHosted' || platform === 'local') return false

  const repo = await getGitRepository(platform, scope)
  return Boolean(await getExistingRemoteSha(platform, path, repo))
}

export async function remoteFileExists(
  path: string,
  scope: RemoteRepositoryScope = 'workspace',
): Promise<boolean> {
  const startedAt = Date.now()
  try {
    const found = await remoteFileExistsRaw(path, scope)
    recordSyncTiming('fileExists', startedAt, { path, scope, found, success: true })
    return found
  } catch (error) {
    recordSyncTiming('fileExists', startedAt, { path, scope, success: false })
    throw error
  }
}

/** Read current version information without requesting the file's body. */
export async function getRemoteFileMetadata(
  path: string, scope: RemoteRepositoryScope = 'workspace', target?: SyncPlatform, passiveScope?: string,
): Promise<{ version: string; size?: number } | null> {
  const store = await Store.load('store.json')
  const platform = target ?? await getPlatform(store)
  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (!config) throw new Error('S3 未配置')
    const file = await s3HeadObject(config, path)
    return file ? { version: file.etag } : null
  }
  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (!config) throw new Error('WebDAV 未配置')
    const file = await webdavHeadObject(config, path)
    return file ? { version: file.etag } : null
  }
  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!config?.path) throw new Error('云盘文件夹未配置')
    const file = scope === 'workspace' && supportsCloudFolderWorkspace(config)
      ? await androidCloudFolderWorkspaceHead(config, path)
      : await cloudFolderHeadObject(config, path)
    return file ? { version: file.etag, size: file.size } : null
  }
  if (platform === 'local' || platform === 'selfHosted') return null
  const repo = await getGitRepository(platform, scope)
  return getGitRemoteFileMetadata(platform, path, repo, undefined, false, passiveScope)
}

export async function deleteRemoteFile(
  path: string,
  scope: RemoteRepositoryScope = 'workspace',
  condition?: RemoteWriteCondition,
  target?: SyncPlatform,
  beforeDelete?: () => Promise<void>,
): Promise<boolean> {
  await beforeDelete?.()
  const store = await Store.load('store.json')
  const platform = target ?? await getPlatform(store)
  const switchingTarget = target !== undefined && Boolean(await store.get('platformSwitchRecovery'))
  const capturedGuard = scope === 'workspace' && !switchingTarget
    ? await captureWorkspaceRemoteWriteGuard(path, platform, false) : undefined
  const beforeWrite = beforeDelete || capturedGuard
    ? async () => { await beforeDelete?.(); await capturedGuard?.() }
    : undefined

  if (platform === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (!config) return false
    if (!condition && !await s3HeadObject(config, path)) return true
    return s3Delete(config, path, undefined, condition, beforeWrite)
  }

  if (platform === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (!config) return false
    if (!condition && !await webdavHeadObject(config, path)) return true
    return webdavDelete(config, path, undefined, condition, beforeWrite)
  }

  if (platform === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (condition && scope !== 'workspace' && config?.provider !== 'oneDrive') throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
    if (!config?.path) return false
    if (scope === 'workspace' && supportsCloudFolderWorkspace(config)) {
      return androidCloudFolderWorkspaceDelete(config, path, condition, beforeWrite)
    }
    if (scope === 'data') return cloudFolderDelete(config, path, condition)
    return false
  }

  if (platform === 'selfHosted' || platform === 'local') return false

  const repo = await getGitRepository(platform, scope)
  const sha = condition ? condition.version || undefined : await getExistingRemoteSha(platform, path, repo)
  if (!sha) { if (condition) throw new Error('SYNC_SWITCH_STALE'); return true }

  switch (platform) {
    case 'github':
      return Boolean(await deleteGithubFile({ path, sha, repo, guarded: Boolean(condition), beforeWrite }))
    case 'gitee':
      return Boolean(await deleteGiteeFile({ path, sha, repo, guarded: Boolean(condition), beforeWrite }))
    case 'gitlab':
      if (condition) return mutateGitlabFileConditionally(path, repo, condition, undefined, beforeWrite)
      return Boolean(await deleteGitlabFile({ path, repo, beforeWrite }))
    case 'gitea':
      return Boolean(await deleteGiteaFile({ path, sha, repo, guarded: Boolean(condition), beforeWrite }))
  }
}
