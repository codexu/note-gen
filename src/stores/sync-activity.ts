import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'
import { redactSensitiveText } from '@/lib/diagnostics/runtime-log-buffer'
import { UploadCancelled } from '@/lib/sync/write-condition'
import { estimateProgress, type SyncEstimate } from '@/lib/sync/sync-progress'
import { shouldExclude } from '@/config/sync-exclusions'
import type { PullAllProgress, PullAllResult, UploadAllResult } from '@/lib/sync/remote-library'

export type LocalSave = 'saving' | 'saved' | 'failed' | 'idle'
export type Transfer = 'check' | 'push' | 'pull' | 'asset' | 'delete'
export interface SyncItem {
  path: string
  action: Transfer
  phase: 'queued' | 'syncing' | 'failed' | 'conflict' | 'synced'
  at: number
  error?: string
}
interface TransferProgress {
  current: number
  total: number
  estimate: SyncEstimate | null
}
interface LibraryTransfer extends TransferProgress {
  operation: 'pull-files' | 'upload-files'
  path: string
  errors: PullAllResult['failed']
}
interface SyncSummary {
  lastSuccessAt: number | null
  ignoredRestoreFiles?: number
}
interface Activity {
  summary: SyncSummary | null
  loading: boolean
  scope: string | null
  libraryTransfers: Map<string, LibraryTransfer>
  queueProgress: TransferProgress | null
  pathProgress: TransferProgress | null
  files: Map<string, SyncItem>
  // Unverified directory hints stay in memory, outside the retry ledger.
  remoteUpdates: ReadonlyMap<string, string>
  deferred: ReadonlySet<SyncItem>
  mergeHints: ReadonlySet<SyncItem>
  saves: Map<string, LocalSave>
  history: SyncItem[]
  offline: boolean
  storageError: boolean
  managedFolder: boolean
  requested: string | null
  requestedPull: string | null
}
export const useSyncActivity = create<Activity>(() => ({
  queueProgress: null, pathProgress: null, libraryTransfers: new Map(), remoteUpdates: new Map(), loading: false,
  summary: null, scope: null, files: new Map(), deferred: new Set(), mergeHints: new Set(), saves: new Map(), history: [], offline: false, managedFolder: false, storageError: false, requested: null, requestedPull: null,
}))

let writes = Promise.resolve()
let savedSummary: SyncSummary | null = null
let epoch = 0
const limit = 100
export const syncErrorText = (error: unknown) =>
  redactSensitiveText(error instanceof Error ? error.message : String(error ?? ''))
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]+/gi, '$1')
    .replace(/("(?:content|body|markdown|text)"\s*:\s*").*/gi, '$1…')
    .slice(0, 500)

export function validSyncPath(path: string) {
  return typeof path === 'string' && !/[\\:\0]/.test(path)
    && !path.split('/').some(part => !part || part.startsWith('.')) && !shouldExclude(path)
}

function validItem(item: SyncItem) {
  return item && validSyncPath(item.path)
    && ['check', 'push', 'asset', 'pull', 'delete'].includes(item.action)
    && ['queued', 'syncing', 'failed', 'conflict', 'synced'].includes(item.phase)
    && Number.isFinite(item.at) && (item.error === undefined || typeof item.error === 'string')
}

function validSyncTime(at: number) {
  return Number.isSafeInteger(at) && at > 0 && Number.isFinite(new Date(at).getTime())
}

// Keep the display-only summary separate from the existing retry queue and
// file history. A verified switch is not a file transfer or a sync baseline.
function persist(mode: 'activity' | 'summary' = 'activity') {
  const { scope, files, history, summary } = useSyncActivity.getState()
  if (!scope) return
  writes = writes.then(async () => {
    // Adjacent events for the same scope share the latest snapshot.
    const latest = useSyncActivity.getState()
    if (latest.scope === scope && latest.files !== files) return
    const saveSummary = summary && summary !== savedSummary && (latest.scope !== scope || latest.summary === summary)
    if (mode === 'summary' && !saveSummary) return
    const store = await Store.load('sync_activity.json')
    if (mode === 'activity') {
      const pending = [...files.values()].filter(item => item.phase !== 'synced')
      await store.set(scope, { pending, history })
    }
    // A display cache failure must never prevent saving pending transfers.
    const summaryWritten = saveSummary && await store.set(`summary:${scope}`, summary)
      .then(() => true, () => false)
    await store.save()
    if (summaryWritten) savedSummary = summary
    if (mode === 'activity' && scope === useSyncActivity.getState().scope) useSyncActivity.setState({ storageError: false })
  }).catch(() => {
    if (mode === 'activity' && scope === useSyncActivity.getState().scope) useSyncActivity.setState({ storageError: true })
  })
}

export function recordSyncSuccess(at = Date.now()) {
  const { summary } = useSyncActivity.getState()
  useSyncActivity.setState({ summary: { ...summary, lastSuccessAt: at } })
  persist('summary')
}

export function recordSwitchOutcome(ignoredRestoreFiles: number) {
  const { summary } = useSyncActivity.getState()
  const lastSuccessAt = ignoredRestoreFiles ? summary?.lastSuccessAt ?? null : Date.now()
  useSyncActivity.setState({ summary: { lastSuccessAt, ignoredRestoreFiles } })
  persist('summary')
}

export function resetSyncActivity(keepSaves = false) {
  epoch++
  const saves = keepSaves ? useSyncActivity.getState().saves : new Map<string, LocalSave>()
  useSyncActivity.setState({ summary: null, loading: false, scope: null, queueProgress: null, pathProgress: null, libraryTransfers: new Map(), remoteUpdates: new Map(), files: new Map(), deferred: new Set(), mergeHints: new Set(), saves, history: [], managedFolder: false, requested: null, requestedPull: null, storageError: false })
}

export function dismissRemoteUpdate(path: string, version: string) {
  const { remoteUpdates } = useSyncActivity.getState()
  if (remoteUpdates.get(path) !== version) return
  const remaining = new Map(remoteUpdates)
  remaining.delete(path)
  useSyncActivity.setState({ remoteUpdates: remaining })
}

function didTransferFiles(result: PullAllResult | UploadAllResult | string) {
  if (typeof result === 'string') return true
  return 'downloaded' in result ? result.downloaded > 0 && !result.skipped : result.uploaded > 0
}

// Manual transfers can overwrite files. Keep their status out of the automatic retry queue.
export async function trackLibraryTransfer<T extends PullAllResult | UploadAllResult | string>(
  operation: LibraryTransfer['operation'],
  root: string,
  run: (report: (progress: PullAllProgress) => void) => Promise<T>,
  onProgress?: (progress: PullAllProgress) => void,
) {
  const key = `${operation}:${root}`
  let entry: LibraryTransfer = { operation, current: 0, total: 0, estimate: null, path: root, errors: [] }
  const initial = new Map(useSyncActivity.getState().libraryTransfers)
  useSyncActivity.setState({ libraryTransfers: initial.set(key, entry) })
  function update(next: LibraryTransfer | null) {
    const active = useSyncActivity.getState().libraryTransfers
    if (active.get(key) !== entry) return
    const libraryTransfers = new Map(active)
    if (next) {
      entry = next
      libraryTransfers.set(key, next)
    } else libraryTransfers.delete(key)
    useSyncActivity.setState({ libraryTransfers })
  }
  try {
    const result = await run(progress => {
      const current = progress.completed ?? progress.current
      const estimate = progress.total ? estimateProgress(entry.estimate, { ...progress, current }) : null
      update({ ...entry, current, total: progress.total, estimate, path: progress.path || root })
      onProgress?.(progress)
    })
    const errors = typeof result === 'string' ? [] : result.failed.map(({ path, message }) => ({ path, message: syncErrorText(message) }))
    if (!errors.length && useSyncActivity.getState().libraryTransfers.get(key) === entry
      && didTransferFiles(result)) {
      recordSyncSuccess()
    }
    update(errors.length ? { ...entry, errors } : null)
    return result
  } catch (error) {
    update(error instanceof UploadCancelled ? null : { ...entry, errors: [{ path: root, message: syncErrorText(error) }] })
    throw error
  }
}

// Failed transfers stay visible until dismissed, but no longer own the writer.
export function hasActiveLibraryTransfer(state = useSyncActivity.getState()) {
  for (const transfer of state.libraryTransfers.values()) {
    if (!transfer.errors.length) return true
  }
  return false
}

export function dismissLibraryErrors() {
  useSyncActivity.setState(state => ({
    libraryTransfers: new Map([...state.libraryTransfers].filter(([, transfer]) => !transfer.errors.length)),
  }))
}

export async function loadSyncActivity(scope: string) {
  const generation = epoch
  await writes
  const store = await Store.load('sync_activity.json')
  const [data, saved] = await Promise.all([
    store.get<{ pending: SyncItem[]; history: SyncItem[] }>(scope),
    store.get<SyncSummary>(`summary:${scope}`).catch(() => undefined),
  ])
  if (generation !== epoch) return
  const current = useSyncActivity.getState()
  const files = new Map<string, SyncItem>()
  for (const item of Array.isArray(data?.pending) ? data.pending : []) {
    if (!validItem(item) || item.phase === 'synced' || item.action === 'delete' || item.action === 'check') continue
    files.set(item.path, item.phase === 'syncing' ? { ...item, phase: 'queued' } : item)
  }
  for (const [path, item] of current.files) {
    if (files.get(path)?.phase !== 'conflict' || item.phase === 'synced') files.set(path, item)
  }
  const history = [...current.history, ...(Array.isArray(data?.history) ? data.history : []).filter(validItem)].slice(0, limit)
  // Older versions only stored file history. Connection checks don't count.
  // A switch can finish while this scope is still loading.
  const lastTransfer = history.find(item => item.phase === 'synced' && item.action !== 'check' && validSyncTime(item.at))
  const savedTime = saved?.lastSuccessAt ?? 0
  const savedCount = saved?.ignoredRestoreFiles ?? 0
  const lastSuccessAt = current.summary?.lastSuccessAt ?? Math.max(
    validSyncTime(savedTime) ? savedTime : 0,
    lastTransfer?.at ?? 0,
  )
  const ignoredRestoreFiles = current.summary?.ignoredRestoreFiles
    ?? (Number.isSafeInteger(savedCount) && savedCount > 0 ? savedCount : 0)
  const summary = { lastSuccessAt: lastSuccessAt || null, ignoredRestoreFiles }
  useSyncActivity.setState({ scope, files, history, summary })
  if (current.files.size || current.history.length) persist()
  else if (current.summary) persist('summary')
}

export function updateLocalSave(path: string, status: LocalSave) {
  if (useSyncActivity.getState().saves.get(path) === status) return
  const saves = new Map(useSyncActivity.getState().saves)
  saves.set(path, status)
  const { files, mergeHints } = useSyncActivity.getState()
  const item = files.get(path)
  if (item && mergeHints.has(item)) {
    const hints = new Set(mergeHints)
    hints.delete(item)
    useSyncActivity.setState({ saves, mergeHints: hints })
  } else useSyncActivity.setState({ saves })
}

export function updateTransfer(path: string, action: Transfer, phase: SyncItem['phase'], error?: unknown) {
  const state = useSyncActivity.getState()
  const previous = state.files.get(path)
  if (phase === 'queued' && previous?.phase === phase && previous.action === action) return previous
  const item: SyncItem = { path, action, phase, at: Date.now(), error: error ? syncErrorText(error) : undefined }
  if (state.managedFolder) return item
  const settled = phase === 'failed' || phase === 'conflict' || phase === 'synced'
  const history = settled ? [item, ...state.history].slice(0, limit) : state.history
  const files = new Map(state.files)
  if (action === 'delete') {
    if (phase === 'synced' && previous?.phase === 'synced') files.delete(path)
  } else {
    files.set(path, item)
  }
  const deferred = state.deferred.has(previous ?? item) ? new Set([...state.deferred].filter(value => value !== previous)) : state.deferred
  const mergeHints = previous && state.mergeHints.has(previous)
    ? new Set([...state.mergeHints].filter(value => value !== previous)) : state.mergeHints
  const summary = phase === 'synced' && action !== 'check'
    ? { ...state.summary, lastSuccessAt: item.at } : state.summary
  const remoteUpdates = state.remoteUpdates.has(path) ? new Map(state.remoteUpdates) : undefined
  remoteUpdates?.delete(path)
  const hints = remoteUpdates ?? state.remoteUpdates
  let queueProgress = state.queueProgress
  if (phase === 'syncing' || previous?.phase === 'syncing' || queueProgress) {
    let remaining = hints.size
    for (const file of files.values()) {
      if ((file.phase === 'syncing' || file.phase === 'queued') && !hints.has(file.path)) remaining++
    }
    const current = (queueProgress?.current ?? 0) + Number(previous?.phase === 'syncing' && phase === 'synced')
    const total = current + remaining
    queueProgress = remaining && (phase === 'syncing' || queueProgress)
      ? { current, total, estimate: estimateProgress(queueProgress?.estimate ?? null, { current, total }) } : null
  }
  useSyncActivity.setState({ files, history, deferred, mergeHints, summary, remoteUpdates: hints, queueProgress })
  persist()
  return item
}

// Snooze the exact attempts for this session. They remain pending on
// disk and still block unsafe writes. A new attempt is visible immediately.
export function deferTransfers(items: readonly SyncItem[]) {
  useSyncActivity.setState(state => {
    const deferred = new Set(state.deferred)
    for (const item of items) {
      if ((item.phase === 'failed' || item.phase === 'conflict') && state.files.get(item.path) === item
        && state.saves.get(item.path) !== 'failed') deferred.add(item)
    }
    return { deferred }
  })
}

export function dismissTransfer(item: SyncItem) {
  const files = new Map(useSyncActivity.getState().files)
  if (files.get(item.path) !== item) return
  files.delete(item.path)
  const { mergeHints, deferred } = useSyncActivity.getState()
  useSyncActivity.setState({
    files, mergeHints: new Set([...mergeHints].filter(entry => entry !== item)),
    deferred: new Set([...deferred].filter(entry => entry !== item)),
  })
  persist()
}

export function clearTransfers(root: string, target?: string) {
  const state = useSyncActivity.getState()
  const files = new Map(state.files)
  const saves = new Map(state.saves)
  const remoteUpdates = new Map(state.remoteUpdates)
  for (const path of remoteUpdates.keys()) {
    if (path === root || path.startsWith(root + '/')) remoteUpdates.delete(path)
  }
  for (const path of new Set([...files.keys(), ...saves.keys()])) {
    if (path !== root && !path.startsWith(root + '/')) continue
    const next = target && target + path.slice(root.length)
    const item = files.get(path)
    const save = saves.get(path)
    files.delete(path)
    saves.delete(path)
    if (next && save) saves.set(next, save)
    if (next && item && item.phase !== 'synced') {
      files.set(next, { ...item, path: next, phase: item.phase === 'syncing' ? 'queued' : item.phase })
    }
  }
  const retained = (entry: SyncItem) => files.get(entry.path) === entry
  useSyncActivity.setState({
    files, saves, remoteUpdates, mergeHints: new Set([...state.mergeHints].filter(retained)),
    deferred: new Set([...state.deferred].filter(retained)),
  })
  persist()
}
