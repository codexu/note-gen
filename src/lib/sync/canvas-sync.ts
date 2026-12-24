import { readIndexedSyncItems, type SyncReadProgress } from './sync-item-reader'
import type { RemoteWriteCondition } from './write-condition'
import { Store } from '@tauri-apps/plugin-store'
import { deleteFile as deleteGithubFile, uploadFile as uploadGithubFile, getFiles as githubGetFiles } from '@/lib/sync/github'
import { deleteFile as deleteGiteeFile, uploadFile as uploadGiteeFile, getFiles as giteeGetFiles } from '@/lib/sync/gitee'
import { deleteFile as deleteGitlabFile, uploadFile as uploadGitlabFile, getFiles as gitlabGetFiles, getFileContent as gitlabGetFileContent } from '@/lib/sync/gitlab'
import { deleteFile as deleteGiteaFile, uploadFile as uploadGiteaFile, getFiles as giteaGetFiles, getFileContent as giteaGetFileContent } from '@/lib/sync/gitea'
import { s3Delete, s3Download, s3Upload } from '@/lib/sync/s3'
import { webdavDelete, webdavDownload, webdavUpload } from '@/lib/sync/webdav'
import { cloudFolderDelete, cloudFolderDownload, cloudFolderUpload, cloudFolderListObjects } from '@/lib/sync/cloud-folder'
import { decodeBase64ToString, getRemoteFileContent, parseSyncJson, syncDataError } from '@/lib/sync/remote-file'
import { uniqueSnapshotRows } from './snapshot-rows'
import { getDataSyncRepoName } from '@/lib/sync/repo-utils'
import { normalizeCanvasDocument, type CanvasProject, type CanvasProjectType } from '@/types/canvas'
import type { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'

export const LEGACY_CANVAS_SYNC_PATH = '.data/canvases.json'
export const CANVAS_SYNC_DIRECTORY = '.data/canvases'
export const CANVAS_SYNC_PATH = `${CANVAS_SYNC_DIRECTORY}/index.json`
export const CANVAS_SYNC_ITEMS_DIRECTORY = `${CANVAS_SYNC_DIRECTORY}/items`

const CANVAS_SYNC_INDEX_FORMAT = 'notegen-canvases-index'
const CANVAS_SYNC_INDEX_VERSION = 1

export interface CanvasSyncIndexEntry {
  id: string
  title: string
  canvasType: CanvasProjectType
  schemaVersion: number
  createdAt: number
  updatedAt: number
  pinnedAt: number | null
  deletedAt: number | null
  path: string
}

export interface CanvasSyncIndex {
  format: typeof CANVAS_SYNC_INDEX_FORMAT
  version: typeof CANVAS_SYNC_INDEX_VERSION
  updatedAt: number
  canvases: CanvasSyncIndexEntry[]
  purged: CanvasSyncPurgeEntry[]
}

export interface CanvasSyncPurgeEntry {
  id: string
  purgedAt: number
}

interface CanvasRemoteStorage {
  read: (path: string) => Promise<string | null>
  write: (path: string, content: string) => Promise<boolean>
  remove: (path: string) => Promise<boolean>
}

const canvasTypes = new Set<CanvasProjectType>([
  'blank', 'flowchart', 'mindmap', 'timeline', 'quadrant', 'kanban', 'swot',
])

function getCanvasItemPath(id: string) {
  return `${CANVAS_SYNC_ITEMS_DIRECTORY}/${id}.json`
}

function getRemoteSha(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const sha = (value as Record<string, unknown>).sha
  return typeof sha === 'string' ? sha : undefined
}

function decodeRemoteContent(value: unknown, path: string) {
  if (!value) return null
  try { return decodeBase64ToString(getRemoteFileContent(value, path)) }
  catch { throw syncDataError('INVALID_SCHEMA', path) }
}

export function projectToSyncValue(project: CanvasProject) {
  // Use the same defaults as persistence/readback before hashing or uploading.
  // Legacy canvas types, document defaults and nullable timestamps must have
  // one wire representation on both sides of a platform switch.
  const normalized = normalizeRemoteCanvasProject(project)
  if (!normalized) throw syncDataError('INVALID_SCHEMA', getCanvasItemPath(project.id))
  return {
    id: normalized.id,
    title: normalized.title,
    canvasType: normalized.canvasType,
    schemaVersion: normalized.schemaVersion,
    document: normalized.document,
    createdAt: normalized.createdAt,
    updatedAt: normalized.updatedAt,
    pinnedAt: normalized.pinnedAt,
    deletedAt: normalized.deletedAt,
  }
}

function projectToIndexEntry(project: CanvasProject): CanvasSyncIndexEntry {
  project = { ...project, ...projectToSyncValue(project) }
  return {
    id: project.id,
    title: project.title,
    canvasType: project.canvasType,
    schemaVersion: project.schemaVersion,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    pinnedAt: project.pinnedAt || null,
    deletedAt: project.deletedAt || null,
    path: getCanvasItemPath(project.id),
  }
}

function normalizeIndexEntry(value: unknown): CanvasSyncIndexEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'string'
    || typeof candidate.title !== 'string'
    || typeof candidate.createdAt !== 'number'
    || typeof candidate.updatedAt !== 'number') return null
  const canvasType: CanvasProjectType = canvasTypes.has(candidate.canvasType as CanvasProjectType)
    ? candidate.canvasType as CanvasProjectType
    : 'blank'
  return {
    id: candidate.id,
    title: candidate.title,
    canvasType,
    schemaVersion: typeof candidate.schemaVersion === 'number' ? candidate.schemaVersion : 1,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    pinnedAt: typeof candidate.pinnedAt === 'number' ? candidate.pinnedAt : null,
    deletedAt: typeof candidate.deletedAt === 'number' ? candidate.deletedAt : null,
    path: typeof candidate.path === 'string' ? candidate.path : getCanvasItemPath(candidate.id),
  }
}

function normalizePurgeEntry(value: unknown): CanvasSyncPurgeEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'string' || typeof candidate.purgedAt !== 'number') return null
  return {
    id: candidate.id,
    purgedAt: candidate.purgedAt,
  }
}

export function parseCanvasSyncIndex(content: string | null): CanvasSyncIndex | null {
  if (!content) return null
  try {
    const parsed: unknown = JSON.parse(content)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const candidate = parsed as Record<string, unknown>
    if (candidate.format !== CANVAS_SYNC_INDEX_FORMAT
      || candidate.version !== CANVAS_SYNC_INDEX_VERSION
      || !Array.isArray(candidate.canvases)) return null
    const canvases = uniqueSnapshotRows(candidate.canvases, 'id').map(normalizeIndexEntry)
    if (canvases.some(entry => entry === null)) return null
    const purged = Array.isArray(candidate.purged)
      ? candidate.purged.map(normalizePurgeEntry)
      : []
    if (purged.some(entry => entry === null)) return null
    return {
      format: CANVAS_SYNC_INDEX_FORMAT,
      version: CANVAS_SYNC_INDEX_VERSION,
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : 0,
      canvases: canvases.filter((entry): entry is CanvasSyncIndexEntry => entry !== null),
      purged: purged.filter((entry): entry is CanvasSyncPurgeEntry => entry !== null),
    }
  } catch {
    return null
  }
}

export function normalizeRemoteCanvasProject(value: unknown): CanvasProject | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'string'
    || typeof candidate.title !== 'string'
    || typeof candidate.createdAt !== 'number'
    || typeof candidate.updatedAt !== 'number') return null
  const canvasType: CanvasProjectType = canvasTypes.has(candidate.canvasType as CanvasProjectType)
    ? candidate.canvasType as CanvasProjectType
    : 'blank'
  return {
    id: candidate.id,
    title: candidate.title,
    canvasType,
    schemaVersion: 1,
    document: normalizeCanvasDocument(candidate.document),
    thumbnailPath: null,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    pinnedAt: typeof candidate.pinnedAt === 'number' ? candidate.pinnedAt : null,
    deletedAt: typeof candidate.deletedAt === 'number' ? candidate.deletedAt : null,
  }
}

function mergeCanvasProjects(
  local: CanvasProject[],
  remote: CanvasProject[],
  lastSyncedVersions: Record<string, number>
) {
  const projects = new Map(local.map(project => [project.id, project]))
  for (const remoteProject of remote) {
    const localProject = projects.get(remoteProject.id)
    if (!localProject) {
      projects.set(remoteProject.id, { ...remoteProject, thumbnailPath: null })
      continue
    }
    const documentsMatch = localProject.document === remoteProject.document
      || JSON.stringify(localProject.document) === JSON.stringify(remoteProject.document)
    const normalizedRemoteProject: CanvasProject = {
      ...remoteProject,
      history: localProject.history,
      thumbnailPath: documentsMatch ? localProject.thumbnailPath || null : null,
    }
    const baseVersion = lastSyncedVersions[remoteProject.id] || 0
    // The same document moving in or out of trash is not a second draft.
    // Recreating it as a live conflict copy makes a deletion look ineffective.
    const statusOnly = Boolean(localProject.deletedAt) !== Boolean(remoteProject.deletedAt)
      && documentsMatch && localProject.title === remoteProject.title
      && localProject.canvasType === remoteProject.canvasType
      && (localProject.pinnedAt ?? null) === (remoteProject.pinnedAt ?? null)
    const localAtBase = !!baseVersion && localProject.updatedAt === baseVersion
    const remoteAtBase = !!baseVersion && remoteProject.updatedAt === baseVersion
    const remoteWins = statusOnly && localAtBase !== remoteAtBase
      ? localAtBase : remoteProject.updatedAt >= localProject.updatedAt
    const hasConflict = !statusOnly && (!baseVersion || localProject.updatedAt === remoteProject.updatedAt
      || (!localAtBase && !remoteAtBase)) && (
      localProject.title !== remoteProject.title
      || !documentsMatch
      || localProject.canvasType !== remoteProject.canvasType
      || (localProject.pinnedAt ?? null) !== (remoteProject.pinnedAt ?? null)
      || (localProject.deletedAt ?? null) !== (remoteProject.deletedAt ?? null)
    )
    if (hasConflict) {
      const older = remoteWins ? localProject : normalizedRemoteProject
      const origin = older === localProject ? '本地' : '远程'
      const conflictId = `${older.id}-conflict-${origin === '本地' ? 'local' : 'remote'}-${older.updatedAt}`
      if (!projects.has(conflictId)) {
        projects.set(conflictId, {
          ...structuredClone(older),
          id: conflictId,
          title: `${older.title}（同步冲突·${origin}副本）`,
          pinnedAt: null,
          thumbnailPath: null,
          deletedAt: null,
        })
      }
    }
    if (remoteWins) {
      projects.set(remoteProject.id, normalizedRemoteProject)
    }
  }
  return Array.from(projects.values())
}

async function createCanvasRemoteStorage(store: Store, conditions?: Map<string, RemoteWriteCondition>): Promise<CanvasRemoteStorage | null> {
  const storage = await createRawCanvasRemoteStorage(store, conditions)
  if (!storage) return null
  const provider = await store.get<string>('primaryBackupMethod') || 'github'
  return { ...storage, read: async path => {
    const content = await storage.read(path)
    if (content === null) return null
    const value = parseSyncJson<unknown>(content, `${provider} / ${path}`)
    const valid = path === CANVAS_SYNC_PATH ? Boolean(parseCanvasSyncIndex(content.replace(/^\uFEFF/, '')))
      : path === LEGACY_CANVAS_SYNC_PATH ? Array.isArray(value) && value.every(item => normalizeRemoteCanvasProject(item) !== null)
      : Boolean(normalizeRemoteCanvasProject(value))
    if (!valid) throw syncDataError('INVALID_SCHEMA', `${provider} / ${path}`)
    return content.replace(/^\uFEFF/, '')
  } }
}

async function createRawCanvasRemoteStorage(store: Store, conditions?: Map<string, RemoteWriteCondition>): Promise<CanvasRemoteStorage | null> {
  const provider = await store.get<string>('primaryBackupMethod') || 'github'

  if (provider === 'github') {
    const repo = await getDataSyncRepoName('github')
    return {
      read: async path => decodeRemoteContent(await githubGetFiles({ path, repo }), path),
      write: async (path, content) => {
        const existing = await githubGetFiles({ path, repo })
        return Boolean(await uploadGithubFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync canvas ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await githubGetFiles({ path, repo })
        const sha = getRemoteSha(existing)
        if (!sha) return true
        return Boolean(await deleteGithubFile({ path, repo, sha }))
      },
    }
  }

  if (provider === 'gitee') {
    const repo = await getDataSyncRepoName('gitee')
    return {
      read: async path => decodeRemoteContent(await giteeGetFiles({ path, repo }), path),
      write: async (path, content) => {
        const existing = await giteeGetFiles({ path, repo })
        return Boolean(await uploadGiteeFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync canvas ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await giteeGetFiles({ path, repo })
        const sha = getRemoteSha(existing)
        if (!sha) return true
        return Boolean(await deleteGiteeFile({ path, repo, sha }))
      },
    }
  }

  if (provider === 'gitlab') {
    const repo = await getDataSyncRepoName('gitlab')
    return {
      read: async path => decodeRemoteContent(
        await gitlabGetFileContent({ path, repo }),
        path
      ),
      write: async (path, content) => {
        const existing = await gitlabGetFiles({ path, repo })
        return Boolean(await uploadGitlabFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync canvas ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await gitlabGetFiles({ path, repo })
        if (!existing) return true
        return Boolean(await deleteGitlabFile({ path, repo }))
      },
    }
  }

  if (provider === 'gitea') {
    const repo = await getDataSyncRepoName('gitea')
    return {
      read: async path => decodeRemoteContent(
        await giteaGetFileContent({ path, repo }),
        path
      ),
      write: async (path, content) => {
        const existing = await giteaGetFiles({ path, repo })
        return Boolean(await uploadGiteaFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync canvas ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await giteaGetFiles({ path, repo })
        if (!existing) return true
        return Boolean(await deleteGiteaFile({ path, repo, sha: getRemoteSha(existing) }))
      },
    }
  }

  if (provider === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (!config) return null
    return {
      read: async path => (await s3Download(config, path))?.content ?? null,
      write: async (path, content) => Boolean(await s3Upload(config, path, content)),
      remove: async path => s3Delete(config, path),
    }
  }

  if (provider === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (!config) return null
    return {
      read: async path => (await webdavDownload(config, path))?.content ?? null,
      write: async (path, content) => Boolean(await webdavUpload(config, path, content)),
      remove: async path => webdavDelete(config, path),
    }
  }

  if (provider === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!config?.path) return null
    const versions: Map<string, RemoteWriteCondition> | undefined = config.provider === 'oneDrive' ? conditions || new Map<string, RemoteWriteCondition>(
      (await cloudFolderListObjects(config, '.data/')).map(file => [file.key, { version: file.etag }] as const)
    ) : undefined
    return {
      read: async path => (await cloudFolderDownload(config, path))?.content ?? null,
      write: async (path, content) => {
        const result = await cloudFolderUpload(config, path, content, versions ? versions.get(path) || { version: null } : undefined)
        versions?.set(path, { version: result.etag })
        return Boolean(result)
      },
      remove: async path => {
        const result = await cloudFolderDelete(config, path, versions ? versions.get(path) || { version: null } : undefined)
        if (result) versions?.set(path, { version: null })
        return result
      },
    }
  }

  return null
}

function indexMatchesProjects(index: CanvasSyncIndex, projects: CanvasProject[]) {
  if (index.canvases.length !== projects.length) return false
  const entries = new Map(index.canvases.map(entry => [entry.id, entry]))
  return projects.every(project => {
    const entry = entries.get(project.id)
    if (!entry) return false
    return entry.title === project.title
      && entry.canvasType === project.canvasType
      && entry.schemaVersion === project.schemaVersion
      && entry.createdAt === project.createdAt
      && entry.updatedAt === project.updatedAt
      && entry.pinnedAt === (project.pinnedAt || null)
      && entry.deletedAt === (project.deletedAt || null)
      && entry.path === getCanvasItemPath(project.id)
  })
}

export async function uploadCanvases(
  conditions?: Map<string, RemoteWriteCondition>, current: () => boolean = () => true,
): Promise<boolean> {
  return publishCanvases(conditions, current, true)
}

async function publishCanvases(
  conditions: Map<string, RemoteWriteCondition> | undefined, current: () => boolean, allowMerge: boolean,
): Promise<boolean> {
  const { getCanvasProjects } = await import('@/db/canvases')
  const projects = await getCanvasProjects({ includeDeleted: true })
  const store = await Store.load('store.json')
  const storage = await createCanvasRemoteStorage(store, conditions)
  if (!storage) return false

  const observedIndex = await storage.read(CANVAS_SYNC_PATH)
  const remoteIndex = parseCanvasSyncIndex(observedIndex)
  const purgedIds = new Set(remoteIndex?.purged.map(entry => entry.id) || [])
  const syncableProjects = projects.filter(project => !purgedIds.has(project.id))
  const remoteEntries = new Map(remoteIndex?.canvases.map(entry => [entry.id, entry]) || [])
  const lastSyncedVersions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
  // An upload composed from a local list must not drop a project that
  // appeared on another device after the last merge.
  const localById = new Map(syncableProjects.map(project => [project.id, project]))
  const unmerged = remoteIndex?.canvases.some(entry => {
    if (purgedIds.has(entry.id)) return false
    return !localById.has(entry.id) || lastSyncedVersions[entry.id] !== entry.updatedAt
  })
  if (unmerged) {
    // Some older clients publish the canvas index without updating meta.json.
    // Merge once before writing any canvas files.
    if (!allowMerge) throw new Error('SYNC_INDEX_CHANGED')
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const apply = await prepareCanvasDownload('merge', current)
    const result = await apply()
    if (result.changed && current()) {
      const { default: canvas } = await import('@/stores/canvas')
      await canvas.getState().loadProjects()
    }
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    // The merge only reads remote data. Existing write conditions must
    // still match on every subsequent upload.
    return publishCanvases(conditions, current, false)
  }
  const changedProjects = syncableProjects.filter(project => {
    const remoteEntry = remoteEntries.get(project.id)
    return !remoteIndex
      || !remoteEntry
      || remoteEntry.updatedAt !== project.updatedAt
      || lastSyncedVersions[project.id] !== project.updatedAt
  })

  for (const project of changedProjects) {
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const success = await storage.write(
      getCanvasItemPath(project.id),
      JSON.stringify(projectToSyncValue(project))
    )
    if (!success) return false
  }

  if (!remoteIndex || changedProjects.length > 0 || !indexMatchesProjects(remoteIndex, syncableProjects)) {
    const index: CanvasSyncIndex = {
      format: CANVAS_SYNC_INDEX_FORMAT,
      version: CANVAS_SYNC_INDEX_VERSION,
      updatedAt: Date.now(),
      canvases: syncableProjects.map(projectToIndexEntry),
      purged: remoteIndex?.purged || [],
    }
    if (await storage.read(CANVAS_SYNC_PATH) !== observedIndex) throw new Error('SYNC_INDEX_CHANGED')
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    if (!await storage.write(CANVAS_SYNC_PATH, JSON.stringify(index))) return false
  }

  if (!current()) throw new Error('SYNC_SWITCH_STALE')
  if (!changedProjects.length && Object.keys(lastSyncedVersions).length === syncableProjects.length) return true
  await store.set('canvasSyncVersions', Object.fromEntries(
    syncableProjects.map(project => [project.id, project.updatedAt])
  ))
  await store.save()
  return true
}

export async function uploadCanvas(canvasId: string) {
  const { runIndexedDataSyncWrite } = await import('./auto-data-sync-queue')
  return runIndexedDataSyncWrite('records', () => uploadCanvasItem(canvasId))
}

async function uploadCanvasItem(canvasId: string) {
  const { getCanvasProjects } = await import('@/db/canvases')
  const projects = await getCanvasProjects({ includeDeleted: true })
  const project = projects.find(candidate => candidate.id === canvasId)
  if (!project) return false

  const store = await Store.load('store.json')
  const storage = await createCanvasRemoteStorage(store)
  if (!storage) return false

  const observedIndex = await storage.read(CANVAS_SYNC_PATH)
  const remoteIndex = parseCanvasSyncIndex(observedIndex)
  if (!remoteIndex) return uploadCanvases()
  if (remoteIndex.purged.some(entry => entry.id === project.id)) return false

  const lastSyncedVersions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
  const prior = remoteIndex.canvases.find(entry => entry.id === project.id)
  // Hand an unseen edit to the normal merge queue instead of replacing its
  // document with the deleting device's older copy.
  if (project.deletedAt && prior && prior.updatedAt !== lastSyncedVersions[project.id]) {
    const path = getCanvasItemPath(project.id)
    const content = await storage.read(path)
    const remote = content && normalizeRemoteCanvasProject(parseSyncJson(content, path, 'object'))
    if (!remote || remote.id !== project.id || remote.title !== project.title || remote.canvasType !== project.canvasType
      || JSON.stringify(remote.document) !== JSON.stringify(project.document)) return false
  }
  if (!await storage.write(
    getCanvasItemPath(project.id),
    JSON.stringify(projectToSyncValue(project))
  )) return false

  const nextEntry = projectToIndexEntry(project)
  const nextEntries = remoteIndex.canvases.some(entry => entry.id === project.id)
    ? remoteIndex.canvases.map(entry => entry.id === project.id ? nextEntry : entry)
    : [...remoteIndex.canvases, nextEntry]
  const nextIndex: CanvasSyncIndex = {
    ...remoteIndex,
    updatedAt: Date.now(),
    canvases: nextEntries,
  }
  if (await storage.read(CANVAS_SYNC_PATH) !== observedIndex) throw new Error('SYNC_INDEX_CHANGED')
  if (!await storage.write(CANVAS_SYNC_PATH, JSON.stringify(nextIndex))) return false

  await store.set('canvasSyncVersions', {
    ...lastSyncedVersions,
    [project.id]: project.updatedAt,
  })
  await store.save()
  return true
}

export async function purgeCanvas(canvasId: string) {
  const { runIndexedDataSyncWrite } = await import('./auto-data-sync-queue')
  return runIndexedDataSyncWrite('records', () => purgeCanvasItem(canvasId))
}

async function purgeCanvasItem(canvasId: string) {
  const store = await Store.load('store.json')
  const storage = await createCanvasRemoteStorage(store)
  if (!storage) return false

  let observedIndex = await storage.read(CANVAS_SYNC_PATH)
  let remoteIndex = parseCanvasSyncIndex(observedIndex)
  if (!remoteIndex) {
    if (!await uploadCanvases()) return false
    observedIndex = await storage.read(CANVAS_SYNC_PATH)
    remoteIndex = parseCanvasSyncIndex(observedIndex)
    if (!remoteIndex) return false
  }

  const prior = remoteIndex.canvases.find(entry => entry.id === canvasId)
  // A restore on another device invalidates the local trash action.
  if (prior && !prior.deletedAt) {
    const versions = await store.get<Record<string, number>>('canvasSyncVersions')
    if (versions?.[canvasId] !== prior.updatedAt) return false
  }
  const purgedAt = Date.now()
  const nextIndex: CanvasSyncIndex = {
    ...remoteIndex,
    updatedAt: purgedAt,
    canvases: remoteIndex.canvases.filter(entry => entry.id !== canvasId),
    purged: [
      ...remoteIndex.purged.filter(entry => entry.id !== canvasId),
      { id: canvasId, purgedAt },
    ],
  }
  if (await storage.read(CANVAS_SYNC_PATH) !== observedIndex) throw new Error('SYNC_INDEX_CHANGED')
  if (!await storage.write(CANVAS_SYNC_PATH, JSON.stringify(nextIndex))) return false
  if (!await storage.remove(getCanvasItemPath(canvasId))) return false

  const legacyContent = await storage.read(LEGACY_CANVAS_SYNC_PATH)
  if (legacyContent) {
    try {
      const parsed: unknown = JSON.parse(legacyContent)
      if (!Array.isArray(parsed)) return false
      const remaining = parsed.filter(value => (
        !value
        || typeof value !== 'object'
        || Array.isArray(value)
        || (value as Record<string, unknown>).id !== canvasId
      ))
      if (remaining.length !== parsed.length) {
        const legacyUpdated = remaining.length === 0
          ? await storage.remove(LEGACY_CANVAS_SYNC_PATH)
          : await storage.write(LEGACY_CANVAS_SYNC_PATH, JSON.stringify(remaining))
        if (!legacyUpdated) return false
      }
    } catch {
      return false
    }
  }

  const lastSyncedVersions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
  delete lastSyncedVersions[canvasId]
  await store.set('canvasSyncVersions', lastSyncedVersions)
  await store.save()
  return true
}

async function persistMergedCanvases(
  local: CanvasProject[],
  remote: CanvasProject[],
  store: Store,
  current: () => boolean,
  original: CanvasProject[],
  replace: boolean,
  beforeWrite?: (contentChanged: boolean) => Promise<void>,
) {
  const { replaceAllCanvasProjects } = await import('@/db/canvases')
  const lastSyncedVersions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
  const merged = mergeCanvasProjects(local, remote, lastSyncedVersions)
  if (!current()) throw new Error('SYNC_SWITCH_STALE')
  const changed = replace || original.length !== merged.length || merged.some((item, index) => {
    const previous = original[index]
    if (previous === item) return false
    return previous.id !== item.id || previous.updatedAt !== item.updatedAt
      || JSON.stringify(projectToSyncValue(item)) !== JSON.stringify(projectToSyncValue(previous))
  })
  const versionsChanged = Object.keys(lastSyncedVersions).length !== remote.length ||
    remote.some(project => lastSyncedVersions[project.id] !== project.updatedAt)
  if (changed || (beforeWrite && versionsChanged)) {
    const { hasPendingCanvasEdits } = await import('@/stores/canvas')
    if (!current() || hasPendingCanvasEdits()) throw new Error('SYNC_LOCAL_BUSY')
    if (beforeWrite) {
      await beforeWrite(changed)
      if (!current() || hasPendingCanvasEdits()) throw new Error('SYNC_LOCAL_BUSY')
    }
    if (changed) await replaceAllCanvasProjects(merged)
  }
  if (!current()) throw new Error('SYNC_SWITCH_STALE')
  if (versionsChanged) {
    const nextVersions = Object.fromEntries(remote.map(project => [project.id, project.updatedAt]))
    await store.set('canvasSyncVersions', nextVersions)
    await store.save()
  }
  return { projects: merged, changed }
}

export async function downloadCanvases(
  mode: 'merge' | 'replace' = 'merge', current: () => boolean = () => true, progress?: SyncReadProgress,
) {
  const apply = await prepareCanvasDownload(mode, current, progress)
  return (await apply()).projects
}

export async function prepareCanvasDownload(
  mode: 'merge' | 'replace', current: () => boolean, progress?: SyncReadProgress,
  beforeWrite?: (contentChanged: boolean) => Promise<void>,
  observedIndex?: string,
) {
  const { getCanvasProjects } = await import('@/db/canvases')
  const store = await Store.load('store.json')
  const storage = await createCanvasRemoteStorage(store)
  const local = await getCanvasProjects({ includeDeleted: true })
  if (!storage) return async () => ({ projects: local, changed: false })

  const indexContent = observedIndex ?? await storage.read(CANVAS_SYNC_PATH)
  const index = parseCanvasSyncIndex(indexContent)

  if (index) {
    const purgedIds = new Set(index.purged.map(entry => entry.id))
    const purgedLocalProjects = local.filter(project => purgedIds.has(project.id))
    // During a pull, even equal timestamps can refer to different documents.
    const activeLocal = mode === 'replace' ? [] : local.filter(project => !purgedIds.has(project.id))
    const localById = new Map(activeLocal.map(project => [project.id, project]))
    const lastSyncedVersions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
    const pending = index.canvases.filter(entry =>
      localById.get(entry.id)?.updatedAt !== entry.updatedAt || lastSyncedVersions[entry.id] !== entry.updatedAt)
    const downloaded = await readIndexedSyncItems(store, CANVAS_SYNC_ITEMS_DIRECTORY, pending, storage.read, (entry, content) => {
      if (content === null) throw new Error(`Missing remote canvas file: ${entry.path}`)
      const project = normalizeRemoteCanvasProject(parseSyncJson(content, entry.path, 'object'))
      if (!project || project.id !== entry.id) throw syncDataError('INVALID_SCHEMA', entry.path)
      return project
    }, current, progress)
    const remoteProjects = index.canvases.map(entry => {
      const project = downloaded.get(entry)
      if (project) return project
      const localProject = localById.get(entry.id)
      if (!localProject) throw new Error(`Missing remote canvas file: ${entry.path}`)
      return {
        ...localProject,
        title: entry.title,
        canvasType: entry.canvasType,
        schemaVersion: entry.schemaVersion,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        pinnedAt: entry.pinnedAt,
        deletedAt: entry.deletedAt,
      }
    })
    const verifyIndex = async () => {
      if (await storage.read(CANVAS_SYNC_PATH) !== indexContent) throw new Error('SYNC_INDEX_CHANGED')
    }
    if (!beforeWrite && (pending.length || purgedLocalProjects.length)) await verifyIndex()

    return async () => {
      const guard = beforeWrite && (async (contentChanged: boolean) => {
        await beforeWrite(contentChanged)
        await verifyIndex()
      })
      const merged = await persistMergedCanvases(activeLocal, remoteProjects, store, current, local, mode === 'replace', guard)
      if (purgedLocalProjects.length > 0) {
        const { removeCanvasThumbnail } = await import('@/lib/canvas/thumbnail')
        for (const project of purgedLocalProjects) {
          try {
            await removeCanvasThumbnail(project.thumbnailPath)
          } catch (error) {
            console.error('Failed to remove purged canvas thumbnail:', error)
          }
        }
      }
      return merged
    }
  }

  const legacyContent = await storage.read(LEGACY_CANVAS_SYNC_PATH)
  if (!legacyContent) return async () => ({ projects: local, changed: false })
  const parsed: unknown = JSON.parse(legacyContent)
  if (!Array.isArray(parsed)) throw new Error('Invalid legacy remote canvas data')
  const remoteProjects = uniqueSnapshotRows(parsed, 'id').map(normalizeRemoteCanvasProject)
  if (remoteProjects.some(project => project === null)) {
    throw new Error('Invalid legacy remote canvas project')
  }
  const normalizedRemoteProjects = remoteProjects.filter((project): project is CanvasProject => project !== null)
  // A legacy read must not publish an index before the whole domain is ready.
  return () => persistMergedCanvases(mode === 'replace' ? [] : local, normalizedRemoteProjects, store, current, local, mode === 'replace', beforeWrite)
}
