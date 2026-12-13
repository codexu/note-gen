import { emitWikiUpdated, getWikiMeta, getWikiSourceState, markWikiSynced, setWikiMeta } from '@/db/wiki'
import { Store } from '@tauri-apps/plugin-store'
import emitter from '@/lib/emitter'
import { giteaConnectionStoreKeys } from '@/lib/sync/gitea-connection'
import { getWorkspacePath, getDefaultArticleAbsolutePath } from '@/lib/workspace'
import type { CloudFolderConfig } from '@/types/sync'
import type { WikiContext, WikiSourceReference, WikiSyncPhase, WikiSyncStatus } from '@/types/wiki'
import { captureWikiWorkspaceGuard, getWikiContext, subscribeWikiWorkspaceChanges } from './context'
import { getWikiFileCacheRevision, noteWikiFileStructureChanged, noteWikiMarkdownFileChanged } from './files'
import { getWikiSettings } from './settings'
import { resolveWikiSourceReference, wikiHash } from './sources'

const REFRESH_DELAY = 500
const POLL_INTERVAL = 60_000
const MAX_RETRY_DELAY = 5 * POLL_INTERVAL
interface WikiRecovery {
  contextId: string
  provider: string
  writable: boolean
  isCurrent: () => boolean
}
let running: Promise<WikiRecovery> | null = null
let recent: { recovery: WikiRecovery; at: number; revision: number } | undefined
let timer: ReturnType<typeof setTimeout> | null = null
let refreshRequested = false
let receivedPaths: Set<string> | undefined
let enabled = true
let toggleRevision = 0
let retry: { at: number; delay: number; isCurrent: () => boolean; missing: Set<string> } | undefined
let attached = false
let targetRevision = 0
const targetSettings = new Set([
  'workspacePath', 'workspaceSyncRepos', 'primaryBackupMethod', 'platformSwitchRecovery',
  's3SyncConfig', 'webdavSyncConfig', 'cloudFolderSyncConfig', ...giteaConnectionStoreKeys,
  'accessToken', 'giteeAccessToken', 'gitlabAccessToken', 'autoSync', 'autoPullOnOpen',
  'githubUsername', 'giteeUsername', 'gitlabUsername', 'gitlabInstanceType', 'gitlabCustomUrl',
  'githubCustomSyncRepo', 'giteeCustomSyncRepo', 'gitlabCustomSyncRepo', 'giteaCustomSyncRepo',
  'githubBranch', 'giteeBranch', 'gitlabBranch',
])

function foreground() { return typeof document === 'undefined' || document.visibilityState === 'visible' }

export function getWikiSyncRetryDelay() {
  return retry?.isCurrent() ? Math.max(0, retry.at - Date.now()) : 0
}

function deferRetry(isCurrent: () => boolean, missing: string[] = []) {
  const delay = retry?.isCurrent() ? Math.min(retry.delay * 2, MAX_RETRY_DELAY) : POLL_INTERVAL
  retry = { at: Date.now() + delay, delay, isCurrent, missing: new Set(missing) }
}

async function assertContext(context: WikiContext) {
  const current = await getWikiContext()
  if (current.id !== context.id || current.provider !== context.provider) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
}

/** Missing originals are unknown; a real ready Wiki file remains derived evidence. */
export async function isWikiSourceCurrent(source: WikiSourceReference): Promise<boolean> {
  const context = await getWikiContext()
  const state = await getWikiSourceState(context.id, source.stableId)
  if (state && ['deleted', 'excluded'].includes(state.status)) return false
  const original = await resolveWikiSourceReference(source)
  if (original) return original.source.contentHash === source.contentHash
  if (source.sourceType === 'record') {
    const { getDb } = await import('@/db')
    const deleted = await (await getDb()).select<Array<{ deleted: number }>>(
      'select deleted from marks where sourceId=$1 limit 1', [source.stableId.replace(/^record:/, '')])
    if (deleted[0]?.deleted) return false
  } else if (source.sourceType === 'canvas') {
    const { getCanvasProject } = await import('@/db/canvases')
    if ((await getCanvasProject(source.stableId.replace(/^canvas:/, '')))?.deletedAt) return false
  }
  const { getWikiPageFilePath, getWikiPageForFilePath } = await import('./files')
  const path = await getWikiPageFilePath(context.id, `source:${wikiHash(source.stableId)}`)
  if (!path) return false
  const page = await getWikiPageForFilePath(path)
  return page?.kind === 'source' && page.status === 'ready' && page.sourceRefs.length === 1
    && page.sourceRefs[0].stableId === source.stableId && page.sourceRefs[0].contentHash === source.contentHash
}

interface WikiReceipt {
  phase: WikiSyncPhase
  writable: boolean
  isCurrent: () => boolean
  pending: string[]
  checkpoint?: string
  error?: string
}

async function receiveWikiFiles(
  context: WikiContext, store: Store, manual: boolean, forCompilation: boolean, guard: () => boolean,
  onProgress: (checked?: number, total?: number, transferring?: boolean) => Promise<void>,
): Promise<WikiReceipt> {
  const receipt: WikiReceipt = { phase: 'idle', writable: true, isCurrent: guard, pending: [] }
  if (await store.get('platformSwitchRecovery')) return { ...receipt, phase: 'waiting', writable: false }
  if (context.provider === 'local') return receipt
  if (context.provider === 'selfHosted') {
    const { getSelfHostedWikiTransport } = await import('./transport')
    if (manual) await onProgress()
    const transport = await getSelfHostedWikiTransport(manual)
    if (!manual && transport.phase === 'syncing') await onProgress()
    return { ...receipt, phase: transport.phase, error: transport.error, writable: transport.writable,
      isCurrent: () => guard() && transport.isCurrent() }
  }

  const { getPathMoveConfiguration } = await import('@/lib/sync/path-move-configuration')
  if (context.provider === 'cloudFolder') {
    const folder = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (folder && !(await import('@/lib/sync/cloud-folder')).supportsCloudFolderWorkspace(folder)) {
      // The OS delivers files in place. Check that the active workspace is the configured folder.
      await getPathMoveConfiguration()
      return receipt
    }
  }
  const { isSyncConfigured } = await import('@/lib/sync/sync-manager')
  if (!await isSyncConfigured({ throwOnError: true })) return { ...receipt, phase: 'waiting', writable: false }
  const target = await getPathMoveConfiguration()
  if (!target || target.provider !== context.provider) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  const remoteKey = wikiHash(JSON.stringify([target.provider, target.identity]))
  const confirmed = await getWikiMeta<string>(context.id, 'received-target') === remoteKey
  const config = await (await Store.load('sync_config.json')).get<{ autoSync?: boolean; autoPullOnOpen?: boolean }>('config')
  const auto = await store.get<string>('autoSync') !== 'disabled' && await store.get<boolean>('autoPullOnOpen') !== false
    && config?.autoSync !== false && config?.autoPullOnOpen !== false
  const canTransfer = (typeof navigator === 'undefined' || navigator.onLine) && foreground()
  if (canTransfer && !forCompilation) {
    const { flushPendingWikiUploads } = await import('./pending-uploads')
    if (manual) {
      const { recoverLegacyWikiUploads } = await import('./legacy-uploads')
      await recoverLegacyWikiUploads(context, guard)
    }
    const upload = await flushPendingWikiUploads(context, manual, onProgress)
    receipt.pending = upload.pending
    receipt.error = upload.error
  }
  if (!manual && !auto) return { ...receipt, phase: 'manual', writable: confirmed }
  if (!canTransfer) return { ...receipt, phase: 'waiting', writable: confirmed }

  const { pullRemoteWikiFiles } = await import('./remote-files')
  let checkpointValid = confirmed
  const batch = await pullRemoteWikiFiles(context, manual, async (checked, total, transferring) => {
    if (!guard()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
    if (checkpointValid) {
      // Routine inventory checks should leave a complete, unchanged Wiki visible.
      if (!transferring) return
      checkpointValid = false
      await setWikiMeta(context.id, 'received-target', null)
    }
    await onProgress(checked, total, transferring)
  }, guard)
  receipt.pending.push(...batch.conflicts, ...batch.pending)
  receipt.checkpoint = remoteKey
  if (batch.conflicts.length) return { ...receipt, phase: 'failed', error: 'WIKI_SYNC_FILE_CONFLICT', writable: false }
  receipt.error ??= batch.error
  receipt.phase = auto ? 'idle' : 'manual'
  return receipt
}

// Tracked Wiki writes bypass the normal note upload queue. Keep them deliverable
// after disabling Wiki without starting a download or a local inventory.
async function finishPendingUploads(context: WikiContext, isCurrent: () => boolean) {
  const previous = await getWikiMeta<WikiSyncStatus>(context.id, 'sync-status')
  if (!isCurrent()) return
  const clearStatus = async () => {
    await setWikiMeta<WikiSyncStatus>(context.id, 'sync-status', { phase: 'idle', error: null })
    emitWikiUpdated()
  }
  if (previous?.phase === 'syncing' || (previous?.phase === 'waiting' && !previous.mode)) await clearStatus()
  if (context.provider === 'local' || context.provider === 'selfHosted' || !foreground()
    || (typeof navigator !== 'undefined' && !navigator.onLine)) return
  const { isSyncConfigured } = await import('@/lib/sync/sync-manager')
  if (!await isSyncConfigured() || !isCurrent()) return
  const { flushPendingWikiUploads } = await import('./pending-uploads')
  if (!isCurrent()) return
  const result = await flushPendingWikiUploads(context, false)
  if (!isCurrent()) return
  if (result.pending.length) {
    deferRetry(isCurrent)
    await setWikiMeta<WikiSyncStatus>(context.id, 'sync-status', {
      mode: 'upload', phase: result.error ? 'failed' : 'waiting', error: result.error ?? null,
      paths: result.pending.slice(0, 5), completedAt: Date.now(),
    })
    emitWikiUpdated()
  } else {
    retry = undefined
    if (previous?.mode === 'upload') await clearStatus()
  }
}

async function refreshWikiFiles(context: WikiContext, manual: boolean, forCompilation: boolean): Promise<WikiRecovery> {
  const workspaceIsCurrent = captureWikiWorkspaceGuard()
  const revision = targetRevision
  const toggle = toggleRevision
  const guard = () => workspaceIsCurrent() && revision === targetRevision && (manual || toggle === toggleRevision)
  await assertContext(context)
  const settings = await getWikiSettings(context.id)
  if (!guard()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  if (toggle === toggleRevision) enabled = settings.enabled
  if (!manual && !enabled) {
    if (!forCompilation) await finishPendingUploads(context, guard)
    return { contextId: context.id, provider: context.provider, writable: false, isCurrent: () => false }
  }
  const assertCurrent = async () => {
    await assertContext(context)
    if (!guard()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  }
  const { reconcileWikiFiles, getMissingWikiIndexPagePaths, flushWikiFiles } = await import('./files')
  const status = async (state: WikiSyncStatus) => {
    await assertCurrent()
    await setWikiMeta<WikiSyncStatus>(context.id, 'sync-status', { ...state, mode: manual ? 'manual' : undefined,
      paths: state.paths?.slice(0, 5), completedAt: Date.now() })
    emitWikiUpdated()
  }
  const store = await Store.load('store.json')
  const dirtyVersion = await getWikiMeta<number>(context.id, 'dirty-version') ?? 0
  const previous = await getWikiMeta<WikiSyncStatus>(context.id, 'sync-status')
  // An automatic retry must not replace the actionable paths with a new counter.
  const quietRetry = !manual && (previous?.phase === 'waiting' || previous?.phase === 'failed')
  const onProgress = (checked?: number, total?: number, transferring?: boolean) => quietRetry && !transferring
    ? Promise.resolve() : status({ phase: 'syncing', error: null, checked, total })
  let receipt: WikiReceipt
  receivedPaths = new Set()
  try {
    receipt = await receiveWikiFiles(context, store, manual, forCompilation, guard, onProgress)
  } catch (cause) {
    // Still import readable local pages when the server is unavailable.
    await assertCurrent()
    receipt = { phase: 'failed', error: cause instanceof Error ? cause.message : String(cause),
      writable: false, pending: [], isCurrent: guard }
  } finally {
    receivedPaths = undefined
  }
  const { checkpoint, isCurrent } = receipt
  let { pending, phase, writable } = receipt
  try {
    await assertCurrent()
    await reconcileWikiFiles(context, { passive: true, isCurrent: guard })
    await assertCurrent()
    const missing = await getMissingWikiIndexPagePaths(context)
    pending = [...new Set(receipt.error ? [...pending, ...missing] : [...missing, ...pending])]
    if (pending.length) {
      if (receipt.error) phase = 'failed'
      else if (phase !== 'syncing' && phase !== 'failed') phase = 'waiting'
      writable = false
    }
    if (checkpoint) {
      await assertCurrent()
      const received = writable && isCurrent() ? checkpoint : null
      if (await getWikiMeta<string>(context.id, 'received-target') !== received) {
        await setWikiMeta(context.id, 'received-target', received)
      }
    }
    if (writable && isCurrent() && !forCompilation) {
      await reconcileWikiFiles(context, { isCurrent })
      if (isCurrent()) {
        await flushWikiFiles(context, isCurrent)
        if (isCurrent()) await markWikiSynced(context.id, dirtyVersion)
      }
      if (manual && checkpoint && isCurrent()) {
        const { flushPendingWikiUploads } = await import('./pending-uploads')
        const upload = await flushPendingWikiUploads(context, true, onProgress)
        pending = upload.pending
        if (pending.length) {
          writable = false
          receipt.error = upload.error
          phase = upload.error ? 'failed' : 'waiting'
        }
      }
    }
    if (phase === 'idle' && !isCurrent()) phase = 'waiting'
    const complete = phase === 'idle' || (phase === 'manual' && writable)
    await assertCurrent()
    // A confirmed offline copy can still be writable. Do not stall its jobs.
    if (enabled && !writable && (phase === 'waiting' || phase === 'failed')) deferRetry(guard, missing)
    else retry = undefined
    await status({ phase, error: receipt.error ?? null, paths: pending, complete,
      missingPages: phase === 'waiting' && missing.length > 0 })
    const wasIncomplete = previous?.phase === 'waiting' || previous?.phase === 'failed' || previous?.phase === 'syncing'
      || (previous?.phase === 'manual' && !previous.complete)
    if (writable && isCurrent() && (phase === 'idle' || phase === 'manual') && wasIncomplete) {
      window.dispatchEvent(new Event('wiki-synced'))
    }
    return { contextId: context.id, provider: context.provider, writable, isCurrent }
  } catch (cause) {
    if (guard() && (await getWikiContext()).provider === context.provider) {
      if (enabled) deferRetry(guard)
      await status({ phase: 'failed', error: cause instanceof Error ? cause.message : String(cause) })
    }
    throw cause
  }
}

function startRefresh(context: WikiContext, manual = false, forCompilation = false) {
  if (timer) { clearTimeout(timer); timer = null }
  // A compilation check skips uploads and index maintenance. It cannot consume
  // a full refresh requested by an earlier save.
  if (!forCompilation) refreshRequested = false
  const operation = refreshWikiFiles(context, manual, forCompilation).then(recovery => {
    recent = { recovery, at: Date.now(), revision: getWikiFileCacheRevision(context.id) }
    return recovery
  })
  running = operation.finally(() => {
    running = null
    scheduleRefresh()
  })
  return running
}

/** Explicit user action also works when automatic downloads are disabled. */
export async function syncWikiNow(): Promise<void> {
  const isCurrent = captureWikiWorkspaceGuard()
  const context = await getWikiContext()
  while (running) await running.catch(() => {})
  if (!isCurrent()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  await startRefresh(context, true)
}

export async function pullWikiBeforeCompilation(context?: WikiContext, manual = false): Promise<() => boolean> {
  const current = context ?? await getWikiContext()
  const matches = (result: WikiRecovery) => result.contextId === current.id && result.provider === current.provider
  let recovery: WikiRecovery | undefined
  while (running) {
    const result = await running
    if (!manual && matches(result)) { recovery = result; break }
  }
  if (!manual && !recovery && getWikiSyncRetryDelay()) throw new Error('WIKI_SYNC_INCOMPLETE')
  if (!manual && !recovery && recent && matches(recent.recovery) && recent.recovery.isCurrent()
    && Date.now() - recent.at < 1000 && recent.revision === getWikiFileCacheRevision(current.id)) {
    recovery = recent.recovery
  }
  recovery ??= await startRefresh(current, manual, true)
  if (!recovery.writable || !recovery.isCurrent()) throw new Error('WIKI_SYNC_INCOMPLETE')
  return recovery.isCurrent
}

// Poll from completion, never from the start of a potentially long inventory.
// Only actual changes during the run can request an earlier follow-up.
function scheduleRefresh() {
  if (timer) { clearTimeout(timer); timer = null }
  if (!attached || running || !foreground()) return
  const retryDelay = getWikiSyncRetryDelay()
  if (!enabled && !refreshRequested && !retryDelay) return
  const delay = retryDelay || (refreshRequested ? REFRESH_DELAY : POLL_INTERVAL)
  timer = setTimeout(() => {
    timer = null
    const isCurrent = captureWikiWorkspaceGuard()
    const revision = targetRevision
    void getWikiContext().then(context => {
      if (!attached || running || !isCurrent() || revision !== targetRevision || !foreground()) return
      return startRefresh(context)
    }).catch(error => {
      if (!attached || revision !== targetRevision || !isCurrent()) return
      if (enabled) console.warn('Wiki file refresh deferred:', error)
      if (!timer && !running && (enabled || refreshRequested)) {
        deferRetry(() => revision === targetRevision && isCurrent())
        scheduleRefresh()
      }
    })
  }, delay)
}

function requestRefresh() {
  recent = undefined
  refreshRequested = true
  scheduleRefresh()
}

export function notifyWikiChanged(): void {
  if (enabled) requestRefresh()
}

export function initWikiSyncRuntime(): () => void {
  if (attached || typeof window === 'undefined') return () => {}
  attached = true
  const onTargetChanged = () => {
    targetRevision++
    retry = undefined
    requestRefresh()
  }
  const unsubscribeWorkspace = subscribeWikiWorkspaceChanges(onTargetChanged)
  const watchTarget = Store.load('store.json').then(store => store.onChange(key => {
    if (targetSettings.has(key)) onTargetChanged()
  })).catch(error => { console.warn('Wiki sync settings listener unavailable:', error) })
  let settingsRequest = 0
  const onSettings = () => {
    const request = ++settingsRequest
    const revision = targetRevision
    void getWikiSettings().then(settings => {
      if (!attached || request !== settingsRequest || revision !== targetRevision || enabled === settings.enabled) return
      enabled = settings.enabled
      toggleRevision++
      retry = undefined
      requestRefresh()
    }).catch(error => console.warn('Wiki sync settings unavailable:', error))
  }
  const onForeground = () => { if (foreground()) requestRefresh() }
  const onOnline = () => { retry = undefined; onForeground() }
  const onLibraryActivity = ({ localRoot }: { localRoot: string }) => {
    void import('@/lib/self-hosted-sync/initial-library-choice').then(async ({ getInitialLibraryLocation, sameLibraryRoot }) => {
      const current = await getInitialLibraryLocation()
      if (attached && enabled && sameLibraryRoot(current.localRoot, localRoot)) {
        retry = undefined
        notifyWikiChanged()
      }
    }).catch(error => console.warn('Wiki library activity unavailable:', error))
  }
  const onArticle = ({ path, wikiUploadTracked }: { path: string; wikiUploadTracked?: boolean }) => {
    noteWikiMarkdownFileChanged(path)
    if (retry?.missing.has(path)) retry = undefined
    if (enabled || wikiUploadTracked) requestRefresh()
  }
  const onRemote = ({ path, workspaceRoot, kind = 'changed', previousPath, localMove = false }: {
    path: string; workspaceRoot?: string; kind?: string; previousPath?: string; localMove?: boolean
  }) => {
    const isCurrent = captureWikiWorkspaceGuard()
    // pullFile publishes sync-pulled synchronously, before the second event
    // checks its workspace root. Its path is already in the upcoming scan.
    const contentChange = kind === 'changed' || kind === 'created'
    const alreadyReceived = contentChange && receivedPaths?.has(path)
    void (async () => {
      if (workspaceRoot) {
        const workspace = await getWorkspacePath()
        const currentRoot = workspace.isCustom ? workspace.path : await getDefaultArticleAbsolutePath('')
        const normalize = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '')
        if (normalize(workspaceRoot) !== normalize(currentRoot)) return
      }
      if (attached && isCurrent()) {
        if (kind === 'changed') noteWikiMarkdownFileChanged(path)
        else noteWikiFileStructureChanged(path, previousPath, kind)
        if (localMove) {
          const { relocatePendingWikiUploads } = await import('./pending-uploads')
          const context = await getWikiContext()
          if (!isCurrent()) return
          await relocatePendingWikiUploads(context, previousPath || path, previousPath ? path : undefined)
        }
        if (alreadyReceived) return
        if (contentChange && retry?.missing.has(path)) retry = undefined
        notifyWikiChanged()
      }
    })().catch(error => console.warn('Wiki file refresh deferred:', error))
  }
  const onPulled = ({ path }: { path: string }) => {
    receivedPaths?.add(path)
    onRemote({ path })
  }
  const onMoved = ({ oldPath, newPath }: { oldPath: string; newPath: string }) => {
    onRemote({ path: newPath, previousPath: oldPath, kind: 'moved', localMove: true })
  }
  const onDeleted = ({ path, workspaceRoot }: { path: string; workspaceRoot?: string }) => {
    onRemote({ path, workspaceRoot, kind: 'deleted', localMove: true })
  }
  emitter.on('article-saved', onArticle)
  emitter.on('sync-content-updated', onRemote)
  emitter.on('sync-pulled', onPulled)
  emitter.on('workspace-file-changed', onRemote)
  emitter.on('sync-success', notifyWikiChanged)
  emitter.on('sync-engine-completed', notifyWikiChanged)
  emitter.on('self-hosted-library-activity', onLibraryActivity)
  emitter.on('editor-file-path-changed', onMoved)
  emitter.on('editor-navigation-path-moved', onMoved)
  emitter.on('editor-navigation-path-deleted', onDeleted)
  window.addEventListener('wiki-settings-changed', onSettings)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onForeground)
  requestRefresh()
  return () => {
    attached = false
    targetRevision++
    unsubscribeWorkspace()
    refreshRequested = false
    retry = undefined
    recent = undefined
    void watchTarget.then(unlisten => unlisten?.())
    if (timer) { clearTimeout(timer); timer = null }
    emitter.off('article-saved', onArticle)
    emitter.off('sync-content-updated', onRemote)
    emitter.off('sync-pulled', onPulled)
    emitter.off('workspace-file-changed', onRemote)
    emitter.off('sync-success', notifyWikiChanged)
    emitter.off('sync-engine-completed', notifyWikiChanged)
    emitter.off('self-hosted-library-activity', onLibraryActivity)
    emitter.off('editor-file-path-changed', onMoved)
    emitter.off('editor-navigation-path-moved', onMoved)
    emitter.off('editor-navigation-path-deleted', onDeleted)
    window.removeEventListener('wiki-settings-changed', onSettings)
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onForeground)
  }
}
