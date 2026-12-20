'use client'

import { exists, lstat, readFile } from '@tauri-apps/plugin-fs'

import { updateTransfer, useSyncActivity } from '@/stores/sync-activity'
import { collectLocalMarkdownImagePaths } from '@/lib/markdown-media-path'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import useFileDeletionStore, { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'

import { fileSyncContentHash, getFileSyncProof, getFileSyncProofKey } from './file-sync-proof'
import { uploadWorkspaceAsset } from './guarded-workspace-upload'
import { isSyncConfigured } from './sync-manager'
import { prepareWorkspacePathUpload } from './workspace-path-moves'
import { uploadLocalLibraryFile } from './remote-library'
import { withStaticAssetSyncLock } from './static-asset-sync-origin'

const STATIC_IMAGE_PATH_PATTERN = /\.(?:jpe?g|png|gif|bmp|webp|svg)$/i
const MAX_UPLOAD_ATTEMPTS = 3

export type StaticAssetSyncSource = {
  workspaceKey: string
  epoch: number
}

type StaticAssetTask = {
  path: string
  workspaceKey: string
  epoch: number
  dueAt: number
  attempts: number
}

const pendingTasks = new Map<string, StaticAssetTask>()
const immediateUploads = new Map<string, Promise<string>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let activeFlush: Promise<void> | null = null
let workspaceSwitchPauseDepth = 0
let syncEpoch = 0

let watchingFileDeletions = false

function watchFileDeletions() {
  if (watchingFileDeletions) return
  watchingFileDeletions = true
  useFileDeletionStore.subscribe(state => {
    if (!state.progress) return
    for (const [key, task] of pendingTasks) {
      if (isFileDeletionPending(task.path, task.workspaceKey)) pendingTasks.delete(key)
    }
  })
}

function normalizeRelativePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/g, '')
    .replace(/\/{2,}/g, '/')
}

function normalizeWorkspaceKey(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/').replace(/\/+$/g, '')
  return /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase()
    : normalized
}

function getCurrentWorkspaceKey(): string {
  return normalizeWorkspaceKey(useSettingStore.getState().workspacePath)
}

export function captureStaticAssetSyncSource(): StaticAssetSyncSource {
  return {
    workspaceKey: getCurrentWorkspaceKey(),
    epoch: syncEpoch,
  }
}

function isSourceCurrent(source: StaticAssetSyncSource): boolean {
  return workspaceSwitchPauseDepth === 0
    && source.workspaceKey === getCurrentWorkspaceKey()
    && source.epoch === syncEpoch
}

function getTaskKey(workspaceKey: string, path: string): string {
  return `${workspaceKey}\0${path}`
}

function getAutoSyncDelay(): number {
  const value = useSettingStore.getState().autoSync
  if (!value || value === 'disabled') return 0

  const seconds = Number.parseInt(value, 10)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
}

function isEligibleStaticImagePath(path: string): boolean {
  return Boolean(path)
    && !path.startsWith('/')
    && !/^[a-zA-Z]:\//.test(path)
    && STATIC_IMAGE_PATH_PATTERN.test(path)
    && !path.split('/').some(part => part.startsWith('.'))
}

export async function isSafeWorkspaceFile(path: string): Promise<boolean> {
  const segments = path.split('/').filter(Boolean)

  for (let index = 1; index <= segments.length; index += 1) {
    const candidate = segments.slice(0, index).join('/')
    const pathOptions = await getFilePathOptions(candidate)
    const candidateExists = pathOptions.baseDir
      ? await exists(pathOptions.path, { baseDir: pathOptions.baseDir })
      : await exists(pathOptions.path)
    if (!candidateExists) return false

    const info = pathOptions.baseDir
      ? await lstat(pathOptions.path, { baseDir: pathOptions.baseDir })
      : await lstat(pathOptions.path)
    if (info.isSymlink) return false
    if (index < segments.length && !info.isDirectory) return false
    if (index === segments.length && !info.isFile) return false
  }

  return segments.length > 0
}

async function readLocalBytes(path: string): Promise<Uint8Array | null> {
  if (!await isSafeWorkspaceFile(path)) return null

  const pathOptions = await getFilePathOptions(path)
  return pathOptions.baseDir
    ? await readFile(pathOptions.path, { baseDir: pathOptions.baseDir })
    : await readFile(pathOptions.path)
}

function clearFlushTimer(): void {
  if (!flushTimer) return
  clearTimeout(flushTimer)
  flushTimer = null
}

function scheduleNextFlush(): void {
  clearFlushTimer()

  const delay = getAutoSyncDelay()
  if (
    workspaceSwitchPauseDepth > 0
    || !delay
    || useSyncActivity.getState().offline
    || pendingTasks.size === 0
    || !useArticleStore.getState().syncStaticAssets
  ) {
    return
  }

  const workspaceKey = getCurrentWorkspaceKey()
  let earliestDueAt = Number.POSITIVE_INFINITY
  for (const task of pendingTasks.values()) {
    if (task.workspaceKey === workspaceKey) {
      earliestDueAt = Math.min(earliestDueAt, task.dueAt)
    }
  }
  if (!Number.isFinite(earliestDueAt)) return

  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushPendingStaticAssetSync()
  }, Math.max(0, earliestDueAt - Date.now()))
}

async function uploadChangedStaticAsset(task: StaticAssetTask, scope: string): Promise<boolean> {
  const provider = useSettingStore.getState().primaryBackupMethod
  const isTaskCurrent = () => (
    workspaceSwitchPauseDepth === 0
    && task.workspaceKey === getCurrentWorkspaceKey()
    && useSyncActivity.getState().scope === scope
    && task.epoch === syncEpoch
    && useArticleStore.getState().syncStaticAssets
    && !isFileDeletionPending(task.path, task.workspaceKey)
  )
  if (!isTaskCurrent()) return false

  const taskKey = getTaskKey(task.workspaceKey, task.path)
  const immediateUpload = immediateUploads.get(taskKey)
  if (immediateUpload) {
    try {
      await immediateUpload
    } catch {
      // The normal queue below retries an image when its immediate upload failed.
    }
  }

  return withStaticAssetSyncLock(task.path, async () => {
    await prepareWorkspacePathUpload(task.path)
    const localBytes = await readLocalBytes(task.path)
    if (!localBytes) throw new Error('Attachment unavailable')
    if (!isTaskCurrent()) return false
    const sha = await uploadWorkspaceAsset(task.path, localBytes, provider, isTaskCurrent)
    if (!isTaskCurrent()) return false
    if (isTaskCurrent()) {
      useArticleStore.getState().markFileRemote(task.path, sha)
    }
    return isTaskCurrent()
  })
}

async function drainPendingTasks(force: boolean, paths?: ReadonlySet<string>): Promise<void> {
  if (workspaceSwitchPauseDepth > 0 || useSyncActivity.getState().offline) return

  const articleState = useArticleStore.getState()
  if (!articleState.syncStaticAssets) {
    pendingTasks.clear()
    return
  }

  const delay = getAutoSyncDelay()
  if (!force && !delay) return

  const workspaceKey = getCurrentWorkspaceKey()
  const now = Date.now()

  for (const [key, task] of pendingTasks) {
    if (task.workspaceKey !== workspaceKey || task.epoch !== syncEpoch) {
      pendingTasks.delete(key)
    }
  }

  const hasReadyTask = Array.from(pendingTasks.values()).some(task => (
    task.workspaceKey === workspaceKey && (!paths || paths.has(task.path)) && (force || task.dueAt <= now)
  ))
  if (!hasReadyTask) return

  const provider = useSettingStore.getState().primaryBackupMethod
  if (provider === 'selfHosted' || provider === 'local') {
    for (const [key, task] of pendingTasks) {
      if (task.workspaceKey === workspaceKey) pendingTasks.delete(key)
    }
    return
  }
  if (!await isSyncConfigured()) {
    for (const task of pendingTasks.values()) {
      if (task.workspaceKey === workspaceKey && (!paths || paths.has(task.path)) && (force || task.dueAt <= now)) {
        task.dueAt = Number.POSITIVE_INFINITY
      }
    }
    return
  }

  const tasks: StaticAssetTask[] = []
  for (const [key, task] of pendingTasks) {
    if (task.workspaceKey === workspaceKey && (!paths || paths.has(task.path)) && (force || task.dueAt <= now)) {
      pendingTasks.delete(key)
      tasks.push(task)
    }
  }

  for (const task of tasks) {
    if (task.workspaceKey !== getCurrentWorkspaceKey()) return
    if (!useArticleStore.getState().syncStaticAssets) return

    const { scope, files } = useSyncActivity.getState()
    if (files.get(task.path)?.action !== 'asset' || task.epoch !== syncEpoch || !scope) continue
    const transfer = updateTransfer(task.path, 'asset', 'syncing')
    try {
      if (scope !== await getFileSyncProofKey('', useSettingStore.getState().primaryBackupMethod)
        || !await uploadChangedStaticAsset(task, scope)) throw new Error('SYNC_SWITCH_STALE')
      if (useSyncActivity.getState().files.get(task.path) === transfer) updateTransfer(task.path, 'asset', 'synced')
    } catch (error) {
      const attempts = task.attempts + 1
      const taskKey = getTaskKey(task.workspaceKey, task.path)
      if (!useArticleStore.getState().syncStaticAssets && useSyncActivity.getState().files.get(task.path) === transfer) {
        updateTransfer(task.path, 'asset', 'queued')
      }
      if (
        workspaceSwitchPauseDepth > 0
        || task.workspaceKey !== getCurrentWorkspaceKey()
        || task.epoch !== syncEpoch
        || !useArticleStore.getState().syncStaticAssets
        || isFileDeletionPending(task.path, task.workspaceKey)
      ) {
        continue
      }
      if (pendingTasks.has(taskKey) || useSyncActivity.getState().files.get(task.path) !== transfer) {
        continue
      }
      if (attempts < MAX_UPLOAD_ATTEMPTS && !force) {
        updateTransfer(task.path, 'asset', 'queued')
        pendingTasks.set(taskKey, {
          ...task,
          attempts,
          dueAt: Date.now() + Math.max(delay, 1000),
        })
      } else {
        updateTransfer(task.path, 'asset', 'failed', error)
        console.error(`[StaticAssetSyncQueue] Failed to upload ${task.path}:`, error)
      }
    }
  }
}

// A filesystem notification can arrive after a manual retry has already
// accepted these bytes. Only coalesce watcher echoes. Explicit retries still
// contact the provider even if local bytes match a previous transfer.
export async function enqueueWatchedStaticAsset(path: string) {
  if (!isEligibleStaticImagePath(path) || !useArticleStore.getState().syncStaticAssets) return
  const source = captureStaticAssetSyncSource()
  // A delayed rename/remove notification can arrive after deletion has finished.
  const revision = getFileDeletionRevision(path, source.workspaceKey)
  if (isFileDeletionPending(path, source.workspaceKey)
    || !await isSafeWorkspaceFile(path).catch(() => false)) return
  const { files, scope } = useSyncActivity.getState()
  const item = files.get(path)
  if (scope && item?.action === 'asset' && item.phase === 'synced') {
    try {
      const platform = useSettingStore.getState().primaryBackupMethod
      const key = await getFileSyncProofKey(path, platform)
      const proof = key && await getFileSyncProof(key)
      const bytes = proof && await readLocalBytes(path)
      if (proof && bytes && proof.hash === await fileSyncContentHash(bytes)) return
    } catch { /* Queue the usual guarded read if the local receipt is unavailable. */ }
    if (useSyncActivity.getState().scope !== scope || useSyncActivity.getState().files.get(path) !== item) return
  }
  if (revision === getFileDeletionRevision(path, source.workspaceKey)) enqueueStaticAssetSync(path, source)
}

export function enqueueStaticAssetSync(
  path: string,
  source = captureStaticAssetSyncSource(),
): void {
  watchFileDeletions()
  if (!isSourceCurrent(source)) return

  const normalizedPath = normalizeRelativePath(path)
  if (isFileDeletionPending(normalizedPath, source.workspaceKey)) return
  if (!isEligibleStaticImagePath(normalizedPath)) return
  if (!useArticleStore.getState().syncStaticAssets) return

  const workspaceKey = getCurrentWorkspaceKey()
  const delay = getAutoSyncDelay()
  const method = useSettingStore.getState().primaryBackupMethod
  if (method === 'selfHosted' || method === 'local' || useSyncActivity.getState().managedFolder) return
  updateTransfer(normalizedPath, 'asset', 'queued')
  pendingTasks.set(getTaskKey(workspaceKey, normalizedPath), {
    path: normalizedPath,
    workspaceKey,
    epoch: source.epoch,
    dueAt: Date.now() + delay,
    attempts: 0,
  })
  scheduleNextFlush()
}

export async function uploadStaticAssetNow(
  path: string,
  source = captureStaticAssetSyncSource(),
): Promise<string | undefined> {
  watchFileDeletions()
  if (!isSourceCurrent(source)) return undefined

  const normalizedPath = normalizeRelativePath(path)
  if (isFileDeletionPending(normalizedPath, source.workspaceKey)) return undefined
  if (!isEligibleStaticImagePath(normalizedPath)) return undefined

  const workspaceKey = source.workspaceKey
  const taskKey = getTaskKey(workspaceKey, normalizedPath)
  const existingUpload = immediateUploads.get(taskKey)
  if (existingUpload) return await existingUpload

  const upload = uploadLocalLibraryFile(normalizedPath).then(sha => {
    if (workspaceSwitchPauseDepth === 0 && workspaceKey === getCurrentWorkspaceKey()) {
      useArticleStore.getState().markFileRemote(normalizedPath, sha)
    }
    return sha
  })
  immediateUploads.set(taskKey, upload)

  try {
    return await upload
  } finally {
    if (immediateUploads.get(taskKey) === upload) {
      immediateUploads.delete(taskKey)
    }
  }
}

export async function syncReferencedAssets(path: string, content: string | undefined) {
  if (content === undefined || !useArticleStore.getState().syncStaticAssets) return 0
  const paths = collectLocalMarkdownImagePaths(content, path)
  if (!paths.length) return 0
  for (const asset of paths) enqueueStaticAssetSync(asset)
  await flushPendingStaticAssetSync({ force: true, requireSuccess: true, paths })
  return paths.length
}

export async function flushPendingStaticAssetSync(
  options: { force?: boolean; paths?: string[]; requireSuccess?: boolean } = {},
): Promise<void> {
  clearFlushTimer()

  while (activeFlush) {
    await activeFlush
    if (!options.force) return
  }

  const selected = options.paths && new Set(options.paths.map(normalizeRelativePath))
  const flush = (async () => {
    await drainPendingTasks(options.force === true, selected)
    // A delayed watcher event can supersede the transfer during readback.
    // Recheck once, without spinning while an attachment is being edited.
    if (options.requireSuccess && selected && [...selected].some(path =>
      pendingTasks.has(getTaskKey(getCurrentWorkspaceKey(), path)))) {
      await drainPendingTasks(true, selected)
    }
  })()
  activeFlush = flush
  try {
    await flush
  } catch (error) {
    if (options.requireSuccess) throw error
    console.error('[StaticAssetSyncQueue] Failed to flush pending images:', error)
  } finally {
    if (activeFlush === flush) activeFlush = null
    scheduleNextFlush()
  }
  if (options.requireSuccess && useArticleStore.getState().syncStaticAssets && !useSyncActivity.getState().managedFolder) {
    for (const path of options.paths ?? []) {
      const normalized = normalizeRelativePath(path)
      if (!isEligibleStaticImagePath(normalized)) continue
      const item = useSyncActivity.getState().files.get(normalized)
      if (item?.action !== 'asset' || item.phase !== 'synced') throw new Error('Attachment unavailable: ' + normalized)
    }
  }
}

export async function prepareStaticAssetSyncForWorkspaceSwitch(): Promise<void> {
  workspaceSwitchPauseDepth += 1
  syncEpoch += 1
  pendingTasks.clear()
  clearFlushTimer()

  const uploads = [
    ...(activeFlush ? [activeFlush] : []),
    ...immediateUploads.values(),
  ]
  if (uploads.length === 0) return

  await Promise.allSettled(uploads)
}

export function finishStaticAssetSyncWorkspaceSwitch(): void {
  workspaceSwitchPauseDepth = Math.max(0, workspaceSwitchPauseDepth - 1)
  scheduleNextFlush()
}
