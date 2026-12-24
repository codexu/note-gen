'use client'

import { isMobileDevice } from '@/lib/check'
import type { RemoteWriteCondition } from './write-condition'
import { normalizeMemorySyncRecord } from '@/lib/memory/sync-record'

import { Store } from '@tauri-apps/plugin-store'
import { getGiteaConnection } from './gitea-connection'
import emitter from '@/lib/emitter'
import { decodeBase64ToBytes, decodeBase64ToString, getRemoteFileContent, parseSyncJson, syncDataError } from '@/lib/sync/remote-file'
import type { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'
import type { Mark } from '@/db/marks'
import type { Tag } from '@/db/tags'
import { mergeRecordTags, recordTagIds } from '@/lib/record-tags'
import { normalizeRemoteRecordSnapshot } from '@/db/record-snapshot'
import { createSyncTagResolver, normalizeTagSnapshot, normalizeTagBoolean, remapRemoteProtectedTags, projectConversationTagsForRemote, invalidateLocalTagSyncIdentity, type TagSyncIdentityBaseline } from '@/lib/tag-sync'
import { downloadRecordAssets, uploadRecordAssets } from '@/lib/sync/record-assets'
import { recordSyncTiming } from '@/lib/sync/sync-timing'
import { filterSyncData } from '@/config/sync-exclusions'
import type { CanvasProject } from '@/types/canvas'
import type { MemorySyncData, MemorySyncRecord } from '@/db/memories'
import { getDataSyncRepoName } from '@/lib/sync/repo-utils'
import {
  CANVAS_SYNC_ITEMS_DIRECTORY,
  CANVAS_SYNC_PATH,
  LEGACY_CANVAS_SYNC_PATH,
  prepareCanvasDownload,
  parseCanvasSyncIndex,
  normalizeRemoteCanvasProject,
  uploadCanvases,
} from '@/lib/sync/canvas-sync'
import {
  CONVERSATION_SYNC_DIRECTORY,
  CONVERSATION_SYNC_INDEX_PATH,
  parseConversationSyncIndex,
  downloadConversations,
  getConversationBusyCheck,
  getLocalConversationSyncFingerprint,
  getRemoteConversationSyncFingerprint,
  hasRemoteConversationSyncData,
  uploadConversations,
  getConversationSyncTagIds,
  getConversationSyncTagIdentity,
  acceptPlatformSwitchConversationTagIds,
} from '@/lib/sync/conversation-sync'
import useSettingStore from '@/stores/setting'
import { recordSyncSuccess, useSyncActivity } from '@/stores/sync-activity'
import {
  AUTO_DATA_SYNC_DOMAINS,
  normalizeAutoDataSyncDomains,
  parseAutoDataSyncMeta,
  assertDomainVersion,
  remoteDomainVersion,
  type AutoDataSyncRemoteMeta,
} from './data-sync-metadata'
import { canResumeTransfer, classifySyncFailure, recoveryDelay } from './sync-recovery'
import { syncQuotaDelay } from './sync-http-error'
import { noteRemoteChange, onSyncCatchUp, onSyncForeground, passiveCheckDelay, recentInventory, setSyncGenerationBusy, syncInteractionDelay, isSyncHidden } from './sync-scheduling'
import { DataSyncExecutor, planDomainSync, runDomainBatch, syncRetryDelay, type SyncDomain } from './sync-engine'

export { parseAutoDataSyncMeta }
export type AutoDataSyncDomain = SyncDomain
type AutoDataSyncProvider = 'github' | 'gitee' | 'gitlab' | 'gitea' | 's3' | 'webdav' | 'cloudFolder'
export type AutoDataSyncPhase =
  | 'idle'
  | 'checking_remote'
  | 'queued'
  | 'uploading'
  | 'downloading'
  | 'failed'
  | 'conflict'
  | 'waiting_provider'

export interface AutoDataSyncState {
  isSyncing: boolean
  phase: AutoDataSyncPhase
  currentDomain: AutoDataSyncDomain | null
  pendingCount: number
  lastError: string | null
  lastCompletedAt: number | null
  lastCompletedDomain: AutoDataSyncDomain | null
  lastCompletedMode: 'manual' | 'auto' | null
  lastFailedAt: number | null
  syncMode: 'auto' | 'manual' | null
  status: 'idle' | 'queued' | 'syncing' | 'failed' | 'conflict' | 'waiting_provider'
  affectedDomains: AutoDataSyncDomain[]
  ignoredDomains: AutoDataSyncDomain[]
  incompleteRestoreDomains: AutoDataSyncDomain[]
  backgroundRetryDomains: AutoDataSyncDomain[]
  readProgress: { current: number; total: number; path?: string } | null
}

// Ephemeral proof for deliberately emptying the trash. Never reconstruct
// deletion intent from an empty local database after a restart.
interface RecordPurge {
  sources: Set<string>
  condition?: RemoteWriteCondition
}

interface AutoDataSyncTask {
  purge?: RecordPurge
  id: string
  domain: AutoDataSyncDomain
  reason: string
  retryCount: number
  readyAt?: number
  waitingForReply?: boolean
  mode: 'auto' | 'manual'
}

type AutoDataSyncListener = (state: AutoDataSyncState) => void
type AutoDataSyncDomainFingerprints = Partial<Record<AutoDataSyncDomain, string>>
interface AutoDataSyncContentFingerprints {
  local: string
  remote: string
}
type RemoteFileEntry = {
  name?: string
  path?: string
  type?: string
  sha?: string
}
interface AutoDataSyncRecordSnapshot {
  schemaVersion: 1
  createdAt: string
  createdAtMs: number
  reason: string
  tags: Tag[]
  marks: Mark[]
  canvases: CanvasProject[]
  memoryData?: MemorySyncData
}
export interface AutoDataSyncDownloadOptions {
  domains?: AutoDataSyncDomain[]
}
export interface AutoDataSyncUploadOptions {
  domains?: AutoDataSyncDomain[]
}
interface AutoDataSyncGlobalRuntimeState {
  ownerId: string | null
  remoteMetaCheckTimer: ReturnType<typeof setTimeout> | null
  stopWatchingChat?: () => void
}
type AutoDataSyncGlobalScope = typeof globalThis & {
  __noteGenAutoDataSyncRuntimeState?: AutoDataSyncGlobalRuntimeState
}

const DEFAULT_AUTO_DATA_SYNC_DELAY = 1_000
const AUTO_DATA_SYNC_META_CACHE_TTL = 5_000
const CONVERSATION_SYNC_BUSY_WAIT_TIMEOUT = 30_000
const executor = new DataSyncExecutor()
const AUTO_DATA_SYNC_META_PATH = '.data/meta.json'
const AUTO_DATA_SYNC_TAGS_PATH = '.data/tags.json'
const AUTO_DATA_SYNC_MARKS_PATH = '.data/marks.json'
const AUTO_DATA_SYNC_MEMORIES_PATH = '.data/memories.json'
const AUTO_DATA_SYNC_SETTINGS_PATH = '.data/settings.json'
const AUTO_DATA_SYNC_DIRTY_DOMAINS_KEY = 'autoDataSyncDirtyDomains'
const AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_MS_KEY = 'autoDataSyncLastLocalUploadMetaUpdatedAtMs'
const AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY = 'autoDataSyncLastAppliedRemoteMetaUpdatedAtMs'
const AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_KEY = 'autoDataSyncLastLocalUploadMeta'
const AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_KEY = 'autoDataSyncLastAppliedRemoteMeta'
const AUTO_DATA_SYNC_RECORD_SNAPSHOTS_KEY = 'autoDataSyncRecordSnapshots'
const AUTO_DATA_SYNC_BASELINE_FINGERPRINTS_KEY = 'autoDataSyncBaselineFingerprints'
const AUTO_DATA_SYNC_MEMORY_SETTINGS_MIGRATED_KEY = 'autoDataSyncMemorySettingsMigrated'
const MAX_AUTO_DATA_SYNC_RECORD_SNAPSHOTS = 5
const AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`

let seq = 0
let queue: AutoDataSyncTask[] = []
let processing = false
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let providerRetryTimer: ReturnType<typeof setTimeout> | null = null
let taskRetryTimer: ReturnType<typeof setTimeout> | null = null
let remoteMetaCheckTimer: ReturnType<typeof setTimeout> | null = null
const selfHostedWakeTimers = new Map<AutoDataSyncDomain, ReturnType<typeof setTimeout>>()
let checkedDataTree: { key: string; at: number } | undefined
type RefreshTask = { provider: string; task: Promise<boolean> }
let recordsRefresh: RefreshTask | undefined
let drawingsRefresh: RefreshTask | undefined
let checkingMetadata = false
let lastCanvasProbe = 0
const indexProbes = new Map<'records' | 'conversations', { target: string; version: string; at: number; retry?: boolean }>()
let remoteMetaVisibilityListenerAttached = false
const remoteMetaCache = new Map<string, {
  value: AutoDataSyncRemoteMeta | null
  cachedAt: number
}>()
let remoteMetaGeneration = 0
const remoteMetaRequests = new Map<string, Promise<AutoDataSyncRemoteMeta | null>>()
let applyingRemote = false
let applyingRemoteDepth = 0
let repositoryChangePauseDepth = 0
const failedTasks: Partial<Record<AutoDataSyncDomain, AutoDataSyncTask>> = {}
const failedTaskErrors: Partial<Record<AutoDataSyncDomain, string>> = {}
// Session-only. Never advance a baseline or clear unsent edits for skipped data.
const backgroundRetries = new Map<AutoDataSyncDomain, { attempts: number; due: number; rateLimited: boolean; waitingForReply?: boolean }>()
let recoveryTimer: ReturnType<typeof setTimeout> | undefined
const ignoredVersions = new Map<AutoDataSyncDomain, number | null>()
// A partial restore must not publish its mixed snapshot on the next startup.
let incompleteRestores = new Set<AutoDataSyncDomain>()
let runtimeInitialized = false
const pendingDirtyWrites = new Set<Promise<void>>()
let dirtyWriteQueue: Promise<void> = Promise.resolve()

let state: AutoDataSyncState = {
  isSyncing: false,
  phase: 'idle',
  currentDomain: null,
  pendingCount: 0,
  lastError: null,
  lastCompletedAt: null,
  lastCompletedDomain: null,
  lastCompletedMode: null,
  lastFailedAt: null,
  syncMode: null,
  status: 'idle',
  affectedDomains: [],
  ignoredDomains: [],
  incompleteRestoreDomains: [],
  backgroundRetryDomains: [],
  readProgress: null,
}

const listeners = new Map<AutoDataSyncListener, boolean>()

async function getAutoDataSyncStateKey(baseKey: string, target?: AutoDataSyncProvider) {
  const store = await Store.load('store.json')
  const provider = target ?? await getAutoDataSyncProvider(store)
  const repo = provider === 'cloudFolder'
    ? (await store.get<CloudFolderConfig>('cloudFolderSyncConfig'))?.path || ''
    : provider === 's3' || provider === 'webdav'
      ? ''
      : await getDataSyncRepoName(provider)
  const scope = provider === 'gitea' ? (await getGiteaConnection()).repositoryScope : ''
  return `${baseKey}:${JSON.stringify(scope ? [provider, repo, scope] : [provider, repo])}`
}

async function getAutoDataSyncStateValue<T>(store: Store, baseKey: string) {
  const provider = await getAutoDataSyncProvider(store)
  const scopedValue = await store.get<T>(await getAutoDataSyncStateKey(baseKey, provider))
  if (scopedValue !== undefined && scopedValue !== null) return scopedValue
  if (provider === 'gitea' && (await getGiteaConnection()).repositoryScope) return undefined
  return await store.get<T>(baseKey)
}

async function needsMemorySettingsMigration(store: Store): Promise<boolean> {
  const enabledDomains = await getEnabledAutoDataSyncDomains()
  return enabledDomains.includes('settings')
    && await store.get<boolean>(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_MEMORY_SETTINGS_MIGRATED_KEY)) !== true
}

function getGlobalAutoDataSyncRuntimeState() {
  const globalScope = globalThis as AutoDataSyncGlobalScope

  if (!globalScope.__noteGenAutoDataSyncRuntimeState) {
    globalScope.__noteGenAutoDataSyncRuntimeState = {
      ownerId: null,
      remoteMetaCheckTimer: null,
    }
  }

  return globalScope.__noteGenAutoDataSyncRuntimeState
}

function mergeTags(localTags: Tag[], remoteTags: Tag[], previous: Record<string, number> = {}, baseline: TagSyncIdentityBaseline = {}) {
  const reconciled = remapRemoteProtectedTags(remoteTags, localTags, previous, baseline)
  const tags = [...new Map([
    ...normalizeTagSnapshot(localTags).map(tag => [tag.id, tag] as const), ...reconciled.tags.map(tag => [tag.id, tag] as const),
  ]).values()]
  return { tags, remoteTagIdMap: reconciled.ids }
}

function remapRecordTagReferences(marks: Mark[], ids: Map<number, number>) {
  return marks.map(mark => {
    if (recordTagIds(mark).some(id => !ids.has(id))) throw new Error('SYNC_SWITCH_MISSING_REFERENCE')
    return { ...mark, tagId: ids.get(mark.tagId)!, tagIds: mark.tagIds?.map(id => ids.get(id)!) }
  })
}

async function remoteTagSnapshot(store: Store, provider: AutoDataSyncProvider) {
  const content = await downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_TAGS_PATH)
  return content === null ? [] : normalizeTagSnapshot(JSON.parse(content))
}

async function remoteMarkSnapshot(store: Store, provider: AutoDataSyncProvider, allowMissing: boolean): Promise<Mark[]> {
  const content = await downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MARKS_PATH)
  if (content !== null) return JSON.parse(content) as Mark[] // Validated by the shared reader.
  if (allowMissing) return []
  throw new Error('SYNC_RECORDS_MISSING')
}

function marksShareCoreIdentity(left: Mark, right: Mark): boolean {
  return (left.sourceId || '') === (right.sourceId || '') &&
    left.tagId === right.tagId &&
    left.type === right.type &&
    (left.content || '') === (right.content || '') &&
    (left.desc || '') === (right.desc || '') &&
    (left.url || '') === (right.url || '')
}

function getMarkExactKey(mark: Mark): string {
  return JSON.stringify([
    mark.tagId,
    recordTagIds(mark),
    mark.tagUpdatedAt || 0,
    mark.type,
    mark.content || '',
    mark.desc || '',
    mark.url || '',
    mark.sourceId || '',
    mark.deleted,
    mark.createdAt,
  ])
}

function getMarkSyncKey(mark: Mark): string {
  return JSON.stringify([
    mark.id,
    mark.tagId,
    recordTagIds(mark),
    mark.tagUpdatedAt || 0,
    mark.type,
    mark.content || '',
    mark.desc || '',
    mark.url || '',
    mark.sourceId || '',
    Number(mark.deleted) || 0,
    mark.createdAt,
  ])
}

function getTagSyncKey(tag: Tag): string {
  return JSON.stringify([
    tag.id,
    tag.name,
    normalizeTagBoolean(tag.isLocked) ?? false,
    normalizeTagBoolean(tag.isPin) ?? false,
    Number(tag.sortOrder) || 0,
  ])
}

function getMemorySyncKey(memory: MemorySyncRecord): string {
  return stableSerialize(memory)
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`
  }

  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
      .join(',')}}`
  }

  return JSON.stringify(value) ?? 'undefined'
}

function mergeMarksById(
  localMarks: Mark[],
  remoteMarks: Mark[],
): Mark[] {
  const merged = new Map<number, Mark>()
  const exactKeyToId = new Map<string, number>()
  const sourceIdToId = new Map<string, number>()
  let maxId = Math.max(0, ...localMarks.map(mark => mark.id))

  for (const mark of localMarks) {
    merged.set(mark.id, mark)
    exactKeyToId.set(getMarkExactKey(mark), mark.id)
    if (mark.sourceId) sourceIdToId.set(mark.sourceId, mark.id)
  }

  for (const normalizedRemoteMark of remoteMarks) {
    const sourceDuplicateId = normalizedRemoteMark.sourceId
      ? sourceIdToId.get(normalizedRemoteMark.sourceId)
      : undefined
    if (sourceDuplicateId !== undefined) {
      const existingSourceMark = merged.get(sourceDuplicateId)
      if (existingSourceMark) {
        const content = normalizedRemoteMark.createdAt >= existingSourceMark.createdAt
          ? { ...normalizedRemoteMark, id: sourceDuplicateId }
          : existingSourceMark
        const nextMark = mergeRecordTags(existingSourceMark, normalizedRemoteMark, content)
        merged.set(sourceDuplicateId, nextMark)
        exactKeyToId.set(getMarkExactKey(nextMark), sourceDuplicateId)
        continue
      }
    }
    const exactDuplicateId = exactKeyToId.get(getMarkExactKey(normalizedRemoteMark))
    if (exactDuplicateId !== undefined) {
      continue
    }

    const localMark = merged.get(normalizedRemoteMark.id)

    if (!localMark) {
      merged.set(normalizedRemoteMark.id, normalizedRemoteMark)
      exactKeyToId.set(getMarkExactKey(normalizedRemoteMark), normalizedRemoteMark.id)
      if (normalizedRemoteMark.sourceId) sourceIdToId.set(normalizedRemoteMark.sourceId, normalizedRemoteMark.id)
      maxId = Math.max(maxId, normalizedRemoteMark.id)
      continue
    }

    if (marksShareCoreIdentity(localMark, normalizedRemoteMark)) {
      const content = normalizedRemoteMark.createdAt >= localMark.createdAt ? normalizedRemoteMark : localMark
      const nextMark = mergeRecordTags(localMark, normalizedRemoteMark, content)
      merged.set(localMark.id, nextMark)
      exactKeyToId.set(getMarkExactKey(nextMark), localMark.id)
      continue
    }

    maxId += 1
    const remappedRemoteMark = {
      ...normalizedRemoteMark,
      id: maxId,
    }
    merged.set(maxId, remappedRemoteMark)
    exactKeyToId.set(getMarkExactKey(remappedRemoteMark), maxId)
    if (remappedRemoteMark.sourceId) sourceIdToId.set(remappedRemoteMark.sourceId, maxId)
  }

  return Array.from(merged.values())
}

function warnAutoDataSync(message: string, details?: Record<string, unknown>) {
  const payload: Record<string, unknown> = { ...details, message }
  if (details && Object.prototype.hasOwnProperty.call(details, 'message')) {
    payload.error = details.message
  }
  console.warn('[AutoDataSync]', JSON.stringify(payload))
}

function getAutoDataSyncErrorMessage(error: unknown, fallback: string): string {
  const redact = (value: string) => value.replace(/([?&]access_token=)[^&\s]+/gi, '$1[redacted]')
  if (typeof error === 'string' && error.trim()) return redact(error)
  if (error && typeof error === 'object') {
    const value = error as Record<string, unknown>
    if (typeof value.message === 'string' && value.message.trim()) {
      const status = String(value.status ?? '')
      const prefix = /^[45]\d{2}$/.test(status) && !value.message.includes(status) ? `HTTP ${status}: ` : ''
      return prefix + redact(value.message)
    }
    const details = [value.code, value.status]
      .filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')
    return details.length > 0 ? `${fallback} (${details.join(', ')})` : fallback
  }
  return fallback
}

function reportReadProgress(current: number, total: number) {
  // Avoid rendering every status consumer for each file in large snapshots.
  const previous = state.readProgress
  if (current > 0 && current !== total && previous && current - previous.current < Math.ceil(total / 100)) return
  state = { ...state, readProgress: { current, total } }
  // Keep per-item updates out of the canvas sidebar, banners and dialogs.
  listeners.forEach((includeProgress, listener) => {
    if (includeProgress) listener(state)
  })
}

function updateState(next: Partial<AutoDataSyncState>) {
  if (next.phase) next.readProgress = null
  if (next.phase === 'idle' && next.lastError === undefined) next.lastError = null
  if (next.phase === 'idle') {
    // Keep unresolved problems visible while independent domains finish.
    const failed = AUTO_DATA_SYNC_DOMAINS.filter(domain => failedTaskErrors[domain])
    if (failed.length) {
      const error = [...new Set(failed.map(domain => failedTaskErrors[domain]))].join('\n')
      next = { ...next, status: 'failed', phase: 'failed', affectedDomains: failed, lastError: error,
        lastFailedAt: state.lastError === error && state.lastFailedAt ? state.lastFailedAt : Date.now() }
    }
  }
  const affectedDomains = next.affectedDomains
    ?? (next.currentDomain ? [next.currentDomain] : undefined)
    ?? (next.phase === 'idle' ? [] : state.affectedDomains)
  state = {
    ...state,
    ...next,
    affectedDomains,
    incompleteRestoreDomains: [...incompleteRestores],
    backgroundRetryDomains: [...backgroundRetries.keys()],
    ignoredDomains: Array.from(new Set([...ignoredVersions.keys(), ...incompleteRestores])),
    pendingCount: queue.length,
  }
  emitter.emit('auto-data-sync-state-changed', state)
  listeners.forEach((_, listener) => listener(state))
}

function clearFailedAutoDataSyncTasks() {
  ignoredVersions.clear()
  clearTimeout(recoveryTimer)
  backgroundRetries.clear()
  delete failedTasks.records
  delete failedTasks.settings
  delete failedTasks.conversations
  delete failedTaskErrors.records
  delete failedTaskErrors.settings
  delete failedTaskErrors.conversations
}

function clearFailedAutoDataSyncDomains(domains: AutoDataSyncDomain[]) {
  for (const domain of domains) {
    ignoredVersions.delete(domain)
    backgroundRetries.delete(domain)
    delete failedTasks[domain]
    delete failedTaskErrors[domain]
  }
}

export function getAutoDataSyncState(): AutoDataSyncState {
  return { ...state }
}

export function subscribeAutoDataSyncState(listener: AutoDataSyncListener, includeProgress = false): () => void {
  listeners.set(listener, includeProgress)
  listener(getAutoDataSyncState())

  return () => {
    listeners.delete(listener)
  }
}

export function setAutoDataSyncApplyingRemote(value: boolean) {
  applyingRemoteDepth = value
    ? applyingRemoteDepth + 1
    : Math.max(0, applyingRemoteDepth - 1)
  applyingRemote = applyingRemoteDepth > 0
}

export function isAutoDataSyncApplyingRemote(): boolean {
  return applyingRemote
}

export function enqueueAutoDataSync(
  domain: AutoDataSyncDomain, reason = 'change', mode: 'auto' | 'manual' = 'auto', removedSources?: string[],
) {
  if (useSettingStore.getState().primaryBackupMethod === 'local') return
  // Snapshot imports use direct SQL. Keep user edits received during remote reads.
  const userEdit = domain !== 'settings' || reason.startsWith('memory:')
  if (repositoryChangePauseDepth > 0) {
    // Invalidate a transfer still draining before the switch takes its snapshot.
    executor.changed(domain)
    return
  }
  if (applyingRemote && !userEdit && useSettingStore.getState().primaryBackupMethod !== 'selfHosted') return

  if (useSettingStore.getState().primaryBackupMethod === 'selfHosted') {
    const wakeSelfHosted = async () => {
      if (domain === 'settings' && !reason.startsWith('memory:')) {
        const { enqueueSelfHostedSettingChange } = await import('@/db/self-hosted-sync')
        await enqueueSelfHostedSettingChange(reason)
      }
      const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
      void getSelfHostedSyncRuntime().wake(`data:${domain}`)
    }
    if (domain === 'records' && mode === 'auto') {
      const previousTimer = selfHostedWakeTimers.get(domain)
      if (previousTimer) clearTimeout(previousTimer)
      selfHostedWakeTimers.set(domain, setTimeout(() => {
        selfHostedWakeTimers.delete(domain)
        void wakeSelfHosted()
      }, 250))
    } else {
      void wakeSelfHosted()
    }
    return
  }

  executor.changed(domain)
  if (incompleteRestores.has(domain)) {
    trackAutoDataSyncDirtyWrite(domain)
    return
  }
  // Coalesce edits during an outage without resetting the server backoff.
  if (mode === 'auto' && backgroundRetries.has(domain)) {
    trackAutoDataSyncDirtyWrite(domain)
    scheduleBackgroundRecovery()
    return
  }
  // A new local edit or an explicit upload supersedes the ignored attempt.
  clearFailedAutoDataSyncDomains([domain])
  // One pending task per domain. A later edit resets backoff without
  // demoting a user-initiated transfer to an automatic one.
  let pending = queue.find(task => task.domain === domain)
  if (pending) {
    pending.reason = reason
    if (mode === 'manual') pending.mode = mode
    pending.readyAt = undefined
    pending.retryCount = 0
  } else {
    pending = { id: `${Date.now()}-${++seq}`, domain, reason, retryCount: 0, mode }
    queue.push(pending)
  }
  if (domain === 'records' && removedSources?.length) {
    pending.purge ??= { sources: new Set<string>() }
    for (const source of removedSources) pending.purge.sources.add(source)
  }
  trackAutoDataSyncDirtyWrite(domain)

  updateState({
    status: processing ? 'syncing' : 'queued',
    phase: processing ? 'uploading' : 'queued',
    lastError: null,
  })
  scheduleProcess(mode === 'manual' ? 0 : DEFAULT_AUTO_DATA_SYNC_DELAY)
}

export function enqueueAllAutoDataSync(reason = 'manual-sync', mode: 'auto' | 'manual' = 'manual') {
  enqueueAutoDataSync('records', reason, mode)
  enqueueAutoDataSync('settings', reason, mode)
  enqueueAutoDataSync('conversations', reason, mode)
}

// Single-item canvas operations and older chat clients share the same pause,
// recovery and partial-restore barriers as the domain queue.
export function runDirectDataSync(domain: AutoDataSyncDomain, operation: () => Promise<boolean>) {
  const current = executor.capture(domain)
  return executor.run(async () => {
    const store = await Store.load('store.json')
    if (!current() || repositoryChangePauseDepth || await store.get('platformSwitchRecovery')) return false
    await loadIncompleteRestores(store)
    if (incompleteRestores.has(domain) || repositoryChangePauseDepth || !current()) return false
    return operation()
  })
}

// Direct index writes bypass publishDomain. Notify other clients only when
// the domain already exists and we have seen its current revision. A partial
// write cannot acknowledge outstanding edits in the rest of the domain.
export function runIndexedDataSyncWrite(
  domain: 'records' | 'conversations', operation: (current: () => boolean) => Promise<boolean>,
) {
  const revision = executor.capture(domain)
  return runDirectDataSync(domain, async () => {
    const store = await Store.load('store.json')
    const provider = await getAutoDataSyncProvider(store)
    if (provider !== useSettingStore.getState().primaryBackupMethod || syncQuotaDelay(provider, true)) return false
    const observed = await downloadAutoDataSyncMetaUncached(store, provider)
    const tracked = observed?.hasExplicitDomainStates && observed.domainStates[domain]
      && !(await getRemoteMetaDecision(store, observed, undefined, domain)).remoteIsNewer
    const current = () => revision() && !repositoryChangePauseDepth && useSettingStore.getState().primaryBackupMethod === provider
    if (!current() || provider !== await getAutoDataSyncProvider(store)) return false
    if (!await operation(current)) return false
    invalidateRemoteMeta()
    checkedDataTree = undefined
    indexProbes.delete(domain)
    if (tracked && current() && provider === await getAutoDataSyncProvider(store)) {
      try {
        await uploadAutoDataSyncMeta([domain], undefined, provider, observed)
      } catch (error) {
        // The index is already committed. Never replay a deletion just
        // because another writer won the metadata race.
        warnAutoDataSync('index version notification deferred', { provider, domain, error: getAutoDataSyncErrorMessage(error, 'Metadata changed') })
      }
    }
    return true
  })
}

export async function flushAutoDataSyncNow(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }

  await processQueue()
}

function cancelPendingAutoDataSyncUpload() {
  const pendingCount = queue.length
  const hadDebounceTimer = Boolean(debounceTimer)

  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (taskRetryTimer) {
    clearTimeout(taskRetryTimer)
    taskRetryTimer = null
  }

  queue = []

  if (pendingCount > 0 || hadDebounceTimer) {
    updateState({
      pendingCount: 0,
      status: state.isSyncing ? state.status : 'idle',
      phase: state.isSyncing ? state.phase : 'idle',
    })
  }
}

export async function prepareAutoDataSyncForRepositoryChange() {
  repositoryChangePauseDepth += 1
  recordsRefresh = drawingsRefresh = undefined
  lastCanvasProbe = 0
  indexProbes.clear()
  checkedDataTree = undefined
  clearTimeout(recoveryTimer)
  if (providerRetryTimer) {
    clearTimeout(providerRetryTimer)
    providerRetryTimer = null
  }
  await executor.idle()
  await Promise.all(Array.from(pendingDirtyWrites))
  cancelPendingAutoDataSyncUpload()
  while (processing || applyingRemote) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

export type InitialDataSyncStrategy = 'auto' | 'merge' | 'deferred' | 'resume'

async function restoreStateKey(store: Store, provider: AutoDataSyncProvider) {
  const scope = JSON.stringify([
    await getAutoDataSyncMetaCacheKey(store, provider),
    // Application data uses the default repository across file workspaces.
    await store.get(`${provider}CustomUrl`) || '',
    await store.get(`${provider}Username`) || '',
    await store.get(`${provider}Branch`) || '',
  ])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function loadIncompleteRestores(store: Store) {
  const ledger = await Store.load('sync_pending_restores.json')
  if (!incompleteRestores.size && !(await ledger.keys()).length) return
  const key = await restoreStateKey(store, await getAutoDataSyncProvider(store))
  const pending = new Set(normalizeAutoDataSyncDomains(await ledger.get(key)))
  if (pending.size === incompleteRestores.size && [...pending].every(domain => incompleteRestores.has(domain))) return
  incompleteRestores = pending
  updateState({})
}

/** Platform switching owns reconciliation until its previewed plan is verified. */
export async function completePlatformSwitchData(domains: AutoDataSyncDomain[], writeMeta?: (content: string) => Promise<void>, target?: AutoDataSyncProvider) {
  if (domains.length) {
    const revisions = domains.map(domain => executor.capture(domain))
    await uploadAutoDataSyncMeta(domains, writeMeta, target)
    if (!target) {
      const store = await Store.load('store.json')
      for (const [index, domain] of domains.entries()) {
        await storeAutoDataSyncBaselineFingerprints(store, [domain], revisions[index])
        await finishDomain(domain, revisions[index])
      }
    }
  }
}

/** Finalize a verified target without ever consulting/changing the primary platform. */
export async function acceptPlatformSwitchTargetData(
  selected: AutoDataSyncDomain[], target: AutoDataSyncProvider,
  incomplete: AutoDataSyncDomain[] = [], verifiedMeta?: AutoDataSyncRemoteMeta | null,
) {
  if (!selected.length) return
  const store = await Store.load('store.json')
  const ledger = await Store.load('sync_pending_restores.json')
  const scope = await restoreStateKey(store, target)
  const previous = normalizeAutoDataSyncDomains(await ledger.get(scope))
  const pending = [...previous.filter(domain => !selected.includes(domain)), ...incomplete]
  if (previous.length || pending.length) {
    if (pending.length) await ledger.set(scope, pending)
    else await ledger.delete(scope)
    await ledger.save()
  }
  const domains = selected.filter(domain => !incomplete.includes(domain))
  if (!domains.length) return
  const meta = verifiedMeta === undefined ? await downloadAutoDataSyncMetaUncached(store, target) : verifiedMeta
  await cacheAutoDataSyncMeta(store, target, meta)
  const key = (base: string) => getAutoDataSyncStateKey(base, target)
  if (meta && !pending.length) {
    await store.set(await key(AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY), meta.updatedAtMs)
    await store.set(await key(AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_KEY), meta)
  }
  for (const domain of domains) {
    const version = remoteDomainVersion(meta, domain)
    if (version !== null) await store.set(await key(`${AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY}:${domain}`), version)
  }
  const dirtyKey = await key(AUTO_DATA_SYNC_DIRTY_DOMAINS_KEY)
  const dirty = await store.get<AutoDataSyncDomain[]>(dirtyKey)
    ?? (target === await getAutoDataSyncProvider(store) ? await getAutoDataSyncDirtyDomains(store) : [])
  await store.set(dirtyKey, dirty.filter(domain => !domains.includes(domain)))
  const baselineKey = await key(AUTO_DATA_SYNC_BASELINE_FINGERPRINTS_KEY)
  const fingerprints = await store.get<Record<string, string>>(baselineKey)
    ?? (target === await getAutoDataSyncProvider(store) ? await getAutoDataSyncBaselineFingerprints(store) : {})
  for (const domain of domains) fingerprints[domain] = await getLocalAutoDataSyncDomainFingerprint(store, domain, target)
  await store.set(baselineKey, fingerprints)
  if (domains.includes('settings')) await store.set(await key(AUTO_DATA_SYNC_MEMORY_SETTINGS_MIGRATED_KEY), true)
  await store.save()
}

export function reconcilePlatformSwitchData(): Promise<void> {
  return executor.run(reconcileDomains)
}

async function reconcileDomains() {
  if (repositoryChangePauseDepth > 0) return
  if (processing || applyingRemote) throw new Error('Data synchronization is busy; retry when it finishes')
  cancelPendingAutoDataSyncUpload()
  clearFailedAutoDataSyncTasks()
  await loadIncompleteRestores(await Store.load('store.json'))
  const domains = (await getEnabledAutoDataSyncDomains()).filter(domain => !incompleteRestores.has(domain))
  if (!domains.length) return
  if (!await isAutoDataSyncProviderConfigured()) {
    updateState({ phase: 'waiting_provider', status: 'waiting_provider', isSyncing: false })
    return
  }
  await markAutoDataSyncDomainsDirty(domains)
  await syncDomainBatch(domains, domain => mergeDomain(domain, executor.capture(domain), 'auto', 'initial'))
  startPeriodicAutoDataSyncMetaCheck()
}

export function finishAutoDataSyncRepositoryChange(strategy: InitialDataSyncStrategy = 'auto'): Promise<void> {
  repositoryChangePauseDepth = Math.max(0, repositoryChangePauseDepth - 1)
  incompleteRestores.clear()
  invalidateRemoteMeta()
  clearFailedAutoDataSyncTasks()
  updateState({
    isSyncing: false,
    phase: 'idle',
    currentDomain: null,
    pendingCount: 0,
    lastError: null,
    lastCompletedAt: null,
    lastCompletedDomain: null,
    lastCompletedMode: null,
    lastFailedAt: null,
    syncMode: null,
    status: 'idle',
  })
  return (async () => {
    if (repositoryChangePauseDepth > 0) return
    const store = await Store.load('store.json')
    if (['selfHosted', 'local'].includes(await store.get<string>('primaryBackupMethod') || '')) return
    await loadIncompleteRestores(store)
    if (strategy === 'deferred' || strategy === 'resume') {
      if (!await store.get('platformSwitchRecovery')) {
        startPeriodicAutoDataSyncMetaCheck()
        if (strategy === 'resume') await checkRemoteAutoDataSync('startup', { uploadDirtyDomains: true })
      }
      return
    }
    if (strategy !== 'auto') {
      await reconcilePlatformSwitchData()
      return
    }
    if (!await isAutoDataSyncProviderConfigured()) {
      updateState({ phase: 'waiting_provider', status: 'waiting_provider', isSyncing: false })
      scheduleProviderRetry()
      return
    }

    // A repository has its own independent baseline. Existing local data may
    // be clean relative to the previous repository but still be absent from
    // the new one, so every enabled domain must participate in the first
    // reconciliation for the new target.
    const enabledDomains = await getEnabledAutoDataSyncDomains()
    await markAutoDataSyncDomainsDirty(enabledDomains)
    startPeriodicAutoDataSyncMetaCheck()
    await checkRemoteAutoDataSync('startup', { uploadDirtyDomains: true, force: true })
  })()
}

function trackAutoDataSyncDirtyWrite(domain: AutoDataSyncDomain) {
  const operation = markAutoDataSyncDirty(domain)
  pendingDirtyWrites.add(operation)
  void operation.finally(() => pendingDirtyWrites.delete(operation))
}

export function uploadAutoDataSyncNow(options: AutoDataSyncUploadOptions = {}): Promise<void> {
  return executor.run(() => uploadRequestedDomains(options))
}

async function uploadRequestedDomains(options: AutoDataSyncUploadOptions) {
  if (repositoryChangePauseDepth > 0) throw new Error('SYNC_SWITCH_STALE')
  if (!await isAutoDataSyncProviderConfigured()) {
    updateState({
      isSyncing: false,
      phase: 'waiting_provider',
      currentDomain: null,
      syncMode: null,
      status: 'waiting_provider',
      lastError: null,
    })
    throw new Error('Sync provider is not configured')
  }

  const store = await Store.load('store.json')
  const provider = await getAutoDataSyncProvider(store)
  await loadIncompleteRestores(store)
  const requestedDomains = Array.from(new Set(options.domains?.length ? options.domains : await getEnabledAutoDataSyncDomains()))
  const dirty = await getAutoDataSyncDirtyDomains(store)
  const meta = await downloadAutoDataSyncMetaUncached(store, provider)
  const changed = meta ? await getRemoteNewerDomains(store, meta, requestedDomains) : []
  for (const domain of requestedDomains) {
    if (!meta || dirty.includes(domain) || changed.includes(domain)) enqueueAutoDataSync(domain, 'manual-upload', 'manual')
  }
  await drainQueue()
  if (requestedDomains.some(domain => incompleteRestores.has(domain))) throw new Error('SYNC_RESTORE_INCOMPLETE')

  if (state.status === 'waiting_provider') {
    throw new Error('Sync provider is not configured')
  }

  if (
    (state.status === 'failed' || state.status === 'conflict')
    && state.affectedDomains.some(domain => requestedDomains.includes(domain))
  ) {
    throw new Error(state.lastError || 'Failed to upload records and settings')
  }
}

async function syncDomainBatch(
  domains: AutoDataSyncDomain[], operation: (domain: AutoDataSyncDomain) => Promise<boolean>,
  mode: 'auto' | 'manual' = 'auto',
) {
  const failures = await runDomainBatch(domains, async domain => {
    if (repositoryChangePauseDepth > 0) return
    if (!await operation(domain)) throw new Error(state.lastError || 'Failed to sync app data')
  })
  if (failures.size) reportDomainFailures(failures, mode)
  return !failures.size && !repositoryChangePauseDepth
}

function reportDomainFailures(failures: Map<AutoDataSyncDomain, string>, mode: 'auto' | 'manual' = 'auto') {
  updateState({
    isSyncing: false, phase: 'failed', status: 'failed', currentDomain: null,
    syncMode: mode, lastError: [...new Set(failures.values())].join('\n'), lastFailedAt: Date.now(),
    affectedDomains: [...failures.keys()],
  })
}

export function downloadAutoDataSyncNow(
  mode: 'auto' | 'manual' = 'manual',
  knownRemoteMeta: AutoDataSyncRemoteMeta | null = null,
  options: AutoDataSyncDownloadOptions = {}
): Promise<boolean> {
  return executor.run(async () => {
    if (repositoryChangePauseDepth > 0) return false
    if (!await isAutoDataSyncProviderConfigured()) {
      updateState({ isSyncing: false, phase: 'waiting_provider', status: 'waiting_provider', currentDomain: null, syncMode: null })
      return false
    }
    const store = await Store.load('store.json')
    const provider = await getAutoDataSyncProvider(store)
    await loadIncompleteRestores(store)
    const domains = options.domains ?? await getEnabledAutoDataSyncDomains()
    const remoteMeta = knownRemoteMeta ?? await downloadAutoDataSyncMetaUncached(store, provider)
    await cacheAutoDataSyncMeta(store, provider, remoteMeta)
    return syncDomainBatch(domains, async domain => {
      if (incompleteRestores.has(domain)) throw new Error('SYNC_RESTORE_INCOMPLETE')
      const current = executor.capture(domain)
      const dirty = queue.some(task => task.domain === domain) || (await getAutoDataSyncDirtyDomains(store)).includes(domain)
      const action = await decideDomain(store, provider, domain, dirty, true)
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      return action === 'merge'
        ? mergeDomain(domain, current, mode, 'refresh', remoteMeta)
        : downloadDomain(domain, current, mode, remoteMeta)
    }, mode)
  })
}

function sameRows<T extends { id: number }>(left: T[], right: T[]) {
  if (left.length !== right.length) return false
  const indexed = new Map(left.map(row => [row.id, row] as const))
  return indexed.size === left.length && new Set(right.map(row => row.id)).size === right.length
    && right.every(row => stableSerialize(indexed.get(row.id)) === stableSerialize(row))
}

async function refreshMemoriesIfChanged(
  next: MemorySyncData | null, current: () => boolean, previous?: MemorySyncData | null,
) {
  if (!next) return
  const db = await import('@/db/memories')
  if (stableSerialize(previous ?? await db.getMemorySyncData()) === stableSerialize(next)) return
  if (!current()) throw new Error('SYNC_SWITCH_STALE')
  await db.replaceMemorySyncData(next)
  const { default: memories } = await import('@/stores/memories')
  await Promise.all([memories.getState().loadMemories(), memories.getState().loadStats(), memories.getState().loadPolicy()])
}

async function confirmRemoteVersion(
  store: Store, provider: AutoDataSyncProvider, domain: AutoDataSyncDomain, observed: AutoDataSyncRemoteMeta | null,
) {
  const actual = await downloadAutoDataSyncMetaUncached(store, provider)
  try { assertDomainVersion(domain, observed, actual) }
  catch {
    // Replan only before touching this snapshot. Post-write conflicts still
    // require full reconciliation and must never be blindly replayed.
    invalidateRemoteMeta()
    throw new Error('SYNC_INDEX_CHANGED')
  }
}

async function refreshSyncedSettings(refresh: () => Promise<unknown>) {
  setAutoDataSyncApplyingRemote(true)
  try {
    await refresh()
  } finally {
    setAutoDataSyncApplyingRemote(false)
  }
}

async function downloadDomain(
  domain: AutoDataSyncDomain, current: () => boolean, mode: 'auto' | 'manual', remoteMeta: AutoDataSyncRemoteMeta | null,
): Promise<boolean> {
  const downloadStartedAt = Date.now()
  const store = await Store.load('store.json')
  const provider = await getAutoDataSyncProvider(store)
  const domainsToDownload = [domain]
  const shouldDownloadRecords = domain === 'records'
  const shouldDownloadSettings = domain === 'settings'
  const shouldDownloadConversations = domain === 'conversations'
  if (shouldDownloadConversations) await waitForConversationSyncIdle()
  if (!current()) return false
  let localRecordSnapshot: AutoDataSyncRecordSnapshot | null = null
  let recordSnapshotApplied = false
  let downloadStage = 'initialize'
  updateState({
    isSyncing: true,
    phase: 'downloading',
    currentDomain: domain,
    syncMode: mode,
    status: 'syncing',
    lastError: null,
    affectedDomains: domainsToDownload,
  })

  try {
    const [
      { default: useTagStore },
      { default: useMarkStore },
      { default: useSettingsSyncStore },
      { default: useSettingStore },
    ] = await Promise.all([
      import('@/stores/tag'),
      import('@/stores/mark'),
      import('@/stores/settingsSync'),
      import('@/stores/setting'),
    ])

    let tagResult: Tag[] = []
    let markResult: Mark[] = []
    let settingsResult = true
    let conversationResult = true

    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    if (shouldDownloadRecords) {
      const domainStartedAt = Date.now()
      downloadStage = 'download-tags'
      tagResult = await remoteTagSnapshot(store, provider)
      downloadStage = 'download-marks'
      markResult = await remoteMarkSnapshot(store, provider, false)
      const { replaceRecordSnapshot } = await import('@/db/record-snapshot')
      downloadStage = 'save-local-record-snapshot'
      localRecordSnapshot = await createAutoDataSyncLocalRecordSnapshot(`before-download:${mode}`)
      downloadStage = 'reconcile-record-tags'
      const localTags = localRecordSnapshot.tags
      const downloadedTags = tagResult
      const downloadedMarks = markResult
      const reconciled = remapRemoteProtectedTags(tagResult, localTags, await getConversationSyncTagIds(provider), await getConversationSyncTagIdentity(provider))
      markResult = markResult.map(createSyncTagResolver(reconciled.tags, reconciled.ids).record)
      const db = await import('@/db').then(module => module.getDb())
      const messageTags = await db.select<Array<{ tagId: number }>>('select distinct tagId from chats where tagId > 0')
      const dependencies = new Set([...markResult.flatMap(recordTagIds), ...messageTags.map(message => message.tagId)])
      tagResult = [...new Map([
        ...localTags.filter(tag => dependencies.has(tag.id)).map(tag => [tag.id, tag] as const),
        ...reconciled.tags.map(tag => [tag.id, tag] as const),
      ]).values()]
      downloadStage = 'download-record-assets'
      await downloadRecordAssets(markResult, current)
      downloadStage = 'download-canvases'
      const applyCanvases = await prepareCanvasDownload('merge', current, reportReadProgress)
      const { default: useCanvasStore, hasPendingCanvasEdits } = await import('@/stores/canvas')
      // A writer may be between the data files and the metadata commit.
      // Confirm the exact snapshot before removing previously synced rows.
      const incoming = new Set(downloadedMarks.map(mark => mark.sourceId || mark.id))
      if (localRecordSnapshot.marks.some(mark => !incoming.has(mark.sourceId || mark.id))
        && (!sameRows(downloadedMarks, await remoteMarkSnapshot(store, provider, false))
          || !sameRows(downloadedTags, await remoteTagSnapshot(store, provider)))) {
        throw new Error('SYNC_INDEX_CHANGED')
      }
      await confirmRemoteVersion(store, provider, domain, remoteMeta)
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      if (hasPendingCanvasEdits()) throw new Error('SYNC_LOCAL_BUSY')
      const tagsChanged = !sameRows(localTags, tagResult)
      const marksChanged = !sameRows(localRecordSnapshot.marks, markResult)
      if (tagsChanged || marksChanged) {
        downloadStage = 'replace-record-snapshot'
        await replaceRecordSnapshot(markResult, tagResult)
        recordSnapshotApplied = true
      }
      await acceptPlatformSwitchConversationTagIds(reconciled.ids, provider, downloadedTags, tagResult)
      downloadStage = 'apply-canvases'
      const canvases = await applyCanvases()
      recordSnapshotApplied ||= canvases.changed
      if (canvases.changed) await useCanvasStore.getState().loadProjects()
      if (tagsChanged) await useTagStore.getState().fetchTags()
      if (marksChanged || tagsChanged) {
        downloadStage = 'refresh-marks'
        await Promise.all([
          useMarkStore.getState().fetchMarks(),
          isMobileDevice() ? undefined : useMarkStore.getState().fetchAllMarks(),
        ])
      }
      recordSyncTiming('domainDownload', domainStartedAt, {
        domain: 'records',
        tags: tagResult.length,
        marks: markResult.length,
      })
    }

    if (shouldDownloadSettings) {
      const domainStartedAt = Date.now()
      downloadStage = 'download-memories'
      const memories = await getRemoteMemorySyncData(store, provider)
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      downloadStage = 'download-settings'
      await confirmRemoteVersion(store, provider, domain, remoteMeta)
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      settingsResult = await useSettingsSyncStore.getState().downloadSettings({ allowMissingRemote: true, current })
      if (settingsResult) {
        downloadStage = 'apply-memories'
        if (!current()) throw new Error('SYNC_SWITCH_STALE')
        await refreshMemoriesIfChanged(memories, current)
      }
      recordSyncTiming('domainDownload', domainStartedAt, {
        domain: 'settings',
        success: settingsResult,
      })
    }
    if (shouldDownloadConversations) {
      const domainStartedAt = Date.now()
      downloadStage = 'download-conversations'
      conversationResult = await downloadConversations({ current, progress: reportReadProgress })
      recordSyncTiming('domainDownload', domainStartedAt, {
        domain: 'conversations',
        success: conversationResult,
      })
    }

    if (!tagResult || !markResult || !settingsResult || !conversationResult) {
      throw new Error('Failed to download app data')
    }

    if (shouldDownloadSettings) {
      downloadStage = 'refresh-settings-store'
      await refreshSyncedSettings(useSettingStore.getState().initSettingData)
    }

    downloadStage = 'apply-remote-meta'
    if (current()) {
      await storeAutoDataSyncBaselineFingerprints(store, domainsToDownload, current)
      if (remoteMeta && current()) await markAutoDataSyncRemoteMetaApplied(remoteMeta, domainsToDownload)
      await finishDomain(domain, current)
    }

    updateState({
      isSyncing: false,
      phase: 'idle',
      currentDomain: null,
      syncMode: null,
      status: 'idle',
      lastError: null,
    })
    return true
  } catch (error) {
    const message = getAutoDataSyncErrorMessage(error, 'Failed to download app data')
    warnAutoDataSync('download failed', { stage: downloadStage, error: message })
    if (localRecordSnapshot && recordSnapshotApplied && downloadStage !== 'apply-remote-meta' && current()) {
      await restoreAutoDataSyncLocalRecordSnapshot(localRecordSnapshot, `download-failed:${mode}`, current)
    }
    throw new Error(`${downloadStage}: ${message}`)
  } finally {
    recordSyncTiming('autoDataDownload', downloadStartedAt, {
      mode,
      domains: domainsToDownload,
      status: state.status,
    })
  }
}

// A records pull already includes canvases. A drawing-only gesture must not
// replace tags or marks, or acknowledge the whole records domain as synced.
export function refreshRemoteDrawingsNow(): Promise<boolean> {
  const provider = useSettingStore.getState().primaryBackupMethod
  if (recordsRefresh?.provider === provider || provider === 'selfHosted' || provider === 'local') {
    return refreshRemoteRecordsNow()
  }
  if (drawingsRefresh?.provider === provider) return drawingsRefresh.task
  const task = executor.run(async () => {
    if (repositoryChangePauseDepth || useSettingStore.getState().primaryBackupMethod !== provider) return false
    if (!await isAutoDataSyncProviderConfigured()) return true
    const store = await Store.load('store.json')
    const target = await getAutoDataSyncProvider(store)
    if (target !== provider || syncQuotaDelay(target, true)) return false
    await loadIncompleteRestores(store)
    if (incompleteRestores.has('records') || ignoredVersions.has('records')) return false
    const current = executor.capture('records')
    const meta = await downloadAutoDataSyncMetaUncached(store, target)
    return mergeRemoteDrawings(store, target, meta, current)
  }).finally(() => {
    if (drawingsRefresh?.task === task) drawingsRefresh = undefined
  })
  drawingsRefresh = { provider, task }
  return task
}

async function mergeRemoteDrawings(
  store: Store, target: AutoDataSyncProvider, meta: AutoDataSyncRemoteMeta | null,
  revision: () => boolean, indexContent?: string,
) {
  const current = () => revision() && !repositoryChangePauseDepth && useSettingStore.getState().primaryBackupMethod === target
  const { hasPendingCanvasEdits, default: canvas } = await import('@/stores/canvas')
  if (!current() || hasPendingCanvasEdits()) return false
  const apply = await prepareCanvasDownload('merge', current, undefined, async contentChanged => {
    if (contentChanged) {
      await createAutoDataSyncLocalRecordSnapshot(indexContent === undefined ? 'before-download:manual' : 'before-download:auto')
    }
    await confirmRemoteVersion(store, target, 'records', meta)
  }, indexContent)
  if (!current() || hasPendingCanvasEdits()) return false
  const result = await apply()
  if (indexContent !== undefined && result.changed) {
    await canvas.getState().loadProjects()
    noteRemoteChange()
  }
  return true
}

// A standalone marks file is not a commit for the whole records domain.
// Only apply explicit trash/restore transitions for unchanged, identified rows.
// Never infer a purge from an absent row or rewrite unrelated tags/canvases.
async function reconcileRecordTrash(
  store: Store, provider: AutoDataSyncProvider, meta: AutoDataSyncRemoteMeta | null, current: () => boolean,
) {
  const { getAllMarks } = await import('@/db/marks')
  const local = await getAllMarks()
  if (!local.length) return
  const remote = await remoteMarkSnapshot(store, provider, false)
  const bySource = new Map(remote.map(mark => [mark.sourceId, mark] as const))
  const applied = new Map<number, Mark>()
  const statements = local.flatMap(mark => {
    const next = mark.sourceId && bySource.get(mark.sourceId)
    if (!next || (next.deleted !== 0 && next.deleted !== 1) || next.deleted === mark.deleted
      || !Number.isSafeInteger(next.createdAt) || !(next.createdAt > mark.createdAt)
      || !marksShareCoreIdentity(mark, next)
      || stableSerialize(recordTagIds(mark)) !== stableSerialize(recordTagIds(next))) return []
    applied.set(mark.id, { ...mark, deleted: next.deleted, createdAt: next.createdAt })
    return [{
      sql: `update marks set deleted = $1, createdAt = $2
            where id = $3 and sourceId = $4 and deleted = $5 and createdAt = $6
              and type = $7 and content is $8 and url is $9 and desc is $10 and tagId = $11`,
      values: [next.deleted, next.createdAt, mark.id, mark.sourceId ?? null, mark.deleted, mark.createdAt,
        mark.type, mark.content ?? null, mark.url ?? null, mark.desc ?? null, mark.tagId],
      expectedRows: 1,
    }]
  })
  if (!statements.length || !current()) return
  const { executeRecordTransaction } = await import('@/db')
  const snapshot = await createAutoDataSyncLocalRecordSnapshot('before-download:auto')
  if (!sameRows(local, snapshot.marks)) throw new Error('SYNC_LOCAL_BUSY')
  if (!sameRows(remote, await remoteMarkSnapshot(store, provider, false))) throw new Error('SYNC_INDEX_CHANGED')
  await confirmRemoteVersion(store, provider, 'records', meta)
  if (!current()) return
  await executeRecordTransaction(statements)
  // Advance only the rows we confirmed, never the domain receipt. Otherwise
  // the next committed purge would treat our own trash update as a local edit.
  const fingerprints = await getAutoDataSyncBaselineFingerprints(store)
  const baseline = parseRemoteJsonRecord(fingerprints.records ?? null)
  const resolve = createSyncTagResolver(snapshot.tags).record
  if (baseline && Array.isArray(baseline.marks)
    && stableSerialize(baseline.marks) === stableSerialize(local.map(resolve).map(getMarkSyncKey).sort())) {
    baseline.marks = local.map(mark => applied.get(mark.id) ?? mark).map(resolve).map(getMarkSyncKey).sort()
    const key = await getAutoDataSyncStateKey(AUTO_DATA_SYNC_BASELINE_FINGERPRINTS_KEY, provider)
    if (current()) {
      await store.set(key, { ...fingerprints, records: stableSerialize(baseline) })
      await store.save()
    }
  }
  const [{ default: marks }, { default: tags }] = await Promise.all([import('@/stores/mark'), import('@/stores/tag')])
  await Promise.all([marks.getState().fetchMarks(), isMobileDevice() ? undefined : marks.getState().fetchAllMarks(),
    tags.getState().fetchTags()])
  void import('@/lib/knowledge-index').then(module => module.reconcileStructuredKnowledgeSources())
    .catch(error => console.error('Record index refresh failed:', error))
  noteRemoteChange()
}

// Old clients may publish only the canvas index. A changed .data tree or
// startup warrants a small index read even if meta.json has not advanced.
async function checkUnannouncedDrawings(
  store: Store, provider: AutoDataSyncProvider, meta: AutoDataSyncRemoteMeta | null,
  current: () => boolean, treeKey?: string,
) {
  if (!treeKey && Date.now() - lastCanvasProbe < 60_000) return true
  if (!current() || isSyncHidden() || syncQuotaDelay(provider) || repositoryChangePauseDepth) return false
  try {
    const content = await downloadAutoDataSyncRemoteFileContent(store, provider, CANVAS_SYNC_PATH)
    const index = parseCanvasSyncIndex(content)
    if (index && content) {
      const versions = await store.get<Record<string, number>>('canvasSyncVersions') || {}
      const { getCanvasProjectSummaries } = await import('@/db/canvases')
      const local = new Map((await getCanvasProjectSummaries({ includeDeleted: true })).map(item => [item.id, item] as const))
      const changed = index.purged.some(item => local.has(item.id)) || index.canvases.some(item =>
        versions[item.id] !== item.updatedAt || !local.has(item.id) || (local.get(item.id)?.deletedAt ?? null) !== item.deletedAt)
      if (changed && !await mergeRemoteDrawings(store, provider, meta, current, content)) return false
    }
    lastCanvasProbe = Date.now()
    return true
  } catch (error) {
    // Keep this compatibility check independent of other domains.
    warnAutoDataSync('canvas index check deferred', { provider, error: getAutoDataSyncErrorMessage(error, 'Index unavailable') })
    return false
  }
}

export function refreshRemoteRecordsNow(): Promise<boolean> {
  const provider = useSettingStore.getState().primaryBackupMethod
  if (recordsRefresh?.provider === provider) return recordsRefresh.task
  const task = refreshRecordGroup(provider).finally(() => {
    if (recordsRefresh?.task === task) recordsRefresh = undefined
  })
  recordsRefresh = { provider, task }
  return task
}

async function refreshRecordGroup(provider: string): Promise<boolean> {
  if (repositoryChangePauseDepth) return false
  if (provider === 'local') return true
  if (provider === 'selfHosted') {
    const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
    if (useSettingStore.getState().primaryBackupMethod !== provider) return false
    await getSelfHostedSyncRuntime().wake('manual-refresh')
    return true
  }
  if (syncQuotaDelay(provider, true)) throw new Error('HTTP 429')

  try {
    invalidateRemoteMeta()
    return await downloadAutoDataSyncNow('manual', null, { domains: ['records'] })
  } catch (error) {
    updateState({
      isSyncing: false,
      phase: 'failed',
      currentDomain: null,
      syncMode: 'manual',
      status: 'failed',
      lastError: error instanceof Error ? error.message : 'Failed to refresh remote records',
      lastFailedAt: Date.now(),
      affectedDomains: ['records'],
    })
    return false
  }
}

async function mergeDomain(
  domain: AutoDataSyncDomain, current: () => boolean, mode: 'auto' | 'manual' = 'auto',
  intent: 'tracked' | 'initial' | 'refresh' = 'tracked',
  observed?: AutoDataSyncRemoteMeta | null,
): Promise<boolean> {
  if (repositoryChangePauseDepth > 0 || !current()) return false
  const targetDomains = [domain]
  let recordSnapshotApplied = false
  let publishing = false
  let localRecordSnapshot: AutoDataSyncRecordSnapshot | null = null
  updateState({
    isSyncing: true,
    phase: 'downloading',
    currentDomain: domain,
    syncMode: mode,
    status: 'syncing',
    lastError: null,
    affectedDomains: targetDomains,
  })

  try {
    const store = await Store.load('store.json')
    const provider = await getAutoDataSyncProvider(store)
    const remoteMeta = observed === undefined ? await downloadAutoDataSyncMetaUncached(store, provider) : observed
    const oneDriveConditions = intent === 'refresh' ? undefined : await captureOneDriveDataConditions(store, provider)
    const mergeRecords = domain === 'records'
    const mergeSettings = domain === 'settings'
    const mergeConversations = domain === 'conversations'
    if (mergeConversations) {
      await waitForConversationSyncIdle()
    }
    if (mergeRecords) {
      localRecordSnapshot = await createAutoDataSyncLocalRecordSnapshot('before-automatic-merge')
    }
    const [
      { default: useTagStore },
      { default: useMarkStore },
      { default: useSettingsSyncStore },
      { default: useSettingStore },
      tagsDb,
      marksDb,
      memoriesDb,
    ] = await Promise.all([
      import('@/stores/tag'),
      import('@/stores/mark'),
      import('@/stores/settingsSync'),
      import('@/stores/setting'),
      import('@/db/tags'),
      import('@/db/marks'),
      import('@/db/memories'),
    ])

    const [localTags, localMarks] = mergeRecords
      ? await Promise.all([tagsDb.getTags(), marksDb.getAllMarks()])
      : [[], []]
    const localMemoryData = mergeSettings ? await memoriesDb.getMemorySyncData() : null
    const remoteTags = mergeRecords
      ? await remoteTagSnapshot(store, provider)
      : []
    const remoteMarks = mergeRecords ? await remoteMarkSnapshot(store, provider, intent === 'initial') : []
    const remoteMemoryData = mergeSettings
      ? await getRemoteMemorySyncData(store, provider)
      : null
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    if (mergeSettings) await confirmRemoteVersion(store, provider, domain, remoteMeta)
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const settingsResult = mergeSettings
      ? await useSettingsSyncStore.getState().downloadSettings({ allowMissingRemote: true, current })
      : true
    const conversationResult = mergeConversations
      ? await downloadConversations({ publishMerged: false, current, progress: reportReadProgress })
      : true

    if (!settingsResult || !conversationResult) {
      throw new Error('Failed to merge remote app data')
    }

    const tagMergeResult = mergeTags(localTags, remoteTags, mergeRecords ? await getConversationSyncTagIds(provider) : {}, mergeRecords ? await getConversationSyncTagIdentity(provider) : {})
    const mergedTags = tagMergeResult.tags
    const localForMerge = localMarks.map(createSyncTagResolver(localTags).record)
    const remoteForMerge = remoteMarks.map(createSyncTagResolver(mergedTags, tagMergeResult.remoteTagIdMap).record)
    const mergedMarks = mergeMarksById(localForMerge, remoteForMerge)
    const mergedMemoryData = mergeMemorySyncData(localMemoryData, remoteMemoryData)

    if (mergeRecords) {
      const { replaceRecordSnapshot } = await import('@/db/record-snapshot')
      await downloadRecordAssets(mergedMarks, current)
      const applyCanvases = await prepareCanvasDownload('merge', current, reportReadProgress)
      const { default: canvas, hasPendingCanvasEdits } = await import('@/stores/canvas')
      await confirmRemoteVersion(store, provider, domain, remoteMeta)
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      if (hasPendingCanvasEdits()) throw new Error('SYNC_LOCAL_BUSY')
      const tagsChanged = !sameRows(localTags, mergedTags)
      const marksChanged = !sameRows(localMarks, mergedMarks)
      if (tagsChanged || marksChanged) {
        await replaceRecordSnapshot(mergedMarks, mergedTags)
        recordSnapshotApplied = true
      }
      const canvases = await applyCanvases()
      recordSnapshotApplied ||= canvases.changed
      if (canvases.changed) await canvas.getState().loadProjects()
      await acceptPlatformSwitchConversationTagIds(tagMergeResult.remoteTagIdMap, provider, remoteTags, mergedTags)
      if (tagsChanged) await useTagStore.getState().fetchTags()
      if (marksChanged || tagsChanged) {
        await Promise.all([
          useMarkStore.getState().fetchMarks(),
          isMobileDevice() ? undefined : useMarkStore.getState().fetchAllMarks(),
        ])
        useTagStore.getState().getCurrentTag()
      }
    }
    if (mergeSettings) {
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      await refreshMemoriesIfChanged(mergedMemoryData, current, localMemoryData)
      await refreshSyncedSettings(useSettingStore.getState().initSettingData)
    }

    if (intent !== 'refresh') {
      publishing = true
      updateState({
        isSyncing: true, phase: 'uploading', currentDomain: domain,
        syncMode: mode, status: 'syncing', lastError: null,
      })
      await markAutoDataSyncDomainsDirty([domain])
      if (current()) await publishDomain(store, domain, oneDriveConditions, current, remoteMeta)
    }
    // A refresh that preserved local edits is not an upload receipt. Keep
    // its original dirty flag and baseline until the queued upload commits.
    updateState({
      isSyncing: false,
      phase: 'idle',
      currentDomain: null,
      syncMode: null,
      status: 'idle',
      lastError: null,
    })
    return true
  } catch (error) {
    const message = getAutoDataSyncErrorMessage(error, 'Failed to merge local and remote data')
    warnAutoDataSync('automatic merge failed', { message })
    if (localRecordSnapshot && recordSnapshotApplied && !publishing && current()) {
      await restoreAutoDataSyncLocalRecordSnapshot(localRecordSnapshot, 'automatic-merge-failed', current)
    }
    throw error
  }
}

export async function initAutoDataSyncRuntime(): Promise<void> {
  if (runtimeInitialized) {
    return
  }

  runtimeInitialized = true

  try {
    const store = await Store.load('store.json')
    if (['selfHosted', 'local'].includes(await store.get<string>('primaryBackupMethod') || '')) {
      return
    }
    const lastCompletedAt = await getAutoDataSyncLastCompletedAt(store)
    if (lastCompletedAt > 0) {
      updateState({ lastCompletedAt })
    }
    await loadIncompleteRestores(store)

    if ((await getEnabledAutoDataSyncDomains()).length === 0) {
      updateState({
        isSyncing: false,
        phase: 'idle',
        currentDomain: null,
        syncMode: null,
        status: 'idle',
        lastError: null,
      })
      return
    }

    if (!await isAutoDataSyncProviderConfigured()) {
      updateState({
        isSyncing: false,
        phase: 'waiting_provider',
        currentDomain: null,
        syncMode: null,
        status: 'waiting_provider',
        lastError: null,
      })
      scheduleProviderRetry()
    } else {
      startPeriodicAutoDataSyncMetaCheck()
      for (const domain of await getEnabledAutoDataSyncDomains()) {
        if (await oneDriveDataNeedsRecovery(store, domain)) enqueueAutoDataSync(domain, 'onedrive-write-recovery')
      }
      if (await needsMemorySettingsMigration(store)) {
        enqueueAutoDataSync('settings', 'memory-settings-migration')
      } else {
        void checkRemoteAutoDataSync('startup', { uploadDirtyDomains: true })
      }
    }
  } catch (error) {
    runtimeInitialized = false
    console.error('Failed to initialize auto data sync runtime:', error)
  }
}

function invalidateRemoteMeta() {
  remoteMetaGeneration += 1
  remoteMetaCache.clear()
  remoteMetaRequests.clear()
}

export async function ignoreAutoDataSyncFailure(failedAt: number | null) {
  const failure = state
  if (!failedAt || failure.lastFailedAt !== failedAt || !failure.affectedDomains.length
    || failure.phase !== 'failed') return

  const store = await Store.load('store.json')
  const provider = await getAutoDataSyncProvider(store)
  const cached = remoteMetaCache.get(await getAutoDataSyncMetaCacheKey(store, provider))
  if (state.phase !== 'failed' || state.lastFailedAt !== failedAt || state.lastError !== failure.lastError ||
    state.affectedDomains.join() !== failure.affectedDomains.join() || processing || applyingRemote || repositoryChangePauseDepth > 0) return
  const domains = failure.affectedDomains
  clearFailedAutoDataSyncDomains(domains)
  for (const domain of domains) {
    ignoredVersions.set(domain, remoteDomainVersion(cached?.value ?? null, domain))
  }
  queue = queue.filter(task => !ignoredVersions.has(task.domain))
  updateState({
    phase: 'idle', status: 'idle', isSyncing: false, currentDomain: null,
    syncMode: null, lastError: null, affectedDomains: [],
  })
  if (queue.length) await flushAutoDataSyncNow()
  else await checkRemoteAutoDataSync('periodic', { uploadDirtyDomains: true })
}

// Settings uses the regular enabled-domain checks and restore barriers.
// Do not turn a manual refresh into an override for ignored failures.
export async function syncEnabledDataNow(current: () => boolean) {
  if (!current() || repositoryChangePauseDepth || applyingRemote) return
  await flushAutoDataSyncNow()
  if (!current() || state.phase === 'failed' || state.phase === 'conflict') return
  invalidateRemoteMeta()
  await executor.run(async () => {
    if (current()) await checkRemoteDomains('periodic', { uploadDirtyDomains: true })
  })
}

export async function retryAutoDataSync(domain?: AutoDataSyncDomain): Promise<void> {
  if (domain ? incompleteRestores.has(domain) : state.affectedDomains.some(key => incompleteRestores.has(key))) {
    // Reopen the preview. Only a verified restore may release skipped items.
    const { restoreCurrentRemoteContent } = await import('@/stores/sync-platform-switch')
    await restoreCurrentRemoteContent()
    return
  }
  if (state.phase === 'failed' && state.syncMode === 'manual' && (!domain || domain === 'records') && !failedTaskErrors.records
    && state.affectedDomains.length === 1 && state.affectedDomains[0] === 'records' && !failedTasks.records) {
    await refreshRemoteRecordsNow()
    return
  }
  const domains = domain ? [domain] : AUTO_DATA_SYNC_DOMAINS
  const pendingChecks = domains.filter(key => !failedTasks[key] && (failedTaskErrors[key] || backgroundRetries.has(key)))
  // A user retry must re-read metadata instead of reusing the failed scan.
  invalidateRemoteMeta()
  if (domain && ignoredVersions.delete(domain)) updateState({})
  const retries = domains.flatMap(key => failedTasks[key] ? [failedTasks[key]!] : [])
  if (retries.length) {
    const retryDomains = new Set(retries.map(task => task.domain))
    queue = queue.filter(task => !retryDomains.has(task.domain))
    queue.unshift(...retries.map(task => ({ ...task, retryCount: 0, readyAt: undefined, mode: 'manual' as const })))
    for (const task of retries) {
      clearFailedAutoDataSyncDomains([task.domain])
    }
    await flushAutoDataSyncNow()
    if (!pendingChecks.length) return
  }

  await checkRemoteAutoDataSync('periodic', {
    uploadDirtyDomains: true, force: true, requested: pendingChecks.length ? pendingChecks : domains,
  })
}

async function isConversationSyncBusy() {
  return (await getConversationBusyCheck())()
}

async function watchConversationActivity() {
  const [{ default: chat }, { agentSessionManager }] = await Promise.all([
    import('@/stores/chat'), import('@/lib/agent/agent-session-manager'),
  ])
  const isBusy = await getConversationBusyCheck()
  const runtime = getGlobalAutoDataSyncRuntimeState()
  if (runtime.ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
  runtime.stopWatchingChat?.()
  let busy = false
  const refresh = () => {
    if (runtime.ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
    const generating = isBusy()
    const finished = busy && !generating
    busy = generating
    setSyncGenerationBusy(busy)
    if (finished && backgroundRetries.get('conversations')?.waitingForReply) {
      backgroundRetries.get('conversations')!.due = Date.now()
      scheduleBackgroundRecovery()
    }
    if (finished) {
      const waiting = queue.find(task => task.waitingForReply)
      if (waiting) {
        waiting.readyAt = undefined
        waiting.waitingForReply = false
        scheduleProcess(0)
      }
    }
  }
  const unwatch = chat.subscribe((next, previous) => {
    if (next.loading !== previous.loading || next.agentState.isRunning !== previous.agentState.isRunning) refresh()
    if (next.currentConversationId !== previous.currentConversationId &&
      queue.some(task => task.domain === 'conversations')) scheduleProcess(0)
  })
  const unwatchTasks = agentSessionManager.subscribeTasks(refresh)
  runtime.stopWatchingChat = () => { unwatch(); unwatchTasks() }
  refresh()
}

async function waitForConversationSyncIdle() {
  const deadline = Date.now() + CONVERSATION_SYNC_BUSY_WAIT_TIMEOUT
  while (await isConversationSyncBusy()) {
    if (Date.now() >= deadline) {
      throw new Error('Conversation sync is waiting for the active reply to finish')
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

async function isAutoDataSyncDomainEnabled(domain: AutoDataSyncDomain): Promise<boolean> {
  const store = await Store.load('store.json')
  const key = domain === 'records'
    ? 'autoRecordSyncEnabled'
    : domain === 'settings'
      ? 'autoSettingsSyncEnabled'
      : 'autoConversationSyncEnabled'
  const enabled = await store.get<boolean>(key)
  if (enabled !== undefined) return enabled

  if (domain === 'conversations') return true

  const legacyEnabled = await store.get<boolean>('autoDataSyncEnabled')
  return legacyEnabled !== false
}

async function getEnabledAutoDataSyncDomains() {
  const enabled = await Promise.all(AUTO_DATA_SYNC_DOMAINS.map(async domain => ({
    domain,
    enabled: await isAutoDataSyncDomainEnabled(domain),
  })))
  return enabled.filter(item => item.enabled).map(item => item.domain)
}

export async function isAutoDataSyncProviderConfigured(): Promise<boolean> {
  const store = await Store.load('store.json')
  if (await store.get('platformSwitchRecovery')) return false
  const provider = await store.get<string>('primaryBackupMethod') || 'github'

  switch (provider) {
    case 'local':
      return false
    case 'github':
      return Boolean(
        await store.get<string>('accessToken')
        && await store.get<string>('githubUsername')
        && await getConfiguredGitRepository('github')
      )
    case 'gitee':
      return Boolean(
        await store.get<string>('giteeAccessToken')
        && await store.get<string>('giteeUsername')
        && await getConfiguredGitRepository('gitee')
      )
    case 'gitlab': {
      const repo = await getConfiguredGitRepository('gitlab')
      if (!await store.get<string>('gitlabAccessToken')
        || !await store.get<string>('gitlabUsername')
        || !repo) return false
      if (await store.get<string>(`gitlab_${repo}_project_id`)) return true
      try {
        const { checkSyncProjectState } = await import('@/lib/sync/gitlab')
        return Boolean(await checkSyncProjectState(repo))
      } catch {
        return false
      }
    }
    case 'gitea': {
      const { token, username } = await getGiteaConnection()
      return Boolean(token && username && await getConfiguredGitRepository('gitea'))
    }
    case 's3': {
      const config = await store.get<S3Config>('s3SyncConfig')
      return Boolean(config?.accessKeyId && config.secretAccessKey && config.region && config.bucket)
    }
    case 'webdav': {
      const config = await store.get<WebDAVConfig>('webdavSyncConfig')
      return Boolean(config?.url && config.username && config.password)
    }
    case 'cloudFolder': {
      const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      return Boolean(config?.path)
    }
    default:
      return false
  }
}

async function getConfiguredGitRepository(provider: 'github' | 'gitee' | 'gitlab' | 'gitea') {
  return getDataSyncRepoName(provider)
}

function scheduleProcess(delay = DEFAULT_AUTO_DATA_SYNC_DELAY) {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
  }

  debounceTimer = setTimeout(() => {
    debounceTimer = null
    const remaining = syncInteractionDelay()
    if (!isSyncHidden() && remaining && queue.every(task => task.mode === 'auto')) {
      scheduleProcess(remaining)
      return
    }
    void processQueue()
  }, delay)
}

function scheduleProviderRetry() {
  if (providerRetryTimer) return

  providerRetryTimer = setTimeout(() => {
    providerRetryTimer = null
    void (async () => {
      try {
        const store = await Store.load('store.json')
        if (['selfHosted', 'local'].includes(await store.get<string>('primaryBackupMethod') || '')) return
        if (!await isAutoDataSyncProviderConfigured()) {
          scheduleProviderRetry()
          return
        }

        if (queue.length > 0) {
          await processQueue()
          return
        }

        startPeriodicAutoDataSyncMetaCheck()
        if (await needsMemorySettingsMigration(store)) {
          enqueueAutoDataSync('settings', 'memory-settings-migration')
        } else {
          await checkRemoteAutoDataSync('startup', { uploadDirtyDomains: true, force: true })
        }
      } catch (error) {
        console.error('Failed to resume auto data sync after provider configuration:', error)
        scheduleProviderRetry()
      }
    })()
  }, 30_000)
}

function isProviderOffline(provider: AutoDataSyncProvider) {
  // Local folders and private endpoints can be reachable without Internet.
  return (provider === 'github' || provider === 'gitee') && typeof navigator !== 'undefined' && navigator.onLine === false
}

function deferBackgroundSync(domain: AutoDataSyncDomain, error: unknown) {
  const attempts = backgroundRetries.get(domain)?.attempts ?? 0
  backgroundRetries.set(domain, {
    attempts: attempts + 1,
    due: Date.now() + recoveryDelay(error, attempts),
    rateLimited: classifySyncFailure(error) === 'rate-limit',
  })
  scheduleBackgroundRecovery()
}

function scheduleBackgroundRecovery() {
  clearTimeout(recoveryTimer)
  if (!backgroundRetries.size || repositoryChangePauseDepth || typeof window === 'undefined'
    || document.visibilityState === 'hidden' || navigator.onLine === false) return
  const due = Math.min(...Array.from(backgroundRetries.values(), item => item.due))
  recoveryTimer = setTimeout(() => {
    if (repositoryChangePauseDepth || !backgroundRetries.size ||
      getGlobalAutoDataSyncRuntimeState().ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
    invalidateRemoteMeta()
    void checkRemoteAutoDataSync('periodic', { uploadDirtyDomains: true })
  }, Math.max(0, due - Date.now(), syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)))
}

// Re-plan from current local edits and remote versions, never replay a write
// captured before the connection dropped.
function resumeBackgroundSync() {
  if (repositoryChangePauseDepth || getGlobalAutoDataSyncRuntimeState().ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
  for (const retry of backgroundRetries.values()) {
    if (!retry.rateLimited) retry.due = 0
  }
  invalidateRemoteMeta()
  lastCanvasProbe = 0
  schedulePeriodicAutoDataSyncMetaCheck(500)
}

function clearPeriodicAutoDataSyncMetaCheck(): void {
  if (remoteMetaCheckTimer) {
    clearTimeout(remoteMetaCheckTimer)
    remoteMetaCheckTimer = null
  }
  const globalRuntimeState = getGlobalAutoDataSyncRuntimeState()
  if (globalRuntimeState.ownerId === AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) {
    if (globalRuntimeState.remoteMetaCheckTimer) {
      clearTimeout(globalRuntimeState.remoteMetaCheckTimer)
    }
    globalRuntimeState.remoteMetaCheckTimer = null
  }
}

function schedulePeriodicAutoDataSyncMetaCheck(delayMs: number): void {
  clearPeriodicAutoDataSyncMetaCheck()
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

  const globalRuntimeState = getGlobalAutoDataSyncRuntimeState()
  if (globalRuntimeState.ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return

  remoteMetaCheckTimer = setTimeout(() => {
    remoteMetaCheckTimer = null
    globalRuntimeState.remoteMetaCheckTimer = null
    void (async () => {
      const latestGlobalRuntimeState = getGlobalAutoDataSyncRuntimeState()
      if (latestGlobalRuntimeState.ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return

      const remaining = Math.max(syncInteractionDelay(), syncQuotaDelay(useSettingStore.getState().primaryBackupMethod))
      if (remaining) {
        schedulePeriodicAutoDataSyncMetaCheck(remaining)
        return
      }
      const lastCompletedAt = state.lastCompletedAt
      checkingMetadata = true
      try {
        if (!isSyncHidden()) await checkRemoteAutoDataSync('periodic', { uploadDirtyDomains: true, passive: true })
        if (state.lastCompletedAt !== lastCompletedAt) noteRemoteChange()
      } catch (error) {
        console.warn('Scheduled sync check unavailable', error)
      } finally {
        checkingMetadata = false
        if (!remoteMetaCheckTimer && globalRuntimeState.ownerId === AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) {
          schedulePeriodicAutoDataSyncMetaCheck(passiveCheckDelay())
        }
      }
    })()
  }, delayMs)
  globalRuntimeState.remoteMetaCheckTimer = remoteMetaCheckTimer
}

function startPeriodicAutoDataSyncMetaCheck(): void {
  if (remoteMetaCheckTimer) return

  const globalRuntimeState = getGlobalAutoDataSyncRuntimeState()
  if (globalRuntimeState.remoteMetaCheckTimer) {
    clearTimeout(globalRuntimeState.remoteMetaCheckTimer)
  }
  globalRuntimeState.ownerId = AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID
  globalRuntimeState.remoteMetaCheckTimer = null

  if (!remoteMetaVisibilityListenerAttached && typeof document !== 'undefined') {
    remoteMetaVisibilityListenerAttached = true
    window.addEventListener('online', resumeBackgroundSync)
    onSyncForeground(resumeBackgroundSync)
    onSyncCatchUp(() => {
      if (!checkingMetadata && !processing && !recordsRefresh && !drawingsRefresh && !repositoryChangePauseDepth
        && getGlobalAutoDataSyncRuntimeState().ownerId === AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) {
        schedulePeriodicAutoDataSyncMetaCheck(500)
      }
    })
    emitter.on('sync-remote-data-changed', () => {
      if (repositoryChangePauseDepth || getGlobalAutoDataSyncRuntimeState().ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
      // The tree only wakes the metadata reader. It may belong to a different
      // workspace than the data repository, so always verify the configured one.
      invalidateRemoteMeta()
      checkedDataTree = undefined
      schedulePeriodicAutoDataSyncMetaCheck(200)
    })
    void watchConversationActivity().catch(error => console.warn('Sync activity monitor unavailable', error))
    document.addEventListener('visibilitychange', () => {
      if (getGlobalAutoDataSyncRuntimeState().ownerId !== AUTO_DATA_SYNC_RUNTIME_INSTANCE_ID) return
      if (document.visibilityState === 'hidden') {
        clearPeriodicAutoDataSyncMetaCheck()
        clearTimeout(recoveryTimer)
        if (queue.length && !repositoryChangePauseDepth) void flushAutoDataSyncNow()
        return
      }
    })
  }

  schedulePeriodicAutoDataSyncMetaCheck(passiveCheckDelay())
}

function reportFailedTasks() {
  const domains = AUTO_DATA_SYNC_DOMAINS.filter(domain => failedTasks[domain] || failedTaskErrors[domain])
  if (!domains.length) return false
  updateState({
    isSyncing: false, phase: 'failed', status: 'failed', currentDomain: null, syncMode: null,
    lastError: [...new Set(domains.map(domain => failedTaskErrors[domain] || `${domain}: Auto data sync failed`))].join('\n'),
    lastFailedAt: Date.now(),
    affectedDomains: domains,
  })
  return true
}

function processQueue() {
  return executor.run(drainQueue)
}

async function drainQueue() {
  try {
    await processQueuedDomains()
  } catch (error) {
    const domains = new Set(queue.map(task => task.domain))
    if (state.currentDomain) domains.add(state.currentDomain)
    // Preserve pending tasks for a user retry if reading queue state failed.
    for (const task of queue) failedTasks[task.domain] = task
    queue = []
    const message = getAutoDataSyncErrorMessage(error, 'Failed to prepare app data sync')
    for (const domain of domains) failedTaskErrors[domain] = message
    reportDomainFailures(new Map([...domains].map(domain => [domain, message])))
  } finally {
    processing = false
  }
}

async function processQueuedDomains() {
  if (await (await Store.load('store.json')).get('platformSwitchRecovery') || repositoryChangePauseDepth > 0) return
  if (processing || queue.length === 0) {
    return
  }

  await loadIncompleteRestores(await Store.load('store.json'))
  const enabledDomains = (await getEnabledAutoDataSyncDomains())
    .filter(domain => !ignoredVersions.has(domain) && !incompleteRestores.has(domain))
  queue = queue.filter(task => !incompleteRestores.has(task.domain) && (task.mode === 'manual' || enabledDomains.includes(task.domain)))
  if (queue.length === 0) {
    updateState({
      isSyncing: false,
      phase: 'idle',
      currentDomain: null,
      status: 'idle',
      lastError: null,
    })
    return
  }

  if (!await isAutoDataSyncProviderConfigured()) {
    updateState({
      isSyncing: false,
      phase: 'waiting_provider',
      currentDomain: null,
      syncMode: null,
      status: 'waiting_provider',
      lastError: null,
    })
    scheduleProviderRetry()
    return
  }

  if (providerRetryTimer) {
    clearTimeout(providerRetryTimer)
    providerRetryTimer = null
  }

  startPeriodicAutoDataSyncMetaCheck()
  const dirtyDomains = (await getAutoDataSyncDirtyDomains(await Store.load('store.json')))
    .filter(domain => enabledDomains.includes(domain))
  for (const domain of dirtyDomains) {
    if (backgroundRetries.has(domain) || failedTaskErrors[domain] || queue.some(task => task.domain === domain)) continue
    queue.push({
      id: `${Date.now()}-${++seq}`,
      domain,
      reason: 'resume-dirty-domain',
      retryCount: 0,
      mode: 'auto',
    })
  }

  processing = true

  while (queue.length > 0 && !repositoryChangePauseDepth) {
    const wait = syncQuotaDelay(useSettingStore.getState().primaryBackupMethod, true)
    if (wait) {
      const resumeAt = Date.now() + wait
      for (const item of queue) if (item.mode === 'auto') item.readyAt = Math.max(item.readyAt ?? 0, resumeAt)
    }
    const readyTaskIndex = queue.findIndex(item => !item.readyAt || item.readyAt <= Date.now())
    if (readyTaskIndex < 0) {
      const nextReadyAt = Math.min(...queue.map(item => item.readyAt || Date.now()))
      if (taskRetryTimer) clearTimeout(taskRetryTimer)
      taskRetryTimer = setTimeout(() => {
        taskRetryTimer = null
        void processQueue()
      }, Math.max(0, nextReadyAt - Date.now()))
      break
    }
    const task = queue.splice(readyTaskIndex, 1)[0]
    if (!task) {
      continue
    }

    const taskStartedAt = Date.now()
    const current = executor.capture(task.domain)

    try {
      // A streaming reply must not keep other domains waiting.
      if (task.domain === 'conversations' && await isConversationSyncBusy()) {
        if (current()) {
          task.waitingForReply = true
          task.readyAt = Date.now() + 5_000
          queue.push(task)
        }
        continue
      }
      task.waitingForReply = false
      updateState({
        isSyncing: true,
        phase: 'checking_remote',
        currentDomain: task.domain,
        syncMode: task.mode,
        status: 'syncing',
        lastError: null,
      })

      const store = await Store.load('store.json')
      const provider = await getAutoDataSyncProvider(store)
      if (task.mode === 'auto' && isProviderOffline(provider)) throw new Error('offline')
      const oneDriveConditions = await captureOneDriveDataConditions(store, provider)
      const remoteMeta = await downloadAutoDataSyncMetaUncached(store, provider)
      await cacheAutoDataSyncMeta(store, provider, remoteMeta)
      const domain = task.domain
      const tracked = remoteMeta !== null && remoteDomainVersion(remoteMeta, domain) !== null
      const remoteChanged = tracked
        ? (await getRemoteMetaDecision(store, remoteMeta, undefined, domain)).remoteIsNewer
        : await hasUntrackedRemoteDomainBeforeUpload(store, provider, domain)
      const action = !tracked && remoteChanged ? 'merge' : await decideDomain(store, provider, domain, true, remoteChanged, task.purge)
      if (!current()) continue
      if (action === 'merge' || action === 'pull') {
        const completed = action === 'merge'
          ? await mergeDomain(domain, current, task.mode, tracked ? 'tracked' : 'initial', remoteMeta)
          : await downloadDomain(domain, current, task.mode, remoteMeta)
        if (!completed && current()) {
          failedTasks[domain] = task
          failedTaskErrors[domain] = state.lastError || 'Failed to sync app data'
        }
        continue
      }

      updateState({
        isSyncing: true, phase: 'uploading', currentDomain: domain,
        syncMode: task.mode, status: 'syncing', lastError: null,
      })
      await publishDomain(store, domain, oneDriveConditions, current, remoteMeta, task.purge?.condition)
      recordSyncTiming('syncTask', taskStartedAt, {
        domain: task.domain,
        mode: task.mode,
        reason: task.reason,
        retryCount: task.retryCount,
        success: true,
      })
    } catch (error) {
      const message = getAutoDataSyncErrorMessage(error, 'Auto data sync failed')
      recordSyncTiming('syncTask', taskStartedAt, {
        domain: task.domain,
        mode: task.mode,
        reason: task.reason,
        retryCount: task.retryCount,
        success: false,
      })

      if (!current()) continue
      if (task.mode === 'auto' && canResumeTransfer(message)) {
        // The dirty bit is the durable intent. Do not strand a failed write
        // if the provider went away before the original dirty save finished.
        await markAutoDataSyncDomainsDirty([task.domain])
        deferBackgroundSync(task.domain, message)
        continue
      }
      const retryDelay = syncRetryDelay(message, task.retryCount)
      if (retryDelay !== null) {
        task.retryCount += 1
        task.readyAt = Date.now() + retryDelay
        queue.push(task)
        warnAutoDataSync('task failed, retry scheduled', {
          id: task.id,
          domain: task.domain,
          retryCount: task.retryCount,
          retryDelayMs: retryDelay,
          message,
        })
        continue
      }

      backgroundRetries.delete(task.domain)
      failedTasks[task.domain] = task
      failedTaskErrors[task.domain] = message
      warnAutoDataSync('task failed after retries', {
        id: task.id,
        domain: task.domain,
        retryCount: task.retryCount,
        message,
      })
      queue = queue.filter(item => item.domain !== task.domain)
      if (queue.length > 0) {
        continue
      }
    }
  }

  if (queue.length > 0) {
    updateState({
      isSyncing: false,
      phase: 'queued',
      currentDomain: null,
      syncMode: null,
      status: 'queued',
    })
    return
  }
  if (reportFailedTasks()) return
  updateState({
    isSyncing: false,
    phase: 'idle',
    currentDomain: null,
    syncMode: null,
    status: 'idle',
    lastError: null,
  })
}

async function finishDomain(domain: AutoDataSyncDomain, current: () => boolean) {
  // A queued edit can arrive even while the dirty flag is being persisted.
  if (!current()) return
  await clearAutoDataSyncDirtyDomain(domain, current)
  if (!current()) return
  if (domain !== 'settings') indexProbes.delete(domain)
  queue = queue.filter(task => task.domain !== domain)
  clearFailedAutoDataSyncDomains([domain])
  // Only a committed domain can appear in the last-success indicator.
  const lastCompletedAt = Date.now()
  // App data uses the default repository even when another workspace is open.
  if (!useSettingStore.getState().workspacePath && !repositoryChangePauseDepth) recordSyncSuccess(lastCompletedAt)
  updateState({ lastCompletedAt, lastCompletedDomain: domain, lastCompletedMode: state.syncMode })
}

async function publishDomain(
  store: Store, domain: AutoDataSyncDomain, conditions: Map<string, RemoteWriteCondition> | undefined,
  current: () => boolean, observed: AutoDataSyncRemoteMeta | null, emptyWrite?: RemoteWriteCondition,
) {
  const provider = await getAutoDataSyncProvider(store)
  await confirmRemoteVersion(store, provider, domain, observed)
  if (!current()) return
  await uploadDomain(domain, conditions, current, emptyWrite)
  if (!current()) return
  await uploadAutoDataSyncMeta([domain], undefined, undefined, observed)
  await setOneDriveDataRecovery(store, [domain], false)
  if (current()) await storeAutoDataSyncBaselineFingerprints(store, [domain], current)
  await finishDomain(domain, current)
}

async function oneDriveDataRecoveryKey(store: Store, domain: AutoDataSyncDomain) {
  if (await store.get<string>('primaryBackupMethod') !== 'cloudFolder') return null
  const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
  if (config?.provider !== 'oneDrive') return null
  return JSON.stringify([await store.get('workspacePath') || '', config.oneDriveClientId || '', config.oneDriveRootId || config.path, domain])
}

async function oneDriveDataNeedsRecovery(store: Store, domain: AutoDataSyncDomain) {
  const key = await oneDriveDataRecoveryKey(store, domain)
  return Boolean(key && await (await Store.load('onedrive_data_sync_recovery.json')).get(key))
}

async function setOneDriveDataRecovery(store: Store, domains: AutoDataSyncDomain[], pending: boolean) {
  if (!domains.length || !await oneDriveDataRecoveryKey(store, domains[0])) return
  const recovery = await Store.load('onedrive_data_sync_recovery.json')
  for (const domain of domains) {
    const key = await oneDriveDataRecoveryKey(store, domain)
    if (!key) continue
    if (pending) await recovery.set(key, true)
    else await recovery.delete(key)
  }
  await recovery.save()
}

async function captureOneDriveDataConditions(store: Store, provider: AutoDataSyncProvider) {
  if (provider !== 'cloudFolder' || (await store.get<CloudFolderConfig>('cloudFolderSyncConfig'))?.provider !== 'oneDrive') return undefined
  const { listRemoteLibraryFiles } = await import('./remote-library')
  const files = await listRemoteLibraryFiles({ platform: 'cloudFolder', scope: 'data' })
  return new Map<string, RemoteWriteCondition>(files.map(file => [file.path, { version: file.sha }]))
}

async function uploadDomain(
  domain: AutoDataSyncDomain, conditions: Map<string, RemoteWriteCondition> | undefined, current: () => boolean,
  emptyWrite?: RemoteWriteCondition,
) {
  const startedAt = Date.now()
  await ensureAutoDataSyncRemoteDataPath()
  const store = await Store.load('store.json')
  const provider = await getAutoDataSyncProvider(store)
  const versions = conditions || await captureOneDriveDataConditions(store, provider)
  const conditionFor = (path: string) => versions ? versions.get(path) || { version: null } : undefined
  if (versions) await setOneDriveDataRecovery(store, [domain], true)

  if (domain === 'records') {
    const [{ default: useTagStore }, { default: useMarkStore }] = await Promise.all([
      import('@/stores/tag'),
      import('@/stores/mark'),
    ])

    const { getAllMarks } = await import('@/db/marks')
    const marks = await getAllMarks()
    const localTags = await import('@/db/tags').then(module => module.getTags())
    const remoteTags = await remoteTagSnapshot(store, provider)
    const reconciled = remapRemoteProtectedTags(remoteTags, localTags, await getConversationSyncTagIds(provider), await getConversationSyncTagIdentity(provider))
    const projection = projectConversationTagsForRemote(localTags, remoteTags, reconciled.ids, true)
    const publishedMarks = remapRecordTagReferences(marks.map(createSyncTagResolver(localTags).record),
      new Map(Object.entries(projection.localToRemote).map(([source, target]) => [Number(source), target])))
    await uploadRecordAssets(marks)
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const tagResult = (remoteTags.length > 0 && stableSerialize(remoteTags) === stableSerialize(projection.tags))
      || await useTagStore.getState().uploadTags(conditionFor(AUTO_DATA_SYNC_TAGS_PATH), projection.tags)
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    let markResult = false
    if (tagResult && emptyWrite && !publishedMarks.length) {
      const { uploadRemoteBytes } = await import('./remote-library')
      await uploadRemoteBytes(AUTO_DATA_SYNC_MARKS_PATH, new TextEncoder().encode('[]'), 'Sync empty records',
        'application/json', 'data', emptyWrite, provider, async () => {
          if (!current()) throw new Error('SYNC_SWITCH_STALE')
        })
      markResult = true
    } else if (tagResult) {
      markResult = await useMarkStore.getState().uploadMarks(conditionFor(AUTO_DATA_SYNC_MARKS_PATH), publishedMarks)
    }
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const canvasResult = markResult && await uploadCanvases(versions, current)

    if (!tagResult || !markResult || !canvasResult) {
      throw new Error('Failed to upload records')
    }
    await acceptPlatformSwitchConversationTagIds(projection.ids, provider, projection.tags, localTags)

    recordSyncTiming('domainUpload', startedAt, { domain, success: true })
    return
  }

  if (domain === 'conversations') {
    await waitForConversationSyncIdle()
    const result = await uploadConversations(current)
    if (!result) throw new Error('Failed to upload conversations')
    recordSyncTiming('domainUpload', startedAt, { domain, success: true })
    return
  }

  const { default: useSettingsSyncStore } = await import('@/stores/settingsSync')
  const { getMemorySyncData } = await import('@/db/memories')
  const result = await useSettingsSyncStore.getState().uploadSettings(conditionFor(AUTO_DATA_SYNC_SETTINGS_PATH))
  if (!current()) return
  const memoryResult = result
    ? await uploadMemorySyncData(store, provider, await getMemorySyncData(), conditionFor(AUTO_DATA_SYNC_MEMORIES_PATH))
    : false

  if (!result || !memoryResult) {
    throw new Error('Failed to upload settings')
  }
  recordSyncTiming('domainUpload', startedAt, { domain, success: true })
}

async function uploadAutoDataSyncMeta(
  uploadedDomains: AutoDataSyncDomain[], writeMeta?: (content: string) => Promise<void>,
  target?: AutoDataSyncProvider, observed?: AutoDataSyncRemoteMeta | null,
) {
  const startedAt = Date.now()
  const store = await Store.load('store.json')
  const provider = target ?? await getAutoDataSyncProvider(store)
  const deviceId = await getAutoDataSyncDeviceId()
  const cloudConfig = provider === 'cloudFolder' && !writeMeta ? await store.get<CloudFolderConfig>('cloudFolderSyncConfig') : undefined
  const oneDriveMeta = cloudConfig?.provider === 'oneDrive'
    ? await (await import('./cloud-folder')).cloudFolderDownload(cloudConfig, AUTO_DATA_SYNC_META_PATH) : undefined
  const git = provider === 'github' || provider === 'gitee' || provider === 'gitlab' || provider === 'gitea'
  // Use the blob observed while composing this update. Fetching a newer SHA
  // just before writing would overwrite another device's domain receipts.
  const snapshot = git && !writeMeta ? await readGitDataFile(provider, AUTO_DATA_SYNC_META_PATH) : undefined
  const previousMetadata = snapshot
    ? parseAutoDataSyncMeta(snapshot.content?.replace(/^\uFEFF/, '') ?? null)
    : oneDriveMeta !== undefined
      ? oneDriveMeta ? parseAutoDataSyncMeta(oneDriveMeta.content) : null
      : await downloadAutoDataSyncMetaUncached(store, provider)
  if (snapshot?.file && !previousMetadata) throw syncDataError('INVALID_SCHEMA', AUTO_DATA_SYNC_META_PATH)
  if (oneDriveMeta && !previousMetadata) throw syncDataError('INVALID_SCHEMA', `cloudFolder / ${AUTO_DATA_SYNC_META_PATH}`)
  if (observed !== undefined) {
    for (const domain of uploadedDomains) assertDomainVersion(domain, observed, previousMetadata)
  }
  // A slower device clock must not make a newly published version invisible.
  const now = Math.max(Date.now(), (previousMetadata?.updatedAtMs ?? 0) + 1,
    ...uploadedDomains.map(domain => (remoteDomainVersion(previousMetadata, domain) ?? 0) + 1))
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())) throw syncDataError('INVALID_SCHEMA', AUTO_DATA_SYNC_META_PATH)
  const domainStates: AutoDataSyncRemoteMeta['domainStates'] = {
    ...previousMetadata?.domainStates,
  }
  for (const domain of uploadedDomains) {
    domainStates[domain] = {
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
      deviceId,
    }
  }
  const metadata = {
    schemaVersion: 3,
    updatedAt: new Date(now).toISOString(),
    updatedAtMs: now,
    deviceId,
    provider,
    domains: AUTO_DATA_SYNC_DOMAINS,
    lastUploadedDomains: AUTO_DATA_SYNC_DOMAINS.filter(domain => uploadedDomains.includes(domain)),
    domainStates,
    files: {
      records: [AUTO_DATA_SYNC_TAGS_PATH, AUTO_DATA_SYNC_MARKS_PATH, CANVAS_SYNC_PATH, CANVAS_SYNC_ITEMS_DIRECTORY],
      settings: [AUTO_DATA_SYNC_SETTINGS_PATH, AUTO_DATA_SYNC_MEMORIES_PATH],
      conversations: [CONVERSATION_SYNC_INDEX_PATH, CONVERSATION_SYNC_DIRECTORY],
      meta: AUTO_DATA_SYNC_META_PATH,
    },
    appVersion: await getAppVersion(),
  }
  const content = JSON.stringify(metadata, null, 2)

  if (writeMeta) await writeMeta(content)
  else switch (provider) {
    case 'github':
    case 'gitee':
    case 'gitlab':
    case 'gitea': {
      if (!snapshot || snapshot.repo !== await getDataSyncRepoName(provider)) throw new Error('SYNC_SWITCH_STALE')
      const { uploadRemoteBytes } = await import('./remote-library')
      const beforeWrite = async () => {
        if (await getAutoDataSyncProvider(store) !== provider || snapshot.repo !== await getDataSyncRepoName(provider)
          || await store.get('platformSwitchRecovery')) throw new Error('SYNC_SWITCH_STALE')
      }
      let version = getRemoteFileSha(snapshot.file) ?? null
      if (snapshot.file && !version) {
        // GitLab's raw file API can omit the blob id. Derive it from the
        // exact bytes read, preserving a possible legacy byte order mark.
        const { gitBlobVersion } = await import('./remote-content-cache')
        version = await gitBlobVersion(decodeBase64ToBytes(getRemoteFileContent(snapshot.file, AUTO_DATA_SYNC_META_PATH)))
      }
      await uploadRemoteBytes(AUTO_DATA_SYNC_META_PATH, new TextEncoder().encode(content),
        'Update auto data sync metadata', 'application/json', 'data', { version }, provider, beforeWrite)
      break
    }
    case 's3':
      await uploadS3MetaFile(store, content)
      break
    case 'webdav':
      await uploadWebDAVMetaFile(store, content)
      break
    case 'cloudFolder':
      await uploadCloudFolderMetaFile(store, content, oneDriveMeta !== undefined ? { version: oneDriveMeta?.etag || null } : undefined)
      break
    default:
      throw new Error('Sync provider is not configured')
  }

  if (target) return // Switches and partial writes manage their own local receipts.
  const parsedMetadata = parseAutoDataSyncMeta(content)
  if (parsedMetadata) {
    await cacheAutoDataSyncMeta(store, provider, parsedMetadata)
  }

  await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_MS_KEY), now)
  await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_KEY), metadata)
  if (uploadedDomains.includes('settings')) {
    await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_MEMORY_SETTINGS_MIGRATED_KEY), true)
  }
  for (const domain of uploadedDomains) {
    await store.set(
      await getAutoDataSyncStateKey(`${AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_MS_KEY}:${domain}`),
      now,
    )
  }
  await store.save()
  recordSyncTiming('metaUpload', startedAt, {
    provider,
    domains: uploadedDomains,
    bytes: new TextEncoder().encode(content).byteLength,
  })
}

async function decideDomain(
  store: Store, provider: AutoDataSyncProvider, domain: AutoDataSyncDomain,
  localPending: boolean, remoteChanged: boolean, purge?: RecordPurge,
) {
  if (purge) purge.condition = undefined
  // Older releases stored memories with records. Recover them before the
  // first settings upload, including on providers with no meta.json.
  const requiresMerge = await oneDriveDataNeedsRecovery(store, domain)
    || (domain === 'settings' && await needsMemorySettingsMigration(store))
    || (!remoteChanged && domain === 'records' && localPending && await hasRemoteMarksWithEmptyLocal(store, provider, purge))
  return planDomainSync({
    localPending, remoteChanged, requiresMerge,
    canReplaceLocal: async () => {
      if (!localPending && domain !== 'records') return true
      const baseline = (await getAutoDataSyncBaselineFingerprints(store))[domain]
      if (baseline) {
        const local = await getLocalAutoDataSyncDomainFingerprint(store, domain)
        if (baseline === local) return true
        // A drawing-only refresh changes the shared fingerprint. Canvases
        // still use their own merge and pending-edit guard in downloadDomain.
        if (!localPending && domain === 'records') {
          const previous = parseRemoteJsonRecord(baseline)
          const now = parseRemoteJsonRecord(local)
          if (previous && now && ['marks', 'tags', 'canvases'].every(key =>
            Array.isArray(previous[key]) && Array.isArray(now[key]))
            && stableSerialize(previous.marks) === stableSerialize(now.marks)
            && stableSerialize(previous.tags) === stableSerialize(now.tags)) return true
        }
      }
      if (!localPending && !baseline && domain === 'records') {
        const [marks, tags] = await Promise.all([
          import('@/db/marks').then(module => module.getAllMarks()),
          import('@/db/tags').then(module => module.getTags()),
        ])
        if (!marks.length && !tags.some(tag => !tag.isLocked)) return true
      }
      const fingerprints = await getAutoDataSyncContentFingerprints(store, provider, domain)
      return !!fingerprints && fingerprints.local === fingerprints.remote
    },
  })
}

type RemoteCheckOptions = { passive?: boolean; uploadDirtyDomains?: boolean; force?: boolean; requested?: readonly AutoDataSyncDomain[] }

function checkRemoteAutoDataSync(reason: 'startup' | 'periodic', options: RemoteCheckOptions = {}) {
  return executor.run(() => checkRemoteDomains(reason, options))
}

async function checkRemoteDomains(reason: 'startup' | 'periodic', options: RemoteCheckOptions) {
  if (repositoryChangePauseDepth > 0) return
  if (await (await Store.load('store.json')).get('platformSwitchRecovery')) return
  const startedAt = Date.now()
  let enabledDomains: AutoDataSyncDomain[] = []

  try {
    enabledDomains = await getEnabledAutoDataSyncDomains()
    for (const domain of backgroundRetries.keys()) {
      if (!enabledDomains.includes(domain)) backgroundRetries.delete(domain)
    }
    if (enabledDomains.length === 0) {
      return
    }

    if (!await isAutoDataSyncProviderConfigured()) {
      return
    }

    if (processing || applyingRemote || queue.some(task => !task.readyAt || task.readyAt <= Date.now())) {
      return
    }

    if (options.requested) {
      enabledDomains = enabledDomains.filter(domain => options.requested?.includes(domain))
      if (!enabledDomains.length) return
    }
    if (!options.force) {
      enabledDomains = enabledDomains.filter(domain => !failedTaskErrors[domain] &&
        (backgroundRetries.get(domain)?.due ?? 0) <= Date.now() && !queue.some(task => task.domain === domain))
      if (!enabledDomains.length) return
    }

    const store = await Store.load('store.json')
    const provider = await getAutoDataSyncProvider(store)
    await loadIncompleteRestores(store)
    enabledDomains = enabledDomains.filter(domain => !incompleteRestores.has(domain))
    if (!enabledDomains.length) return
    if (options.requested) {
      for (const domain of enabledDomains) {
        backgroundRetries.delete(domain)
        delete failedTaskErrors[domain]
      }
      updateState({ phase: 'checking_remote', isSyncing: true, status: 'syncing', syncMode: 'manual',
        currentDomain: null, affectedDomains: enabledDomains, lastError: null })
    }
    if (!options.requested && (isProviderOffline(provider) || syncQuotaDelay(provider, true))) return
    // An unchanged .data subtree only suppresses redundant *passive* reads.
    // Separate repositories, unsent edits, recovery and manual actions always
    // use the normal metadata and conflict checks.
    let treeKey: string | undefined
    if (options.passive && !backgroundRetries.size && !queue.length && !pendingDirtyWrites.size
      && (provider === 'github' || provider === 'gitee' || provider === 'gitlab' || provider === 'gitea')) {
      const observation = recentInventory(useSyncActivity.getState().scope)
      if (observation?.provider === provider && observation.data) {
        const repo = await getDataSyncRepoName(provider)
        const identity = provider === 'gitea' ? JSON.stringify([repo, (await getGiteaConnection()).repositoryScope]) : repo
        if (identity === observation.repo && !(await getAutoDataSyncDirtyDomains(store)).length) {
          treeKey = JSON.stringify([observation.scope, observation.data, enabledDomains])
          if (checkedDataTree?.key === treeKey && Date.now() - checkedDataTree.at < 180_000) return
        }
      }
    }
    if (options.passive && (isSyncHidden() || syncQuotaDelay(provider))) return
    const remoteMeta = treeKey ? await downloadAutoDataSyncMetaUncached(store, provider) : await downloadAutoDataSyncMeta(store, provider)
    if (treeKey) await cacheAutoDataSyncMeta(store, provider, remoteMeta)
    const mode = options.requested ? 'manual' : 'auto'

    for (const [domain, previous] of ignoredVersions) {
      const current = remoteDomainVersion(remoteMeta, domain)
      if (current !== null && current !== previous) ignoredVersions.delete(domain)
    }
    enabledDomains = enabledDomains.filter(domain => !ignoredVersions.has(domain) && !incompleteRestores.has(domain))
    // Edits made while backing off have no queued task. Capture revisions
    // before reading the dirty flags so they cannot turn into a stale pull.
    const revisions = new Map(enabledDomains.map(domain => [domain, executor.capture(domain)] as const))
    await Promise.all([...pendingDirtyWrites])
    const dirtyDomains = (await getAutoDataSyncDirtyDomains(store))
      .filter(domain => enabledDomains.includes(domain))

    const checkUnannouncedChanges = async (announced: readonly AutoDataSyncDomain[]) => {
      if (options.requested || !enabledDomains.some(domain => domain !== 'settings'
        && !announced.includes(domain) && !dirtyDomains.includes(domain))) return
      const target = await getAutoDataSyncMetaCacheKey(store, provider)
      const sharedTree = treeKey
      const git = provider === 'github' || provider === 'gitee' || provider === 'gitlab' || provider === 'gitea'
      // Both Git paths are children of .data. Share one directory response.
      let check: Awaited<ReturnType<typeof import('./remote-library').workspacePathCheck>> | undefined
      for (const domain of ['records', 'conversations'] as const) {
        const revision = revisions.get(domain)
        if (!revision || announced.includes(domain) || dirtyDomains.includes(domain)) continue
        const current = () => revision() && !repositoryChangePauseDepth && !isSyncHidden()
          && !queue.some(task => task.domain === domain) && !syncQuotaDelay(provider)
          && useSettingStore.getState().primaryBackupMethod === provider
          && (domain === 'records' ? useSettingStore.getState().autoRecordSyncEnabled : useSettingStore.getState().autoConversationSyncEnabled)
        if (!current()) {
          treeKey = undefined
          continue
        }
        try {
          if (domain === 'records' && !await checkUnannouncedDrawings(store, provider, remoteMeta, current, sharedTree)) {
            treeKey = undefined
          }
          const previous = indexProbes.get(domain)
          if (previous?.target === target && previous.retry && Date.now() - previous.at < 60_000) {
            treeKey = undefined
            continue
          }
          if (!sharedTree && previous?.target === target && !previous.retry && Date.now() - previous.at < 120_000) continue
          if (!current() || (domain === 'conversations' && await isConversationSyncBusy())) {
            treeKey = undefined
            continue
          }
          check ??= await (await import('./remote-library')).workspacePathCheck(provider, 'data')
          const file = domain === 'records' ? await check(AUTO_DATA_SYNC_MARKS_PATH)
            : git ? await check(CONVERSATION_SYNC_DIRECTORY, true) : await check(CONVERSATION_SYNC_INDEX_PATH)
          const version = file?.version || ''
          if (file && current() && (!version || previous?.target !== target || previous.version !== version)) {
            if (domain === 'records') {
              await reconcileRecordTrash(store, provider, remoteMeta, current)
            } else {
              const content = await downloadAutoDataSyncRemoteFileContent(store, provider, CONVERSATION_SYNC_INDEX_PATH)
              if (content && current() && getRemoteConversationSyncFingerprint(content) !== await getLocalConversationSyncFingerprint()) {
                if (!await downloadConversations({ publishMerged: false, current, indexContent: content })) {
                  throw new Error('SYNC_INDEX_CHANGED')
                }
                noteRemoteChange()
              }
            }
          }
          if (current()) indexProbes.set(domain, { target, version, at: Date.now() })
          else treeKey = undefined
        } catch (error) {
          treeKey = undefined
          if (current()) indexProbes.set(domain, { target, version: '', at: Date.now(), retry: true })
          warnAutoDataSync('data index check deferred', { provider, domain, error: getAutoDataSyncErrorMessage(error, 'Index unavailable') })
        }
      }
    }
    if (!remoteMeta) {
      await checkUnannouncedChanges([])
      if (treeKey && !dirtyDomains.length && !queue.length) checkedDataTree = { key: treeKey, at: Date.now() }
      for (const domain of enabledDomains) if (!dirtyDomains.includes(domain)) backgroundRetries.delete(domain)
      if (dirtyDomains.length > 0 && options.uploadDirtyDomains) {
        await uploadDirtyAutoDataSyncDomains(dirtyDomains, `${reason}-no-remote-meta`, mode)
      } else if (options.force) {
        updateState({ phase: 'idle', isSyncing: false, syncMode: null, status: 'idle', lastError: null })
      }
      return
    }

    const currentDeviceId = await getAutoDataSyncDeviceId()
    const candidateRemoteDomains = remoteMeta.hasExplicitDomainStates
      ? AUTO_DATA_SYNC_DOMAINS.filter(domain => remoteMeta.domainStates[domain])
      : remoteMeta.domains.length > 0
        ? remoteMeta.domains
        : remoteMeta.lastUploadedDomains.length > 0
          ? remoteMeta.lastUploadedDomains
          : enabledDomains
    const remoteChangedDomains = await getRemoteNewerDomains(
      store,
      remoteMeta,
      candidateRemoteDomains.filter(domain => enabledDomains.includes(domain)),
      currentDeviceId,
    )
    await checkUnannouncedChanges(remoteChangedDomains)
    // Resolve each snapshot independently. A bad records file must not block
    // downloading conversations, or cause an unrelated settings merge.
    const failures = await runDomainBatch(remoteChangedDomains, async domain => {
      if (repositoryChangePauseDepth > 0 || queue.some(task => task.domain === domain)) return
      const current = revisions.get(domain)
      if (!current?.()) return
      try {
        if (!options.requested && domain === 'conversations' && await isConversationSyncBusy()) {
          // A streaming reply is normal activity, not a growing network backoff.
          backgroundRetries.set(domain, { attempts: 0, due: Date.now() + 15_000, rateLimited: false, waitingForReply: true })
          return
        }
        const action = await decideDomain(store, provider, domain, dirtyDomains.includes(domain), true)
        if (!current()) return
        const completed = action === 'merge'
          ? await mergeDomain(domain, current, mode, 'tracked', remoteMeta)
          : await downloadDomain(domain, current, mode, remoteMeta)
        if (!completed && current()) throw new Error(state.lastError || 'Failed to sync app data')
      } catch (error) {
        // A local edit already enqueued a newer attempt.
        if (current()) throw error
      }
    })
    if (repositoryChangePauseDepth > 0) return

    for (const domain of enabledDomains) {
      if (!remoteChangedDomains.includes(domain) && !dirtyDomains.includes(domain)) backgroundRetries.delete(domain)
    }
    for (const [domain, message] of failures) {
      if (!options.requested && canResumeTransfer(message)) {
        deferBackgroundSync(domain, message)
        failures.delete(domain)
      } else {
        backgroundRetries.delete(domain)
        failedTaskErrors[domain] = message
      }
    }
    const remainingDirty = dirtyDomains.filter(domain => !remoteChangedDomains.includes(domain))
    if (options.uploadDirtyDomains && remainingDirty.length) {
      await uploadDirtyAutoDataSyncDomains(remainingDirty, `${reason}-local-dirty`, mode)
      if (state.phase === 'failed' || state.phase === 'conflict') {
        for (const domain of state.affectedDomains) {
          failures.set(domain, failedTaskErrors[domain] || state.lastError || 'Failed to sync app data')
        }
      }
    } else if (!failures.size && (options.force || state.isSyncing)) {
      updateState({ phase: 'idle', syncMode: null, status: 'idle', currentDomain: null, isSyncing: false })
    }

    if (failures.size) reportDomainFailures(failures, mode)
    if (treeKey && !failures.size && !remoteChangedDomains.length && !dirtyDomains.length && !queue.length) {
      checkedDataTree = { key: treeKey, at: Date.now() }
    }
    if (!options.requested && !failures.size && !dirtyDomains.length && !remoteChangedDomains.length && !queue.length) {
      await import('./asset-repair').then(({ repairDataAssets }) => repairDataAssets(
        provider, enabledDomains, domain => !repositoryChangePauseDepth && !queue.length
          && !ignoredVersions.has(domain) && !incompleteRestores.has(domain) && !backgroundRetries.has(domain)
          && useSettingStore.getState().primaryBackupMethod === provider && revisions.get(domain)?.() === true
          && (domain === 'records' ? useSettingStore.getState().autoRecordSyncEnabled : useSettingStore.getState().autoConversationSyncEnabled)
      )).catch(() => {}) // Maintenance is independent of a completed domain transfer.
    }
  } catch (error) {
    enabledDomains = enabledDomains.filter(domain => !ignoredVersions.has(domain) && !incompleteRestores.has(domain))
    if (!enabledDomains.length && ignoredVersions.size) {
      updateState({ phase: 'idle', status: 'idle', syncMode: null, isSyncing: false })
      return
    }
    if (!options.requested && canResumeTransfer(error)) {
      for (const domain of enabledDomains) deferBackgroundSync(domain, error)
      updateState({ phase: 'idle', status: 'idle', currentDomain: null, syncMode: null, isSyncing: false, lastError: null })
      return
    }
    for (const domain of enabledDomains) {
      backgroundRetries.delete(domain)
      failedTaskErrors[domain] = getAutoDataSyncErrorMessage(error, 'Failed to check remote sync metadata')
    }
    warnAutoDataSync('remote meta check failed', {
      reason,
      error: getAutoDataSyncErrorMessage(error, 'Unknown error'),
    })
    updateState({
      isSyncing: false,
      phase: 'failed',
      currentDomain: null,
      syncMode: options.requested ? 'manual' : null,
      status: 'failed',
      lastError: getAutoDataSyncErrorMessage(error, 'Failed to check remote sync metadata'),
      lastFailedAt: Date.now(),
      affectedDomains: enabledDomains,
    })
  } finally {
    if (state.backgroundRetryDomains.length !== backgroundRetries.size ||
      state.backgroundRetryDomains.some(domain => !backgroundRetries.has(domain)) ||
      state.ignoredDomains.some(domain => !ignoredVersions.has(domain) && !incompleteRestores.has(domain))) {
      updateState({})
    }
    if (backgroundRetries.size) {
      // A busy queue, disabled domain or unavailable provider can defer this
      // check. Avoid a zero-delay loop until the next normal opportunity.
      const now = Date.now()
      for (const retry of backgroundRetries.values()) if (retry.due <= now) retry.due = now + 10_000
      scheduleBackgroundRecovery()
    }
    recordSyncTiming('metaCheck', startedAt, {
      reason,
      phase: state.phase,
      status: state.status,
      enabledDomains,
    })
  }
}

async function uploadDirtyAutoDataSyncDomains(dirtyDomains: AutoDataSyncDomain[], reason: string, mode: 'manual' | 'auto') {
  for (const domain of dirtyDomains) {
    if (mode === 'auto' && backgroundRetries.has(domain)) {
      if (!queue.some(task => task.domain === domain)) queue.push({
        id: `${Date.now()}-${++seq}`, domain, reason, retryCount: 0, mode: 'auto',
      })
    } else {
      enqueueAutoDataSync(domain, reason, mode)
    }
  }

  await drainQueue()
}

async function createAutoDataSyncLocalRecordSnapshot(reason: string): Promise<AutoDataSyncRecordSnapshot> {
  try {
    const [tagsDb, marksDb, canvasesDb, store] = await Promise.all([
      import('@/db/tags'),
      import('@/db/marks'),
      import('@/db/canvases'),
      Store.load('store.json'),
    ])
    const [tags, marks, canvases] = await Promise.all([
      tagsDb.getTags(),
      marksDb.getAllMarks(),
      canvasesDb.getCanvasProjects({ includeDeleted: true }),
    ])

    const now = Date.now()
    const snapshot: AutoDataSyncRecordSnapshot = {
      schemaVersion: 1,
      createdAt: new Date(now).toISOString(),
      createdAtMs: now,
      reason,
      tags,
      marks,
      canvases,
    }
    if (!tags.length && !marks.length && !canvases.length) return snapshot
    const previousSnapshots = await getAutoDataSyncStateValue<AutoDataSyncRecordSnapshot[]>(store, AUTO_DATA_SYNC_RECORD_SNAPSHOTS_KEY)
    const snapshots = Array.isArray(previousSnapshots) ? previousSnapshots : []
    await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_RECORD_SNAPSHOTS_KEY), [
      snapshot,
      ...snapshots,
    ].slice(0, MAX_AUTO_DATA_SYNC_RECORD_SNAPSHOTS))
    await store.save()
    return snapshot
  } catch (error) {
    warnAutoDataSync('local record snapshot failed', {
      reason,
      error: getAutoDataSyncErrorMessage(error, 'Unknown error'),
    })
    throw error
  }
}

async function restoreAutoDataSyncLocalRecordSnapshot(
  snapshot: AutoDataSyncRecordSnapshot,
  reason: string,
  current: () => boolean,
) {
  let restoreStage = 'initialize'
  try {
    setAutoDataSyncApplyingRemote(true)
    const [
      { default: useTagStore },
      { default: useMarkStore },
      { default: useCanvasStore },
      canvasesDb,
      memoriesDb,
    ] = await Promise.all([
      import('@/stores/tag'),
      import('@/stores/mark'),
      import('@/stores/canvas'),
      import('@/db/canvases'),
      import('@/db/memories'),
    ])

    const { replaceRecordSnapshot } = await import('@/db/record-snapshot')
    restoreStage = 'replace-record-snapshot'
    const currentTags = await import('@/db/tags').then(module => module.getTags())
    const restoredNames = new Map(snapshot.tags.map(tag => [tag.id, tag.name]))
    await invalidateLocalTagSyncIdentity(currentTags.filter(tag => restoredNames.get(tag.id) !== tag.name).map(tag => tag.id))
    if (!current()) return
    await replaceRecordSnapshot(snapshot.marks, snapshot.tags)
    if (!current()) return
    restoreStage = 'restore-canvases'
    await canvasesDb.replaceAllCanvasProjects(snapshot.canvases)
    restoreStage = 'refresh-tags'
    await useTagStore.getState().fetchTags()
    if (snapshot.memoryData) {
      restoreStage = 'restore-memories'
      await memoriesDb.replaceMemorySyncData(snapshot.memoryData)
    }
    restoreStage = 'refresh-local-stores'
    await Promise.all([
      useMarkStore.getState().fetchMarks(),
      isMobileDevice() ? undefined : useMarkStore.getState().fetchAllMarks(),
      useCanvasStore.getState().loadProjects(),
    ])
    useTagStore.getState().getCurrentTag()
    if (snapshot.memoryData) {
      restoreStage = 'refresh-memory-store'
      const { default: useMemoriesStore } = await import('@/stores/memories')
      await Promise.all([
        useMemoriesStore.getState().loadMemories(),
        useMemoriesStore.getState().loadStats(),
        useMemoriesStore.getState().loadPolicy(),
      ])
    }
  } catch (error) {
    warnAutoDataSync('local record snapshot restore failed', {
      reason,
      createdAtMs: snapshot.createdAtMs,
      stage: restoreStage,
      error: getAutoDataSyncErrorMessage(error, 'Unknown error'),
    })
  } finally {
    setAutoDataSyncApplyingRemote(false)
  }
}

async function hasUntrackedRemoteDomainBeforeUpload(
  store: Store,
  provider: AutoDataSyncProvider,
  domain: AutoDataSyncDomain
) {
  if (domain === 'settings') {
    const [remoteSettingsContent, remoteMemoryContent] = await Promise.all([
      downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_SETTINGS_PATH),
      downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MEMORIES_PATH),
    ])
    return Boolean(remoteSettingsContent || remoteMemoryContent)
  }

  if (domain === 'conversations') {
    return hasRemoteConversationSyncData()
  }

  const [{ getAllMarks }, remoteMarksContent] = await Promise.all([
    import('@/db/marks'),
    downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MARKS_PATH),
  ])

  // Legacy repositories may contain only tags or canvases. Their index
  // must be merged before the first upload creates a new records snapshot.
  if (await downloadAutoDataSyncRemoteFileContent(store, provider, CANVAS_SYNC_PATH)
    || await downloadAutoDataSyncRemoteFileContent(store, provider, LEGACY_CANVAS_SYNC_PATH)
    || await downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_TAGS_PATH)) return true
  if (!remoteMarksContent) return false

  const localMarks = await getAllMarks()
  const remoteMarks = parseRemoteJsonArray<Mark>(remoteMarksContent)
  if (!remoteMarks) {
    warnAutoDataSync('upload blocked because untracked remote marks are invalid', {
      provider,
      domain,
      localMarksCount: localMarks.length,
    })
    return true
  }

  const hasConflict = remoteMarks.length > 0 && !areMarkCollectionsEquivalent(localMarks, remoteMarks)

  return hasConflict
}

async function hasRemoteMarksWithEmptyLocal(store: Store, provider: AutoDataSyncProvider, purge?: RecordPurge) {
  const { getAllMarks } = await import('@/db/marks')
  if ((await getAllMarks()).length) return false
  const conditional = provider !== 'cloudFolder' || (await store.get<CloudFolderConfig>('cloudFolderSyncConfig'))?.provider === 'oneDrive'
  const version = purge && conditional
    ? (await (await import('./remote-library')).getRemoteFileMetadata(AUTO_DATA_SYNC_MARKS_PATH, 'data', provider))?.version
    : undefined
  const content = await downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MARKS_PATH)
  const remote = parseRemoteJsonArray<Mark>(content)
  if (version && !remote) throw new Error('SYNC_INDEX_CHANGED')
  if (!remote?.length) return false
  if (!purge || !version || /^W\//i.test(version) || version.startsWith('uploaded:')
    || !remote.every(mark => mark.sourceId && purge.sources.has(mark.sourceId))) return true
  const baseline = parseRemoteJsonRecord((await getAutoDataSyncBaselineFingerprints(store)).records ?? null)
  if (!Array.isArray(baseline?.marks) || stableSerialize(baseline.marks) !== stableSerialize(remote.map(getMarkSyncKey).sort())) return true
  // Bind the upload to the exact object seen before comparing the rows.
  purge.condition = { version }
  return false
}

function parseRemoteJsonArray<T>(content: string | null): T[] | null {
  if (!content) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(content)
    return Array.isArray(parsed) ? parsed as T[] : null
  } catch {
    return null
  }
}

function parseRemoteJsonRecord(content: string | null): Record<string, unknown> | null {
  if (!content) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function parseMemorySyncData(content: string | null): MemorySyncData | null {
  const parsed = parseRemoteJsonRecord(content)
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.memories)) return null
  const policy = parsed.policy
  if (
    typeof policy !== 'object'
    || policy === null
    || Array.isArray(policy)
    || typeof (policy as Record<string, unknown>).generateMemories !== 'boolean'
    || !isFiniteNumber((policy as Record<string, unknown>).generationStartedAt)
    || !isFiniteNumber((policy as Record<string, unknown>).updatedAt)
  ) {
    return null
  }

  const memories = parsed.memories
  if (!memories.every(isMemorySyncRecord)) return null
  const ids = new Set<string>()
  for (const memory of memories) {
    if (ids.has(memory.id)) return null
    ids.add(memory.id)
  }
  return {
    schemaVersion: 1,
    memories: (memories as MemorySyncRecord[]).map(normalizeMemorySyncRecord),
    policy: {
      useMemories: true,
      generateMemories: (policy as Record<string, unknown>).generateMemories as boolean,
      excludeExternalContext: true,
      generationStartedAt: (policy as Record<string, unknown>).generationStartedAt as number,
      updatedAt: (policy as Record<string, unknown>).updatedAt as number,
    },
  }
}

function isMemorySyncRecord(value: unknown): value is MemorySyncRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const memory = value as Record<string, unknown>
  const optionalString = (field: string) =>
    memory[field] === undefined || memory[field] === null || typeof memory[field] === 'string'
  const optionalNumber = (field: string) =>
    memory[field] === undefined || memory[field] === null || isFiniteNumber(memory[field])

  return typeof memory.id === 'string' && memory.id.length > 0
    && typeof memory.content === 'string'
    && (memory.category === 'preference' || memory.category === 'memory')
    && (memory.kind === 'preference' || memory.kind === 'fact' || memory.kind === 'experience' || memory.kind === 'decision')
    && (memory.scopeType === 'global' || memory.scopeType === 'workspace')
    && (memory.scopeType !== 'workspace' || (typeof memory.scopeId === 'string' && memory.scopeId.length > 0))
    && (memory.applyMode === 'always' || memory.applyMode === 'relevant')
    && (memory.status === 'active' || memory.status === 'pending' || memory.status === 'archived')
    && (memory.origin === 'manual' || memory.origin === 'explicit_chat' || memory.origin === 'auto_chat')
    && isFiniteNumber(memory.confidence) && memory.confidence >= 0 && memory.confidence <= 1
    && (memory.sensitivity === 'normal' || memory.sensitivity === 'suspected_sensitive')
    && isFiniteNumber(memory.createdAt)
    && isFiniteNumber(memory.updatedAt)
    && optionalString('scopeId')
    && optionalString('conflictKey')
    && optionalString('replacedId')
    && optionalNumber('archivedAt')
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

async function getRemoteMemorySyncData(
  store: Store,
  provider: AutoDataSyncProvider,
): Promise<MemorySyncData | null> {
  const content = await downloadAutoDataSyncRemoteFileContent(
    store,
    provider,
    AUTO_DATA_SYNC_MEMORIES_PATH,
  )
  if (!content) return null
  const data = parseMemorySyncData(content)
  if (!data) throw new Error('Remote memories file is invalid')
  return data
}

function mergeMemorySyncData(
  local: MemorySyncData | null,
  remote: MemorySyncData | null,
): MemorySyncData | null {
  if (!local) return remote
  if (!remote) return local

  const byId = new Map(local.memories.map(memory => [memory.id, memory]))
  for (const memory of remote.memories) {
    const localMemory = byId.get(memory.id)
    if (!localMemory || memory.updatedAt >= localMemory.updatedAt) {
      byId.set(memory.id, memory)
    }
  }
  return {
    schemaVersion: 1,
    memories: Array.from(byId.values()),
    policy: remote.policy.updatedAt >= local.policy.updatedAt
      ? remote.policy
      : local.policy,
  }
}

async function getAutoDataSyncContentFingerprints(
  store: Store,
  provider: AutoDataSyncProvider,
  domain: AutoDataSyncDomain
): Promise<AutoDataSyncContentFingerprints | null> {
  const local = await getLocalAutoDataSyncDomainFingerprint(store, domain)

  if (domain === 'records') {
    const [remoteTagsContent, remoteMarksContent, remoteCanvasIndexContent] = await Promise.all([
      downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_TAGS_PATH),
      downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MARKS_PATH),
      downloadAutoDataSyncRemoteFileContent(store, provider, CANVAS_SYNC_PATH),
    ])
    const remoteTags = parseRemoteJsonArray<Tag>(remoteTagsContent)
    const remoteMarks = parseRemoteJsonArray<Mark>(remoteMarksContent)
    const remoteCanvasIndex = parseCanvasSyncIndex(remoteCanvasIndexContent)
    const remoteCanvases = remoteCanvasIndex?.canvases || (
      parseRemoteJsonArray<CanvasProject>(
        await downloadAutoDataSyncRemoteFileContent(store, provider, LEGACY_CANVAS_SYNC_PATH)
      ) || []
    )
    if (!remoteTags || !remoteMarks) {
      return null
    }
    const localTags = await import('@/db/tags').then(module => module.getTags())
    const reconciled = remapRemoteProtectedTags(remoteTags, localTags, await getConversationSyncTagIds(provider), await getConversationSyncTagIdentity(provider))
    const normalizedMarks = remoteMarks.map(createSyncTagResolver(reconciled.tags, reconciled.ids).record)

    return {
      local,
      remote: stableSerialize({
        tags: reconciled.tags.map(getTagSyncKey).sort(),
        marks: normalizedMarks.map(getMarkSyncKey).sort(),
        canvases: remoteCanvases.map(project => [project.id, project.updatedAt, project.deletedAt, project.pinnedAt, project.title]),
      }),
    }
  }

  if (domain === 'conversations') {
    const remoteIndexContent = await downloadAutoDataSyncRemoteFileContent(
      store,
      provider,
      CONVERSATION_SYNC_INDEX_PATH,
    )
    const remote = getRemoteConversationSyncFingerprint(remoteIndexContent)
    return remote ? { local, remote } : null
  }

  const [remoteSettingsContent, remoteMemoriesContent] = await Promise.all([
    downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_SETTINGS_PATH),
    downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_MEMORIES_PATH),
  ])
  const remoteSettings = parseRemoteJsonRecord(remoteSettingsContent)
  const remoteMemoryData = remoteMemoriesContent ? parseMemorySyncData(remoteMemoriesContent) : null
  if (!remoteSettings || (remoteMemoriesContent && !remoteMemoryData)) {
    return null
  }

  const excludeSensitiveConfig = await store.get<boolean>('excludeSensitiveConfig') !== false
  return {
    local,
    remote: stableSerialize({
      settings: filterSyncData(remoteSettings, { excludeSensitiveConfig }),
      memories: remoteMemoryData?.memories.map(getMemorySyncKey).sort() || [],
      memoryPolicy: remoteMemoryData?.policy || null,
    }),
  }
}

async function getLocalAutoDataSyncDomainFingerprint(
  store: Store,
  domain: AutoDataSyncDomain,
  target?: AutoDataSyncProvider,
): Promise<string> {
  if (domain === 'records') {
    const [tagsDb, marksDb, canvasesDb] = await Promise.all([
      import('@/db/tags'),
      import('@/db/marks'),
      import('@/db/canvases'),
    ])
    const [tags, marks, canvases] = await Promise.all([
      tagsDb.getTags(),
      marksDb.getAllMarks(),
      canvasesDb.getCanvasProjects({ includeDeleted: true }),
    ])
    return stableSerialize({
      tags: tags.map(getTagSyncKey).sort(),
      marks: marks.map(createSyncTagResolver(tags).record).map(getMarkSyncKey).sort(),
      canvases: canvases.map(project => [project.id, project.updatedAt, project.deletedAt, project.pinnedAt, project.title]),
    })
  }

  if (domain === 'conversations') {
    return getLocalConversationSyncFingerprint()
  }

  const localSettings = Object.fromEntries(await store.entries()) as Record<string, unknown>
  if (target) localSettings.primaryBackupMethod = target
  const excludeSensitiveConfig = await store.get<boolean>('excludeSensitiveConfig') !== false
  const { getMemorySyncData } = await import('@/db/memories')
  const memoryData = await getMemorySyncData()
  return stableSerialize({
    settings: filterSyncData(localSettings, { excludeSensitiveConfig }),
    memories: memoryData.memories.map(getMemorySyncKey).sort(),
    memoryPolicy: memoryData.policy,
  })
}

async function getAutoDataSyncBaselineFingerprints(store: Store) {
  const value = await getAutoDataSyncStateValue<AutoDataSyncDomainFingerprints>(store, AUTO_DATA_SYNC_BASELINE_FINGERPRINTS_KEY)
  return value && typeof value === 'object' ? value : {}
}

async function storeAutoDataSyncBaselineFingerprints(
  store: Store,
  domains: AutoDataSyncDomain[],
  current: () => boolean,
) {
  const fingerprints = await getAutoDataSyncBaselineFingerprints(store)
  for (const domain of domains) {
    fingerprints[domain] = await getLocalAutoDataSyncDomainFingerprint(store, domain)
  }
  const key = await getAutoDataSyncStateKey(AUTO_DATA_SYNC_BASELINE_FINGERPRINTS_KEY)
  if (!current()) return
  await store.set(key, fingerprints)
  await store.save()
}

function areMarkCollectionsEquivalent(left: Mark[], right: Mark[]) {
  if (left.length !== right.length) {
    return false
  }

  const rightKeys = new Set(right.map(getMarkExactKey))
  return left.every(mark => rightKeys.has(getMarkExactKey(mark)))
}

async function downloadAutoDataSyncRemoteFileContent(
  store: Store, provider: AutoDataSyncProvider, path: string,
): Promise<string | null> {
  const content = await downloadRawAutoDataSyncRemoteFileContent(store, provider, path)
  if (content === null) return null
  const array = path === AUTO_DATA_SYNC_MARKS_PATH || path === AUTO_DATA_SYNC_TAGS_PATH || path === LEGACY_CANVAS_SYNC_PATH
  const value = parseSyncJson<unknown>(content, `${provider} / ${path}`, array ? 'array' : 'object')
  const normalized = content.replace(/^\uFEFF/, '')
  try {
    if (path === AUTO_DATA_SYNC_MARKS_PATH) return JSON.stringify(normalizeRemoteRecordSnapshot(value))
    if (path === AUTO_DATA_SYNC_TAGS_PATH) normalizeTagSnapshot(value)
  } catch { throw syncDataError('INVALID_SCHEMA', `${provider} / ${path}`) }
  if ((path === CANVAS_SYNC_PATH && !parseCanvasSyncIndex(normalized))
    || (path === CONVERSATION_SYNC_INDEX_PATH && !parseConversationSyncIndex(normalized))
    || (path === AUTO_DATA_SYNC_MEMORIES_PATH && !parseMemorySyncData(normalized))
    || (path === LEGACY_CANVAS_SYNC_PATH && !(value as unknown[]).every(item => normalizeRemoteCanvasProject(item) !== null))) {
    throw syncDataError('INVALID_SCHEMA', `${provider} / ${path}`)
  }
  return normalized
}

async function readGitDataFile(provider: 'github' | 'gitee' | 'gitlab' | 'gitea', path: string) {
  const repo = await getDataSyncRepoName(provider)
  let file: unknown
  if (provider === 'gitlab') {
    const { getDefaultBranch, getFileContent } = await import('./gitlab')
    file = await getFileContent({ path, ref: await getDefaultBranch(repo), repo })
  } else if (provider === 'gitea') {
    file = await (await import('./gitea')).getFileContent({ path, repo })
  } else {
    const sync = provider === 'github' ? await import('./github') : await import('./gitee')
    file = await sync.getFiles({ path, repo })
  }
  return { repo, file, content: decodeRemoteGitFileContent(file, path) }
}

async function downloadRawAutoDataSyncRemoteFileContent(
  store: Store,
  provider: AutoDataSyncProvider,
  path: string
): Promise<string | null> {
  switch (provider) {
    case 'github':
    case 'gitee':
    case 'gitlab':
    case 'gitea':
      return (await readGitDataFile(provider, path)).content
    case 's3': {
      const config = await store.get<S3Config>('s3SyncConfig')
      if (!config) {
        return null
      }
      const { s3Download } = await import('@/lib/sync/s3')
      const file = await s3Download(config, path)
      return file?.content ?? null
    }
    case 'webdav': {
      const config = await store.get<WebDAVConfig>('webdavSyncConfig')
      if (!config) {
        return null
      }
      const { webdavDownload } = await import('@/lib/sync/webdav')
      const file = await webdavDownload(config, path)
      return file?.content ?? null
    }
    case 'cloudFolder': {
      const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      if (!config) return null
      const { cloudFolderDownload } = await import('@/lib/sync/cloud-folder')
      return (await cloudFolderDownload(config, path))?.content ?? null
    }
  }
}

async function getAutoDataSyncMetaCacheKey(
  store: Store,
  provider: AutoDataSyncProvider,
): Promise<string> {
  if (provider === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    return JSON.stringify([
      provider,
      config?.provider || 'folder',
      config?.path || '',
      config?.oneDriveClientId || '',
      config?.oneDriveRootId || '',
    ])
  }
  if (provider === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    return JSON.stringify([
      provider,
      config?.endpoint || '',
      config?.region || '',
      config?.bucket || '',
      config?.pathPrefix || '',
    ])
  }
  if (provider === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    return JSON.stringify([provider, config?.url || '', config?.pathPrefix || ''])
  }
  const repo = await getDataSyncRepoName(provider)
  const scope = provider === 'gitea' ? (await getGiteaConnection()).repositoryScope : ''
  return JSON.stringify(scope ? [provider, repo, scope] : [provider, repo])
}

async function cacheAutoDataSyncMeta(
  store: Store,
  provider: AutoDataSyncProvider,
  value: AutoDataSyncRemoteMeta | null,
): Promise<void> {
  remoteMetaCache.set(await getAutoDataSyncMetaCacheKey(store, provider), {
    value,
    cachedAt: Date.now(),
  })
}

async function downloadAutoDataSyncMeta(
  store: Store,
  provider: AutoDataSyncProvider,
): Promise<AutoDataSyncRemoteMeta | null> {
  const cacheKey = await getAutoDataSyncMetaCacheKey(store, provider)
  const cached = remoteMetaCache.get(cacheKey)
  if (cached && Date.now() - cached.cachedAt < AUTO_DATA_SYNC_META_CACHE_TTL) {
    return cached.value
  }

  const pending = remoteMetaRequests.get(cacheKey)
  if (pending) {
    return pending
  }

  const generation = remoteMetaGeneration
  const request = downloadAutoDataSyncMetaUncached(store, provider)
    .then((value) => {
      if (generation === remoteMetaGeneration) remoteMetaCache.set(cacheKey, { value, cachedAt: Date.now() })
      return value
    })
    .finally(() => {
      if (remoteMetaRequests.get(cacheKey) === request) remoteMetaRequests.delete(cacheKey)
    })
  remoteMetaRequests.set(cacheKey, request)
  return request
}

async function downloadAutoDataSyncMetaUncached(
  store: Store,
  provider: AutoDataSyncProvider
): Promise<AutoDataSyncRemoteMeta | null> {
  const startedAt = Date.now()
  const content = await downloadAutoDataSyncRemoteFileContent(store, provider, AUTO_DATA_SYNC_META_PATH)
  const metadata = parseAutoDataSyncMeta(content)
  if (content !== null && !metadata) throw syncDataError('INVALID_SCHEMA', `${provider} / ${AUTO_DATA_SYNC_META_PATH}`)
  recordSyncTiming('metaDownload', startedAt, {
    provider, found: Boolean(metadata), bytes: content ? new TextEncoder().encode(content).byteLength : 0,
  })
  return metadata
}

function decodeRemoteGitFileContent(file: unknown, path: string): string | null {
  if (!file) return null
  try { return decodeBase64ToString(getRemoteFileContent(file, path)) }
  catch { throw syncDataError('INVALID_SCHEMA', path) }
}

async function getAutoDataSyncProvider(store: Store): Promise<AutoDataSyncProvider> {
  const provider = await store.get<string>('primaryBackupMethod') || 'github'

  if (
    provider === 'github' ||
    provider === 'gitee' ||
    provider === 'gitlab' ||
    provider === 'gitea' ||
    provider === 's3' ||
    provider === 'webdav' ||
    provider === 'cloudFolder'
  ) {
    return provider
  }

  return 'github'
}

async function getStoredNumber(store: Store, key: string) {
  const value = await getAutoDataSyncStateValue<number>(store, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function getAutoDataSyncLastCompletedAt(store: Store) {
  const lastLocalUploadAt = await getStoredNumber(store, AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_MS_KEY)
  const lastAppliedRemoteAt = await getStoredNumber(store, AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY)
  return Math.max(lastLocalUploadAt, lastAppliedRemoteAt)
}

async function getAutoDataSyncDomainLastCompletedAt(store: Store, domain: AutoDataSyncDomain) {
  const [lastLocalUploadAt, lastAppliedRemoteAt] = await Promise.all([
    getStoredNumber(store, `${AUTO_DATA_SYNC_LAST_LOCAL_UPLOAD_META_MS_KEY}:${domain}`),
    getStoredNumber(store, `${AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY}:${domain}`),
  ])
  return Math.max(lastLocalUploadAt, lastAppliedRemoteAt)
}

async function getRemoteMetaDecision(
  store: Store,
  remoteMeta: AutoDataSyncRemoteMeta,
  currentDeviceId?: string,
  domain?: AutoDataSyncDomain,
) {
  const deviceId = currentDeviceId || await getAutoDataSyncDeviceId()
  const remoteDomainState = domain ? remoteMeta.domainStates[domain] : undefined
  const remoteUpdatedAtMs = domain ? remoteDomainVersion(remoteMeta, domain) : remoteMeta.updatedAtMs
  const remoteDeviceId = remoteDomainState?.deviceId ?? remoteMeta.deviceId
  let localBaseline = domain
    ? await getAutoDataSyncDomainLastCompletedAt(store, domain)
    : await getAutoDataSyncLastCompletedAt(store)
  // Only clients predating per-domain receipts can rely on a global timestamp.
  // A successful sibling must never hide an incomplete legacy download.
  if (domain && !remoteMeta.hasExplicitDomainStates && !localBaseline) {
    const receipts = await Promise.all(AUTO_DATA_SYNC_DOMAINS.map(key => getAutoDataSyncDomainLastCompletedAt(store, key)))
    if (!receipts.some(Boolean)) localBaseline = await getAutoDataSyncLastCompletedAt(store)
  }
  const remoteFromCurrentDevice = remoteDeviceId === deviceId
  const remoteIsNewer = !remoteFromCurrentDevice && remoteUpdatedAtMs !== null && remoteUpdatedAtMs > localBaseline

  return {
    localBaseline,
    currentDeviceId: deviceId,
    remoteFromCurrentDevice,
    remoteIsNewer,
  }
}

async function getRemoteNewerDomains(
  store: Store,
  remoteMeta: AutoDataSyncRemoteMeta,
  domains: AutoDataSyncDomain[],
  currentDeviceId?: string,
) {
  const decisions = await Promise.all(domains.map(async domain => ({
    domain,
    decision: await getRemoteMetaDecision(store, remoteMeta, currentDeviceId, domain),
  })))
  return decisions.filter(item => item.decision.remoteIsNewer).map(item => item.domain)
}

async function getAutoDataSyncDirtyDomains(store: Store) {
  const value = await getAutoDataSyncStateValue<AutoDataSyncDomain[]>(store, AUTO_DATA_SYNC_DIRTY_DOMAINS_KEY)
  return normalizeAutoDataSyncDomains(value)
}

async function markAutoDataSyncDomainsDirty(domains: AutoDataSyncDomain[]) {
  const normalizedDomains = Array.from(new Set(domains))
  if (normalizedDomains.length === 0) return

  const update = async () => {
    const store = await Store.load('store.json')
    const dirtyDomains = await getAutoDataSyncDirtyDomains(store)
    const nextDirtyDomains = Array.from(new Set([...dirtyDomains, ...normalizedDomains]))
    if (nextDirtyDomains.length === dirtyDomains.length) return

    await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_DIRTY_DOMAINS_KEY), nextDirtyDomains)
    await store.save()
  }

  dirtyWriteQueue = dirtyWriteQueue.then(update, update)
  await dirtyWriteQueue
}

async function markAutoDataSyncDirty(domain: AutoDataSyncDomain) {
  try {
    await markAutoDataSyncDomainsDirty([domain])
  } catch (error) {
    warnAutoDataSync('failed to mark dirty domain', {
      domain,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
}

async function clearAutoDataSyncDirtyDomain(domain: AutoDataSyncDomain, current: () => boolean) {
  const update = async () => {
    if (!current()) return
    const store = await Store.load('store.json')
    const dirtyDomains = await getAutoDataSyncDirtyDomains(store)
    const nextDirtyDomains = dirtyDomains.filter(item => item !== domain)
    await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_DIRTY_DOMAINS_KEY), nextDirtyDomains)
    await store.save()
  }

  dirtyWriteQueue = dirtyWriteQueue.then(update, update)
  await dirtyWriteQueue
}

async function markAutoDataSyncRemoteMetaApplied(
  remoteMeta: AutoDataSyncRemoteMeta,
  domains: AutoDataSyncDomain[],
) {
  const store = await Store.load('store.json')
  await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY), remoteMeta.updatedAtMs)
  await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_KEY), remoteMeta)
  for (const domain of domains) {
    const updatedAtMs = remoteDomainVersion(remoteMeta, domain)
    if (updatedAtMs === null) continue
    await store.set(
      await getAutoDataSyncStateKey(`${AUTO_DATA_SYNC_LAST_APPLIED_REMOTE_META_MS_KEY}:${domain}`),
      updatedAtMs,
    )
  }
  if (domains.includes('settings')) {
    await store.set(await getAutoDataSyncStateKey(AUTO_DATA_SYNC_MEMORY_SETTINGS_MIGRATED_KEY), true)
  }
  await store.save()
}

async function uploadS3MetaFile(store: Store, content: string) {
  const config = await store.get<S3Config>('s3SyncConfig')
  if (!config) {
    throw new Error('S3 sync config is not configured')
  }

  const { s3Upload } = await import('@/lib/sync/s3')
  const result = await s3Upload(config, AUTO_DATA_SYNC_META_PATH, content)

  if (!result) {
    throw new Error('Failed to upload auto data sync metadata')
  }
}

async function uploadWebDAVMetaFile(store: Store, content: string) {
  const config = await store.get<WebDAVConfig>('webdavSyncConfig')
  if (!config) {
    throw new Error('WebDAV sync config is not configured')
  }

  const { webdavUpload } = await import('@/lib/sync/webdav')
  const result = await webdavUpload(config, AUTO_DATA_SYNC_META_PATH, content)

  if (!result) {
    throw new Error('Failed to upload auto data sync metadata')
  }
}

async function uploadCloudFolderMetaFile(store: Store, content: string, condition?: RemoteWriteCondition) {
  const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
  if (!config) {
    throw new Error('Cloud folder sync config is not configured')
  }
  const { cloudFolderUpload } = await import('@/lib/sync/cloud-folder')
  const result = await cloudFolderUpload(config, AUTO_DATA_SYNC_META_PATH, content, condition)
  if (!result) throw new Error('Failed to write auto data sync metadata')
}

async function uploadMemorySyncData(
  store: Store,
  provider: AutoDataSyncProvider,
  data: MemorySyncData,
  condition?: RemoteWriteCondition,
): Promise<boolean> {
  const content = JSON.stringify(data)
  switch (provider) {
    case 'github':
    case 'gitee':
    case 'gitlab':
    case 'gitea': {
      const repo = await getDataSyncRepoName(provider)
      const sync = provider === 'github'
        ? await import('@/lib/sync/github')
        : provider === 'gitee'
          ? await import('@/lib/sync/gitee')
          : provider === 'gitlab'
            ? await import('@/lib/sync/gitlab')
            : await import('@/lib/sync/gitea')
      const existingFile = await sync.getFiles({ path: AUTO_DATA_SYNC_MEMORIES_PATH, repo })
      if (existingFile && typeof existingFile === 'object' && !Array.isArray(existingFile) && 'content' in existingFile
        && typeof existingFile.content === 'string' && decodeBase64ToString(existingFile.content) === content) return true
      return Boolean(await sync.uploadFile({
        file: content,
        repo,
        path: AUTO_DATA_SYNC_MEMORIES_PATH,
        filename: 'memories.json',
        sha: getRemoteFileSha(existingFile),
        message: 'Update synced memories',
      }))
    }
    case 's3': {
      const config = await store.get<S3Config>('s3SyncConfig')
      if (!config) return false
      const { s3Upload } = await import('@/lib/sync/s3')
      return Boolean(await s3Upload(config, AUTO_DATA_SYNC_MEMORIES_PATH, content))
    }
    case 'webdav': {
      const config = await store.get<WebDAVConfig>('webdavSyncConfig')
      if (!config) return false
      const { webdavUpload } = await import('@/lib/sync/webdav')
      return Boolean(await webdavUpload(config, AUTO_DATA_SYNC_MEMORIES_PATH, content))
    }
    case 'cloudFolder': {
      const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      if (!config) return false
      const { cloudFolderUpload } = await import('@/lib/sync/cloud-folder')
      return Boolean(await cloudFolderUpload(config, AUTO_DATA_SYNC_MEMORIES_PATH, content, condition))
    }
  }
}

async function getAutoDataSyncDeviceId() {
  const { getDeviceId } = await import('@/lib/sync/conflict-resolution')
  return getDeviceId()
}

async function getAppVersion() {
  try {
    const { getVersion } = await import('@tauri-apps/api/app')
    return await getVersion()
  } catch {
    return undefined
  }
}

function getRemoteFileSha(file: unknown): string | undefined {
  if (!isRemoteFileEntry(file)) {
    return undefined
  }

  return file.sha
}

function isRemoteFileEntry(value: unknown): value is RemoteFileEntry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function ensureAutoDataSyncRemoteDataPath() {
  const store = await Store.load('store.json')
  const provider = await store.get<string>('primaryBackupMethod') || 'github'

  if (provider !== 'github') {
    return
  }

  const { getFiles } = await import('@/lib/sync/github')

  const repo = await getDataSyncRepoName('github')
  const dataPath = await getFiles({ path: '.data', repo })

  if (isRemoteFileEntry(dataPath) && dataPath.type === 'file') {
    // A pre-existing file may belong to the user. Never delete it to make
    // room for the application directory during an automatic upload.
    throw new Error('SYNC_DATA_PATH_CONFLICT')
  }
}
