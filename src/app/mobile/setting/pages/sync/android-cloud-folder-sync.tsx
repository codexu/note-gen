'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { openUrl } from '@tauri-apps/plugin-opener'
import { platform } from '@tauri-apps/plugin-os'
import { Store } from '@tauri-apps/plugin-store'
import { CircleCheck, Cloud, CloudDownload, Copy, CopyCheck, ExternalLink, FolderSync, LogIn, LogOut, TriangleAlert } from 'lucide-react'
import { syncErrorText } from '@/stores/sync-activity'
import { useTranslations } from 'next-intl'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupInput } from '@/components/ui/input-group'
import { Spinner } from '@/components/ui/spinner'
import {
  releaseAndroidSyncFolder,
  releaseIOSSyncFolder,
  setIOSWorkspaceFolderAccess,
  testCloudFolderConnection,
} from '@/lib/sync/cloud-folder'
import {
  connectOneDrive,
  disconnectOneDrive,
  logOneDriveTiming,
  needsIOSOneDriveSignIn,
  ONE_DRIVE_CLIENT_ID,
  ONE_DRIVE_CREDENTIAL_STORAGE_UNAVAILABLE,
  type OneDriveLoginCode,
} from '@/lib/sync/onedrive'
import {
  prepareOneDriveWorkspace,
  type OneDriveWorkspaceStrategy,
} from '@/lib/sync/onedrive-workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { useSkillsStore } from '@/stores/skills'
import useSyncStore from '@/stores/sync'
import { toast } from '@/hooks/use-toast'
import type { CloudFolderConfig } from '@/types/sync'
import { prepareActiveEditorDeactivationDurably, workspaceRootsReferToSameLocation } from '@/lib/editor-deactivation'
import { switchSyncPlatform, usePlatformSwitchStore } from '@/stores/sync-platform-switch'
import { blocksPlatformSwitchWrites, isPlatformSwitchBusy } from '@/lib/sync/platform-switch-status'

type OneDrivePanelStatus =
  | 'disconnected'
  | 'signInRequired'
  | 'requestingCode'
  | 'codeCopied'
  | 'openingBrowser'
  | 'waitingAuthorization'
  | 'connecting'
  | 'preparingWorkspace'
  | 'workspaceRequired'
  | 'connected'
  | 'disconnecting'
  | 'error'

type OneDriveConnectionMode = 'none' | 'pending' | 'active'

const PENDING_ONE_DRIVE_CONFIG_KEY = 'pendingOneDriveConfig'

function waitForRedirect(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(resolve, milliseconds)
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer)
      reject(new DOMException('OneDrive sign-in cancelled', 'AbortError'))
    }, { once: true })
  })
}

type OneDriveCloudFolderSyncProps = {
  onActiveProviderChange?: (provider: 'oneDrive' | null) => void
  isActive?: () => boolean
}

export function OneDriveCloudFolderSync({ onActiveProviderChange, isActive: isCallerActive = () => true }: OneDriveCloudFolderSyncProps) {
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const isActive = () => mounted.current && isCallerActive()
  const t = useTranslations('settings.sync.cloudFolder')
  const oneDriveT = useTranslations('settings.sync.oneDrive')
  const setCloudFolderConnected = useSyncStore(state => state.setCloudFolderConnected)
  const { workspacePath, primaryBackupMethod } = useSettingStore()
  const switchTarget = usePlatformSwitchStore(state => state.platform)
  const switchStep = usePlatformSwitchStore(state => state.step)
  const switchPending = switchTarget !== null && isPlatformSwitchBusy({ platform: switchTarget, step: switchStep })
  const switchBlockingWrites = usePlatformSwitchStore(state => blocksPlatformSwitchWrites(state))
  const platformSwitchBlockingWrites = () => blocksPlatformSwitchWrites(usePlatformSwitchStore.getState())
  const {
    loadWorkspaceCollapsibleList,
    loadFileTree,
    setActiveFilePath,
  } = useArticleStore()
  const refreshSkills = useSkillsStore(state => state.refreshSkills)
  const [config, setConfig] = useState<CloudFolderConfig>({ path: '' })
  const [clientId, setClientId] = useState(ONE_DRIVE_CLIENT_ID)
  const mobileSync = useTranslations('syncOverview.mobile')
  const [checkRevision, setCheckRevision] = useState(0)
  const [initialized, setInitialized] = useState(false)
  const [connectionMode, setConnectionMode] = useState<OneDriveConnectionMode>('none')
  const [accountConnected, setAccountConnected] = useState(false)
  const [workspaceStrategy, setWorkspaceStrategy] = useState<OneDriveWorkspaceStrategy>('resume')
  const [pendingAction, setPendingAction] = useState<'oneDrive' | 'workspace' | 'disconnect' | null>(null)
  const [loginCode, setLoginCode] = useState<OneDriveLoginCode | null>(null)
  const [panelStatus, setPanelStatus] = useState<OneDrivePanelStatus>('disconnected')
  const [redirectSeconds, setRedirectSeconds] = useState(2)
  const [error, setError] = useState('')
  const loginAbortController = useRef<AbortController | null>(null)
  const panelStatusRef = useRef<OneDrivePanelStatus>('disconnected')

  function updatePanelStatus(status: OneDrivePanelStatus) {
    panelStatusRef.current = status
    setPanelStatus(status)
  }

  useEffect(() => {
    function handleAppResume() {
      if (
        document.visibilityState === 'visible'
        && panelStatusRef.current === 'waitingAuthorization'
      ) {
        updatePanelStatus('connecting')
      }
    }

    document.addEventListener('visibilitychange', handleAppResume)
    window.addEventListener('focus', handleAppResume)
    return () => {
      document.removeEventListener('visibilitychange', handleAppResume)
      window.removeEventListener('focus', handleAppResume)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let initializingActiveOneDrive = false

    async function initialize() {
      try {
        const store = await Store.load('store.json')
        const saved = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        const pending = await store.get<CloudFolderConfig>(PENDING_ONE_DRIVE_CONFIG_KEY)
        if (cancelled) return
        const candidate = saved?.path && saved.provider === 'oneDrive'
          ? saved
          : pending?.path && pending.provider === 'oneDrive'
            ? pending
            : null
        if (!candidate) {
          updatePanelStatus('disconnected')
          return
        }
        const mode: OneDriveConnectionMode = candidate === saved ? 'active' : 'pending'
        initializingActiveOneDrive = mode === 'active'
        setConfig(candidate)
        setClientId(candidate.oneDriveClientId || ONE_DRIVE_CLIENT_ID)
        const signInRequired = await needsIOSOneDriveSignIn()
        if (cancelled) return
        if (signInRequired) {
          setAccountConnected(false)
          setConnectionMode('none')
          if (mode === 'active') setCloudFolderConnected(false)
          updatePanelStatus('signInRequired')
          return
        }
        const connected = await testCloudFolderConnection(candidate)
        if (cancelled) return
        setAccountConnected(connected)
        setConnectionMode(connected ? mode : 'none')
        if (mode === 'active') setCloudFolderConnected(connected)
        if (!connected) {
          setError(oneDriveT('connectFailed'))
          updatePanelStatus('error')
          return
        }
        const activeWorkspacePath = useSettingStore.getState().workspacePath
        const workspaceReady = Boolean(
          candidate.oneDriveWorkspacePath
          && candidate.oneDriveWorkspacePath.replace(/\\/g, '/').replace(/\/+$/, '')
            === activeWorkspacePath.replace(/\\/g, '/').replace(/\/+$/, ''),
        )
        updatePanelStatus(mode === 'active' && workspaceReady ? 'connected' : 'workspaceRequired')
      } catch (cause) {
        if (cancelled) return
        console.error('Failed to initialize OneDrive sync:', cause)
        if (initializingActiveOneDrive) setCloudFolderConnected(false)
        setError(cause instanceof Error ? cause.message : t('accessFailedDescription'))
        updatePanelStatus('error')
      } finally {
        if (!cancelled) setInitialized(true)
      }
    }

    void initialize()
    return () => {
      cancelled = true
      loginAbortController.current?.abort()
    }
  }, [oneDriveT, setCloudFolderConnected, t, checkRevision])

  useEffect(() => {
    if (switchTarget !== 'cloudFolder' || switchStep !== 'completed' || primaryBackupMethod !== 'cloudFolder') return
    let cancelled = false
    void (async () => {
      const store = await Store.load('store.json')
      const active = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      if (cancelled || active?.provider !== 'oneDrive') return
      setConfig(active)
      setAccountConnected(true)
      setConnectionMode('active')
      setCloudFolderConnected(true)
      setError('')
      updatePanelStatus('connected')
      onActiveProviderChange?.('oneDrive')
    })().catch(cause => console.warn('OneDrive status refresh failed', cause))
    return () => { cancelled = true }
  }, [switchTarget, switchStep, primaryBackupMethod, setCloudFolderConnected, onActiveProviderChange])

  async function prepareWorkspaceSwitch() {
    const articleState = useArticleStore.getState()
    if (!await prepareActiveEditorDeactivationDurably(articleState.activeFilePath)) {
      return false
    }
    await articleState.flushAllPendingArticleSaves()
    await articleState.settleAllVectorCalculations()
    return true
  }

  async function refreshWorkspaceContent() {
    await setActiveFilePath('', true, { deactivationAlreadyPrepared: true })
    const lastActivePath = await loadWorkspaceCollapsibleList()
    await loadFileTree({ skipRemoteSync: true })
    if (lastActivePath) {
      await setActiveFilePath(lastActivePath, true, {
        deactivationAlreadyPrepared: true,
        createIfMissing: false,
      })
    }
    await refreshSkills()
  }

  async function activateWorkspace(next: CloudFolderConfig, strategy: OneDriveWorkspaceStrategy) {
    if (!isActive()) return false
    if (platformSwitchBlockingWrites()) throw new Error('SYNC_SWITCH_STALE')
    if (!await prepareWorkspaceSwitch()) {
      throw new Error('无法在切换工作区前保存当前编辑内容')
    }
    if (!isActive()) return false
    const preparationStartedAt = Date.now()
    const preparation = await prepareOneDriveWorkspace(next, workspacePath || undefined, strategy)
    if (!isActive()) return false
    logOneDriveTiming('workspacePreparation', preparationStartedAt, {
      strategy, mode: preparation.mode, remoteFiles: preparation.remoteFiles.length,
    })
    const configured: CloudFolderConfig = { ...next, oneDriveWorkspacePath: preparation.path }
    const store = await Store.load('store.json')
    const previousConfig = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!isActive()) return false
    // The shared coordinator owns preparation recovery, backups, synchronization,
    // verification and the final primary-provider commit. Never select first.
    const switched = await switchSyncPlatform('cloudFolder', false, { path: preparation.path, config: configured }, false, { isActive })
    const result = usePlatformSwitchStore.getState()
    if (!switched || useSettingStore.getState().primaryBackupMethod !== 'cloudFolder') {
      if (!isActive()) return false
      throw new Error(result.error || oneDriveT('workspaceSetupFailed'))
    }
    setCloudFolderConnected(true)
    if (isActive()) {
      setConfig(configured)
      setAccountConnected(true)
      setConnectionMode('active')
      onActiveProviderChange?.('oneDrive')
    }
    // Cleanup/view failures after a verified commit do not roll the platform back.
    await refreshWorkspaceContent().catch(cause => console.warn('OneDrive view refresh failed', cause))
    await store.delete(PENDING_ONE_DRIVE_CONFIG_KEY).then(() => store.save()).catch(cause => console.warn('OneDrive setup cleanup failed', cause))
    if (isActive()) toast({ title: oneDriveT('workspaceReadyTitle') })
    if (platform() === 'ios' && previousConfig?.bookmarkBase64) {
      await setIOSWorkspaceFolderAccess(null).catch(() => undefined)
      await releaseIOSSyncFolder(previousConfig.bookmarkBase64).catch(() => undefined)
    } else if (previousConfig?.path.startsWith('content://') && previousConfig.path !== next.path) {
      await releaseAndroidSyncFolder(previousConfig.path).catch(() => undefined)
    }
    return true
  }

  async function connect() {
    if (!isActive() || pendingAction || isPlatformSwitchBusy(usePlatformSwitchStore.getState())) return
    setPendingAction('oneDrive')
    setError('')
    setLoginCode(null)
    setRedirectSeconds(2)
    updatePanelStatus('requestingCode')
    const controller = new AbortController()
    loginAbortController.current = controller

    try {
      const next = await connectOneDrive(clientId, async code => {
        if (!isActive()) controller.abort()
        controller.signal.throwIfAborted()
        let copied = false
        try {
          await writeText(code.userCode, { label: 'NoteGen OneDrive sign-in code' })
          copied = true
        } catch (cause) {
          console.error('Failed to copy the OneDrive sign-in code:', cause)
        }
        if (!isActive()) controller.abort()
        controller.signal.throwIfAborted()
        setLoginCode({ ...code, copied })
        updatePanelStatus('codeCopied')
        await waitForRedirect(1000, controller.signal)
        setRedirectSeconds(1)
        await waitForRedirect(1000, controller.signal)
        if (!isActive()) controller.abort()
        controller.signal.throwIfAborted()
        setRedirectSeconds(0)
        updatePanelStatus('openingBrowser')
        await openUrl(code.verificationUrl)
        updatePanelStatus('waitingAuthorization')
      }, controller.signal)
      if (!isActive() || controller.signal.aborted) return
      setLoginCode(null)
      updatePanelStatus('connecting')
      if (!await testCloudFolderConnection(next)) throw new Error(oneDriveT('connectFailed'))
      if (!isActive() || controller.signal.aborted) return
      const store = await Store.load('store.json')
      if (!isActive() || controller.signal.aborted) return
      if (platform() === 'ios') {
        const saved = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (!isActive() || controller.signal.aborted) return
        if (saved?.provider === 'oneDrive' && saved.oneDriveRootId === next.oneDriveRootId
          && (saved.oneDriveClientId || ONE_DRIVE_CLIENT_ID).trim() === next.oneDriveClientId) {
          setConfig(saved)
          setAccountConnected(true)
          setConnectionMode('active')
          setCloudFolderConnected(true)
          onActiveProviderChange?.('oneDrive')
          updatePanelStatus(saved.oneDriveWorkspacePath
            && workspaceRootsReferToSameLocation(saved.oneDriveWorkspacePath, useSettingStore.getState().workspacePath)
            ? 'connected' : 'workspaceRequired')
          return
        }
        if (saved?.provider === 'oneDrive') setCloudFolderConnected(false)
      }
      await store.set(PENDING_ONE_DRIVE_CONFIG_KEY, next)
      await store.save()
      if (!isActive()) return
      setConfig(next)
      setAccountConnected(true)
      setConnectionMode('pending')
      updatePanelStatus('workspaceRequired')
    } catch (cause) {
      if (!isActive()) return
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        updatePanelStatus('disconnected')
        return
      }
      console.error('Failed to connect OneDrive:', cause)
      if (platform() !== 'ios') await disconnectOneDrive().catch(() => undefined)
      setError(cause instanceof Error ? cause.message : oneDriveT('connectFailed'))
      updatePanelStatus('error')
    } finally {
      if (loginAbortController.current === controller) loginAbortController.current = null
      if (isActive()) setPendingAction(null)
    }
  }

  async function prepareConnectedWorkspace(strategy: OneDriveWorkspaceStrategy) {
    if (!isActive() || pendingAction || platformSwitchBlockingWrites() || config.provider !== 'oneDrive') return
    setPendingAction('workspace')
    setWorkspaceStrategy(strategy)
    setError('')
    updatePanelStatus('preparingWorkspace')
    try {
      const activated = await activateWorkspace(config, strategy)
      if (isActive() && activated) updatePanelStatus('connected')
    } catch (cause) {
      if (!isActive()) return
      console.error('Failed to prepare the OneDrive workspace:', cause)
      setError(cause instanceof Error ? cause.message : oneDriveT('workspaceSetupFailed'))
      updatePanelStatus('error')
    } finally {
      if (isActive()) setPendingAction(null)
    }
  }

  async function openLoginPage() {
    if (!loginCode) return
    setError('')
    try {
      await writeText(loginCode.userCode, { label: 'NoteGen OneDrive sign-in code' })
      setLoginCode({ ...loginCode, copied: true })
      updatePanelStatus('openingBrowser')
      await openUrl(loginCode.verificationUrl)
      updatePanelStatus('waitingAuthorization')
    } catch (cause) {
      console.error('Failed to open the OneDrive sign-in page:', cause)
      setError(cause instanceof Error ? cause.message : oneDriveT('connectFailed'))
      updatePanelStatus('error')
    }
  }

  async function disconnect() {
    if (pendingAction || platformSwitchBlockingWrites()) return
    setPendingAction('disconnect')
    setError('')
    updatePanelStatus('disconnecting')
    try {
      await disconnectOneDrive()
      const store = await Store.load('store.json')
      const activeConfig = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
      await store.delete(PENDING_ONE_DRIVE_CONFIG_KEY)
      if (activeConfig?.provider === 'oneDrive') {
        await store.set('cloudFolderSyncConfig', { path: '' } satisfies CloudFolderConfig)
      }
      await store.save()
      setConfig({ path: '' })
      setAccountConnected(false)
      setConnectionMode('none')
      if (activeConfig?.provider === 'oneDrive') {
        setCloudFolderConnected(false)
        onActiveProviderChange?.(null)
      }
      setLoginCode(null)
      updatePanelStatus('disconnected')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : oneDriveT('disconnectFailed'))
      updatePanelStatus('error')
    } finally {
      setPendingAction(null)
    }
  }

  const oneDriveConnected = config.provider === 'oneDrive' && Boolean(config.path) && accountConnected
  const normalizedWorkspacePath = workspacePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedOneDriveWorkspacePath = config.oneDriveWorkspacePath?.trim().replace(/\\/g, '/').replace(/\/+$/, '') || ''
  const workspaceActive = Boolean(
    normalizedOneDriveWorkspacePath
    && normalizedWorkspacePath === normalizedOneDriveWorkspacePath,
  )

  if (useInputsChanged([connectionMode, initialized, oneDriveConnected, pendingAction, workspaceActive], true)
    && initialized && !pendingAction && panelStatus !== 'error' && oneDriveConnected) {
    setPanelStatus(connectionMode === 'active' && workspaceActive ? 'connected' : 'workspaceRequired')
  }
  useLayoutEffect(() => { panelStatusRef.current = panelStatus }, [panelStatus])

  if (!initialized) {
    return (
      <Alert>
        <Spinner />
        <AlertTitle>{oneDriveT('loadingTitle')}</AlertTitle>
        <AlertDescription>{oneDriveT('loadingDescription')}</AlertDescription>
      </Alert>
    )
  }

  function renderStatusIcon() {
    switch (panelStatus) {
      case 'disconnected':
      case 'signInRequired':
        return <Cloud />
      case 'codeCopied':
        return <CopyCheck />
      case 'openingBrowser':
      case 'waitingAuthorization':
        return <ExternalLink />
      case 'workspaceRequired':
        return <FolderSync />
      case 'connected':
        return <CircleCheck />
      case 'error':
        return <TriangleAlert />
      default:
        return <Spinner />
    }
  }

  function getStatusTitle() {
    switch (panelStatus) {
      case 'disconnected': return oneDriveT('statusDisconnectedTitle')
      case 'signInRequired': return oneDriveT('statusSignInRequiredTitle')
      case 'requestingCode': return oneDriveT('statusRequestingCodeTitle')
      case 'codeCopied': return oneDriveT(loginCode?.copied ? 'statusCodeCopiedTitle' : 'statusCodeReadyTitle')
      case 'openingBrowser': return oneDriveT('statusOpeningBrowserTitle')
      case 'waitingAuthorization': return oneDriveT('statusWaitingAuthorizationTitle')
      case 'connecting': return oneDriveT('statusConnectingTitle')
      case 'preparingWorkspace': return oneDriveT('statusPreparingWorkspaceTitle')
      case 'workspaceRequired': return oneDriveT('workspaceSetupTitle')
      case 'connected': return oneDriveT('statusConnectedTitle')
      case 'disconnecting': return oneDriveT('statusDisconnectingTitle')
      case 'error': return oneDriveT('statusErrorTitle')
    }
  }

  function getStatusDescription() {
    switch (panelStatus) {
      case 'disconnected': return oneDriveT('statusDisconnectedDescription')
      case 'signInRequired': return oneDriveT('statusSignInRequiredDescription')
      case 'requestingCode': return oneDriveT('statusRequestingCodeDescription')
      case 'codeCopied':
        return oneDriveT(
          loginCode?.copied ? 'statusCodeCopiedDescription' : 'statusCodeReadyDescription',
          { code: loginCode?.userCode || '', seconds: redirectSeconds },
        )
      case 'openingBrowser': return oneDriveT('statusOpeningBrowserDescription')
      case 'waitingAuthorization': return oneDriveT('statusWaitingAuthorizationDescription')
      case 'connecting': return oneDriveT('statusConnectingDescription')
      case 'preparingWorkspace':
        return oneDriveT(
          workspaceStrategy === 'remote'
            ? 'statusPreparingRemoteWorkspaceDescription'
            : workspaceStrategy === 'current'
              ? 'statusCopyingCurrentWorkspaceDescription'
              : 'statusPreparingWorkspaceDescription',
        )
      case 'workspaceRequired':
        return oneDriveT(connectionMode === 'pending' ? 'workspaceChoiceDescription' : 'workspaceSwitchDescription')
      case 'connected': return oneDriveT('statusConnectedDescription')
      case 'disconnecting': return oneDriveT('statusDisconnectingDescription')
      case 'error': return error === ONE_DRIVE_CREDENTIAL_STORAGE_UNAVAILABLE
        ? oneDriveT('credentialStorageUnavailable')
        : syncErrorText(error) || oneDriveT('connectFailed')
    }
  }

  const canReopenLogin = Boolean(
    loginCode
    && (panelStatus === 'waitingAuthorization' || panelStatus === 'connecting' || panelStatus === 'error'),
  )
  const canChooseWorkspace = oneDriveConnected
    && connectionMode === 'pending'
    && (panelStatus === 'workspaceRequired' || panelStatus === 'error')
  const canPrepareWorkspace = oneDriveConnected
    && connectionMode === 'active'
    && !workspaceActive
    && (panelStatus === 'workspaceRequired' || panelStatus === 'error')

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3">
        <header className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-sm font-semibold">{oneDriveT('title')}</h3>
            <p className="text-sm text-muted-foreground">{oneDriveT('description')}</p>
          </div>
          <div className="shrink-0">
            <Badge variant={oneDriveConnected ? 'default' : 'secondary'}>
              {oneDriveConnected ? oneDriveT('connected') : oneDriveT('disconnected')}
            </Badge>
          </div>
        </header>
        <Alert variant={panelStatus === 'error' ? 'destructive' : 'default'}>
          {renderStatusIcon()}
          <AlertTitle>{getStatusTitle()}</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span role={panelStatus === 'error' ? 'alert' : 'status'} className="[overflow-wrap:anywhere]">{getStatusDescription()}</span>
            {panelStatus === 'error' && !canReopenLogin && !oneDriveConnected && (
              <Button variant="outline" className="min-h-11" disabled={Boolean(pendingAction) || switchPending}
                onClick={() => {
                  setError('')
                  setInitialized(false)
                  setCheckRevision(value => value + 1)
                }}>{mobileSync('check')}</Button>
            )}
            {canReopenLogin ? (
              <Button variant="outline" size="sm" onClick={() => void openLoginPage()}>
                <ExternalLink data-icon="inline-start" />
                {oneDriveT('openSignIn')}
              </Button>
            ) : null}
            {canPrepareWorkspace ? (
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(pendingAction) || switchBlockingWrites}
                onClick={() => void prepareConnectedWorkspace('resume')}
              >
                <FolderSync data-icon="inline-start" />
                {oneDriveT('prepareWorkspace')}
              </Button>
            ) : null}
            {canChooseWorkspace ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  size="sm"
                  disabled={Boolean(pendingAction) || switchBlockingWrites}
                  onClick={() => void prepareConnectedWorkspace('remote')}
                >
                  <CloudDownload data-icon="inline-start" />
                  {oneDriveT('useOneDriveWorkspace')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={Boolean(pendingAction) || switchBlockingWrites}
                  onClick={() => void prepareConnectedWorkspace('current')}
                >
                  <Copy data-icon="inline-start" />
                  {oneDriveT('copyCurrentWorkspace')}
                </Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
        <FieldGroup>
          {!ONE_DRIVE_CLIENT_ID && !oneDriveConnected ? (
              <Field data-invalid={Boolean(error && !clientId.trim())}>
                <FieldLabel htmlFor="one-drive-client-id">{oneDriveT('clientId')}</FieldLabel>
                <InputGroup className="h-11">
                  <InputGroupInput
                    id="one-drive-client-id"
                    value={clientId}
                    onChange={event => setClientId(event.target.value)}
                    placeholder={oneDriveT('clientIdPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={Boolean(error && !clientId.trim())}
                  />
                </InputGroup>
                <FieldDescription>{oneDriveT('clientIdDescription')}</FieldDescription>
              </Field>
          ) : null}

          <Field>
              <FieldLabel>{oneDriveT('folder')}</FieldLabel>
              <div className="flex min-w-0 gap-2">
                <InputGroup className="h-11 min-w-0 flex-1">
                  <InputGroupInput
                    readOnly
                    value={oneDriveConnected ? config.displayName || oneDriveT('folderValue') : ''}
                    placeholder={oneDriveT('notConnected')}
                    title={config.oneDriveRootWebUrl || oneDriveT('folderValue')}
                  />
                </InputGroup>
                {oneDriveConnected ? (
                  <Button
                    variant="outline"
                    disabled={Boolean(pendingAction) || switchBlockingWrites}
                    onClick={() => void disconnect()}
                  >
                    {pendingAction === 'disconnect' ? <Spinner data-icon="inline-start" /> : <LogOut data-icon="inline-start" />}
                    {oneDriveT('disconnect')}
                  </Button>
                ) : (
                  <Button disabled={Boolean(pendingAction) || switchPending || !clientId.trim()} onClick={() => void connect()}>
                    {pendingAction === 'oneDrive' ? <Spinner data-icon="inline-start" /> : <LogIn data-icon="inline-start" />}
                    {pendingAction === 'oneDrive' ? oneDriveT('connecting')
                      : panelStatus === 'signInRequired' ? oneDriveT('signInAgain') : oneDriveT('connect')}
                  </Button>
                )}
              </div>
              <FieldDescription>{oneDriveT('folderDescription')}</FieldDescription>
          </Field>

          {oneDriveConnected ? (
            <Field>
              <FieldLabel>{oneDriveT('workspace')}</FieldLabel>
              <InputGroup className="h-11">
                <InputGroupInput
                  readOnly
                  value={config.oneDriveWorkspacePath || ''}
                  placeholder={oneDriveT('workspaceNotReady')}
                  title={config.oneDriveWorkspacePath}
                />
              </InputGroup>
              <FieldDescription>{oneDriveT('workspaceDescription')}</FieldDescription>
            </Field>
          ) : null}

        </FieldGroup>
      </section>
    </div>
  )
}
