'use client'

import { useCallback, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { ChevronUp, CircleAlert, CloudAlert, CloudCheck, HardDrive, Info, LoaderCircle, RefreshCw, Settings2 } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import useArticleStore, { beginDeferredFileActivation, isDeferredFileActivationCurrent } from '@/stores/article'
import { useSidebarStore } from '@/stores/sidebar'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import emitter from '@/lib/emitter'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { cn } from '@/lib/utils'
import {
  getAutoDataSyncState,
  retryAutoDataSync,
  subscribeAutoDataSyncState,
  type AutoDataSyncDomain,
  type AutoDataSyncState,
} from '@/lib/sync/auto-data-sync-queue'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { useDocumentSyncStore } from '@/stores/document-sync'
import { useSyncAvailability } from './file/use-sync-availability'
import { usePlatformSwitchStore, useSelfHostedSetupReturnStore, retryPlatformSwitch, restorePlatformSwitchRecovery } from '@/stores/sync-platform-switch'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { SYNC_PLATFORM_INFO } from '@/types/sync'
import { DocumentSyncPanel } from './document-sync-panel'
import { useSelfHostedNoteConflicts } from '@/hooks/use-self-hosted-note-conflicts'
import { useSelfHostedSyncStatus } from '@/hooks/use-self-hosted-sync-status'
import { useSelfHostedConflictStore } from '@/stores/self-hosted-conflicts'
import type { SelfHostedNoteConflictSummary } from '@/lib/self-hosted-sync/conflicts'
import { prepareActiveEditorDeactivationDurably, editorPathsReferToSameFile, workspaceRootsReferToSameLocation } from '@/lib/editor-deactivation'
import { getCurrentWorkspaceRoot } from '@/lib/self-hosted-sync/workspaces'

type SyncType = 'markdown' | AutoDataSyncDomain
const ENGINE_REVISION_CONFLICT = 'SELF_HOSTED_REVISION_CONFLICT'

interface LastSuccess {
  types: SyncType[]
  at: number
}

const STATUS_APPEARANCE = {
  success: { icon: CloudCheck, surface: 'bg-success/10 text-success-foreground', light: 'bg-success' },
  warning: { icon: CloudAlert, surface: 'bg-warning/10 text-warning-foreground', light: 'bg-warning' },
  error: { icon: CloudAlert, surface: 'bg-destructive/10 text-destructive', light: 'bg-destructive' },
  busy: { icon: LoaderCircle, surface: 'bg-muted text-muted-foreground', light: 'bg-warning animate-pulse' },
  neutral: { icon: HardDrive, surface: 'bg-muted text-muted-foreground', light: 'bg-muted-foreground/50' },
}

function formatSyncTime(timestamp: number, locale: string) {
  return new Date(timestamp).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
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

function SyncStatusDetails({ label, details, action, children }: {
  label: string
  details: string[]
  action: ReactNode
  children: ReactNode
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  return <Popover open={detailsOpen} onOpenChange={setDetailsOpen}>
    <div className="flex min-w-0 items-center gap-2">
      <SyncDetailsTooltip details={details} suppressed={detailsOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm"
            className="h-8 min-w-0 flex-1 justify-start gap-2 px-1 text-left font-normal text-muted-foreground">
            <Info aria-hidden="true" />
            <span className="truncate">{label}</span>
          </Button>
        </PopoverTrigger>
      </SyncDetailsTooltip>
      {action}
    </div>
    <PopoverContent side="top" align="start" sideOffset={4} collisionPadding={8} aria-label={label}
      className="block max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] space-y-3 overflow-y-auto overscroll-contain p-3">
      <div className="space-y-1 text-xs [overflow-wrap:anywhere]">
        {details.map(line => <p key={line}>{line}</p>)}
      </div>
      {children}
    </PopoverContent>
  </Popover>
}

export function UnifiedSyncStatus({ mobile = false, onNavigate, onOpenSetup }: {
  mobile?: boolean
  onNavigate?: () => void
  onOpenSetup?: () => void
} = {}) {
  const router = useRouter()
  const settingsStatus = useSettingsHydrationStore(state => state.status)
  const settingsReady = settingsStatus === 'ready'
  const t = useTranslations('syncOverview')
  const tSync = useTranslations('settings.sync')
  const p = useTranslations('settings.sync.switchPlan')
  const tDataStatus = useTranslations('record.syncStatus')
  const tConflict = useTranslations('syncOverview.selfHostedConflict')
  const switchPlatform = usePlatformSwitchStore(state => state.platform)
  const platformSwitchStep = usePlatformSwitchStore(state => state.step)
  const switchStep = switchPlatform ? platformSwitchStep : null
  const switchError = usePlatformSwitchStore(state => state.error)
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
  const currentDocument = registeredDocument?.path === activeFilePath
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
  const [fileFailed, setFileFailed] = useState(false)
  const [fileSyncPath, setFileSyncPath] = useState<string | null>(null)
  const [lastSuccess, setLastSuccess] = useState<LastSuccess | null>(null)
  const [directoryError, setDirectoryError] = useState('')
  const [errorMessages, setErrorMessages] = useState<string[]>([])
  const [engineFailed, setEngineFailed] = useState(false)
  const [engineConflict, setEngineConflict] = useState(false)
  const selfHostedStatus = useSelfHostedSyncStatus()
  const selfHostedServiceIssue = useSyncStore(state => state.selfHostedServiceIssue)
  const realtimeFallback = useSyncStore(state => state.selfHostedRealtimeFallback)
  const engineProgress = selfHostedStatus.progress
  const runtimeSyncing = useSyncStore(state => state.selfHostedSyncRunning)
  const engineSyncing = method === 'selfHosted' && (runtimeSyncing || engineProgress !== null)
  const fileSyncing = method !== 'selfHosted' && fileSyncPath !== null
  const dataSyncActive = method !== 'selfHosted' && (dataState.phase === 'uploading'
    || dataState.phase === 'downloading' || dataState.phase === 'checking_remote')
  const syncInProgress = engineSyncing || fileSyncing || dataSyncActive || currentDocument?.phase === 'syncing'
  const [retrying, setRetrying] = useState(false)
  const [openingConflict, setOpeningConflict] = useState(false)
  const openingConflictRef = useRef(false)
  const { conflicts: noteConflicts } = useSelfHostedNoteConflicts()
  const retryingRef = useRef(false)
  const failedFiles = useRef(new Set<string>())
  const failedDirectories = useRef(new Map<string, string>())
  const activeFiles = useRef(new Set<string>())
  const notifiedErrors = useRef(new Set<string>())
  const lastEngineErrors = useRef('')
  const engineErrorMessages = useRef(new Set<string>())
  const failureToast = useRef<ReturnType<typeof toast> | null>(null)
  const retryAction = useRef<() => Promise<void>>(async () => {})
  const activeDomains = useRef<AutoDataSyncDomain[]>([])
  const lastCompletedAt = useRef(dataState.lastCompletedAt)

  const notifyFailure = useCallback((rawMessage: string) => {
    const lines = rawMessage.split('\n').filter(Boolean)
    if (method === 'selfHosted' && lines.includes(ENGINE_REVISION_CONFLICT)) setEngineConflict(true)
    const messages = lines.filter(line => method !== 'selfHosted' || line !== ENGINE_REVISION_CONFLICT)
      .map(item => formatSyncDataError(item, p))
    const fresh = messages.filter(message => !notifiedErrors.current.has(message))
    if (!fresh.length) return
    fresh.forEach(message => notifiedErrors.current.add(message))
    const errors = [...notifiedErrors.current]
    setErrorMessages(errors)
    const options = {
      title: t('failedCount', { count: errors.length }),
      description: method === 'selfHosted' ? t('selfHostedStatus.failedHint') : (
        <ol tabIndex={0} aria-label={t('failed')} className="flex max-h-48 list-decimal flex-col gap-2 overflow-y-auto overscroll-contain pl-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {errors.map(error => <li key={error}>{error}</li>)}
        </ol>
      ),
      variant: 'destructive' as const,
      duration: 5000,
      closeButton: true,
      classNames: { content: 'min-w-0 flex-1', description: 'w-full' },
      action: method === 'selfHosted'
        ? { label: t('selfHostedStatus.viewStatus'), onClick: () => setOpen(true) }
        : { label: t('retry'), onClick: () => void retryAction.current() },
    }
    if (failureToast.current) failureToast.current.update(options)
    else failureToast.current = toast(options)
  }, [t, p, method])

  useEffect(() => subscribeAutoDataSyncState(setDataState), [])
  useEffect(() => { void restorePlatformSwitchRecovery() }, [])
  useEffect(() => {
    failedFiles.current.clear()
    failedDirectories.current.clear()
    activeFiles.current.clear()
    notifiedErrors.current.clear()
    lastEngineErrors.current = ''
    engineErrorMessages.current.clear()
    setErrorMessages([])
    failureToast.current?.dismiss()
    failureToast.current = null
    setDirectoryError('')
    setEngineFailed(false)
    setEngineConflict(false)
    setFileFailed(false)
    setFileSyncPath(null)
    setLastSuccess(null)
    setOpen(false)
    activeDomains.current = []
    lastCompletedAt.current = dataState.lastCompletedAt
  }, [method, workspacePath])

  useEffect(() => {
    if (switchStep !== 'error') return
    notifyFailure(switchError || p('failed'))
  }, [switchStep, switchError, method, workspacePath, notifyFailure, p])

  useEffect(() => {
    function started({ path }: { path: string }) {
      activeFiles.current.add(path)
      setFileSyncPath(activeFiles.current.values().next().value ?? null)
    }
    function completed({ path, success }: { path: string; success: boolean }) {
      activeFiles.current.delete(path)
      setFileSyncPath(activeFiles.current.values().next().value ?? null)
      if (success) failedFiles.current.delete(path)
      else {
        failedFiles.current.add(path)
        notifyFailure(t('fileFailed', { path }))
      }
      const completedAt = success ? Date.now() : null
      setFileFailed(failedFiles.current.size > 0)
      if (completedAt) {
        setLastSuccess(current => !current || completedAt >= current.at
          ? { types: ['markdown'], at: completedAt }
          : current)
      }
    }
    function pulled({ path }: { path: string }) {
      completed({ path, success: true })
    }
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
      if (!errors.length) setLastSuccess({ types: ['markdown'], at: Date.now() })
      const messages = errors.flatMap(error => error.split('\n').filter(Boolean))
      const failures = messages.filter(message => message !== ENGINE_REVISION_CONFLICT)
      setEngineConflict(failures.length !== messages.length)
      setEngineFailed(failures.length > 0)
      const signature = JSON.stringify([...failures].sort())
      if (lastEngineErrors.current === signature) return
      lastEngineErrors.current = signature
      // A fresh engine result replaces its previous errors, including a
      // revision conflict that has just been resolved in the editor.
      for (const message of engineErrorMessages.current) notifiedErrors.current.delete(message)
      engineErrorMessages.current = new Set(failures.map(message => formatSyncDataError(message, p)))
      setErrorMessages([...notifiedErrors.current])
      failureToast.current?.dismiss()
      failureToast.current = null
      for (const error of failures) notifyFailure(error)
    }
    emitter.on('sync-engine-completed', engineCompleted)
    emitter.on('sync-directory-completed', directoryCompleted)
    emitter.on('sync-push-started', started)
    emitter.on('sync-push-completed', completed)
    emitter.on('sync-pulled', pulled)
    return () => {
      emitter.off('sync-engine-completed', engineCompleted)
      emitter.off('sync-directory-completed', directoryCompleted)
      emitter.off('sync-push-started', started)
      emitter.off('sync-push-completed', completed)
      emitter.off('sync-pulled', pulled)
    }
  }, [notifyFailure, p, t])

  useEffect(() => {
    if (method !== 'selfHosted' && dataState.phase === 'failed') {
      notifyFailure(dataState.lastError || t('failed'))
    }
  }, [method, dataState.phase, dataState.lastError, notifyFailure, t])

  const retrySync = useCallback(async () => {
    if (retryingRef.current || syncInProgress || (method === 'selfHosted' && useSyncStore.getState().selfHostedSyncRunning)) return
    retryingRef.current = true
    setRetrying(true)
    lastEngineErrors.current = ''
    notifiedErrors.current.clear()
    setErrorMessages([])
    failureToast.current?.dismiss()
    failureToast.current = null
    const isCurrent = () => {
      const current = useSettingStore.getState()
      return current.primaryBackupMethod === method && current.workspacePath === workspacePath
    }
    try {
      await restorePlatformSwitchRecovery()
      const switching = usePlatformSwitchStore.getState()
      if (switching.platform) {
        setOpen(false)
        if (mobile) { onNavigate?.(); router.push('/mobile/setting/pages/sync') }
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
      if (document?.phase === 'error' && document.path === useArticleStore.getState().activeFilePath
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
      const { retryWorkspacePathMoves } = await import('@/lib/sync/workspace-path-moves')
      await retryWorkspacePathMoves()
      if (!isCurrent()) return
      const directories = [...failedDirectories.current.keys()]
      const files = [...failedFiles.current]
      const domains = getAutoDataSyncState()
      const operations: Promise<unknown>[] = []
      if (directories.length === 0) operations.push(useArticleStore.getState().loadRemoteSyncFiles())
      else for (const path of directories) {
        operations.push(path
          ? useArticleStore.getState().loadFolderRemoteFiles(path)
          : useArticleStore.getState().loadRemoteSyncFiles())
      }
      if (files.length) operations.push(getSyncPushQueue().retry(files))
      if (domains.phase === 'failed' || domains.phase === 'conflict') {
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
      setRetrying(false)
    }
  }, [availability.refresh, method, workspacePath, notifyFailure, t, mobile, onNavigate, router, syncInProgress])

  useEffect(() => { retryAction.current = retrySync }, [retrySync])
  useEffect(() => () => { failureToast.current?.dismiss() }, [])

  useEffect(() => {
    if (dataState.phase === 'queued' || dataState.phase === 'uploading' || dataState.phase === 'downloading') {
      activeDomains.current = Array.from(new Set([...activeDomains.current, ...dataState.affectedDomains]))
    } else if (dataState.lastCompletedAt && dataState.lastCompletedAt !== lastCompletedAt.current && activeDomains.current.length) {
      const finished = activeDomains.current
      activeDomains.current = []
      const completedAt = dataState.lastCompletedAt
      setLastSuccess(current => !current || completedAt >= current.at
        ? { types: finished, at: completedAt }
        : current)
    }
    lastCompletedAt.current = dataState.lastCompletedAt
  }, [dataState.phase, dataState.lastCompletedAt, dataState.affectedDomains])

  const dataFailed = method !== 'selfHosted' && dataState.phase === 'failed'
  const dataConflict = method !== 'selfHosted' && dataState.phase === 'conflict'
  const hasNoteConflicts = method === 'selfHosted' && noteConflicts.length > 0
  const dataQueued = method !== 'selfHosted' && dataState.phase === 'queued'
  const dataSyncing = dataSyncActive || dataQueued
  const needsReauthentication = method === 'selfHosted' && (selfHostedStatus.reauthenticationRequired
    || availability.reason === 'reauthentication-required')
  const needsConfirmation = method === 'selfHosted' && selfHostedStatus.loaded
    && (selfHostedStatus.reviewRequired || selfHostedStatus.bindingRequired)
  const selfHostedBlocked = method === 'selfHosted' && (selfHostedStatus.blockedCount > 0 || selfHostedStatus.conflictCount > 0)
  const hasConflict = dataConflict || currentDocument?.phase === 'conflict' || hasNoteConflicts
    || (method === 'selfHosted' && (engineConflict || selfHostedStatus.conflictCount > 0))
  const selfHostedOffline = method === 'selfHosted' && selfHostedStatus.offline
  const selfHostedUnavailable = method === 'selfHosted' && selfHostedStatus.serviceAvailable === false
  const serverInstanceChanged = selfHostedUnavailable && selfHostedServiceIssue === 'instance-changed'
  const protocolMismatch = selfHostedUnavailable && selfHostedServiceIssue === 'protocol-mismatch'
  const selfHostedPending = method === 'selfHosted' && (selfHostedStatus.pendingCount > 0 || selfHostedStatus.incomingCount > 0)
  const hasFailure = switchStep === 'error' || (method !== 'selfHosted' && fileFailed) || dataFailed || Boolean(directoryError) || engineFailed
    || currentDocument?.phase === 'error'
  const showFailure = hasFailure || errorMessages.length > 0
  const selfHostedPreparing = method === 'selfHosted' && selfHostedStatus.loaded && !selfHostedStatus.runtimeReady
    && availability.configured && !needsConfirmation && !selfHostedStatus.error && !selfHostedBlocked && !hasFailure
  const switchBusy = switchStep !== null && !['error', 'cancelled', 'review', 'confirm', 'completed'].includes(switchStep)
  const switchNeedsReview = switchStep === 'review' || switchStep === 'confirm'
  const pendingSetupProfileId = selfHostedStatus.pendingSetupProfileId
  const canContinuePendingSetup = settingsReady && Boolean(pendingSetupProfileId)
    && (switchPlatform === null || switchPlatform === 'selfHosted')
    && !switchBusy && !switchNeedsReview && !switchHasMutations && !recoveryNeedsReview && !switchSkipped
  useEffect(() => {
    if (hasFailure && !switchSkipped) return
    notifiedErrors.current.clear()
    setErrorMessages([])
    failureToast.current?.dismiss()
    failureToast.current = null
  }, [hasFailure, switchSkipped])

  function displayStatus(): [string, keyof typeof STATUS_APPEARANCE] {
    if (availability.configurationFailed) return [t('configurationFailed'), 'error']
    if (!settingsReady) return [t('checking'), 'busy']
    if (switchSkipped) return [p('skipped'), 'warning']
    if (switchStep === 'cancelled') return [recoveryNeedsReview ? t('selfHostedStatus.attentionRequired') : p('cancelled'), 'warning']
    if (switchStep === 'error') return [t('failed'), 'error']
    if (switchNeedsReview) return [p('choose'), 'warning']
    if (switchBusy) return [t('syncing'), 'busy']
    if (canContinuePendingSetup || needsConfirmation) return [t('selfHostedStatus.confirmationRequired'), 'warning']
    if (method === 'local') return [t('localOnly'), 'neutral']
    if (needsReauthentication) return [t('selfHostedStatus.sessionExpired'), 'error']
    if (selfHostedOffline) return [t('selfHostedStatus.offline'), 'warning']
    if (serverInstanceChanged) return [t('selfHostedStatus.serverInstanceChanged'), 'error']
    if (protocolMismatch) return [t('selfHostedStatus.protocolMismatch'), 'error']
    if (hasConflict) return [t('document.conflict'), 'warning']
    if (retrying && !errorMessages.length) return [t('syncing'), 'busy']
    if (showFailure) return [t('failed'), 'error']
    if (selfHostedUnavailable || availability.status === 'unavailable') return [t('unavailable'), 'error']
    if (missingRepository) return [t('missingRepository'), 'warning']
    if (availability.status === 'not-configured') return [t('notConfigured'), 'warning']
    if (method === 'selfHosted' && selfHostedStatus.error) return [t('selfHostedStatus.statusUnavailable'), 'error']
    if (selfHostedBlocked) return [t('selfHostedStatus.attentionRequired'), 'warning']
    if (currentDocument?.phase === 'update-available') return [t('document.update'), 'warning']
    if (syncInProgress || dataQueued || selfHostedPending || selfHostedPreparing || availability.status === 'checking'
      || currentDocument?.phase === 'checking' || (method === 'selfHosted' && !selfHostedStatus.loaded)) {
      return [t('syncing'), 'busy']
    }
    if (method === 'selfHosted' && selfHostedStatus.pausedCount > 0) return [t('selfHostedStatus.attachmentsPaused'), 'warning']
    // An idle provider can be configured before its first confirmed sync.
    if (!(method === 'selfHosted' ? selfHostedStatus.lastSuccessAt : lastSuccess)) return [t('ready'), 'neutral']
    return [t('synced'), 'success']
  }

  const [currentStatus, statusTone] = displayStatus()
  const appearance = STATUS_APPEARANCE[statusTone]
  const StatusIcon = appearance.icon
  const providerLabel = method === 'local' || method === 'cloudFolder' || method === 'selfHosted'
    ? tSync(`${method}.title`)
    : SYNC_PLATFORM_INFO[method].name
  const opensConfiguration = canContinuePendingSetup || (settingsReady && availability.status !== 'checking'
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
  const showFooterActions = method === 'selfHosted' || method === 'local'
  const showSyncAction = canRetry || (method === 'selfHosted' && !switchNeedsReview && !opensConfiguration)
  const syncActionBusy = retrying || syncInProgress || statusTone === 'busy'
  const conflictingNotes = settingsReady && method === 'selfHosted'
    ? Array.from(new Map(noteConflicts.map(item => [item.relativePath, item])).values()) : []
  const details: string[] = []
  if (errorMessages.length) details.push(t('failedCount', { count: errorMessages.length }))
  if (conflictingNotes.length) details.push(tConflict('pendingCount', { count: conflictingNotes.length }))
  else if (hasConflict) details.push(t('document.conflict'))
  if (dataConflict && dataState.lastError) details.push(formatSyncDataError(dataState.lastError, p))

  if (canContinuePendingSetup) details.push(t('selfHostedStatus.confirmationHint'))
  else if (settingsReady && method === 'local') details.push(t('localOnlyDescription'))
  else if (showSelfHostedDetails) {
    if (engineProgress?.startupTask) {
      const stage = p(`startupTasks.${engineProgress.startupTask}`)
      const count = engineProgress.total ? `${engineProgress.current ?? 0} / ${engineProgress.total}` : ''
      details.push([stage, count, engineProgress.path].filter(Boolean).join(' · '))
    } else if (selfHostedPreparing) details.push(t('selfHostedStatus.preparing'))
    if (realtimeFallback) details.push(t('selfHostedStatus.realtimeFallback'))
    details.push(selfHostedHint)
    if (selfHostedStatus.loaded && !selfHostedStatus.error) {
      details.push(t('selfHostedStatus.pendingCount', { count: selfHostedStatus.pendingCount }))
      if (selfHostedStatus.incomingCount) details.push(t('selfHostedStatus.incomingCount', { count: selfHostedStatus.incomingCount }))
      if (selfHostedStatus.blockedCount) details.push(t('selfHostedStatus.blockedCount', { count: selfHostedStatus.blockedCount }))
      if (selfHostedStatus.pausedCount) details.push(t('selfHostedStatus.pausedCount', { count: selfHostedStatus.pausedCount }))
    }
    details.push(selfHostedStatus.lastSuccessAt
      ? `${t('lastSuccess')} · ${formatSyncTime(selfHostedStatus.lastSuccessAt, locale)}` : t('noActivity'))
  } else if (settingsReady) {
    if (dataSyncing) {
      const stage = tDataStatus(dataState.phase)
      details.push(dataState.currentDomain ? `${stage} · ${t(dataState.currentDomain)}` : stage)
    }
    if (fileSyncPath) details.push(`${tDataStatus('uploading')} · ${fileSyncPath}`)
    if (currentDocument && currentDocument.path !== fileSyncPath) details.push(`${t('document.title')} · ${currentDocument.path}`)
    details.push(lastSuccess ? t('recentlySynced', {
      type: lastSuccess.types.map(type => t(type)).join(t('typeSeparator')),
      time: formatSyncTime(lastSuccess.at, locale),
    }) : t('noActivity'))
  }
  if (!details.length) details.push(currentStatus)
  const showBlockedAction = showSelfHostedDetails && (selfHostedBlocked || engineConflict)

  function openSyncSettings() {
    setOpen(false)
    if (mobile) { onNavigate?.(); router.push('/mobile/setting/pages/sync') }
    else useSettingsDialogStore.getState().openSettings('sync')
  }

  function configureSync() {
    if (canContinuePendingSetup && pendingSetupProfileId) {
      useSelfHostedSetupReturnStore.setState({ request: { profileId: pendingSetupProfileId, intent: 'setup' } })
      openSyncSettings()
      return
    }
    if (method === 'selfHosted' && (needsReauthentication || serverInstanceChanged)) {
      useSelfHostedSetupReturnStore.setState({ request: { intent: needsReauthentication ? 'login' : 'connection' } })
    }
    if (method !== 'local' || (switchStep && switchStep !== 'completed') || switchSkipped) {
      openSyncSettings()
      return
    }
    setOpen(false)
    onOpenSetup?.()
    void useInitialSetupStore.getState().openStep('sync')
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
        await articles.setActiveFilePath(conflict.relativePath, false, { tabOpenMode: 'pinned', deactivationAlreadyPrepared: true })
      }
      if (!isCurrent() || !editorPathsReferToSameFile(
        useArticleStore.getState().activeFilePath, conflict.relativePath, localRoot,
      )) return
      useSelfHostedConflictStore.getState().request(conflict.id)
      setOpen(false)
      if (mobile) { onNavigate?.(); router.push('/mobile/writing') }
    } catch (error) {
      if (isCurrent()) toast({ title: tConflict('failed'),
        description: error instanceof Error ? error.message : String(error), variant: 'destructive' })
    } finally {
      openingConflictRef.current = false
      setOpeningConflict(false)
    }
  }

  const actions = settingsReady && (opensConfiguration || switchNeedsReview || showSyncAction) && (
    <div className={cn('flex min-w-0 items-center gap-2 [&>button]:min-w-0', showFooterActions
      ? '[&>button]:h-auto [&>button]:min-h-9 [&>button]:whitespace-normal [&>button]:[overflow-wrap:anywhere]'
      : 'max-w-[50%] [&>button]:h-8')}>
      {(opensConfiguration || switchNeedsReview) && <Button type="button" size="sm" className="flex-1" onClick={configureSync}>
        <Settings2 data-icon="inline-start" aria-hidden="true" />
        <span className={cn(!showFooterActions && 'truncate')}>{canContinuePendingSetup ? tSync('selfHosted.continueSetup')
          : needsReauthentication ? t('selfHostedStatus.signInAgain')
          : needsConfirmation || switchNeedsReview ? t('continueSetup')
            : method === 'local' ? t('enableSync') : configureLabel}</span>
      </Button>}
      {showSyncAction && <Button type="button" variant="outline" size="sm" className="flex-1"
        disabled={!canRetry || syncActionBusy} aria-busy={syncActionBusy} onClick={() => void retrySync()}>
        <RefreshCw data-icon="inline-start" aria-hidden="true" className={cn(syncActionBusy && 'animate-spin')} />
        <span className={cn(!showFooterActions && 'truncate')}>{syncActionBusy ? t('syncing') : recoveryNeedsReview ? p('resumeReview') : method === 'selfHosted' && !showFailure && !selfHostedOffline && !selfHostedUnavailable ? t('selfHostedStatus.syncNow') : t('retry')}</span>
      </Button>}
    </div>
  )

  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (next) selfHostedStatus.refresh() }}>
      <SyncDetailsTooltip details={details} suppressed={open}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size={mobile ? 'sm' : 'xs'}
            className={cn(mobile && 'h-auto min-h-9 min-w-0 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]')}
            aria-label={`${t('title')}: ${currentStatus}`}
          >
            <span aria-hidden="true" className={cn('size-2 rounded-full', appearance.light)} />
            <span role={hasConflict ? 'alert' : undefined}>{currentStatus}</span>
            <ChevronUp data-icon="inline-end" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
      </SyncDetailsTooltip>
      <PopoverContent
        side={mobile ? 'bottom' : 'top'}
        align="start"
        sideOffset={8}
        aria-labelledby={popoverTitleId}
        className="max-h-(--radix-popover-content-available-height) w-88 max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto overscroll-contain p-4"
      >
        <div className="flex shrink-0 items-start gap-3">
          <div aria-hidden="true" className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', appearance.surface)}>
            <StatusIcon className={cn('size-5', statusTone === 'busy' && 'animate-spin')} />
          </div>
          <PopoverHeader className="min-w-0 flex-1 gap-1">
            <SyncDetailsTooltip details={details}>
              <PopoverTitle id={popoverTitleId} role="status" className="truncate">{currentStatus}</PopoverTitle>
            </SyncDetailsTooltip>
            {canContinuePendingSetup && <p className="text-xs text-muted-foreground">{tSync('selfHosted.title')}</p>}
            {settingsReady && !canContinuePendingSetup && method !== 'local' && <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <span className="truncate" title={repository ? `${providerLabel} · ${repository}` : providerLabel}>{providerLabel}</span>
              {availability.configured && method !== 'selfHosted' && <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{t(autoSync === 'disabled' ? 'document.autoDisabled' : 'document.autoEnabled')}</span>
              </>}
            </div>}
          </PopoverHeader>
          {settingsReady && <Button type="button" variant="ghost" size="icon-sm"
            aria-label={t('openSettings')} title={t('openSettings')} onClick={openSyncSettings}>
            <Settings2 aria-hidden="true" />
          </Button>}
        </div>

        <SyncStatusDetails label={t(hasConflict ? 'document.resolve' : 'details')} details={details} action={!showFooterActions && actions}>
          {showBlockedAction && <Button type="button" variant="outline" size="sm"
            className="h-auto min-h-9 w-full whitespace-normal [overflow-wrap:anywhere]" onClick={openSyncSettings}>
            {t('selfHostedStatus.reviewIssues')}
          </Button>}
          {errorMessages.length > 0 && (
            <Alert variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertTitle>{t('failedCount', { count: errorMessages.length })}</AlertTitle>
              <AlertDescription className="min-w-0">
                {method === 'selfHosted' ? <details>
                  <summary className="cursor-pointer">{t('selfHostedStatus.technicalDetails')}</summary>
                  <ol tabIndex={0} aria-label={t('failed')} className="mt-2 flex max-h-36 list-decimal flex-col gap-2 overflow-y-auto overscroll-contain pl-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {errorMessages.map(error => <li key={error}>{error}</li>)}
                  </ol>
                </details> : <ol tabIndex={0} aria-label={t('failed')} className="flex max-h-36 list-decimal flex-col gap-2 overflow-y-auto overscroll-contain pl-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {errorMessages.map(error => <li key={error}>{error}</li>)}
                </ol>}
              </AlertDescription>
            </Alert>
          )}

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

          {settingsReady && currentDocument && <DocumentSyncPanel
            document={currentDocument}
            disabled={availability.status !== 'available' || (switchStep !== null && switchStep !== 'completed') || switchSkipped}
            onBeforeAction={() => setOpen(false)}
            summaryStatus={currentStatus}
          />}
        </SyncStatusDetails>

        {showFooterActions && actions && <>
          <Separator />
          {actions}
        </>}
      </PopoverContent>
    </Popover>
  )
}
