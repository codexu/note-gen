import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'
import { redactSensitiveText } from '@/lib/diagnostics/runtime-log-buffer'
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
interface LibraryTransfer {
  operation: 'pull-files' | 'upload-files'
  current: number
  total: number
  path: string
  errors: PullAllResult['failed']
}
interface Activity {
  scope: string | null
  libraryTransfers: Map<string, LibraryTransfer>
  files: Map<string, SyncItem>
  saves: Map<string, LocalSave>
  history: SyncItem[]
  offline: boolean
  storageError: boolean
  managedFolder: boolean
  requested: string | null
  requestedPull: string | null
}
export const useSyncActivity = create<Activity>(() => ({
  libraryTransfers: new Map(),
  scope: null, files: new Map(), saves: new Map(), history: [], offline: false, managedFolder: false, storageError: false, requested: null, requestedPull: null,
}))

let writes = Promise.resolve()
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

// Store only scoped transfer intents and recent outcomes. Never persist note
// contents, editor state, or credentials. Interrupted writes resume as queued.
function persist() {
  const { scope, files, history } = useSyncActivity.getState()
  if (!scope) return
  writes = writes.then(async () => {
    // Adjacent events for the same scope share the latest snapshot.
    const latest = useSyncActivity.getState()
    if (latest.scope === scope && latest.files !== files) return
    const pending = [...files.values()].filter(item => item.phase !== 'synced')
    const store = await Store.load('sync_activity.json')
    await store.set(scope, { pending, history })
    await store.save()
    if (scope === useSyncActivity.getState().scope) useSyncActivity.setState({ storageError: false })
  }).catch(() => {
    if (scope === useSyncActivity.getState().scope) useSyncActivity.setState({ storageError: true })
  })
}

export function resetSyncActivity(keepSaves = false) {
  epoch++
  const saves = keepSaves ? useSyncActivity.getState().saves : new Map<string, LocalSave>()
  useSyncActivity.setState({ scope: null, libraryTransfers: new Map(), files: new Map(), saves, history: [], managedFolder: false, requested: null, requestedPull: null, storageError: false })
}

// Manual transfers can overwrite files. Keep their status out of the automatic retry queue.
export async function trackLibraryTransfer<T extends PullAllResult | UploadAllResult | string>(
  operation: LibraryTransfer['operation'],
  root: string,
  run: (report: (progress: PullAllProgress) => void) => Promise<T>,
  onProgress?: (progress: PullAllProgress) => void,
) {
  const key = `${operation}:${root}`
  let entry: LibraryTransfer = { operation, current: 0, total: 0, path: root, errors: [] }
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
      update({ ...entry, current: progress.completed ?? progress.current, total: progress.total, path: progress.path || root })
      onProgress?.(progress)
    })
    const errors = typeof result === 'string' ? [] : result.failed.map(({ path, message }) => ({ path, message: syncErrorText(message) }))
    update(errors.length ? { ...entry, errors } : null)
    return result
  } catch (error) {
    update({ ...entry, errors: [{ path: root, message: syncErrorText(error) }] })
    throw error
  }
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
  const data = await store.get<{ pending: SyncItem[]; history: SyncItem[] }>(scope)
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
  useSyncActivity.setState({ scope, files, history })
  if (current.files.size || current.history.length) persist()
}

export function updateLocalSave(path: string, status: LocalSave) {
  if (useSyncActivity.getState().saves.get(path) === status) return
  const saves = new Map(useSyncActivity.getState().saves)
  saves.set(path, status)
  useSyncActivity.setState({ saves })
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
  useSyncActivity.setState({ files, history })
  persist()
  return item
}

export function dismissTransfer(item: SyncItem) {
  const files = new Map(useSyncActivity.getState().files)
  if (files.get(item.path) !== item) return
  files.delete(item.path)
  useSyncActivity.setState({ files })
  persist()
}

export function clearTransfers(root: string, target?: string) {
  const state = useSyncActivity.getState()
  const files = new Map(state.files)
  const saves = new Map(state.saves)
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
  useSyncActivity.setState({ files, saves })
  persist()
}
