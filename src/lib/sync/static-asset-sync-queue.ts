'use client'

import { exists, lstat, readFile } from '@tauri-apps/plugin-fs'

import { updateTransfer, useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import { collectLocalMarkdownImagePaths } from '@/lib/markdown-media-path'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import useFileDeletionStore, { getFileDeletionRevision, isFileDeletionPending } from '@/stores/file-deletion'

import { fileSyncProofInvalidated, getFileSyncProof, getFileSyncProofKey } from './file-sync-proof'
import { streamLargeAsset, uploadWorkspaceAsset } from './guarded-workspace-upload'
import { syncQuotaDelay } from './sync-http-error'
import { isSyncHidden, syncInteractionDelay, syncReadLimit } from './sync-scheduling'
import { canResumeTransfer, mapSyncReads, recoveryDelay } from './sync-recovery'
import { isSyncConfigured } from './sync-manager'
import { prepareWorkspacePathUpload, waitForWorkspacePathWrites } from './workspace-path-moves'
import { getRemoteFileMetadata, recoverMissingImage, uploadLocalLibraryFile } from './remote-library'
import { normalizeRemoteVersion } from './remote-content-cache'
import { workspaceMoveHash } from './move-content'
import { getCurrentEditorWorkspaceRoot } from '@/lib/editor-deactivation'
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
  retryError?: unknown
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

export function hasPendingAssetUpload(path: string) {
  const key = getTaskKey(getCurrentWorkspaceKey(), normalizeRelativePath(path))
  return pendingTasks.has(key) || immediateUploads.has(key)
}

export async function isSafeWorkspaceFile(path: string, options?: { allowMissing?: boolean; directory?: boolean }): Promise<boolean> {
  const segments = path.split('/').filter(Boolean)

  for (let index = 1; index <= segments.length; index += 1) {
    const candidate = segments.slice(0, index).join('/')
    const pathOptions = await getFilePathOptions(candidate)
    const candidateExists = pathOptions.baseDir
      ? await exists(pathOptions.path, { baseDir: pathOptions.baseDir })
      : await exists(pathOptions.path)
    if (!candidateExists) return options?.allowMissing === true

    const info = pathOptions.baseDir
      ? await lstat(pathOptions.path, { baseDir: pathOptions.baseDir })
      : await lstat(pathOptions.path)
    if (info.isSymlink) return false
    if (index < segments.length && !info.isDirectory) return false
    if (index === segments.length && !(options?.directory ? info.isDirectory : info.isFile)) return false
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
    || pendingTasks.size === 0 || isSyncHidden()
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
  }, Math.max(0, earliestDueAt - Date.now(), syncInteractionDelay(),
    syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)))
}

export async function repairMissingImage(path: string, current: () => boolean) {
  if (!isEligibleStaticImagePath(path) || !validSyncPath(path) || !useArticleStore.getState().syncStaticAssets
    || !current() || isFileDeletionPending(path) || getFileDeletionRevision(path)) return false
  const options = await getFilePathOptions(path)
  if (await exists(options.path, { baseDir: options.baseDir })) return false
  const platform = useSettingStore.getState().primaryBackupMethod
  const key = await getFileSyncProofKey(path, platform)
  if (!key || await fileSyncProofInvalidated(key)) return false
  const allowed = () => current() && !getFileDeletionRevision(path) && !isFileDeletionPending(path)
    && useArticleStore.getState().syncStaticAssets && useSettingStore.getState().primaryBackupMethod === platform
  if (!allowed()) return false
  return recoverMissingImage(path, allowed)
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

  if (await repairMissingImage(task.path, isTaskCurrent)) return isTaskCurrent()
  return withStaticAssetSyncLock(task.path, async () => {
    await prepareWorkspacePathUpload(task.path)
    // Link rewrites can reference the same image from many notes. Reuse a
    // receipt only when both local content and the current remote version match.
    const key = await getFileSyncProofKey(task.path, provider)
    const proof = key && await getFileSyncProof(key)
    if (key && proof && proof.version && normalizeRemoteVersion(proof.version) && proof.version !== 'uploaded'
      && (provider !== 'webdav' || proof.version.startsWith('"')) && isTaskCurrent()
      && await isSafeWorkspaceFile(task.path)) {
      const version = (await getRemoteFileMetadata(task.path, 'workspace', provider))?.version
      if (version === proof.version && isTaskCurrent()
        && await workspaceMoveHash(await getCurrentEditorWorkspaceRoot(), task.path).catch(() => null) === proof.hash
        && isTaskCurrent() && key === await getFileSyncProofKey(task.path, provider)) {
        const latest = await getFileSyncProof(key)
        if (latest?.hash === proof.hash && latest.version === version && isTaskCurrent()) {
          useArticleStore.getState().markFileRemote(task.path, version)
          return true
        }
      }
    }
    const streamed = await streamLargeAsset(task.path, provider, isTaskCurrent)
    if (streamed) {
      if (!isTaskCurrent()) return false
      useArticleStore.getState().markFileRemote(task.path, streamed)
      return true
    }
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

async function drainPendingTasks(force: boolean, paths?: ReadonlySet<string>, background = false): Promise<void> {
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
  for (const task of pendingTasks.values()) {
    if (task.workspaceKey === workspaceKey && (!paths || paths.has(task.path)) && (force || task.dueAt <= now)) {
      tasks.push(task)
      if (!force && tasks.length >= 8 * syncReadLimit(3)) break
    }
  }

  // Keep waiting items visible to move/deletion guards and re-check their
  // identity at dispatch. A newer notification owns the path immediately.
  const sizes = new Map<StaticAssetTask, number>()
  if (tasks.length > 1) await mapSyncReads(tasks, async task => {
    try {
      const options = await getFilePathOptions(task.path)
      sizes.set(task, (await lstat(options.path, { baseDir: options.baseDir })).size)
    } catch { /* The guarded transfer handles missing files and repairs. */ }
  })
  tasks.sort((a, b) => (sizes.get(a) ?? Infinity) - (sizes.get(b) ?? Infinity))
  for (const task of tasks) {
    if (task.workspaceKey !== getCurrentWorkspaceKey() || provider !== useSettingStore.getState().primaryBackupMethod) return
    if (!useArticleStore.getState().syncStaticAssets || workspaceSwitchPauseDepth || useSyncActivity.getState().offline) return
    if (!force && (isSyncHidden() || syncInteractionDelay())) return
    const wait = syncQuotaDelay(provider, true)
    if (wait) {
      if (force) throw new Error('HTTP 429 Retry-After: ' + Math.ceil(wait / 1000))
      return
    }
    const key = getTaskKey(task.workspaceKey, task.path)
    if (pendingTasks.get(key) !== task) continue
    pendingTasks.delete(key)
    const { scope, files } = useSyncActivity.getState()
    const item = files.get(task.path)
    if (item?.action !== 'asset' || task.epoch !== syncEpoch || !scope || isFileDeletionPending(task.path, task.workspaceKey)
      || useSyncActivity.getState().deferred.has(item)) continue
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
      const transient = canResumeTransfer(error)
      if ((!force && attempts < MAX_UPLOAD_ATTEMPTS) || (transient && (!force || background))) {
        updateTransfer(task.path, 'asset', 'queued')
        pendingTasks.set(taskKey, {
          ...task,
          attempts,
          retryError: transient ? error : undefined,
          dueAt: Date.now() + Math.max(delay, transient ? recoveryDelay(error, task.attempts) : 1000),
        })
      } else {
        updateTransfer(task.path, 'asset', 'failed', error)
        console.error(`[StaticAssetSyncQueue] Failed to upload ${task.path}:`, error)
      }
    }
  }
}

// A rename can emit a create event before its new receipt is durable. Wait
// for the serialized move and compare actual bytes, never suppress by time.
const watcherChecks = new Map<string, symbol>()
let watcherTail = Promise.resolve()
export async function enqueueWatchedStaticAsset(path: string) {
  if (!isEligibleStaticImagePath(path) || !useArticleStore.getState().syncStaticAssets) return
  const platform = useSettingStore.getState().primaryBackupMethod
  if (platform === 'local' || platform === 'selfHosted' || useSyncActivity.getState().managedFolder) return
  const source = captureStaticAssetSyncSource()
  const revision = getFileDeletionRevision(path, source.workspaceKey)
  const key = getTaskKey(source.workspaceKey, path)
  const token = Symbol()
  watcherChecks.set(key, token)
  const { scope } = useSyncActivity.getState()
  const current = () => watcherChecks.get(key) === token && isSourceCurrent(source)
    && useSettingStore.getState().primaryBackupMethod === platform && useArticleStore.getState().syncStaticAssets
    && useSyncActivity.getState().scope === scope && !isFileDeletionPending(path, source.workspaceKey)
    && revision === getFileDeletionRevision(path, source.workspaceKey)
  // A folder rename can produce hundreds of create notifications at once.
  // Queue lightweight tokens, never hundreds of simultaneous disk readers.
  const check = watcherTail.then(async () => {
    if (!current()) return
    await waitForWorkspacePathWrites()
    if (!current() || !await isSafeWorkspaceFile(path).catch(() => false)) return
    try {
      const proofKey = scope && await getFileSyncProofKey(path, platform)
      const proof = proofKey && await getFileSyncProof(proofKey)
      if (proofKey && proof && proof.version && current()
        && proof.hash === await workspaceMoveHash(await getCurrentEditorWorkspaceRoot(), path)
        && current() && proofKey === await getFileSyncProofKey(path, platform)) {
        const latest = await getFileSyncProof(proofKey)
        if (latest?.hash === proof.hash && latest.version === proof.version) return
      }
    } catch { /* Missing evidence falls through to the guarded upload queue. */ }
    if (current() && await isSafeWorkspaceFile(path).catch(() => false) && current()) enqueueStaticAssetSync(path, source)
  })
  watcherTail = check.catch(() => undefined)
  try {
    await check
  } finally {
    if (watcherChecks.get(key) === token) watcherChecks.delete(key)
  }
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

export async function syncReferencedAssets(
  path: string, content: string | undefined, background = false,
  folderAssets?: ReadonlyMap<string, 'handled' | 'failed'>,
) {
  if (content === undefined || !useArticleStore.getState().syncStaticAssets) return 0
  const paths = [...new Set(collectLocalMarkdownImagePaths(content, path))].filter(asset => {
    const state = folderAssets?.get(asset)
    if (state === 'failed') throw new Error('Attachment unavailable: ' + asset)
    return state !== 'handled'
  })
  if (!paths.length) return 0
  for (const asset of paths) {
    const waiting = pendingTasks.get(getTaskKey(getCurrentWorkspaceKey(), normalizeRelativePath(asset)))
    if (background && waiting?.epoch === syncEpoch && waiting.retryError && waiting.dueAt > Date.now()) throw waiting.retryError
    const item = useSyncActivity.getState().files.get(asset)
    if (!waiting && !(item?.action === 'asset' && item.phase === 'syncing')) enqueueStaticAssetSync(asset)
  }
  await flushPendingStaticAssetSync({ force: true, requireSuccess: true, paths, background })
  return paths.length
}

export async function flushPendingStaticAssetSync(
  options: { force?: boolean; paths?: string[]; requireSuccess?: boolean; background?: boolean } = {},
): Promise<void> {
  clearFlushTimer()

  while (activeFlush) {
    await activeFlush
    if (!options.force) return
  }

  const selected = options.paths && new Set(options.paths.map(normalizeRelativePath))
  const flush = (async () => {
    await drainPendingTasks(options.force === true, selected, options.background)
    const deferred = () => options.background && selected && [...selected].some(path =>
      pendingTasks.get(getTaskKey(getCurrentWorkspaceKey(), path))?.retryError)
    if (deferred()) return
    // A delayed watcher event can supersede the transfer during readback.
    // Recheck once, without spinning while an attachment is being edited.
    if (options.requireSuccess && selected && [...selected].some(path =>
      pendingTasks.has(getTaskKey(getCurrentWorkspaceKey(), path)))) {
      await drainPendingTasks(true, selected, options.background)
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
      const pending = pendingTasks.get(getTaskKey(getCurrentWorkspaceKey(), normalized))
      if (options.background && pending?.retryError) throw pending.retryError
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

export function resumeStaticAssetSync() {
  if (!isSyncHidden()) scheduleNextFlush()
}

export function finishStaticAssetSyncWorkspaceSwitch(): void {
  workspaceSwitchPauseDepth = Math.max(0, workspaceSwitchPauseDepth - 1)
  scheduleNextFlush()
}
