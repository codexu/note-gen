'use client'

import { Store } from '@tauri-apps/plugin-store'
import { getCurrentEditorWorkspaceRoot, workspaceRootsReferToSameLocation } from '@/lib/editor-deactivation'
import { getFilePathOptions } from '@/lib/workspace'
import { normalizeRelativePath } from '@/lib/path'
import { readFile } from '@tauri-apps/plugin-fs'
import emitter, { type Events } from '@/lib/emitter'
import { setLocalRecordedSha, getLocalRecordedSha } from './auto-sync'
import { getSyncManager, isSyncConfigured } from './sync-manager'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import { clearTransfers, hasActiveLibraryTransfer, loadSyncActivity, recordSyncSuccess, resetSyncActivity, syncErrorText, updateLocalSave, updateTransfer, useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import useSyncStore from '@/stores/sync'
import useFileDeletionStore, { isFileDeletionPending } from '@/stores/file-deletion'
import { CloudFolderConfig } from '@/types/sync'
import { debugSyncPerf } from './remote-file'
import { buildSyncCommitMessage, generateGitSyncCommitMessage } from './commit-message'
import { decodeSyncText, isSyncTextPath, sameFileBytes } from './file-content'
import { getSyncMetadataKey } from './sync-context'
import { fileSyncContentHash, getFileSyncProof, invalidateFileSyncProofs, fileSyncProofInvalidated, captureFileSyncWorkspaceGuard, getFileSyncProofKey, recordFileSyncProof } from './file-sync-proof'
import { prepareWorkspacePathUpload, resumeWorkspacePathMoves } from './workspace-path-moves'
import { supportsCloudFolderWorkspace } from './cloud-folder'
import { captureWorkspaceRemoteWriteGuard } from './workspace-remote-write-guard'
import { readVersionedWorkspaceFile, uploadGuardedWorkspaceFile, streamLargeAsset } from './guarded-workspace-upload'
import { getRemoteFileMetadata } from './remote-library'
import { syncQuotaDelay } from './sync-http-error'
import { forgetInventory, inventoryCheckDelay, isSyncHidden, noteSyncInput, onSyncCatchUp, onSyncForeground, syncInteractionDelay } from './sync-scheduling'
import { canResumeTransfer, classifySyncFailure, recoveryDelay } from './sync-recovery'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { RemoteNoteWatch } from './remote-note-watch'
import { isSyncStaleError, readSyncStaleDetails } from './sync-stale-error'
import { hasStrongWebDAVEtag } from './webdav'
import {
  enqueueStaticAssetSync,
  isSafeWorkspaceFile,
  finishStaticAssetSyncWorkspaceSwitch,
  resumeStaticAssetSync,
  syncReferencedAssets,
  prepareStaticAssetSyncForWorkspaceSwitch,
} from './static-asset-sync-queue'

type SyncProvider = 'gitee' | 'github' | 'gitlab' | 'gitea' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'

async function enqueueSelfHostedFile(path: string) {
  const { enqueueFileSnapshot } = await import('@/lib/self-hosted-sync/outbox')
  const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
  await enqueueFileSnapshot(path)
  void getSelfHostedSyncRuntime().wake('file:push-queue')
}

async function getCloudFolderWorkspaceConfig(): Promise<CloudFolderConfig | null> {
  const store = await Store.load('store.json')
  const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
  return config && supportsCloudFolderWorkspace(config) ? config : null
}

interface PushTask {
  path: string
  timestamp: number
  workspacePath: string
  generation: number
  retryAt?: number
  attempts?: number
  rateLimited?: boolean
}

function getPerfNow() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function roundMs(value: number) {
  return Math.round(value)
}

// 当前模块实例的监听器；跨热更新的清理由下方全局 dispose 回调负责。
let initialized = false
class SyncPushQueue {
  private queue: PushTask[] = []
  private retired = false
  private readonly ready: Promise<void>
  private isProcessing = false
  private restoration: Promise<void> = Promise.resolve()
  private subscriptions: Array<() => void> = []
  private flushPromise: Promise<void> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private editingPath = ''
  private leavingEditor?: { path: string; until: number }
  private generation = 0
  private workspaceSwitchPauseDepth = 0
  private pausedPaths = new Set<string>()
  private activePath: string | null = null
  private readonly WORKSPACE_SWITCH_WAIT_TIMEOUT = 3_000

  constructor(previousQueue: Promise<PushTask[]> = Promise.resolve([])) {
    const generation = this.generation
    this.ready = previousQueue.then(tasks => {
      if (generation !== this.generation || this.workspaceSwitchPauseDepth > 0) return
      const workspacePath = useSettingStore.getState().workspacePath
      const newer = new Set(this.queue.map(task => task.path))
      this.queue.push(...tasks
        .filter(task => task.workspacePath === workspacePath && !newer.has(task.path) && !isFileDeletionPending(task.path, workspacePath))
        .map(task => ({ ...task, generation })))
      if (this.queue.length) this.scheduleFlush()
    })
  }

  private get IDLE_THRESHOLD(): number {
    // 动态读取 autoSync 设置
    const state = useSettingStore.getState()
    if (!state) return 0
    if (state.primaryBackupMethod === 'local') return 0

    const { autoSync } = state

    if (!autoSync || autoSync === 'disabled') {
      return 0 // 禁用自动同步
    }
    return parseInt(autoSync, 10) * 1000
  }


  /**
   * 初始化监听器 - 只执行一次
   */
  init() {
    if (initialized || this.retired) return
    initialized = true
    const listen = <K extends keyof Events>(name: K, listener: (event: Events[K]) => void) => {
      emitter.on(name, listener)
      this.subscriptions.push(() => emitter.off(name, listener))
    }
    const input = () => {
      this.leavingEditor = undefined
      noteSyncInput()
      const task = this.queue.find(item => item.path === this.editingPath)
      if (task) task.timestamp = Date.now()
    }
    listen('editor-input', input)
    listen('article-opened', ({ path }) => {
      if (this.editingPath === path) return
      this.finishEditing(this.editingPath)
      this.editingPath = path
      this.scheduleFlush()
    })
    listen('editor-save-progress', ({ path, status }) => updateLocalSave(path, status))
    listen('editor-save-failed', ({ path }) => updateLocalSave(path, 'failed'))
    const flushOnHide = async () => {
      // The mobile editor may finish saving after visibilitychange or during
      // an earlier flush. Give those writes one attempt before suspension.
      if (this.flushPromise) await this.flushPromise
      if (isSyncHidden() && !this.retired && this.IDLE_THRESHOLD && !useSyncActivity.getState().offline
        && this.queue.some(task => this.readyAt(task) <= Date.now())) await this.flush()
    }
    listen('article-saved', event => {
      if (event.wikiUploadTracked) return
      this.addTask(event.path)
      if (isSyncHidden()) void flushOnHide().catch(error => console.warn('Sync queue paused', error))
    })
    listen('sync-push-completed', ({ path, success, superseded }) => {
      if (!success || superseded) return
      const { files, scope } = useSyncActivity.getState()
      if (files.get(path)?.phase === 'synced') {
        this.queue = this.queue.filter(task => task.path !== path)
      } else if (scope && !files.has(path)) {
        // Wiki uploads publish a completion event outside the file queue.
        recordSyncSuccess()
      }
    })
    listen('sync-pulled', ({ path }) => {
      const pending = useSyncActivity.getState().files.get(path)
      if (pending?.action === 'push' && pending.phase === 'queued') return
      this.queue = this.queue.filter(task => task.path !== path)
      updateTransfer(path, 'pull', 'synced')
    })
    const invalidate = (path: string) => {
      const { scope } = useSyncActivity.getState()
      if (scope) void invalidateFileSyncProofs(path, useSettingStore.getState().primaryBackupMethod, scope)
        .catch(error => console.warn('Failed to invalidate removed file receipt', error))
    }
    listen('editor-navigation-path-moved', ({ oldPath, newPath }) => {
      invalidate(oldPath)
      if (!validSyncPath(newPath)) {
        this.queue = this.queue.filter(task => task.path !== oldPath && !task.path.startsWith(oldPath + '/'))
        clearTransfers(oldPath)
        return
      }
      clearTransfers(oldPath, newPath)
      for (const task of this.queue) {
        if (task.path === oldPath || task.path.startsWith(oldPath + '/')) {
          task.path = newPath + task.path.slice(oldPath.length)
        }
      }
      if (this.IDLE_THRESHOLD) {
        for (const item of useSyncActivity.getState().files.values()) {
          if (item.phase !== 'queued' || (item.path !== newPath && !item.path.startsWith(newPath + '/'))) continue
          if (item.action === 'push') this.addTask(item.path)
          if (item.action === 'asset') enqueueStaticAssetSync(item.path)
        }
      }
    })
    listen('editor-navigation-path-deleted', ({ path, workspaceRoot }) => {
      // File manager closes tabs before attempting the remote delete. It
      // clears receipts and transfers itself once the delete has succeeded.
      if (isFileDeletionPending(path)) return
      const generation = this.generation
      const clear = () => {
        if (generation !== this.generation) return
        this.queue = this.queue.filter(task => task.path !== path && !task.path.startsWith(path + '/'))
        invalidate(path)
        clearTransfers(path)
      }
      if (!workspaceRoot) clear()
      else void getCurrentEditorWorkspaceRoot().then(root => {
        if (workspaceRootsReferToSameLocation(root, workspaceRoot)) clear()
      }).catch(() => undefined)
    })
    this.subscriptions.push(useFileDeletionStore.subscribe((state, previous) => {
      if (previous.progress && !state.progress && previous.workspacePath === useSettingStore.getState().workspacePath) {
        for (const item of useSyncActivity.getState().files.values()) {
          if (item.phase !== 'queued' || !previous.pendingPaths.some(root =>
            item.path === root || item.path.startsWith(root + '/'))) continue
          if (item.action === 'push') this.addTask(item.path)
          if (item.action === 'asset') enqueueStaticAssetSync(item.path)
        }
      }
      if (!state.progress) return
      this.queue = this.queue.filter(task => !isFileDeletionPending(task.path, task.workspacePath))
      for (const path of this.pausedPaths) {
        if (isFileDeletionPending(path)) this.pausedPaths.delete(path)
      }
    }))
    this.subscriptions.push(useSettingsHydrationStore.subscribe((state, previous) => {
      if (state.status === 'ready' && previous.status !== 'ready') this.restore()
    }), useSettingStore.subscribe((state, previous) => {
      if (state.primaryBackupMethod !== previous.primaryBackupMethod || state.workspacePath !== previous.workspacePath
        || state.githubCustomSyncRepo !== previous.githubCustomSyncRepo || state.giteeCustomSyncRepo !== previous.giteeCustomSyncRepo
        || state.gitlabCustomSyncRepo !== previous.gitlabCustomSyncRepo || state.giteaCustomSyncRepo !== previous.giteaCustomSyncRepo) {
        this.clear()
        resetSyncActivity(state.workspacePath === previous.workspacePath)
        this.restore()
      } else if (state.autoSync !== previous.autoSync && this.IDLE_THRESHOLD) this.resume()
    }))
    void Store.load('store.json').then(store => store.onChange(key => {
      if (key === 'platformSwitchRecovery') {
        this.requestRemoteCheck()
        return
      }
      if (key === 'syncStaticAssets') {
        if (this.IDLE_THRESHOLD) {
          for (const item of useSyncActivity.getState().files.values()) {
            if (item.action === 'asset' && item.phase === 'queued') enqueueStaticAssetSync(item.path)
          }
        }
        return
      }
      if (!/^(?:primaryBackupMethod|workspacePath|(?:webdav|s3|cloudFolder)SyncConfig|(?:github|gitee|gitea|gitlab)(?:Username|CustomSyncRepo|InstanceType|CustomUrl|Branch)|gitlab_.+_project_id)$/.test(key)) return
      void this.refreshTarget().catch(() => useSyncActivity.setState({ storageError: true }))
    })).then(unlisten => {
      if (this.retired) unlisten()
      else this.subscriptions.push(unlisten)
    }).catch(() => useSyncActivity.setState({ storageError: true }))
    if (typeof window !== 'undefined') {
      const network = () => {
        useSyncActivity.setState({ offline: !navigator.onLine })
        if (navigator.onLine) {
          if (this.IDLE_THRESHOLD) resumeWorkspacePathMoves()
          this.resume()
        }
      }
      useSyncActivity.setState({ offline: !navigator.onLine })
      const visibility = () => {
        if (isSyncHidden()) {
          if (this.debounceTimer) clearTimeout(this.debounceTimer)
          void flushOnHide().catch(error => console.warn('Sync queue paused', error))
        } else this.scheduleFlush()
      }
      this.subscriptions.push(onSyncForeground(() => {
        // Some WebViews miss connectivity changes while suspended.
        if (useSyncActivity.getState().offline !== !navigator.onLine) network()
        else if (this.IDLE_THRESHOLD && navigator.onLine !== false) {
          resumeWorkspacePathMoves()
          resumeStaticAssetSync()
        }
        this.scheduleFlush()
      }))
      document.addEventListener('input', input, true)
      document.addEventListener('visibilitychange', visibility)
      window.addEventListener('online', network)
      window.addEventListener('offline', network)
      this.subscriptions.push(() => {
        document.removeEventListener('input', input, true)
        document.removeEventListener('visibilitychange', visibility)
        window.removeEventListener('online', network)
        window.removeEventListener('offline', network)
      })
    }
    this.restore()
    if (typeof window !== 'undefined') {
      this.watchRemoteTree()
      void import('./sync-maintenance').then(({ startSyncMaintenance }) => {
        if (this.retired) return
        this.subscriptions.push(startSyncMaintenance(
          () => !this.retired && !this.workspaceSwitchPauseDepth && !this.isProcessing
            && this.IDLE_THRESHOLD > 0 && useSettingsHydrationStore.getState().status === 'ready',
          () => this.requestRemoteCheck(true),
        ))
      }).catch(() => console.warn('Background sync verification unavailable'))
    }
  }

  private wakeRemoteCheck?: (reviewDeletion?: boolean) => void
  private refreshListing?: (directory: string) => Promise<void>

  async refreshFiles(directory = '') {
    if (!this.refreshListing) return
    await this.refreshListing(directory)
  }

  requestRemoteCheck(reviewDeletion = false) {
    this.wakeRemoteCheck?.(reviewDeletion)
  }

  // Share one passive inventory with the file tree and background note pulls.
  private watchRemoteTree() {
    let watch: RemoteNoteWatch | undefined
    let running = false
    let wakePending = false
    let timer: ReturnType<typeof setTimeout>
    let sequence = 0
    let failures = 0
    let retryAt = 0
    let flight: Promise<number> | undefined
    let activeInventory: RemoteNoteWatch | undefined
    const manual = new Map<string, Promise<void>>()
    let fresh = true
    const check = async (directory?: string): Promise<number> => {
      const explicit = directory !== undefined
      const generation = this.generation
      const settings = useSettingStore.getState()
      const platform = settings.primaryBackupMethod
      const { scope, offline, managedFolder } = useSyncActivity.getState()
      const ownsScope = () => !this.retired && generation === this.generation && !this.workspaceSwitchPauseDepth
        && useSyncActivity.getState().scope === scope && useSettingStore.getState().primaryBackupMethod === platform
      const enabled = () => ownsScope() && !isSyncHidden() && this.IDLE_THRESHOLD > 0
        && useSettingStore.getState().autoPullOnOpen && !useSyncActivity.getState().offline
        && !useSyncActivity.getState().managedFolder
      if (platform === 'local' || platform === 'selfHosted' || managedFolder) return 60_000
      if (offline || !ownsScope() || isSyncHidden() || useSettingsHydrationStore.getState().status !== 'ready') {
        if (explicit) throw new Error('SYNC_LOCAL_BUSY')
        return 60_000
      }
      const quota = Math.max(retryAt - Date.now(), syncQuotaDelay(platform, explicit))
      if (quota > 0) {
        if (explicit) throw new Error('HTTP 429 Retry-After: ' + Math.ceil(quota / 1000))
        return quota
      }
      if (!explicit && !enabled()) return 60_000
      if (!explicit && (this.isProcessing || this.queue.some(task => this.readyAt(task) <= Date.now()) || syncInteractionDelay())) {
        return syncInteractionDelay() || 1_000
      }
      const { default: articles } = await import('@/stores/article')
      if (!ownsScope()) return 1_000
      const { loading, storageError } = useSyncActivity.getState()
      const canPull = enabled() && !!scope && !loading && !storageError && !hasActiveLibraryTransfer()
        && !articles.getState().fileTreeLoading && await getSyncManager().automaticPullEnabled()
      if (!canPull || !scope || !enabled()) {
        // A pull gesture can still reload the visible listing with auto-pull
        // disabled. It must not turn on background writes or advance receipts.
        if (explicit && ownsScope()) await articles.getState().loadRemoteSyncFiles(undefined, directory)
        return loading || hasActiveLibraryTransfer() || articles.getState().fileTreeLoading ? 1_000 : 60_000
      }
      const inventory: RemoteNoteWatch = watch?.scope === scope ? watch : await RemoteNoteWatch.load(scope)
      if (!enabled()) return 1_000
      watch = inventory
      const resume = !explicit && !fresh && inventory.resumeBatch()
      fresh = false
      if (!resume) inventory.beginPass(directory)
      activeInventory = inventory
      try {
        if (!resume) await articles.getState().loadRemoteSyncFiles(undefined, directory, inventory)
        await inventory.reconcile(platform, () => enabled() && watch === inventory && !this.isProcessing
          && !syncInteractionDelay() && !hasActiveLibraryTransfer() && !articles.getState().fileTreeLoading)
      } finally {
        await inventory.save(() => ownsScope() && watch === inventory)
      }
      if (!ownsScope()) return 1_000
      if (explicit && !inventory.checked) throw new Error('SYNC_LOCAL_BUSY')
      if (explicit && directory && !inventory.hasListed(directory) && platform !== 's3' && platform !== 'cloudFolder') {
        await articles.getState().loadRemoteSyncFiles(undefined, directory)
      }
      failures = retryAt = 0
      return !inventory.checked ? syncInteractionDelay() || 3_000
        : inventoryCheckDelay(platform === 's3' || platform === 'cloudFolder', inventory.continueBatch || inventory.directoriesDue)
    }
    const schedule = (delay: number): void => {
      clearTimeout(timer)
      const token = ++sequence
      if (this.retired || isSyncHidden()) return
      timer = setTimeout(() => {
        if (token !== sequence || this.retired) return
        void run().catch(() => { /* The next attempt has already been scheduled. */ })
      }, Math.max(delay, retryAt - Date.now()))
    }
    const run = (directory?: string): Promise<number> => {
      if (flight) return flight
      activeInventory = undefined
      clearTimeout(timer)
      let next = 60_000
      running = true
      flight = check(directory).then(delay => {
        next = delay
        return delay
      }, error => {
        next = canResumeTransfer(error) ? recoveryDelay(error, failures++) : 300_000
        if (classifySyncFailure(error) === 'rate-limit') retryAt = Date.now() + next
        throw error
      }).finally(() => {
        running = false
        flight = undefined
        if (!this.retired) schedule(wakePending ? 200 : next)
        wakePending = false
      })
      return flight
    }
    const wake = () => {
      fresh = true
      if (running) wakePending = true
      else schedule(200)
    }
    this.refreshListing = directory => {
      const generation = this.generation
      const key = JSON.stringify([generation, directory])
      const pending = manual.get(key)
      if (pending) return pending
      const refresh = async () => {
        while (flight) {
          // Reloading the local tree can invalidate a listing that has already
          // been applied. Only join results published after this request.
          const alreadyListed = activeInventory?.hasListed(directory)
          await flight
          if (!alreadyListed && watch === activeInventory && watch?.hasListed(directory)) return
        }
        if (!this.retired && generation === this.generation) await run(directory)
      }
      const promise = refresh().finally(() => {
        if (manual.get(key) === promise) manual.delete(key)
      })
      manual.set(key, promise)
      return promise
    }
    this.wakeRemoteCheck = reviewDeletion => {
      if (reviewDeletion) watch?.requestDeletionReview()
      wake()
    }
    window.addEventListener('online', wake)
    const catchUp = () => {
      const provider = useSettingStore.getState().primaryBackupMethod
      if (!running && provider !== 's3' && provider !== 'cloudFolder' && provider !== 'webdav') wake()
    }
    this.subscriptions.push(onSyncForeground(wake), onSyncCatchUp(catchUp), useSyncActivity.subscribe((state, previous) => {
      if (state.scope === previous.scope) {
        if (previous.libraryTransfers !== state.libraryTransfers && hasActiveLibraryTransfer(previous) && !hasActiveLibraryTransfer(state)) wake()
        const last = state.history[0]
        if (previous.history !== state.history && last?.action === 'push' && last.phase === 'conflict' && !last.error) {
          this.requestRemoteCheck(true)
        }
        if (watch?.hasPendingPaths && previous.remoteUpdates.size && !state.remoteUpdates.size) wake()
        else if (watch && previous.history !== state.history && last?.action === 'pull' && last.phase === 'synced'
          && (watch.hasPendingPaths || watch.awaitingPull(last.path))) wake()
        return
      }
      watch = undefined
      forgetInventory()
      if (state.scope) wake()
    }), useSettingStore.subscribe((state, previous) => {
      if (state.primaryBackupMethod !== previous.primaryBackupMethod || state.workspacePath !== previous.workspacePath
        || state.autoSync !== previous.autoSync || state.autoPullOnOpen !== previous.autoPullOnOpen) {
        failures = retryAt = 0
        wake()
      }
    }), () => {
      this.wakeRemoteCheck = undefined
      this.refreshListing = undefined
      forgetInventory()
      sequence++
      clearTimeout(timer)
      window.removeEventListener('online', wake)
    })
    wake()
  }

  private async refreshTarget() {
    if (this.retired || this.workspaceSwitchPauseDepth || useSettingsHydrationStore.getState().status !== 'ready') return
    const generation = this.generation
    const method = useSettingStore.getState().primaryBackupMethod
    if (method === 'local' || method === 'selfHosted') return
    await this.restoration
    const scope = await getFileSyncProofKey('', method)
    if (this.retired || generation !== this.generation) return
    if (scope === useSyncActivity.getState().scope && (method !== 'cloudFolder' || scope)) return
    this.clear()
    resetSyncActivity(true)
    this.restore()
  }

  private restore() {
    if (this.retired || this.workspaceSwitchPauseDepth || useSettingsHydrationStore.getState().status !== 'ready') return
    const method = useSettingStore.getState().primaryBackupMethod
    if (method === 'local' || method === 'selfHosted') return
    const generation = this.generation
    useSyncActivity.setState({ loading: true })
    this.restoration = this.ready.then(async () => {
      const scope = await getFileSyncProofKey('', method)
      if (generation !== this.generation || this.retired) return
      if (!scope) {
        if (method === 'cloudFolder') {
          const config = await (await Store.load('store.json')).get<CloudFolderConfig>('cloudFolderSyncConfig')
          if (config?.path && !supportsCloudFolderWorkspace(config) && generation === this.generation) {
            this.queue = []
            useSyncActivity.setState({ managedFolder: true, files: new Map(), history: [] })
          }
        }
        return
      }
      if (scope !== useSyncActivity.getState().scope) {
        try {
          await loadSyncActivity(scope)
        } catch {
          if (generation !== this.generation || this.retired) return
          useSyncActivity.setState({ scope, storageError: true })
        }
      }
      if (generation === this.generation) this.resume()
    }).catch(() => {
      if (generation === this.generation) useSyncActivity.setState({ storageError: true })
    }).finally(() => {
      if (generation === this.generation && !this.retired) useSyncActivity.setState({ loading: false })
    })
  }

  private resume() {
    if (this.retired || this.workspaceSwitchPauseDepth || !this.IDLE_THRESHOLD || useSyncActivity.getState().offline) return
    for (const item of useSyncActivity.getState().files.values()) {
      if (useSyncActivity.getState().deferred.has(item)) continue
      if (item.phase !== 'queued' && !(item.phase === 'failed' && canResumeTransfer(item.error))) continue
      if (item.action === 'asset') enqueueStaticAssetSync(item.path)
      if (item.action === 'push') {
        const existing = this.queue.find(task => task.path === item.path)
        if (!existing) this.addTask(item.path)
        else if (!existing.rateLimited) existing.retryAt = undefined
      }
    }
    if (this.queue.length) this.scheduleFlush()
  }

  /**
   * 添加任务到队列 - 每个文件只保留最新的任务
   * 只重置当前文件的自动同步等待时间。
   */
  addTask(path: string) {
    if (this.retired) return
    const normalizedPath = normalizeRelativePath(path)
    if (!validSyncPath(normalizedPath)) return
    if (isFileDeletionPending(normalizedPath)) return
    if (this.workspaceSwitchPauseDepth > 0) { this.pausedPaths.add(normalizedPath); return }
    const method = useSettingStore.getState().primaryBackupMethod
    if (method === 'local' || useSyncActivity.getState().managedFolder) return
    if (method !== 'selfHosted') {
      if (useSyncActivity.getState().files.get(normalizedPath)?.phase === 'conflict') return
      updateTransfer(normalizedPath, 'push', 'queued')
    }

    const now = Date.now()
    const waiting = this.queue.find(task => task.path === normalizedPath && task.rateLimited)
    const task: PushTask = {
      retryAt: waiting?.retryAt, attempts: waiting?.attempts, rateLimited: waiting?.rateLimited,
      path: normalizedPath,
      timestamp: this.leavingEditor?.path === normalizedPath && this.leavingEditor.until > now ? 0 : now,
      workspacePath: useSettingStore.getState().workspacePath,
      generation: this.generation,
    }

    // AI may save several Wiki Markdown files in one batch. Deduplicate only
    // this file so another note's pending upload is never discarded.
    this.queue = this.queue.filter(pending => pending.path !== normalizedPath || pending.workspacePath !== task.workspacePath)
    this.queue.push(task)
    if (this.isProcessing) return

    // 设置防抖定时器
    this.scheduleFlush()
  }

  /**
   * 手动重试仍走正常推送和冲突检查，即使关闭自动同步也可执行。
   */
  async retry(paths: string[]): Promise<void> {
    const generation = this.generation
    await this.restoration
    while (this.flushPromise) await this.flushPromise
    if (this.retired || this.workspaceSwitchPauseDepth || generation !== this.generation) return
    const selected = new Set(paths.map(normalizeRelativePath).filter(Boolean))
    for (const path of selected) this.addTask(path)
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    await this.flush(selected)
  }

  finishEditing(path: string) {
    if (!path || this.retired || !this.IDLE_THRESHOLD) return
    // Serialization can finish after blur. Prioritize this saved path only,
    // keeping the existing retry, conflict, save and workspace gates.
    this.leavingEditor = { path, until: Date.now() + 5_000 }
    for (const task of this.queue) if (task.path === path) task.timestamp = 0
    this.scheduleFlush()
  }

  private readyAt(task: PushTask) {
    const idle = isSyncHidden() || !task.timestamp ? 0 : task.timestamp + this.IDLE_THRESHOLD
    const typing = task.timestamp && !isSyncHidden() && task.path === this.editingPath && syncInteractionDelay()
    const hardLimit = syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)
    return Math.max(task.retryAt ?? 0, idle, typing ? Date.now() + typing : 0, hardLimit ? Date.now() + hardLimit : 0)
  }

  private scheduleFlush() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    if (this.retired || this.workspaceSwitchPauseDepth || !this.IDLE_THRESHOLD || isSyncHidden()
      || useSyncActivity.getState().offline || !this.queue.length || this.flushPromise) return
    const due = this.queue.reduce((time, task) => Math.min(time, this.readyAt(task)), Infinity)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.IDLE_THRESHOLD || this.retired || useSyncActivity.getState().offline) return
      void this.flush().catch(error => console.warn('Sync queue paused', error))
    }, Math.max(0, due - Date.now()))
  }

  private async flush(selected?: Set<string>): Promise<void> {
    if (this.flushPromise) return this.flushPromise
    this.flushPromise = this.flushBatch(selected).finally(() => {
      this.flushPromise = null
      if (this.queue.length) this.scheduleFlush()
    })
    return this.flushPromise
  }

  private async flushBatch(selected?: Set<string>): Promise<void> {
    const generation = this.generation
    await this.ready
    await this.restoration
    if (this.retired || this.workspaceSwitchPauseDepth || generation !== this.generation || !this.queue.length) return
    const method = useSettingStore.getState().primaryBackupMethod
    if (method !== 'selfHosted') {
      if (useSyncActivity.getState().offline) return
      if (!await isSyncConfigured()) {
        if (generation === this.generation) this.queue = []
        return
      }
      const scope = await getFileSyncProofKey('', method).catch(() => null)
      if (generation !== this.generation) return
      if (!scope) {
        this.queue = []
        useSyncActivity.setState({ storageError: true })
        return
      }
      if (scope !== useSyncActivity.getState().scope) {
        this.clear()
        resetSyncActivity(true)
        this.restore()
        return
      }
    }
    const articles = selected ? undefined : (await import('@/stores/article')).default
    if (generation !== this.generation) return
    // Leave unrelated work in place, including while automatic sync is off.
    const batch = this.queue.filter(task => selected ? selected.has(task.path) : this.readyAt(task) <= Date.now())
      .sort((left, right) => Number(right.path === this.editingPath) - Number(left.path === this.editingPath)
        || Number(isSyncTextPath(right.path)) - Number(isSyncTextPath(left.path)) || left.timestamp - right.timestamp)
    for (const task of batch) {
      if (this.retired || (!selected && !this.IDLE_THRESHOLD)) break
      if (!this.isTaskCurrent(task)) {
        this.queue = this.queue.filter(item => item !== task)
        continue
      }
      if (method !== 'selfHosted' && useSyncActivity.getState().offline) break
      if (!selected && this.readyAt(task) > Date.now()) continue
      if (!selected && useSyncActivity.getState().saves.get(task.path) === 'saving') {
        task.retryAt = Date.now() + 500
        continue
      }
      if (articles?.getState().aiGeneratingFilePath === task.path) {
        task.retryAt = Date.now() + 2_500
        continue
      }
      const index = this.queue.indexOf(task)
      if (index < 0) continue
      this.queue.splice(index, 1)
      const { path } = task
      const activity = useSyncActivity.getState()
      if (method !== 'selfHosted' && (activity.files.get(path)?.phase === 'conflict' || activity.files.get(path)?.phase === 'synced'
        || activity.saves.get(path) === 'failed' || activity.saves.get(path) === 'saving')) continue
      this.isProcessing = true
      this.activePath = path
      const transfer = method === 'selfHosted' ? null : updateTransfer(path, 'push', 'syncing')
      if (transfer) emitter.emit('sync-push-started', { path })
      let result: { success: boolean; sha?: string; conflict?: boolean; error?: string; reviewDeletion?: boolean }
      try {
        if (!await isSafeWorkspaceFile(path)) throw new Error('Local file unavailable')
        result = this.isTaskCurrent(task) ? await this.pushToRemote(path, task, !selected) : { success: false }
      } catch (error) {
        result = { success: false, error: syncErrorText(error) }
      } finally {
        this.isProcessing = false
        this.activePath = null
      }
      if (!transfer) continue
      if (!this.isTaskCurrent(task)) {
        if (generation === this.generation) emitter.emit('sync-push-completed', { path, success: false, superseded: true })
        continue
      }
      const state = useSyncActivity.getState()
      const superseded = state.files.get(path) !== transfer || state.saves.get(path) === 'saving' || state.saves.get(path) === 'failed'
      if (result.reviewDeletion && !superseded) {
        updateTransfer(path, 'pull', 'queued')
        this.requestRemoteCheck(true)
        emitter.emit('sync-push-completed', { path, success: false, superseded: true })
        continue
      }
      // Keep only the path. The next attempt re-reads the note and checks
      // remote changes before it can write, including after a lost response.
      if (!selected && !superseded && !result.success && !result.conflict && canResumeTransfer(result.error)) {
        const attempts = task.attempts ?? 0
        this.queue.push({
          ...task, attempts: attempts + 1, retryAt: Date.now() + recoveryDelay(result.error, attempts),
          rateLimited: classifySyncFailure(result.error) === 'rate-limit',
        })
        updateTransfer(path, 'push', 'queued')
        emitter.emit('sync-push-completed', { path, success: false, superseded: true })
        continue
      }
      if (state.files.get(path) === transfer || (result.conflict && state.files.get(path)?.phase === 'queued')) {
        updateTransfer(path, 'push', result.conflict ? 'conflict' : superseded || (!result.success && state.offline)
          ? 'queued' : result.success ? 'synced' : 'failed', result.error)
      }
      emitter.emit('sync-push-completed', { path, ...result, superseded })
    }
  }

  /**
   * 推送到远程仓库
   */
  private isTaskCurrent(task: PushTask) {
    return task.generation === this.generation
      && task.workspacePath === useSettingStore.getState().workspacePath
      && this.workspaceSwitchPauseDepth === 0
      && !isFileDeletionPending(task.path, task.workspacePath)
  }

  private async pushToRemote(path: string, task: PushTask, background: boolean): Promise<{ success: boolean; sha?: string; conflict?: boolean; error?: string; reviewDeletion?: boolean }> {
    const proofWorkspaceIsCurrent = captureFileSyncWorkspaceGuard()
    const proofIsCurrent = () => proofWorkspaceIsCurrent() && this.isTaskCurrent(task)
    const maxRetries = 3
    const syncStartedAt = getPerfNow()
    let previousPerfAt = syncStartedAt
    let providerForLog: SyncProvider | 'unknown' = 'unknown'
    const logPerf = (step: string, payload: Record<string, unknown> = {}) => {
      const now = getPerfNow()
      debugSyncPerf(`syncQueue.${step}`, {
        path,
        provider: providerForLog,
        stepMs: roundMs(now - previousPerfAt),
        totalMs: roundMs(now - syncStartedAt),
        ...payload,
      })
      previousPerfAt = now
    }

    if (!await isSyncConfigured()) {
      logPerf('skipped', { reason: 'sync-not-configured' })
      return { success: false }
    }
    await prepareWorkspacePathUpload(path)
    const taskSyncMetadataKey = await getSyncMetadataKey(path)
    let acceptedVersion = await getLocalRecordedSha(path, taskSyncMetadataKey)
    if (!this.isTaskCurrent(task)) return { success: false }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        if (!this.isTaskCurrent(task) || await getSyncMetadataKey(path) !== taskSyncMetadataKey) return { success: false }
        logPerf('startAttempt', {
          attempt,
          maxRetries,
        })
        const store = await Store.load('store.json')
        const provider = (await store.get<string>('primaryBackupMethod') || 'github') as SyncProvider
        providerForLog = provider
        if (provider !== useSettingStore.getState().primaryBackupMethod || !this.isTaskCurrent(task)) return { success: false }
        if (provider === 'selfHosted') {
          await enqueueSelfHostedFile(path)
          return { success: true }
        }
        const scope = useSyncActivity.getState().scope
        const articles = background ? (await import('@/stores/article')).default : undefined
        const assertScope = async (afterWrite = false) => {
          if (!afterWrite && articles?.getState().aiGeneratingFilePath === path) throw new Error('SYNC_LOCAL_BUSY')
          if (!scope || scope !== await getFileSyncProofKey('', provider) || !this.isTaskCurrent(task)
            || (!afterWrite && useSyncActivity.getState().files.get(path)?.phase !== 'syncing')) throw new Error('SYNC_SWITCH_STALE')
        }
        await assertScope()
        logPerf('loadConfig', { attempt, provider })

        if (!isSyncTextPath(path)) {
          const streamed = await streamLargeAsset(path, provider, () => proofIsCurrent()
            && useSyncActivity.getState().files.get(path)?.phase === 'syncing')
          if (streamed) return { success: true, sha: streamed }
        }
        // 从磁盘读取最新内容，确保上传的是本地最新内容
        const pathOptions = await getFilePathOptions(path)
        const content = pathOptions.baseDir
          ? await readFile(pathOptions.path, { baseDir: pathOptions.baseDir })
          : await readFile(pathOptions.path)
        const textContent = decodeSyncText(path, content)
        const proofKey = isSyncTextPath(path)
          ? await getFileSyncProofKey(path, provider).catch(() => null) : null
        logPerf('readLocalFile', {
          attempt,
          workspaceCustom: !pathOptions.baseDir,
          contentLength: content.length,
        })

        const referencedImages = await syncReferencedAssets(path, textContent, background)
        if (!this.isTaskCurrent(task)) return { success: false }
        logPerf('flushReferencedStaticAssets', {
          attempt,
          referencedImages,
        })

        // Version-recording failures must not fall through to another upload.
        let matchingVersion: string | undefined
        let observed: Awaited<ReturnType<typeof readVersionedWorkspaceFile>> | undefined
        if (background && provider !== 'cloudFolder' && proofKey && acceptedVersion && !await fileSyncProofInvalidated(proofKey)) {
          const proof = await getFileSyncProof(proofKey)
          const version = normalizeRemoteVersion(acceptedVersion)
          const git = provider !== 's3' && provider !== 'webdav'
          const unchanged = version && (proof?.version === acceptedVersion
            ? proof.hash === await fileSyncContentHash(content)
            : git && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(version) && await gitBlobVersion(content, version.length) === version)
          if (unchanged) {
            const remote = await getRemoteFileMetadata(path, 'workspace', provider)
            // A no-op save racing another device's deletion is not an edit.
            // Leave the actual deletion to the inventory's guarded receiver.
            if (!remote && /\.md$/i.test(path) && useSettingStore.getState().autoPullOnOpen
              && (await store.get<Record<string, string>>('syncedFileShas'))?.[taskSyncMetadataKey] === acceptedVersion) {
              await assertScope()
              return { success: false, reviewDeletion: true }
            }
            if (remote && normalizeRemoteVersion(remote.version) === version
              && (remote.size === undefined || remote.size === content.byteLength)
              && (provider !== 'webdav' || hasStrongWebDAVEtag(remote.version))) {
              await assertScope()
              if (proofIsCurrent() && proofKey === await getFileSyncProofKey(path, provider)) {
                return { success: true, sha: acceptedVersion }
              }
              return { success: false }
            }
          }
        }
        try {
          const remoteFile = await readVersionedWorkspaceFile(path, provider)
          observed = remoteFile
          const sameContent = sameFileBytes(remoteFile.content, content)
          logPerf('pullRemoteFile', {
            attempt,
            remoteLength: remoteFile.content.length,
            isSameContent: sameContent,
          })
          if (sameContent) matchingVersion = remoteFile.version
        } catch (remoteError) {
          if (background && canResumeTransfer(remoteError)) throw remoteError
          logPerf('pullRemoteFileFailed', {
            attempt,
            message: remoteError instanceof Error ? remoteError.message : String(remoteError),
          })
        }
        if (matchingVersion) {
          await assertScope()
          if (!this.isTaskCurrent(task) || await getSyncMetadataKey(path) !== taskSyncMetadataKey) return { success: false }
          await setLocalRecordedSha(path, matchingVersion, taskSyncMetadataKey)
          if (proofKey && proofIsCurrent() && proofKey === await getFileSyncProofKey(path, provider).catch(() => null)) {
            await recordFileSyncProof(proofKey, content, matchingVersion, proofIsCurrent, path)
              .catch(error => console.warn('Unable to record accepted upload:', error))
          }
          logPerf('completed', { attempt, skippedUpload: true, success: true, hasSha: true })
          return { success: true, sha: matchingVersion }
        }

        const needsCommitMessage = provider !== 's3' && provider !== 'webdav' && provider !== 'cloudFolder'
        const commitMessage = needsCommitMessage
          ? textContent === undefined
            ? buildSyncCommitMessage(path)
            : await generateGitSyncCommitMessage(path, textContent)
          : ''
        if (needsCommitMessage) {
          logPerf('generateCommitMessage', {
            attempt,
            messageLength: commitMessage.length,
            thinkingDisabled: true,
          })
        } else {
          logPerf('skipCommitMessage', {
            attempt,
            reason: 'provider-without-commits',
          })
        }

        if (!this.isTaskCurrent(task)) return { success: false }

        let success = false
        let uploadedSha: string | undefined

        if (proofKey && await fileSyncProofInvalidated(proofKey)) acceptedVersion = null
        const cloudConfig = provider === 'cloudFolder' ? await getCloudFolderWorkspaceConfig() : null
        if (provider === 'cloudFolder' && cloudConfig?.provider !== 'oneDrive') {
          if (!cloudConfig) throw new Error('Cloud folder is not configured')
          const { androidCloudFolderWorkspaceUpload } = await import('./cloud-folder')
          const guard = await captureWorkspaceRemoteWriteGuard(path, provider, true, content)
          const beforeWrite = async () => {
            await guard?.()
            await assertScope()
            const remote = await getRemoteFileMetadata(path, 'workspace', provider)
            if ((remote?.version ?? null) !== acceptedVersion) throw new Error('Remote version conflict')
          }
          if (/\.md$/i.test(path)) {
            uploadedSha = await uploadGuardedWorkspaceFile(path, content, provider, acceptedVersion, commitMessage, taskSyncMetadataKey, beforeWrite, observed)
          } else {
            const result = await androidCloudFolderWorkspaceUpload(cloudConfig, path, content, { version: acceptedVersion }, beforeWrite)
            uploadedSha = result.etag
          }
          success = true
        } else {
          const guard = await captureWorkspaceRemoteWriteGuard(path, provider, true, content)
          uploadedSha = await uploadGuardedWorkspaceFile(path, content, provider, acceptedVersion, commitMessage, taskSyncMetadataKey, async () => {
            await guard?.()
            await assertScope()
          }, observed)
          success = true
        }
        await assertScope(true)
        if (uploadedSha && this.isTaskCurrent(task)) {
          if (provider === 's3') useSyncStore.getState().updateS3FileEtag(path, uploadedSha)
          if (provider === 'webdav') useSyncStore.getState().updateWebDAVFileEtag(path, uploadedSha)
        }

        if (success) {
          if (!this.isTaskCurrent(task)) {
            return { success: false }
          }
          // 推送成功后，保存远程 SHA 到本地 store
          if (uploadedSha) {
            await setLocalRecordedSha(path, uploadedSha, taskSyncMetadataKey)
            if (proofKey && proofIsCurrent() && proofKey === await getFileSyncProofKey(path, provider).catch(() => null)) {
              await recordFileSyncProof(proofKey, content, uploadedSha, proofIsCurrent, path)
                .catch(error => console.warn('Unable to record accepted upload:', error))
            }
            logPerf('recordLocalSha', {
              attempt,
              hasSha: true,
            })
          }
          logPerf('completed', {
            attempt,
            success: true,
            hasSha: Boolean(uploadedSha),
          })
          return { success: true, sha: uploadedSha }
        } else {
          // 上传失败（result 为空或无效）
          logPerf('completed', {
            attempt,
            success: false,
            reason: 'empty-upload-result',
          })
          return { success: false }
        }
      } catch (error) {
        if (!this.isTaskCurrent(task)) return { success: false }
        const errorRecord = error && typeof error === 'object' ? error as Record<string, unknown> : undefined
        const errorMessage = typeof errorRecord?.message === 'string' ? errorRecord.message : String(error)
        const errorStatus = typeof errorRecord?.status === 'number' ? errorRecord.status : 0
        logPerf('failedAttempt', {
          attempt,
          message: errorMessage,
          status: errorStatus,
        })
        if (background && canResumeTransfer(error)) {
          const prefix = errorStatus ? `HTTP ${errorStatus}: ` : ''
          return { success: false, error: prefix + syncErrorText(errorMessage) }
        }
        if (errorMessage === 'SYNC_SWITCH_CONDITIONAL_UNSUPPORTED' && /\.md$/i.test(path)) {
          return { success: false, conflict: true, error: errorMessage }
        }
        const stale = isSyncStaleError(error)
        const staleDetails = readSyncStaleDetails(error)
        const concernsFile = !staleDetails?.path || staleDetails.path === path
        // 本地继续保存只会使本次内容快照失效，重新读取后重试。
        let shouldRetry = concernsFile && staleDetails?.source === 'local' && staleDetails.check === 'content'
        const possibleRemoteConflict = stale
          ? concernsFile && staleDetails?.source === 'remote' && staleDetails.check !== 'configuration'
          : errorStatus === 409 || errorStatus === 412 || errorStatus === 422
            || /does not match|sha|blob|conflict|out of date|已过时|冲突/i.test(errorMessage)

        if (possibleRemoteConflict && providerForLog !== 'unknown' && providerForLog !== 'selfHosted') {
          try {
            if (await getSyncMetadataKey(path) !== taskSyncMetadataKey || !this.isTaskCurrent(task)) return { success: false }
            // 使用文件版本，避免把 GitLab/Gitea 的提交 SHA 与 blob SHA 比较。
            const remoteFile = await getRemoteFileMetadata(path, 'workspace', providerForLog)
            const latestAcceptedVersion = await getLocalRecordedSha(path, taskSyncMetadataKey)
            if (await getSyncMetadataKey(path) !== taskSyncMetadataKey || !this.isTaskCurrent(task)) return { success: false }
            const remoteVersion = providerForLog === 'webdav' && !hasStrongWebDAVEtag(remoteFile?.version)
              ? null : normalizeRemoteVersion(remoteFile?.version)
            const expectedVersion = normalizeRemoteVersion(acceptedVersion || undefined)

            if (remoteFile && providerForLog === 'webdav' && !remoteVersion && /\.md$/i.test(path)) {
              return { success: false, conflict: true, error: 'SYNC_SWITCH_CONDITIONAL_UNSUPPORTED' }
            }
            // 查询失败或远端缺少可用版本都不能作为文件冲突的证据。
            if (!remoteFile || remoteVersion) {
              if (remoteVersion === expectedVersion) {
                shouldRetry = true
              } else if (remoteVersion && remoteVersion === normalizeRemoteVersion(latestAcceptedVersion || undefined)) {
                // 使用本客户端并发同步已接受的新基准，下一次重新读取本地内容。
                acceptedVersion = latestAcceptedVersion
                shouldRetry = true
              } else {
                return { success: false, conflict: true }
              }
            }
          } catch (metadataError) {
            logPerf('shaMismatchInfoFailed', {
              attempt,
              message: metadataError instanceof Error ? metadataError.message : String(metadataError),
            })
          }
        }

        if (shouldRetry && attempt < maxRetries) {
          // 等待一段时间后重试（指数退避）
          const waitTime = Math.pow(2, attempt - 1) * 500
          logPerf('retryWait', {
            attempt,
            waitMs: waitTime,
          })
          await new Promise(resolve => setTimeout(resolve, waitTime))
          continue
        }

        console.error('[SyncPushQueue] 推送失败:', error)
        logPerf('completed', {
          attempt,
          success: false,
          reason: 'error',
        })
        return { success: false, error: syncErrorText(error) }
      }
    }

    return { success: false }
  }

  /**
   * 清空队列
   */
  clear() {
    this.generation += 1
    this.queue = []
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  async dispose(): Promise<PushTask[]> {
    this.retired = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.subscriptions.forEach(unsubscribe => unsubscribe())
    initialized = false
    // 已进入传输层的写入先正常完成并记录版本，再移交尚未执行的任务。
    try {
      await this.ready
      await this.flushPromise
    } catch (error) {
      console.error('[SyncPushQueue] 清理旧同步队列失败:', error)
    }
    const tasks = this.queue.filter(task => this.isTaskCurrent(task))
    this.clear()
    return tasks
  }

  async prepareForWorkspaceSwitch() {
    this.workspaceSwitchPauseDepth += 1
    for (const task of this.queue) this.pausedPaths.add(task.path)
    if (this.activePath && this.isProcessing) this.pausedPaths.add(this.activePath)
    this.clear()
    resetSyncActivity()
    await prepareStaticAssetSyncForWorkspaceSwitch()
    const deadline = Date.now() + this.WORKSPACE_SWITCH_WAIT_TIMEOUT
    while (this.isProcessing) {
      if (Date.now() >= deadline) {
        console.warn('[SyncPushQueue] 工作区切换等待同步任务超时，旧任务将在后台安全结束')
        break
      }
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }

  finishWorkspaceSwitch(resumeCancelledTasks = false) {
    this.workspaceSwitchPauseDepth = Math.max(0, this.workspaceSwitchPauseDepth - 1)
    this.editingPath = ''
    this.leavingEditor = undefined
    finishStaticAssetSyncWorkspaceSwitch()
    if (this.workspaceSwitchPauseDepth === 0) {
      if (resumeCancelledTasks && useSettingStore.getState().primaryBackupMethod !== 'local') {
        const workspacePath = useSettingStore.getState().workspacePath
        this.queue.push(...[...this.pausedPaths].map(path => ({ path, workspacePath, generation: this.generation, timestamp: Date.now() })))
        if (this.queue.length) this.scheduleFlush()
      }
      this.restore()
      resumeWorkspacePathMoves()
      this.pausedPaths.clear()
      this.activePath = null
    }
  }
}

type SyncPushQueueGlobal = typeof globalThis & {
  __noteGenSyncPushQueueDispose?: () => Promise<PushTask[]>
}

const syncPushQueueGlobal = globalThis as SyncPushQueueGlobal
const previousQueueHandoff = syncPushQueueGlobal.__noteGenSyncPushQueueDispose?.() || Promise.resolve([])

// 单例实例；新模块接管时先等待旧模块的在途写入结束。
let syncPushQueue: SyncPushQueue | null = null
syncPushQueueGlobal.__noteGenSyncPushQueueDispose = () => syncPushQueue
  ? syncPushQueue.dispose()
  : previousQueueHandoff

export function getSyncPushQueue(): SyncPushQueue {
  if (!syncPushQueue) {
    const queue = new SyncPushQueue(previousQueueHandoff)
    syncPushQueue = queue
    queue.init()
  }
  return syncPushQueue
}

export default SyncPushQueue
