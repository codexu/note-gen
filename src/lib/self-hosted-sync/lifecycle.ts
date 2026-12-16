import { Store } from '@tauri-apps/plugin-store'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getDb, initAllDatabases } from '@/db'
import { isMobileDevice, supportsSelfHostedSync } from '@/lib/check'
import useSyncStore from '@/stores/sync'
import { getSelfHostedSyncRuntime } from './runtime'
import { isSelfHostedSecureStorageError, selfHostedSessionNeedsLogin } from './profile'
import emitter from '@/lib/emitter'
import type { SyncPlatform } from '@/types/sync'
import type { SwitchOperationProgress } from '@/lib/sync/platform-switch-plan'

let listenersInstalled = false
let activeLibraryWorkspaceId: string | null = null

function installRuntimeListeners(runtime: ReturnType<typeof getSelfHostedSyncRuntime>) {
  if (listenersInstalled) return
  listenersInstalled = true
  emitter.on('self-hosted-binding-ready', (value) => {
    const workspaceId = typeof value === 'object' && value !== null && 'workspaceId' in value
      ? String(value.workspaceId)
      : null
    if (workspaceId && workspaceId === activeLibraryWorkspaceId) {
      useSyncStore.getState().setSelfHostedRuntimeReady(true)
    }
  })
  window.addEventListener('online', () => void runtime.wake('network'))
  let resumeTimer: ReturnType<typeof setTimeout> | null = null
  const resume = () => {
    if (resumeTimer) clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      void runtime.wake('foreground')
    }, 150)
  }
  window.addEventListener('pageshow', resume)
  void listen('self-hosted-app-resumed', resume).catch(error => {
    console.warn('[self-hosted-sync] Unable to listen for native resume', error)
  })
  if (isMobileDevice()) {
    // On desktop, covering the window can also change the webview's visibility.
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resume()
    })
  }
}

export async function refreshSelfHostedSyncRuntime(
  target?: SyncPlatform,
  onProgress?: (progress: SwitchOperationProgress) => void,
  reason: 'startup' | 'manual-retry' = 'startup',
) {
  if (!supportsSelfHostedSync()) return
  // Complete path recovery before exact local-root lookups can create or bind
  // another cloud workspace for a stale iOS container path.
  await initAllDatabases()
  const report = (startupTask: NonNullable<SwitchOperationProgress['startupTask']>) => {
    onProgress?.({ phase: 'start', kind: 'item', startupTask, current: 0, total: 0 })
  }
  if (target === 'selfHosted') report('workspace')
  useSyncStore.getState().setSelfHostedRuntimeReady(false)
  const store = await Store.load('store.json')
  // An explicit target is allowed only for the controlled switch attempt. On
  // startup, an interrupted attempt must keep every sync engine paused.
  const interrupted = target === undefined && Boolean(await store.get('platformSwitchRecovery'))
  const selected = !interrupted && (target ?? await store.get<string>('primaryBackupMethod')) === 'selfHosted'
  const runtime = getSelfHostedSyncRuntime()
  const profiles = await (await getDb()).select<Array<{ id: string }>>(
    "select id from self_hosted_sync_profiles where state = 'connected' limit 1"
  )
  const profileId = profiles[0]?.id
  const pendingConnectionReview = await store.get<string>('selfHostedConnectionReviewProfileId')
  let sessionError: unknown
  try {
    if (profileId && await selfHostedSessionNeedsLogin(profileId)) {
      sessionError = new Error('SELF_HOSTED_SESSION_REQUIRED')
    }
  } catch (error) {
    if (!isSelfHostedSecureStorageError(error)) throw error
    sessionError = error
    console.warn('[self-hosted-sync] Unable to read local credentials', error)
  }
  if (sessionError) {
    activeLibraryWorkspaceId = null
    runtime.stop()
    useSyncStore.getState().setSelfHostedConnected(false)
    if (selected && (pendingConnectionReview !== profileId || target === 'selfHosted')) {
      await invoke<number>('self_hosted_recover_file_journal')
    }
    if (target === 'selfHosted' || reason === 'manual-retry') throw sessionError
    return
  }
  if (pendingConnectionReview === profileId && target !== 'selfHosted') {
    activeLibraryWorkspaceId = null
    runtime.stop()
    useSyncStore.getState().setSelfHostedConnected(Boolean(profileId))
    return
  }
  if (!selected || !profileId) {
    activeLibraryWorkspaceId = null
    console.info('[self-hosted-sync] runtime.stopped', {
      reason: selected ? 'no-connected-profile' : 'not-primary-provider',
    })
    runtime.stop()
    // Connection state and runtime state are independent: a profile remains
    // connected while another provider is selected, even though its runtime
    // must stay stopped until self-hosted sync becomes the primary provider.
    useSyncStore.getState().setSelfHostedConnected(Boolean(profileId))
    return
  }
  console.info('[self-hosted-sync] runtime.preparing', { profileId })
  const { ensureDefaultLibraryForCurrentWorkspace } = await import('./workspaces')
  const libraryWorkspaceId = await ensureDefaultLibraryForCurrentWorkspace(
    profileId,
    '我的工作区',
  )
  if (!libraryWorkspaceId) {
    activeLibraryWorkspaceId = null
    console.warn('[self-hosted-sync] runtime.not-ready', {
      reason: 'library-selection-required',
      profileId,
    })
    useSyncStore.getState().setSelfHostedConnected(true)
    return
  }
  activeLibraryWorkspaceId = libraryWorkspaceId
  installRuntimeListeners(runtime)
  report('recover')
  await invoke<number>('self_hosted_recover_file_journal')
  report('connect')
  runtime.start(reason)
  useSyncStore.getState().setSelfHostedConnected(true)
  if (!await runtime.bindingIsReady(libraryWorkspaceId)) {
    console.warn('[self-hosted-sync] runtime.not-ready', {
      reason: 'library-recovery-pending',
      profileId,
      workspaceId: libraryWorkspaceId,
    })
    return
  }
  useSyncStore.getState().setSelfHostedRuntimeReady(true)
  console.info('[self-hosted-sync] runtime.started', { profileId })
}
