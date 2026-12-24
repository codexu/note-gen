'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { ChevronRight, ChevronUp, CircleAlert, Clock3, CloudAlert, CloudCheck, HardDrive, LoaderCircle, RefreshCw, Settings2, X } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { IgnoreSyncFailureButton, RestoreRemoteButton } from '@/components/record-sync-status-banner'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { deferTransfers, dismissLibraryErrors, dismissTransfer, useSyncActivity, updateTransfer, syncErrorText, type SyncItem } from '@/stores/sync-activity'
import { enqueueStaticAssetSync, flushPendingStaticAssetSync } from '@/lib/sync/static-asset-sync-queue'
import { getSyncManager } from '@/lib/sync/sync-manager'
import { compareFileVersions } from '@/lib/sync/auto-sync'
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer'
import { Progress } from '@/components/ui/progress'
import { SyncProgress } from '@/components/sync-progress'
import { estimateProgress, estimateSwitch, type SyncEstimate } from '@/lib/sync/sync-progress'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import useArticleStore, { beginDeferredFileActivation, isDeferredFileActivationCurrent } from '@/stores/article'
import { useSidebarStore } from '@/stores/sidebar'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import emitter from '@/lib/emitter'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { cn } from '@/lib/utils'
import {
  getAutoDataSyncState,
  retryAutoDataSync,
  syncEnabledDataNow,
  subscribeAutoDataSyncState,
  type AutoDataSyncDomain,
  type AutoDataSyncState,
} from '@/lib/sync/auto-data-sync-queue'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { useDocumentSyncStore } from '@/stores/document-sync'
import { useSyncAvailability } from './file/use-sync-availability'
import { usePlatformSwitchStore, useSelfHostedSetupReturnStore, showPlatformSwitchDetails, retryPlatformSwitch, restorePlatformSwitchRecovery } from '@/stores/sync-platform-switch'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { SYNC_PLATFORM_INFO } from '@/types/sync'
import { DocumentSyncPanel } from './document-sync-panel'
import { useSelfHostedFileTreeStatus } from '@/hooks/use-self-hosted-file-tree-status'
import { useSelfHostedNoteConflicts } from '@/hooks/use-self-hosted-note-conflicts'
import { useSharedSelfHostedSyncStatus } from '@/contexts/self-hosted-sync-status'
import { useSelfHostedConflictStore } from '@/stores/self-hosted-conflicts'
import type { SelfHostedNoteConflictSummary } from '@/lib/self-hosted-sync/conflicts'
import { getEditorPathMutationRevision, prepareActiveEditorDeactivationDurably, editorPathsReferToSameFile, workspaceRootsReferToSameLocation } from '@/lib/editor-deactivation'
import { getCurrentWorkspaceRoot } from '@/lib/self-hosted-sync/workspaces'

const ENGINE_REVISION_CONFLICT = 'SELF_HOSTED_REVISION_CONFLICT'

const STATUS_APPEARANCE = {
  success: { icon: CloudCheck, surface: 'bg-success/10', color: 'text-success-foreground', light: 'bg-success' },
  pending: { icon: Clock3, surface: 'bg-warning/10', color: 'text-warning-foreground', light: 'bg-warning' },
  warning: { icon: CloudAlert, surface: 'bg-warning/10', color: 'text-warning-foreground', light: 'bg-warning' },
  error: { icon: CloudAlert, surface: 'bg-destructive/10', color: 'text-destructive dark:text-red-300', light: 'bg-destructive' },
  busy: { icon: LoaderCircle, surface: 'bg-info/10', color: 'text-info-foreground', light: 'bg-info motion-safe:animate-pulse' },
  neutral: { icon: HardDrive, surface: 'bg-muted', color: 'text-muted-foreground', light: 'bg-muted-foreground/50' },
}

function formatSyncTime(timestamp: number, locale: string) {
  return new Date(timestamp).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
}

function splitEngineErrors(errors: string[]) {
  const messages = errors.flatMap(error => error.split('\n').filter(Boolean))
  return {
    conflict: messages.includes(ENGINE_REVISION_CONFLICT),
    failures: messages.filter(message => message !== ENGINE_REVISION_CONFLICT),
  }
}

function SyncDetailsTooltip({ details, suppressed, children }: {
  details: string[]
  suppressed?: boolean
  children: ReactElement
}) {
  const [open, setOpen] = useState(false)
  return <Tooltip open={open && !suppressed} onOpenChange={setOpen} delayDuration={200}>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent side="top" align="start" sideOffset={4} collisionPadding={8} aria-label={details.join(' ')}
      className="block w-max max-w-[min(22rem,calc(100vw-1rem))] space-y-1 px-3 py-2 [overflow-wrap:anywhere]">
      {details.map(line => <p key={line}>{line}</p>)}
    </TooltipContent>
  </Tooltip>
}

function requiresAuthorization(message?: string) {
  return /\b40[13]\b|unauthor|forbidden|invalid.token|token.expired|凭据|权限|授权/i.test(message ?? '')
}

function failureHint(message?: string) {
  if (requiresAuthorization(message)) return 'auth'
  return /network|offline|fetch|timeout|timed out|connection|网络|超时/i.test(message ?? '') ? 'network' : 'other'
}

async function retryTransfer(item: SyncItem) {
  const { path, action } = item
  let expected = item
  const { workspacePath, primaryBackupMethod } = useSettingStore.getState()
  const { scope } = useSyncActivity.getState()
  const current = () => useSyncActivity.getState().scope === scope
    && useSyncActivity.getState().files.get(path) === expected
    && useSettingStore.getState().workspacePath === workspacePath
    && useSettingStore.getState().primaryBackupMethod === primaryBackupMethod
  if (!current() || useSyncActivity.getState().offline) return
  if (action === 'check') {
    await getSyncPushQueue().refreshFiles()
    return
  }
  if (item.phase === 'conflict') return
  try {
    if (action === 'asset') {
      enqueueStaticAssetSync(path)
      await flushPendingStaticAssetSync({ force: true, paths: [path] })
      return
    }
    const document = useDocumentSyncStore.getState().document
    if (useArticleStore.getState().activeFilePath === path) {
      if (document?.path === path && (document.busy || document.workspacePath !== workspacePath
        || document.provider !== primaryBackupMethod || document.phase === 'conflict')) return
      if (document?.path === path) {
        await (action === 'pull' ? document.pull() : document.push())
        return
      }
      if (action === 'pull') {
        useSyncActivity.setState({ requestedPull: path })
        return
      }
      if (!await prepareActiveEditorDeactivationDurably(path)) return
    }
    if (!current()) return
    await useArticleStore.getState().flushPendingArticleSave(path)
    if (!current()) return
    if (action === 'push') {
      await getSyncPushQueue().retry([path])
    } else if (action === 'pull') {
      const revision = getEditorPathMutationRevision(path)
      const comparison = await compareFileVersions(path)
      if (!current() || useArticleStore.getState().activeFilePath === path) return
      if (comparison.action === 'pull' && comparison.localGuard) {
        expected = updateTransfer(path, action, 'syncing')
        const result = await getSyncManager().pullFile(path, revision, {
          ...comparison.localGuard,
          isCurrent: () => useArticleStore.getState().activeFilePath !== path && current(),
        })
        if (current() && (result.action !== 'pull' || !result.success)) {
          updateTransfer(path, action, 'failed', result.error)
        }
      } else if (comparison.confirmed) updateTransfer(path, 'check', 'synced')
      else if (comparison.action === 'conflict') updateTransfer(path, action, 'conflict')
      else if (comparison.remoteMissing) dismissTransfer(item)
      else if (comparison.action === 'push') updateTransfer(path, action, 'conflict')
    }
  } catch (error) {
    if (current()) updateTransfer(path, action, 'failed', error)
  }
}

export function UnifiedSyncStatus({ mobile = false, inProfile = false, onNavigate, onDismiss, onConfigure, mobileProviderLabel }: {
  mobile?: boolean
  inProfile?: boolean
  onNavigate?: () => void
  onDismiss?: () => void
  onConfigure?: () => void
  mobileProviderLabel?: string
} = {}) {
  const router = useRouter()
  const settingsStatus = useSettingsHydrationStore(state => state.status)
  const settingsReady = settingsStatus === 'ready'
  const t = useTranslations('syncOverview')
  const a = useTranslations('syncOverview.activity')
  const tSync = useTranslations('settings.sync')
  const p = useTranslations('settings.sync.switchPlan')
  const tDataStatus = useTranslations('record.syncStatus')
  const tLibrary = useTranslations('article.file.cloudLibrary')
  const tCommon = useTranslations('common')
  const tConflict = useTranslations('syncOverview.selfHostedConflict')
  const switchPlatform = usePlatformSwitchStore(state => state.platform)
  const platformSwitchStep = usePlatformSwitchStore(state => state.step)
  const switchProgress = usePlatformSwitchStore(state => state.progress)
  const switchEstimate = usePlatformSwitchStore(state => state.estimate)
  const switchVerified = usePlatformSwitchStore(state => state.step === 'completed' && !state.skipped
    && !state.ignoredFiles.length && !state.recovered && !!state.estimate)
  const switchPaused = usePlatformSwitchStore(state => !!state.fileIssue || state.cancelRequested)
  const switchStep = switchPlatform ? platformSwitchStep : null
  const switchError = usePlatformSwitchStore(state => state.error)
  const ignoredRestoreFiles = usePlatformSwitchStore(state => state.restoreRemote && state.step === 'completed' ? state.ignoredFiles.length : 0)
  const switchSkipped = usePlatformSwitchStore(state => state.skipped)
  const switchHasMutations = usePlatformSwitchStore(state => state.mutated)
  const cancelledSwitchHidden = usePlatformSwitchStore(state => state.cancelledHidden)
  const recoveryNeedsReview = switchStep === 'cancelled' && cancelledSwitchHidden
  const locale = useLocale()
  const method = useSettingStore(state => state.primaryBackupMethod)
  const autoSync = useSettingStore(state => state.autoSync)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const registeredDocument = useDocumentSyncStore(state => state.document)
  const { files, remoteUpdates, queueProgress, pathProgress, summary, loading: loadingActivity, saves, offline, storageError, scope, managedFolder, libraryTransfers, deferred, mergeHints } = useSyncActivity()
  const activeAttempt = files.get(activeFilePath)
  const currentDocument = registeredDocument?.path === activeFilePath
    && !(activeAttempt && deferred.has(activeAttempt) && (registeredDocument.phase === 'error' || registeredDocument.phase === 'conflict'))
    && registeredDocument.workspacePath === workspacePath && registeredDocument.provider === method
    ? registeredDocument : null
  const repository = useSettingStore(state => {
    switch (state.primaryBackupMethod) {
      case 'github': return state.githubCustomSyncRepo.trim()
      case 'gitee': return state.giteeCustomSyncRepo.trim()
      case 'gitlab': return state.gitlabCustomSyncRepo.trim()
      case 'gitea': return state.giteaCustomSyncRepo.trim()
      default: return null
    }
  })
  const missingRepository = Boolean(workspacePath && repository === '')
  const configureLabel = useTranslations('settings.sync.workspaceConnection')('configure')
  const availability = useSyncAvailability()
  const [open, setOpen] = useState(false)
  const popoverTitleId = useId()
  const [dataState, setDataState] = useState<AutoDataSyncState>(getAutoDataSyncState)
  const batches = [...libraryTransfers.values()]
  const activeBatch = batches.find(item => !item.errors.length)
  const batchErrors = batches.flatMap(item => item.errors)
  const assetsEnabled = useArticleStore(state => state.syncStaticAssets)
  const fileProvider = method !== 'local' && method !== 'selfHosted' && !managedFolder
  const pendingFiles = fileProvider ? [...files.values()].filter(item => item.phase !== 'synced'
    && (assetsEnabled || item.action !== 'asset')) : []
  const items = pendingFiles.filter(item => !deferred.has(item))
  const snoozed = pendingFiles.filter(item => deferred.has(item))
  const deferrable = items.filter(item => (item.phase === 'conflict' || item.phase === 'failed') && saves.get(item.path) !== 'failed')
  const failedCount = items.filter(item => item.phase === 'failed').length
  const waitingCount = items.filter(item => item.phase === 'queued').length
  const conflictCount = items.filter(item => item.phase === 'conflict').length
  const saveFailures = [...saves].filter(([, status]) => status === 'failed')
  const [directoryError, setDirectoryError] = useState('')
  const [reportedErrors, setReportedErrors] = useState<string[]>([])
  const [retryConflict, setRetryConflict] = useState(false)
  const selfHostedStatus = useSharedSelfHostedSyncStatus()
  const engineResult = useMemo(() => splitEngineErrors(selfHostedStatus.engineErrors), [selfHostedStatus.engineErrors])
  const engineConflict = engineResult.conflict || retryConflict
  const engineFailed = engineResult.failures.length > 0
  const errorMessages = useMemo(() => {
    const messages = new Set(reportedErrors)
    for (const message of engineResult.failures) messages.add(formatSyncDataError(message, p))
    if (mobile && switchStep === 'error') messages.add(formatSyncDataError(switchError || p('failed'), p))
    if (method !== 'local' && method !== 'selfHosted' && dataState.phase === 'failed') {
      for (const message of (dataState.lastError || t('failed')).split('\n').filter(Boolean)) {
        messages.add(formatSyncDataError(message, p))
      }
    }
    return mobile ? [...new Set([...messages].map(syncErrorText))] : [...messages]
  }, [reportedErrors, engineResult, mobile, switchStep, switchError, method, dataState.phase, dataState.lastError, p, t])
  const selfHostedServiceIssue = useSyncStore(state => state.selfHostedServiceIssue)
  const realtimeFallback = useSyncStore(state => state.selfHostedRealtimeFallback)
  const engineProgress = selfHostedStatus.progress
  const runtimeSyncing = useSyncStore(state => state.selfHostedSyncRunning)
  const engineSyncing = method === 'selfHosted' && (runtimeSyncing || engineProgress !== null)
  const activeTransfer = items.find(item => item.phase === 'syncing')
  const dataSyncActive = method !== 'selfHosted' && (dataState.phase === 'uploading'
    || dataState.phase === 'downloading' || dataState.phase === 'checking_remote')
  const syncInProgress = engineSyncing || Boolean(activeTransfer || activeBatch) || dataSyncActive || currentDocument?.phase === 'syncing'
  const [retrying, setRetrying] = useState(false)
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [retryProgress, setRetryProgress] = useState<{ current: number; total: number; path: string } | null>(null)
  const [expanded, setExpanded] = useState<SyncItem['phase'][]>([])
  const [openingConflict, setOpeningConflict] = useState(false)
  const openingConflictRef = useRef(false)
  const { conflicts: noteConflicts } = useSelfHostedNoteConflicts()
  const hostedFiles = useSelfHostedFileTreeStatus()
  const conflictPaths = new Set(noteConflicts.map(conflict => conflict.relativePath.normalize('NFC')))
  const hostedProblems = hostedFiles ? [...hostedFiles].filter(([path, status]) =>
    status !== 'synced' && !conflictPaths.has(path)) : []
  const retryingRef = useRef(false)
  const failedDirectories = useRef(new Map<string, string>())
  const notifiedErrors = useRef(new Set<string>())
  const lastEngineErrors = useRef('')
  const engineErrorMessages = useRef(new Set<string>())
  const failureToast = useRef<ReturnType<typeof toast> | null>(null)
  const retryAction = useRef<() => Promise<void>>(async () => {})

  const notifyFailure = useCallback((rawMessage: string) => {
    const lines = rawMessage.split('\n').filter(Boolean)
    if (method === 'selfHosted' && lines.includes(ENGINE_REVISION_CONFLICT)) setRetryConflict(true)
    const messages = lines.filter(line => method !== 'selfHosted' || line !== ENGINE_REVISION_CONFLICT)
      .map(item => formatSyncDataError(item, p))
    const fresh = messages.filter(message => !notifiedErrors.current.has(message))
    if (!fresh.length) return
    fresh.forEach(message => notifiedErrors.current.add(message))
    const errors = [...notifiedErrors.current]
    setReportedErrors(errors)
    // The main status bar owns desktop notifications while Settings is open.
    if (onConfigure && !mobile && !retryingRef.current) return
    const options = {
      title: t('failedCount', { count: errors.length }),
      description: method === 'selfHosted' ? t('selfHostedStatus.failedHint') : a(failureHint(fresh[0])),
      variant: 'destructive' as const,
      duration: 5000,
      closeButton: true,
      classNames: { content: 'min-w-0 flex-1', description: 'w-full' },
      action: mobile || method === 'selfHosted'
        ? { label: t('selfHostedStatus.viewStatus'), onClick: () => setOpen(true) }
        : { label: t('retry'), onClick: () => void retryAction.current() },
    }
    if (failureToast.current) failureToast.current.update(options)
    else failureToast.current = toast(options)
  }, [t, p, method, mobile, a, onConfigure])

  useEffect(() => subscribeAutoDataSyncState(setDataState, true), [])
  useEffect(() => { void restorePlatformSwitchRecovery() }, [])
  if (useInputsChanged([method, workspacePath, scope])) {
    setReportedErrors([])
    setDirectoryError('')
    setRetryConflict(false)
    setOpen(false)
  }

  useEffect(() => {
    failedDirectories.current.clear()
    notifiedErrors.current.clear()
    lastEngineErrors.current = ''
    engineErrorMessages.current.clear()
    failureToast.current?.dismiss()
    failureToast.current = null
  }, [method, workspacePath, scope])

  useEffect(() => {
    if (mobile || switchStep !== 'error') return
    let active = true
    queueMicrotask(() => {
      if (active) notifyFailure(switchError || p('failed'))
    })
    return () => { active = false }
  }, [switchStep, switchError, method, workspacePath, notifyFailure, p, mobile])

  useEffect(() => {
    function directoryCompleted(event: {
      path: string; workspacePath: string; provider: string; success: boolean; error?: string
    }) {
      const current = useSettingStore.getState()
      const currentPath = current.workspacePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
      if (event.workspacePath !== currentPath || event.provider !== current.primaryBackupMethod) return
      if (event.success) failedDirectories.current.delete(event.path)
      else {
        const message = event.error || t('failed')
        failedDirectories.current.set(event.path, message)
        notifyFailure(message)
      }
      setDirectoryError(failedDirectories.current.values().next().value || '')
    }
    function engineCompleted({ provider, errors }: { provider: 'selfHosted'; errors: string[] }) {
      if (useSettingStore.getState().primaryBackupMethod !== provider) return
      setRetryConflict(false)
      const { failures } = splitEngineErrors(errors)
      const signature = JSON.stringify([...failures].sort())
      if (lastEngineErrors.current === signature) return
      lastEngineErrors.current = signature
      // A fresh engine result replaces its previous errors, including a
      // revision conflict that has just been resolved in the editor.
      for (const message of engineErrorMessages.current) notifiedErrors.current.delete(message)
      engineErrorMessages.current = new Set(failures.map(message => formatSyncDataError(message, p)))
      setReportedErrors([...notifiedErrors.current])
      failureToast.current?.dismiss()
      failureToast.current = null
      for (const error of failures) notifyFailure(error)
    }
    emitter.on('sync-engine-completed', engineCompleted)
    emitter.on('sync-directory-completed', directoryCompleted)
    return () => {
      emitter.off('sync-engine-completed', engineCompleted)
      emitter.off('sync-directory-completed', directoryCompleted)
    }
  }, [notifyFailure, p, t])

  async function retryOne(key: string, action: () => Promise<unknown>, local = false) {
    if (retryingRef.current || (!local && transferDisabled)) return
    retryingRef.current = true
    setPendingKey(key)
    if (mobile) mobileHaptic('selection')
    try {
      await action()
    } catch (error) {
      if (useSyncActivity.getState().scope !== scope) return
      if (local) toast({ title: a('saveFailed'), description: a('saveHint'), variant: 'destructive' })
      else notifyFailure(syncErrorText(error))
    } finally {
      setPendingKey(null)
      retryingRef.current = false
    }
  }

  const retrySync = useCallback(async (manual = false) => {
    if (retryingRef.current || syncInProgress || (method === 'selfHosted' && useSyncStore.getState().selfHostedSyncRunning)) return
    retryingRef.current = true
    setRetrying(true)
    if (mobile) mobileHaptic('selection')
    lastEngineErrors.current = ''
    notifiedErrors.current.clear()
    setReportedErrors([])
    failureToast.current?.dismiss()
    failureToast.current = null
    const isCurrent = () => {
      const current = useSettingStore.getState()
      return current.primaryBackupMethod === method && current.workspacePath === workspacePath
        && useSyncActivity.getState().scope === scope
    }
    try {
      await restorePlatformSwitchRecovery()
      if (!isCurrent()) return
      const switching = usePlatformSwitchStore.getState()
      if (switching.platform) {
        setOpen(false)
        if (onConfigure) onConfigure()
        else if (mobile) { onNavigate?.(); router.replace('/mobile/setting/pages/sync') }
        else useSettingsDialogStore.getState().openSettings('sync')
        if (switching.step === 'error' || switching.step === 'cancelled' || switching.skipped) await retryPlatformSwitch()
        return
      }
      if (method === 'local') return
      if (method === 'selfHosted') {
        const { retrySecureStorageAccess } = await import('@/lib/self-hosted-sync/profile')
        await retrySecureStorageAccess()
        if (!isCurrent()) return
      }
      const document = useDocumentSyncStore.getState().document
      const configuration = await availability.refresh()
      if (!isCurrent()) return
      if (!configuration.configured) throw new Error(t('notConfigured'))
      if (document?.phase === 'error' && document === useDocumentSyncStore.getState().document
        && useSyncActivity.getState().saves.get(document.path) !== 'failed'
        && (!useSyncActivity.getState().files.has(document.path) || useSyncActivity.getState().files.get(document.path)?.phase === 'synced')
        && document.path === useArticleStore.getState().activeFilePath
        && document.workspacePath === workspacePath && document.provider === method) {
        await document.sync()
        if (!isCurrent()) return
      }
      if (method === 'selfHosted') {
        const { refreshSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/lifecycle')
        await refreshSelfHostedSyncRuntime(undefined, undefined, 'manual-retry')
        if (!isCurrent()) return
        const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
        if (isCurrent()) await getSelfHostedSyncRuntime().waitForCurrentRun()
        return
      }
      if (manual) {
        const current = () => isCurrent() && !usePlatformSwitchStore.getState().platform && !useSyncActivity.getState().offline
        for (const item of [...useSyncActivity.getState().files.values()]) {
          if (!current()) return
          const state = useSyncActivity.getState()
          if (item.phase === 'queued' && (item.action !== 'asset' || useArticleStore.getState().syncStaticAssets)
            && state.files.get(item.path) === item && !state.deferred.has(item)
            && state.saves.get(item.path) !== 'failed' && state.saves.get(item.path) !== 'saving') await retryTransfer(item)
        }
        if (current() && !managedFolder) {
          await getSyncPushQueue().refreshFiles(useArticleStore.getState().mobilePage?.directory)
        }
        await syncEnabledDataNow(current)
        return
      }
      const directories = [...failedDirectories.current.keys()]
      const failed = [...useSyncActivity.getState().files.values()].filter(item => item.phase === 'failed' && !useSyncActivity.getState().deferred.has(item)
        && useSyncActivity.getState().saves.get(item.path) !== 'failed'
        && (!mobile || availability.status === 'available' || !requiresAuthorization(item.error))
        && (item.action !== 'asset' || useArticleStore.getState().syncStaticAssets))
      const domains = getAutoDataSyncState()
      const operations: Promise<unknown>[] = []
      if (!directories.length && !failed.length && domains.phase !== 'failed' && domains.phase !== 'conflict' && !document) {
        operations.push(useArticleStore.getState().loadRemoteSyncFiles())
      }
      for (const path of directories) {
        operations.push(path
          ? useArticleStore.getState().loadFolderRemoteFiles(path)
          : useArticleStore.getState().loadRemoteSyncFiles())
      }
      for (const [index, item] of failed.entries()) {
        if (!isCurrent() || useSyncActivity.getState().offline) break
        setRetryProgress({ current: index, total: failed.length, path: item.path })
        await retryTransfer(item)
      }
      setRetryProgress(null)
      if (domains.phase === 'failed' || (domains.phase === 'conflict' && !failed.length)) {
        // 使用现有重试和冲突检查，不强制覆盖本地或远端数据。
        if (isCurrent()) operations.push(retryAutoDataSync())
      }
      const results = await Promise.allSettled(operations)
      if (!isCurrent()) return
      for (const result of results) {
        if (result.status === 'rejected') {
          notifyFailure(result.reason instanceof Error ? result.reason.message : String(result.reason))
        }
      }
    } catch (error) {
      if (isCurrent()) notifyFailure(error instanceof Error ? error.message : String(error))
    } finally {
      retryingRef.current = false
      setRetryProgress(null)
      setRetrying(false)
    }
  }, [availability.refresh, availability.status, method, workspacePath, notifyFailure, t, mobile, onNavigate, onConfigure, router, syncInProgress, scope, managedFolder])

  useEffect(() => { retryAction.current = retrySync }, [retrySync])
  useEffect(() => () => { failureToast.current?.dismiss() }, [])

  const dataFailed = method !== 'selfHosted' && dataState.phase === 'failed'
  const deferredDomains = method === 'local' || method === 'selfHosted' ? [] : dataState.backgroundRetryDomains
  const ignoredDomains = method === 'local' || method === 'selfHosted' ? [] : dataState.ignoredDomains
  const dataConflict = method !== 'selfHosted' && dataState.phase === 'conflict'
  const hasNoteConflicts = method === 'selfHosted' && noteConflicts.length > 0
  const dataQueued = method !== 'selfHosted' && dataState.phase === 'queued'
  const dataSyncing = dataSyncActive || dataQueued
  const needsReauthentication = method === 'selfHosted' && (selfHostedStatus.reauthenticationRequired
    || availability.reason === 'reauthentication-required')
  const needsConfirmation = method === 'selfHosted' && selfHostedStatus.loaded
    && (selfHostedStatus.reviewRequired || selfHostedStatus.bindingRequired)
  const selfHostedBlocked = method === 'selfHosted' && (selfHostedStatus.blockedCount > 0 || selfHostedStatus.conflictCount > 0)
  const hasConflict = conflictCount > 0 || dataConflict || currentDocument?.phase === 'conflict' || hasNoteConflicts
    || (method === 'selfHosted' && (engineConflict || selfHostedStatus.conflictCount > 0))
  const selfHostedOffline = method === 'selfHosted' && selfHostedStatus.offline
  const selfHostedUnavailable = method === 'selfHosted' && selfHostedStatus.serviceAvailable === false
  const serverInstanceChanged = selfHostedUnavailable && selfHostedServiceIssue === 'instance-changed'
  const protocolMismatch = selfHostedUnavailable && selfHostedServiceIssue === 'protocol-mismatch'
  const selfHostedPending = method === 'selfHosted' && (selfHostedStatus.pendingCount > 0 || selfHostedStatus.incomingCount > 0)
  const hasFailure = switchStep === 'error' || failedCount > 0 || hostedProblems.some(([, status]) => status === 'error') || dataFailed || Boolean(directoryError) || engineFailed
    || currentDocument?.phase === 'error'
  const showFailure = hasFailure || errorMessages.length > 0
  const selfHostedPreparing = method === 'selfHosted' && selfHostedStatus.loaded && !selfHostedStatus.runtimeReady
    && availability.configured && !needsConfirmation && !selfHostedStatus.error && !selfHostedBlocked && !hasFailure
  const switchBusy = switchStep !== null && !['error', 'cancelled', 'review', 'confirm', 'completed'].includes(switchStep)
  const backgroundWork = !switchBusy && !retrying && !pendingKey && !activeBatch
    && (syncInProgress || !!queueProgress || !!pathProgress)
  const [showBackground, setShowBackground] = useState(false)
  if (useInputsChanged([backgroundWork, scope, method]) && showBackground) setShowBackground(false)
  useEffect(() => {
    if (!backgroundWork) return
    const timer = setTimeout(() => setShowBackground(true), 2_000)
    return () => clearTimeout(timer)
  }, [backgroundWork, scope, method])
  const quiet = backgroundWork && !showBackground && !open
  const switchNeedsReview = switchStep === 'review' || switchStep === 'confirm'
  const pendingSetupProfileId = selfHostedStatus.pendingSetupProfileId
  const canContinuePendingSetup = settingsReady && Boolean(pendingSetupProfileId)
    && (switchPlatform === null || switchPlatform === 'selfHosted')
    && !switchBusy && !switchNeedsReview && !switchHasMutations && !recoveryNeedsReview && !switchSkipped
  if (useInputsChanged([hasFailure, switchSkipped]) && (!hasFailure || switchSkipped)) setReportedErrors([])

  useEffect(() => {
    if (hasFailure && !switchSkipped) return
    notifiedErrors.current.clear()
    failureToast.current?.dismiss()
    failureToast.current = null
  }, [hasFailure, switchSkipped])

  const lastSuccessAt = method === 'local' || missingRepository || availability.status === 'not-configured'
    ? null : method === 'selfHosted' ? selfHostedStatus.lastSuccessAt : summary?.lastSuccessAt
  const activityLabel = lastSuccessAt ? `${t('lastSuccess')} · ${formatSyncTime(lastSuccessAt, locale)}` : ''

  function displayStatus(): [string, keyof typeof STATUS_APPEARANCE, AutoDataSyncDomain?] {
    if (availability.configurationFailed) return [t('configurationFailed'), 'error']
    if (!settingsReady) return [t('checking'), 'busy']
    if (ignoredRestoreFiles) return [p('restorePartial', { count: ignoredRestoreFiles }), 'warning']
    if (switchSkipped) return [p('skipped'), 'warning']
    if (switchStep === 'cancelled') return [recoveryNeedsReview ? t('selfHostedStatus.attentionRequired') : p('cancelled'), 'warning']
    if (switchStep === 'error') return [t('failed'), 'error']
    if (switchNeedsReview) return [p('choose'), 'warning']
    if (switchBusy) return [t('syncing'), 'busy']
    if (canContinuePendingSetup || needsConfirmation) return [t('selfHostedStatus.confirmationRequired'), 'warning']
    if (saveFailures.length) return [a('saveFailed'), 'error']
    if (method === 'local') return [t('localOnly'), 'neutral']
    if (needsReauthentication) return [t('selfHostedStatus.sessionExpired'), 'error']
    if (serverInstanceChanged) return [t('selfHostedStatus.serverInstanceChanged'), 'error']
    if (protocolMismatch) return [t('selfHostedStatus.protocolMismatch'), 'error']
    if (missingRepository) return [t('missingRepository'), 'warning']
    if (availability.status === 'not-configured') return [t('localOnly'), 'neutral']
    if (hasConflict) return [conflictCount ? a('conflicts', { count: conflictCount }) : t('document.conflict'), 'warning']
    if (mobile && (selfHostedOffline || (fileProvider && offline))) return [a('offline'), 'warning']
    if (failedCount || batchErrors.length) return [t('failedCount', { count: failedCount + batchErrors.length }), 'error']
    if (storageError) return [a('storageError'), 'error']
    if (mobile && fileProvider && dataFailed && dataState.affectedDomains.length === 1
      && !directoryError && currentDocument?.phase !== 'error') {
      const domain = dataState.affectedDomains[0]
      return [`${t(domain)} · ${t('failed')}`, 'error', domain]
    }
    if (showFailure) return [t('failed'), 'error']
    if (retrying) return [t('syncing'), 'busy']
    if (managedFolder && saves.get(activeFilePath) === 'saved' && !dataSyncing && !activeBatch) return [a('folderDone'), 'neutral']
    if (selfHostedOffline || (fileProvider && offline)) return [a('offline'), 'warning']
    if (selfHostedUnavailable || availability.status === 'unavailable') return [t('unavailable'), 'error']
    if (method === 'selfHosted' && selfHostedStatus.error) return [t('selfHostedStatus.statusUnavailable'), 'error']
    if (selfHostedBlocked) return [t('selfHostedStatus.attentionRequired'), 'warning']
    if (currentDocument?.phase === 'update-available') return [t('document.update'), 'warning']
    if (syncInProgress) return [t('syncing'), quiet ? 'pending' : 'busy']
    if (fileProvider && pathProgress) return [p('checkingChanges'), 'pending']
    if (fileProvider && remoteUpdates.size) return [t('document.update'), 'pending']
    if (deferredDomains.length) return [t('backgroundRetry'), 'pending']
    if (snoozed.length) return [a('snoozed', { count: snoozed.length }), 'warning']
    if (ignoredDomains.length) return [t('ignoredCount', { count: ignoredDomains.length }), 'warning']
    if (method !== 'selfHosted' && dataState.phase === 'waiting_provider') return [tDataStatus('waiting_provider'), 'warning']
    if (saves.get(activeFilePath) === 'saving') return [a('saving'), 'neutral']
    if (waitingCount || dataQueued || (fileProvider && dataState.pendingCount > 0) || selfHostedPending || hostedProblems.length) {
      return [t('queued'), 'pending']
    }
    if (selfHostedPreparing || availability.status === 'checking' || (fileProvider && loadingActivity)
      || currentDocument?.phase === 'checking' || (method === 'selfHosted' && !selfHostedStatus.loaded)) {
      return [t('checking'), 'busy']
    }
    if (method === 'selfHosted' && selfHostedStatus.pausedCount > 0) return [t('selfHostedStatus.attachmentsPaused'), 'warning']
    if (fileProvider && summary?.ignoredRestoreFiles) return [t('previousRestoreSkipped', { count: summary.ignoredRestoreFiles }), 'warning']
    if (!lastSuccessAt) return [t('waitingForFirstSync'), 'neutral']
    return [method === 'cloudFolder' ? a('folderDone') : t('synced'), 'success']
  }

  const [currentStatus, statusTone, failedDomain] = displayStatus()
  const appearance = STATUS_APPEARANCE[statusTone]
  const StatusIcon = appearance.icon
  const iconClass = cn(appearance.color, statusTone === 'busy' && 'motion-safe:animate-spin')
  const providerLabel = method === 'local' || method === 'cloudFolder' || method === 'selfHosted'
    ? tSync(`${method}.title`)
    : SYNC_PLATFORM_INFO[method].name
  const authFailure = mobile && fileProvider && availability.status !== 'available' && !switchStep && (
    items.some(item => item.phase === 'failed' && requiresAuthorization(item.error))
    || errorMessages.some(requiresAuthorization))
  const onlySaveFailures = failedCount > 0 && items.every(item => item.phase !== 'failed' || saves.get(item.path) === 'failed')
    && !directoryError && !dataFailed && !dataConflict && !switchStep && !errorMessages.length
  const opensConfiguration = authFailure || canContinuePendingSetup || (settingsReady && availability.status !== 'checking'
    && (!switchStep || switchStep === 'completed') && !switchSkipped
    && (method === 'local' || missingRepository || availability.status === 'not-configured'
      || needsReauthentication || needsConfirmation || (!selfHostedOffline && (serverInstanceChanged || protocolMismatch))))
  const canRetry = settingsReady && (availability.status !== 'checking' || retrying) && !opensConfiguration && !switchBusy && !switchNeedsReview
    && (showFailure || dataConflict || switchSkipped || switchStep === 'cancelled' || availability.status === 'unavailable' || retrying
      || method === 'selfHosted' && availability.configured)
  const selfHostedHint = recoveryNeedsReview ? p('cancelledPartialHint')
    : needsReauthentication ? t('selfHostedStatus.sessionExpiredHint')
    : needsConfirmation ? t('selfHostedStatus.confirmationHint')
    : selfHostedOffline ? t('selfHostedStatus.offlineHint')
    : serverInstanceChanged ? t('selfHostedStatus.serverInstanceChangedHint')
    : protocolMismatch ? t('selfHostedStatus.protocolMismatchHint')
    : selfHostedUnavailable || selfHostedStatus.error ? t('selfHostedStatus.statusUnavailableHint')
    : hasConflict || selfHostedBlocked ? t('selfHostedStatus.attentionHint')
    : showFailure ? t('selfHostedStatus.failedHint')
    : selfHostedStatus.pausedCount > 0 ? t('selfHostedStatus.attachmentsPausedHint')
    : selfHostedPending ? t('selfHostedStatus.pendingHint')
    : selfHostedPreparing || engineSyncing ? t('selfHostedConnection')
    : selfHostedStatus.lastSuccessAt ? t('selfHostedStatus.syncedHint') : t('selfHostedConnection')

  const showSelfHostedDetails = settingsReady && !canContinuePendingSetup && method === 'selfHosted'
  const transferDisabled = !settingsReady || offline || retrying || !!pendingKey || !availability.configured
    || (switchStep !== null && switchStep !== 'completed') || switchSkipped
  const showSyncAction = (canRetry && !(mobile && onlySaveFailures)) || (method === 'selfHosted' && !switchNeedsReview && !opensConfiguration)
  const syncActionBusy = retrying || !!pendingKey || syncInProgress || statusTone === 'busy'
  const syncActionLabel = pendingKey?.startsWith('save:') ? a('saving')
    : syncActionBusy ? t('syncing')
    : recoveryNeedsReview ? p('resumeReview')
    : method === 'selfHosted' && !showFailure && !selfHostedOffline && !selfHostedUnavailable ? t('selfHostedStatus.syncNow')
    : failedCount ? a('retryFailed')
    : mobile && dataConflict ? t('mobile.recheck') : t('retry')
  const conflictingNotes = settingsReady && method === 'selfHosted'
    ? Array.from(new Map(noteConflicts.map(item => [item.relativePath, item])).values()) : []
  const operation = switchBusy ? switchProgress : engineSyncing ? engineProgress : null
  const dataStage = dataSyncing && method !== 'local'
    ? [tDataStatus(dataState.phase), dataState.currentDomain && t(dataState.currentDomain)].filter(Boolean).join(' · ') : ''
  const paths = fileProvider ? pathProgress : null
  const queued = fileProvider && (activeTransfer || waitingCount || remoteUpdates.size) && queueProgress
    ? { ...queueProgress, path: activeTransfer?.path } : null
  const background = paths ? { ...paths, path: undefined } : queued
  const progress = switchBusy ? operation : operation ?? activeBatch ?? retryProgress ?? background ?? dataState.readProgress
  const stage = operation?.startupTask ? p(`startupTasks.${operation.startupTask}`)
    : operation ? p(`phases.${operation.phase}`)
    : switchBusy && switchStep ? tSync(`switchProgress.${switchStep}`)
    : activeBatch ? tLibrary(`operations.${activeBatch.operation}`)
    : retryProgress ? a('retryFailed')
    : paths ? p('checkingChanges') : queued ? p('syncingFiles')
    : dataState.readProgress ? dataStage : ''
  const counter = progress && progress.total > 0 ? p('counts', { current: progress.current, total: progress.total })
    : progress && progress.current > 0 ? p(operation?.kind === 'directory' ? 'discoveredFiles' : 'processedItems', { count: progress.current }) : ''
  const transferStage = activeTransfer ? `${a(activeTransfer.action)} · ${activeTransfer.path.split('/').pop()}`
    : currentDocument?.phase === 'syncing' ? currentDocument.path.split('/').pop() : ''
  const pendingStage = selfHostedPending ? [
    selfHostedStatus.pendingCount > 0 && t('selfHostedStatus.pendingCount', { count: selfHostedStatus.pendingCount }),
    selfHostedStatus.incomingCount > 0 && t('selfHostedStatus.incomingCount', { count: selfHostedStatus.incomingCount }),
  ].filter(Boolean).join(' · ') : ''
  const mobileStage = quiet ? '' : stage || transferStage || dataStage || (pendingKey?.startsWith('save:') ? a('saving')
    : retrying || pendingKey ? t('syncing') : pendingStage)
  // Runtime, structured reads and manual retries report counters directly.
  // Keep their samples separate from long-lived queue and switch estimates.
  const direct = switchBusy ? null : operation ?? (activeBatch ? null : retryProgress ?? (!background ? dataState.readProgress : null))
  const segment = operation ? 'runtime' : retryProgress ? 'retry' : 'data'
  const [sample, setSample] = useState<SyncEstimate | null>(null)
  if (useInputsChanged([direct?.current, direct?.total, segment, operation?.startupTask, scope, method], true)) {
    setSample(previous => !direct ? null : operation
      ? estimateSwitch(previous, operation) : estimateProgress(previous, direct, segment))
  }
  const estimate = switchBusy ? switchEstimate
    : direct ? sample : activeBatch ? activeBatch.estimate : background?.estimate ?? null
  const showCompletion = switchVerified && !progress && statusTone === 'success'
  const percent = quiet ? null : showCompletion ? 100 : estimate && (estimate.percent > 0 || (progress?.total ?? 0) > 0)
    ? Math.floor(estimate.percent) : null
  const showEstimate = !quiet && (!!progress || switchBusy || showCompletion)
  const meter = showEstimate && <SyncProgress estimate={estimate} completed={showCompletion} paused={offline || switchPaused} />
  const service = mobileProviderLabel || providerLabel
  const details: string[] = []
  if (paths) details.push(p('pendingChanges', { count: paths.total - paths.current }), p('pathSafety'))
  if (!mobile && stage) details.push([stage, counter, progress?.path].filter(Boolean).join(' · '))
  if (waitingCount) details.push(a(autoSync === 'disabled' ? 'manualCount' : 'waitingCount', { count: waitingCount }))
  if (fileProvider && offline) details.push(a(autoSync === 'disabled' ? 'offlineManual' : 'offlineHint'))
  if (saveFailures.length) details.push(a('saveHint'))
  if (method === 'cloudFolder') details.push(a('folderHint'))
  if (storageError) details.push(a('storageHint'))
  if (!mobile && errorMessages.length) details.push(t('failedCount', { count: errorMessages.length }))
  if (conflictingNotes.length) details.push(tConflict('pendingCount', { count: conflictingNotes.length }))
  else if (hasConflict) details.push(t('document.conflict'))
  if (dataConflict && dataState.lastError) details.push(formatSyncDataError(mobile ? syncErrorText(dataState.lastError) : dataState.lastError, p))

  if (canContinuePendingSetup) details.push(t('selfHostedStatus.confirmationHint'))
  else if (settingsReady && method === 'local') details.push(t('localOnlyDescription'))
  else if (showSelfHostedDetails) {
    if (!stage && selfHostedPreparing) details.push(t('selfHostedStatus.preparing'))
    if (realtimeFallback) details.push(t('selfHostedStatus.realtimeFallback'))
    details.push(selfHostedHint)
    if (selfHostedStatus.loaded && !selfHostedStatus.error) {
      details.push(t('selfHostedStatus.pendingCount', { count: selfHostedStatus.pendingCount }))
      if (selfHostedStatus.incomingCount) details.push(t('selfHostedStatus.incomingCount', { count: selfHostedStatus.incomingCount }))
      if (selfHostedStatus.blockedCount) details.push(t('selfHostedStatus.blockedCount', { count: selfHostedStatus.blockedCount }))
      if (selfHostedStatus.pausedCount) details.push(t('selfHostedStatus.pausedCount', { count: selfHostedStatus.pausedCount }))
    }
  } else if (settingsReady) {
    if (dataStage && dataStage !== stage && (!mobile || dataStage !== mobileStage)) details.push(dataStage)
  }
  if (settingsReady && method !== 'local' && !canContinuePendingSetup) {
    if (activityLabel) details.push(activityLabel)
    else if (availability.status === 'available' && statusTone !== 'neutral') details.push(t('noActivity'))
  }
  const showBlockedAction = showSelfHostedDetails && (selfHostedBlocked || engineConflict)

  function openSyncSettings() {
    setOpen(false)
    if (onConfigure) onConfigure()
    else if (mobile) { onNavigate?.(); router.replace('/mobile/setting/pages/sync') }
    else useSettingsDialogStore.getState().openSettings('sync')
  }

  function configureSync() {
    if (switchNeedsReview) {
      setOpen(false)
      showPlatformSwitchDetails()
      return
    }
    if (canContinuePendingSetup && pendingSetupProfileId) {
      useSelfHostedSetupReturnStore.setState({ request: { profileId: pendingSetupProfileId, intent: 'setup' } })
      openSyncSettings()
      return
    }
    if (method === 'selfHosted' && (needsReauthentication || serverInstanceChanged)) {
      useSelfHostedSetupReturnStore.setState({ request: { intent: needsReauthentication ? 'login' : 'connection' } })
    }
    if (onConfigure || method !== 'local' || (switchStep && switchStep !== 'completed') || switchSkipped) {
      openSyncSettings()
      return
    }
    setOpen(false)
    onDismiss?.()
    void useInitialSetupStore.getState().openStep('sync')
  }

  function showNote() {
    setOpen(false)
    if (!mobile) return
    // Opening a note leaves settings. Do not restore the profile sheet over the editor.
    onDismiss?.()
    window.sessionStorage.removeItem('mobile-me-restore-open')
    window.sessionStorage.removeItem('mobile-me-restore-open-instant')
    window.sessionStorage.removeItem('mobile-me-return-url')
    window.sessionStorage.removeItem('mobile-settings-origin')
    router.replace('/mobile/writing')
  }

  async function openNoteConflict(conflict: SelfHostedNoteConflictSummary) {
    if (openingConflictRef.current) return
    openingConflictRef.current = true
    setOpeningConflict(true)
    const activationIntent = beginDeferredFileActivation()
    let activated = false
    const isCurrent = () => {
      const settings = useSettingStore.getState()
      return settings.primaryBackupMethod === 'selfHosted' && settings.workspacePath === workspacePath
        && (activated || isDeferredFileActivationCurrent(activationIntent))
    }
    try {
      const localRoot = await getCurrentWorkspaceRoot()
      if (!isCurrent() || !workspaceRootsReferToSameLocation(localRoot, conflict.localRoot)) return
      if (!mobile) await useSidebarStore.getState().showCenterPanel()
      if (!isCurrent()) return
      const articles = useArticleStore.getState()
      if (!editorPathsReferToSameFile(articles.activeFilePath, conflict.relativePath, localRoot)) {
        if (!await prepareActiveEditorDeactivationDurably(articles.activeFilePath) || !isCurrent()) return
        activated = true
        await articles.setActiveFilePath(conflict.relativePath, false, { tabOpenMode: 'pinned', createIfMissing: false, deactivationAlreadyPrepared: true })
      }
      if (!isCurrent() || !editorPathsReferToSameFile(
        useArticleStore.getState().activeFilePath, conflict.relativePath, localRoot,
      )) return
      useSelfHostedConflictStore.getState().request(conflict.id)
      showNote()
    } catch (error) {
      if (isCurrent()) toast({ title: tConflict('failed'),
        description: syncErrorText(error), variant: 'destructive' })
    } finally {
      openingConflictRef.current = false
      setOpeningConflict(false)
    }
  }

  async function openFile(item: Pick<SyncItem, 'path' | 'phase'>) {
    if (openingConflictRef.current) return
    openingConflictRef.current = true
    setOpeningConflict(true)
    const intent = beginDeferredFileActivation()
    const current = () => scope === useSyncActivity.getState().scope && useSettingStore.getState().workspacePath === workspacePath
      && useSettingStore.getState().primaryBackupMethod === method
    try {
      if (!mobile) await useSidebarStore.getState().showCenterPanel()
      if (!current() || !isDeferredFileActivationCurrent(intent)) return
      const articles = useArticleStore.getState()
      if (articles.activeFilePath !== item.path) {
        if (!await prepareActiveEditorDeactivationDurably(articles.activeFilePath)
          || !current() || !isDeferredFileActivationCurrent(intent)) return
        await articles.setActiveFilePath(item.path, false, {
          tabOpenMode: 'pinned', createIfMissing: false, deactivationAlreadyPrepared: true,
        })
      }
      if (!current() || useArticleStore.getState().activeFilePath !== item.path) return
      const document = useDocumentSyncStore.getState().document
      if (item.phase === 'conflict' && (useSyncActivity.getState().files.get(item.path)?.phase === 'conflict'
        || (document?.path === item.path && document.phase === 'conflict'))) {
        useSyncActivity.setState({ requested: item.path })
      }
      showNote()
    } catch (error) {
      if (current()) toast({ title: t('failed'), description: syncErrorText(error), variant: 'destructive' })
    } finally {
      openingConflictRef.current = false
      setOpeningConflict(false)
    }
  }

  const configurationActionLabel = canContinuePendingSetup ? tSync('selfHosted.continueSetup')
    : needsReauthentication ? t('selfHostedStatus.signInAgain')
    : needsConfirmation || switchNeedsReview ? t('continueSetup')
    : method === 'local' ? t('enableSync') : configureLabel
  const actions = settingsReady && (opensConfiguration || switchNeedsReview || showSyncAction) && (
    <div className="flex min-w-0 items-center gap-2 [&>button]:min-w-0 [&>button]:h-auto [&>button]:min-h-9 [&>button]:whitespace-normal">
      {(opensConfiguration || switchNeedsReview) && <Button type="button" size="sm" className="flex-1" onClick={configureSync}>
        <Settings2 data-icon="inline-start" aria-hidden="true" />
        <span>{configurationActionLabel}</span>
      </Button>}
      {showSyncAction && <Button type="button" variant="outline" size="sm" className="flex-1"
        disabled={!canRetry || syncActionBusy || (fileProvider && offline)} aria-busy={syncActionBusy} onClick={() => void retrySync()}>
        <RefreshCw data-icon="inline-start" aria-hidden="true" className={cn(syncActionBusy && 'animate-spin')} />
        <span>{syncActionLabel}</span>
      </Button>}
    </div>
  )

  function changeOpen(next: boolean) {
    setOpen(next)
    if (next) {
      if (mobile) mobileHaptic('selection')
      selfHostedStatus.refresh()
    } else setExpanded([])
  }
  // Routine availability checks are also marked busy. Only surface actual
  // transfers and failures here, and let an open details drawer finish normally.
  const showProfileStatus = statusTone === 'error' || hasConflict || snoozed.length > 0 || ignoredDomains.length > 0 || switchBusy
    || (syncInProgress && !quiet) || retrying || Boolean(pendingKey) || showEstimate
  if (mobile && inProfile && !showProfileStatus && !open) return null

  const retryNeeded = showFailure || availability.status === 'unavailable' || selfHostedUnavailable
  const quickSync = onConfigure && !inProfile && !switchPlatform && (opensConfiguration ? (
    <Button type="button" size="sm" onClick={configureSync} className="min-h-9 max-sm:min-h-11">
      <Settings2 />{configurationActionLabel}
    </Button>
  ) : !hasConflict && !onlySaveFailures && !selfHostedBlocked && (
    <Button type="button" size="sm" className="min-h-9 max-sm:min-h-11"
      disabled={syncActionBusy || (retryNeeded ? !canRetry || (fileProvider && offline) : transferDisabled)}
      aria-busy={syncActionBusy} onClick={() => void retrySync(!retryNeeded)}>
      <RefreshCw data-icon="inline-start" className={cn(syncActionBusy && 'motion-safe:animate-spin')} />
      {syncActionBusy ? t('syncing') : retryNeeded ? t('retry') : a('syncNow')}
    </Button>
  ))
  const settingsSummary = onConfigure && (
    <div className="flex min-h-28 flex-col items-start justify-center gap-3">
      <div className="space-y-1">
        <div role="status" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <StatusIcon aria-hidden className={cn('size-5 shrink-0', iconClass)} />
          {currentStatus}
        </div>
        {(mobileStage || activityLabel) && <p className="max-w-[min(70vw,26rem)] [overflow-wrap:anywhere] text-xs leading-relaxed text-muted-foreground">
          {mobileStage ? [mobileStage, counter].filter(Boolean).join(' · ') : activityLabel}
        </p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {quickSync}
        {mobile ? <DrawerTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="min-h-11">{t('details')}<ChevronRight /></Button>
        </DrawerTrigger> : <PopoverTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="min-h-9">{t('details')}<ChevronRight /></Button>
        </PopoverTrigger>}
      </div>
      {meter && <div className="w-full max-w-sm">{meter}</div>}
    </div>
  )
  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-label={[t('title'), currentStatus, percent !== null && `${percent}%`].filter(Boolean).join(' · ')}
    >
      <span aria-hidden="true" className={cn('size-2 rounded-full', appearance.light)} />
      <span role={hasConflict ? 'alert' : undefined}>{currentStatus}</span>
      {percent !== null && <span className="tabular-nums">{percent}%</span>}
      <ChevronUp data-icon="inline-end" aria-hidden="true" />
    </Button>
  )
  const panel = open && (
    <div className={cn('flex flex-col gap-3 p-4 [overflow-wrap:anywhere]', mobile && 'mobile-sync-panel shrink-0 pt-0 pb-[max(1rem,env(safe-area-inset-bottom))]')}>
      <div className={cn('flex shrink-0 items-start gap-3', mobile && 'sticky top-0 z-10 items-center gap-1 bg-popover py-3')}>
        <div aria-hidden="true" className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', appearance.surface)}>
          <StatusIcon className={cn('size-5', iconClass)} />
        </div>
        <PopoverHeader className="min-w-0 flex-1 gap-1">
          {mobile ? <DrawerTitle aria-live="polite" className="text-left">{currentStatus}</DrawerTitle>
            : <PopoverTitle id={popoverTitleId} role="status">{currentStatus}</PopoverTitle>}
          {canContinuePendingSetup && <p className="text-xs text-muted-foreground">{tSync('selfHosted.title')}</p>}
          {settingsReady && !canContinuePendingSetup && method !== 'local' && <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate" title={repository ? `${providerLabel} · ${repository}` : service}>{service}</span>
            {availability.configured && fileProvider && <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{t(autoSync === 'disabled' ? 'document.autoDisabled' : 'document.autoEnabled')}</span>
            </>}
          </div>}
        </PopoverHeader>
        {settingsReady && <Button type="button" variant="ghost" size="icon-sm"
          aria-label={t('openSettings')} title={t('openSettings')} onClick={openSyncSettings}>
          <Settings2 aria-hidden="true" />
        </Button>}
        {mobile && <Button type="button" variant="ghost" size="icon" aria-label={tCommon('close')} onClick={() => changeOpen(false)}>
          <X aria-hidden="true" />
        </Button>}
      </div>
      {(!mobile || !mobileStage) && meter}
      {mobile && mobileStage && <div className="space-y-2 rounded-xl bg-muted/60 p-3 text-sm">
        <div className="flex items-center gap-2">
          {percent === null && (syncActionBusy || switchBusy) && <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />}
          <span className="min-w-0 flex-1">{mobileStage}</span>
          {counter && <span className="tabular-nums">{counter}</span>}
        </div>
        {meter}
        {progress?.path && <p className="text-xs text-muted-foreground">{progress.path}</p>}
      </div>}

      {details.length > 0 && <div className="space-y-1 text-xs text-muted-foreground">
        {Array.from(new Set(details)).map(line => <p key={line}>{line}</p>)}
        {saveFailures.map(([path]) => <div key={path} className="flex items-center justify-between gap-2 text-destructive dark:text-red-300">
          <span className="min-w-0">{a('saveFailed')} · {path}</span>
          <Button size="sm" variant="outline" disabled={!!pendingKey || retrying}
            onClick={() => void retryOne('save:' + path, () => useArticleStore.getState().flushPendingArticleSave(path), true)}>
            {pendingKey === 'save:' + path && <LoaderCircle className="motion-safe:animate-spin" />}{a('retrySave')}
          </Button>
        </div>)}
      </div>}
      {conflictingNotes.length > 0 && (
        <Alert>
          <CircleAlert aria-hidden="true" />
          <AlertTitle>{tConflict('pendingCount', { count: conflictingNotes.length })}</AlertTitle>
          <AlertDescription className="flex min-w-0 flex-col gap-2">
            {conflictingNotes.map(conflict => (
              <Button key={conflict.id} type="button" variant="outline" size="sm"
                disabled={openingConflict} title={conflict.relativePath}
                aria-label={`${tConflict('openNote')}: ${conflict.relativePath}`}
                onClick={() => void openNoteConflict(conflict)}>
                <span className="min-w-0 flex-1 truncate">{conflict.relativePath}</span>
                <span>{tConflict('resolve')}</span>
              </Button>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {batchErrors.length > 0 && <Alert variant="destructive" className="dark:text-red-300">
        <CircleAlert aria-hidden="true" />
        <AlertTitle className="flex items-center justify-between gap-2">
          {t('failedCount', { count: batchErrors.length })}
          <Button variant="ghost" size="sm" onClick={dismissLibraryErrors}>{tCommon('close')}</Button>
        </AlertTitle>
        <AlertDescription className="min-w-0">
          <p>{t('mobile.batchHint')}</p>
          <ul className="max-h-52 space-y-2 overflow-y-auto overscroll-contain text-sm text-foreground select-text">
            {batchErrors.map(({ path, message }, index) => <li key={index}>
              {path && <p className="font-medium">{path}</p>}
              {message ? formatSyncDataError(message, p) : tLibrary('operationFailed')}
            </li>)}
          </ul>
        </AlertDescription>
      </Alert>}
      {settingsReady && currentDocument && !(mobile && files.get(currentDocument.path)?.phase === 'conflict') && <DocumentSyncPanel
        document={currentDocument} disabled={transferDisabled} onBeforeAction={() => setOpen(false)}
      />}
      {deferrable.length > 1 && <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{a('pendingFiles', { count: deferrable.length })}</span>
        <Button type="button" size="sm" variant="outline" disabled={retrying || !!pendingKey}
          onClick={() => deferTransfers(deferrable)}>{a('ignoreAllFiles')}</Button>
      </div>}
      {snoozed.length > 0 && <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">{a('snoozed', { count: snoozed.length })}</summary>
        <p className="mt-2 text-muted-foreground">{a('snoozedHint')}</p>
        <ul className="max-h-32 overflow-y-auto">{snoozed.map(item => <li key={item.path} className="py-1">{item.path}</li>)}</ul>
        <Button size="sm" variant="outline" onClick={() => useSyncActivity.setState({ deferred: new Set() })}>{a('reviewFiles')}</Button>
      </details>}
      {(['conflict', 'failed', 'syncing', 'queued'] as const).map(phase => {
        const group = items.filter(item => item.phase === phase)
        if (!group.length) return null
        return <section key={phase} className="space-y-2">
          <h3 className="text-xs font-medium">{a(phase)} · {group.length}</h3>
          <ul className="max-h-52 divide-y overflow-y-auto">
            {(mobile && !expanded.includes(phase) ? group.slice(0, 10) : group).map(item => {
              const auth = requiresAuthorization(item.error)
              const configure = auth && (!mobile || availability.status !== 'available')
              const key = 'file:' + item.path
              const note = /\.md$/i.test(item.path)
              return <li key={item.path} className="flex items-start gap-2 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  {note ? <button className="text-left hover:underline" disabled={openingConflict}
                    onClick={() => void openFile(item)}>{item.path}</button> : item.path}
                  <p className="text-muted-foreground">{a(item.action)} · {formatSyncTime(item.at, locale)}</p>
                  {phase === 'conflict' && item.action === 'check' && <p className="text-muted-foreground">{a('pathReview')}</p>}
                  {phase === 'conflict' && mergeHints.has(item) && <p className="text-muted-foreground">{a('mergeAvailable')}</p>}
                  {phase === 'failed' && <p className="text-destructive dark:text-red-300">{a(failureHint(item.error))}</p>}
                  {mobile && auth && availability.status === 'available' && (
                    <button className="text-left underline" onClick={openSyncSettings}>{configureLabel}</button>
                  )}
                  {item.error && <details>
                    <summary className="cursor-pointer text-muted-foreground">{t('selfHostedStatus.technicalDetails')}</summary>
                    <p className="select-text">{syncErrorText(item.error)}</p>
                  </details>}
                  {(phase === 'failed' || phase === 'conflict') && saves.get(item.path) !== 'failed' &&
                    <Button type="button" size="sm" variant="ghost" className="px-0 text-muted-foreground"
                      disabled={retrying || !!pendingKey} onClick={() => deferTransfers([item])}>
                      {t('ignoreFile')}
                    </Button>}
                </div>
                {phase === 'conflict' && note && <Button size="sm" variant="outline" disabled={openingConflict || transferDisabled || saves.get(item.path) === 'failed'}
                  onClick={() => void openFile(item)}>{t('document.resolve')}</Button>}
                {(phase === 'failed' || phase === 'queued' || (phase === 'conflict' && item.action === 'check')) && <Button size="sm" variant="outline"
                  disabled={!configure && (transferDisabled || saves.get(item.path) === 'failed')}
                  onClick={() => configure ? openSyncSettings() : void retryOne(key, () => retryTransfer(item))}>
                  {pendingKey === key && <LoaderCircle className="motion-safe:animate-spin" />}
                  {configure ? configureLabel : phase === 'queued' ? a('syncNow') : t('retry')}
                </Button>}
              </li>
            })}
          </ul>
          {mobile && group.length > 10 && <Button variant="ghost" className="w-full"
            aria-expanded={expanded.includes(phase)}
            onClick={() => setExpanded(previous => previous.includes(phase)
              ? previous.filter(value => value !== phase) : [...previous, phase])}>
            {expanded.includes(phase) ? t('mobile.less') : t('mobile.more', { count: group.length - 10 })}
          </Button>}
        </section>
      })}
      {deferredDomains.map(domain => (
        <div key={domain} className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{t('backgroundRetryHint', { domain: t(domain) })}</span>
          <Button size="sm" variant="outline" disabled={transferDisabled || syncInProgress}
            onClick={() => void retryOne('data:' + domain, () => retryAutoDataSync(domain))}>
            {t('retry')}
          </Button>
        </div>
      ))}
      {ignoredDomains.some(domain => dataState.incompleteRestoreDomains.includes(domain)) && <div className="space-y-2 text-xs">
        <p>{t('restorePaused', { domain: dataState.incompleteRestoreDomains.map(domain => t(domain)).join(t('typeSeparator')) })}</p>
        <details>
          <summary className="cursor-pointer text-muted-foreground">{tSync('recoveryTools')}</summary>
          <p className="my-2 leading-relaxed text-muted-foreground">{tSync('restoreFromRemoteHint')}</p>
          <RestoreRemoteButton disabled={transferDisabled || syncInProgress} onStart={() => changeOpen(false)} />
        </details>
      </div>}
      {ignoredDomains.filter(domain => !dataState.incompleteRestoreDomains.includes(domain)).map(domain => (
        <div key={domain} className="flex items-center justify-between gap-2 text-xs">
          <span>{t('ignoredDomain', { domain: t(domain) })}</span>
          <Button size="sm" variant="outline" disabled={transferDisabled || syncInProgress || dataFailed}
            onClick={() => void retryOne('data:' + domain, () => retryAutoDataSync(domain))}>
            {t('retry')}
          </Button>
        </div>
      ))}
      {fileProvider && !(failedDomain && showSyncAction) && (dataFailed || dataConflict || dataQueued || dataSyncActive) && dataState.affectedDomains.map(domain =>
        <div key={domain} className="flex items-center justify-between gap-2 text-xs">
          <span>{t(domain)} · {tDataStatus(dataState.phase)}</span>
          {(dataFailed || dataConflict) && <Button size="sm" variant="outline" disabled={transferDisabled || authFailure}
            onClick={() => void retryOne('data:' + domain, () => retryAutoDataSync(domain))}>
            {pendingKey === 'data:' + domain && <LoaderCircle className="motion-safe:animate-spin" />}
            {mobile && dataConflict ? t('mobile.recheck') : t('retry')}
          </Button>}
        </div>)}
      {hostedProblems.length > 0 && <ul className="max-h-52 divide-y overflow-y-auto text-xs">
        {hostedProblems.map(([path, status]) => <li key={path} className="flex items-center justify-between gap-2 py-2">
          {/\.md$/i.test(path)
            ? <button className="text-left hover:underline" disabled={openingConflict}
              onClick={() => void openFile({ path, phase: status === 'error' ? 'failed' : 'queued' })}>{path}</button>
            : <span>{path}</span>}
          <span className={cn('shrink-0', status === 'error' && 'text-destructive dark:text-red-300')}>
            {a(status === 'error' ? 'failed' : 'queued')}
          </span>
        </li>)}
      </ul>}
      <div className="contents">
        {dataFailed && dataState.affectedDomains.length > 0 && method !== 'local' &&
          <IgnoreSyncFailureButton failedAt={dataState.lastFailedAt} />}
        {showBlockedAction && <Button type="button" variant="outline" size="sm"
          className="h-auto min-h-9 w-full whitespace-normal [overflow-wrap:anywhere]" onClick={openSyncSettings}>
          {t('selfHostedStatus.reviewIssues')}
        </Button>}
        {errorMessages.length > 0 && (
          <Alert variant="destructive" className="dark:text-red-300">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>{mobile ? t('failureReason') : t('failedCount', { count: errorMessages.length })}</AlertTitle>
            <AlertDescription className="min-w-0 dark:[&>*]:text-foreground">
              <div className="min-w-0">
                <p>{method === 'selfHosted' ? t('selfHostedStatus.failedHint') : a(failureHint(errorMessages[0]))}</p>
                <details>
                  <summary className="cursor-pointer">{t('selfHostedStatus.technicalDetails')}</summary>
                  <ol tabIndex={0} aria-label={t('failed')} className="mt-2 flex max-h-36 select-text list-decimal flex-col gap-2 overflow-y-auto overscroll-contain pl-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
                    {errorMessages.map(error => <li key={error}>{syncErrorText(error)}</li>)}
                  </ol>
                </details>
              </div>
            </AlertDescription>
          </Alert>
        )}
      </div>
      {!mobile && actions && <><Separator />{actions}</>}
      {mobile && actions && <div className="sticky bottom-0 z-10 border-t bg-popover pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))]">{actions}</div>}
    </div>
  )
  return mobile ? <Drawer open={open} onOpenChange={changeOpen}>
    {settingsSummary || <div className={cn('relative min-w-0',
      inProfile && 'mt-3 border-t border-border/60 pt-1', inProfile && !showProfileStatus && 'hidden')}>
      <DrawerTrigger asChild>
        <Button type="button" variant="ghost" className="h-auto min-h-11 w-full flex-col gap-1 px-2 py-2 text-left">
          {!inProfile && settingsReady && <span className="w-full truncate text-xs font-medium text-muted-foreground">
            {t('target')} · {service}
          </span>}
          <span className="flex w-full items-center gap-2">
            <span role="status" className={cn('flex min-w-0 flex-1 items-center gap-2 whitespace-normal [overflow-wrap:anywhere]',
              statusTone === 'error' && 'text-destructive dark:text-red-300', statusTone === 'warning' && 'text-warning-foreground')}>
              <StatusIcon aria-hidden="true" className={cn('size-4', iconClass)} />
              {currentStatus}
            </span>
            <span className="flex items-center gap-0.5 text-xs font-normal text-muted-foreground">
              {t('details')}<ChevronRight aria-hidden="true" className="size-3.5" />
            </span>
          </span>
          {!inProfile && !mobileStage && activityLabel && <span className="w-full whitespace-normal text-xs font-normal text-muted-foreground">{activityLabel}</span>}
          {mobileStage && <span className="flex w-full items-center gap-2 text-xs font-normal text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{mobileStage}</span>
            {percent !== null && <span className="tabular-nums">{percent}%</span>}
            {counter && <span className="tabular-nums">{counter}</span>}
          </span>}
        </Button>
      </DrawerTrigger>
      {percent !== null && <div className="pointer-events-none absolute inset-x-2 bottom-0">
        <Progress value={percent} aria-label={p('overallProgress')} />
      </div>}
    </div>}
    <DrawerContent aria-describedby={undefined}>{panel}</DrawerContent>
  </Drawer> : <Popover open={open} onOpenChange={changeOpen}>
    {settingsSummary || <SyncDetailsTooltip details={details.length ? details : [currentStatus]} suppressed={open}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
    </SyncDetailsTooltip>}
    <PopoverContent side="top" align="start" sideOffset={8} aria-labelledby={popoverTitleId}
      className="max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain p-0">
      {panel}
    </PopoverContent>
  </Popover>
}
