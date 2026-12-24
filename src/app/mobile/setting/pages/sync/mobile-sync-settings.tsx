'use client'

import { MobileLoading, MobileNotice, MobileState } from '@/app/mobile/components/mobile-feedback'
import { useSyncActivity } from '@/stores/sync-activity'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { supportsSelfHostedSync } from '@/lib/check'
import { Loader2, RefreshCcw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useState } from 'react'
import { platform } from '@tauri-apps/plugin-os'
import { Store } from '@tauri-apps/plugin-store'
import { GithubSync } from '@/app/core/setting/sync/github-sync'
import { GiteeSync } from '@/app/core/setting/sync/gitee-sync'
import { GitlabSync } from '@/app/core/setting/sync/gitlab-sync'
import { GiteaSync } from '@/app/core/setting/sync/gitea-sync'
import { S3Sync } from '@/app/core/setting/sync/s3-sync'
import { WebDAVSync } from '@/app/core/setting/sync/webdav-sync'
import { SelfHostedSync } from '@/app/core/setting/sync/self-hosted-sync'
import { PendingSelfHostedSetup } from '@/app/core/setting/sync/components/pending-self-hosted-setup'
import { UsePlatformButton } from '@/app/core/setting/sync/components/use-platform-button'
import { restorePlatformSwitchRecovery, showPlatformSwitchDetails, usePlatformSwitchStore, useSelfHostedSetupReturnStore } from '@/stores/sync-platform-switch'
import { WorkspaceRepoMapping } from '@/app/core/setting/sync/components/workspace-repo-mapping'
import { SyncSettingsView, type SyncScreen } from '@/app/core/setting/sync/components/sync-settings-view'
import { UnifiedSyncStatus } from '@/app/core/main/unified-sync-status'
import { Button } from '@/components/ui/button'
import { OneDriveCloudFolderSync } from '@/app/mobile/setting/pages/sync/android-cloud-folder-sync'
import { ICloudFolderSync } from '@/app/mobile/setting/pages/sync/ios-cloud-folder-sync'
import { useSyncProviderOptions } from '@/hooks/use-sync-provider-options'
import { usePendingSelfHostedSetup } from '@/hooks/use-pending-self-hosted-setup'
import { RepoNames, SyncStateEnum } from '@/lib/sync/github.types'
import { useSyncProviderCheck } from '@/hooks/use-sync-provider-check'
import type { SyncRepoPlatform, WorkspaceSyncRepos } from '@/lib/sync/workspace-repos'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import type { CloudFolderConfig, SyncPlatform, SyncProvider } from '@/types/sync'

function toSyncPlatform(platformName: SyncProvider): SyncPlatform {
  return platformName === 'iCloud' || platformName === 'oneDrive' ? 'cloudFolder' : platformName
}

function isRepoSyncPlatform(platformName: SyncProvider): platformName is SyncRepoPlatform {
  return platformName === 'github'
    || platformName === 'gitee'
    || platformName === 'gitlab'
    || platformName === 'gitea'
}

export function MobileSyncSettings({ selectedPlatform, onActivate, onSetupLater }: {
  selectedPlatform?: SyncProvider
  onActivate?: () => void
  onSetupLater?: () => void
} = {}) {
  const t = useTranslations()
  const settingsReady = useSettingsHydrationStore(state => state.status === 'ready')
  const pendingSetupProfileId = usePendingSelfHostedSetup(settingsReady)
  const setupReturnRequest = useSelfHostedSetupReturnStore(state => state.request)
  const currentPlatform = platform()
  const embedded = selectedPlatform !== undefined
  const offline = useSyncActivity(state => state.offline)
  const isIOS = currentPlatform === 'ios'
  const isAndroid = currentPlatform === 'android'
  const {
    primaryBackupMethod,
    workspacePath,
    workspaceHistory,
    setGithubCustomSyncRepo,
    setGiteeCustomSyncRepo,
    setGitlabCustomSyncRepo,
    setGiteaCustomSyncRepo,
  } = useSettingStore()
  const {
    syncRepoState,
    giteeSyncRepoState,
    gitlabSyncProjectState,
    giteaSyncRepoState,
    s3Connected,
    webdavConnected,
    cloudFolderConnected,
    selfHostedConnected,
    selfHostedServiceAvailable,
    providerChecks,
  } = useSyncStore()

  const [screen, setScreen] = useState<SyncScreen>('overview')
  const [settingsTab, setTab] = useState<SyncProvider>(primaryBackupMethod)
  const [activeCloudFolderProvider, setActiveCloudFolderProvider] = useState<'folder' | 'oneDrive' | null>(null)
  const activeProvider = primaryBackupMethod !== 'cloudFolder' ? primaryBackupMethod
    : isIOS && activeCloudFolderProvider !== 'oneDrive' ? 'iCloud' : 'oneDrive'
  const requestedTab = selectedPlatform ?? (screen === 'overview' ? activeProvider : settingsTab)
  const tab = requestedTab === 'selfHosted' && !supportsSelfHostedSync() ? 'local' : requestedTab
  const [isLoading, setIsLoading] = useState(!embedded)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [reposFailed, setReposFailed] = useState(false)
  const [reloadRepos, setReloadRepos] = useState(0)
  const [workspaceRepos, setWorkspaceRepos] = useState<Record<string, WorkspaceSyncRepos>>({})

  if (useInputsChanged([embedded, isLoading, setupReturnRequest], true)) {
    if (supportsSelfHostedSync() && !embedded && !isLoading && setupReturnRequest) {
      setTab('selfHosted')
      setScreen('connection')
    }
  }

  const providerOptions = useSyncProviderOptions(currentPlatform)

  const workspaceOptions = useMemo(
    () => Array.from(new Set([workspacePath, '', ...workspaceHistory])),
    [workspaceHistory, workspacePath],
  )

  useEffect(() => {
    let cancelled = false

    async function loadWorkspaceRepos() {
      const { getWorkspaceSyncRepos } = await import('@/lib/sync/workspace-repos')
      const entries = await Promise.all(workspaceOptions.map(async (path) => {
        return [path, await getWorkspaceSyncRepos(path)] as const
      }))
      if (!cancelled) {
        setWorkspaceRepos(Object.fromEntries(entries))
        setReposFailed(false)
      }
    }

    void loadWorkspaceRepos().catch(() => {
      if (!cancelled) setReposFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [workspaceOptions, reloadRepos])

  async function handleWorkspaceRepoChange(workspacePath: string, repoPlatform: SyncRepoPlatform, repo: string) {
    const setters: Record<SyncRepoPlatform, (value: string, targetWorkspacePath?: string) => Promise<void>> = {
      github: setGithubCustomSyncRepo,
      gitee: setGiteeCustomSyncRepo,
      gitlab: setGitlabCustomSyncRepo,
      gitea: setGiteaCustomSyncRepo,
    }

    await setters[repoPlatform](repo, workspacePath)
    setWorkspaceRepos(current => ({
      ...current,
      [workspacePath]: {
        ...current[workspacePath],
        [repoPlatform]: repo,
      },
    }))
  }

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    async function loadPrimaryBackupMethod() {
      try {
        await restorePlatformSwitchRecovery()
        const store = await Store.load('store.json')
        const savedMethod = await store.get<SyncPlatform>('primaryBackupMethod')
        // The connection form closes after activation, so keep the overview in sync independently.
        const updateCloudService = (config?: CloudFolderConfig) => {
          if (!cancelled) setActiveCloudFolderProvider(config?.path ? config.provider === 'oneDrive' ? 'oneDrive' : 'folder' : null)
        }
        const stop = await store.onKeyChange<CloudFolderConfig>('cloudFolderSyncConfig', updateCloudService)
        if (cancelled) return stop()
        unlisten = stop
        const cloudFolderConfig = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (cancelled) return
        updateCloudService(cloudFolderConfig)
        if (!embedded && savedMethod) {
          const selected = usePlatformSwitchStore.getState().platform || savedMethod
          const nextTab: SyncProvider = selected !== 'cloudFolder'
            ? selected
            : isIOS
              ? cloudFolderConfig?.provider === 'oneDrive' ? 'oneDrive' : 'iCloud'
              : isAndroid
                ? 'oneDrive'
                : 'github'
          setTab(nextTab)
          setScreen(selected === savedMethod ? 'overview' : 'connection')
        }
      } catch {
        if (!cancelled) setLoadFailed(true)
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    void loadPrimaryBackupMethod()
    return () => { cancelled = true; unlisten?.() }
  }, [embedded, isAndroid, isIOS, reload])

  const selectedSyncPlatform = toSyncPlatform(tab)
  // Cloud-folder panels verify their own provider (iCloud or OneDrive).
  const { checking, checkFailed: probeFailed, hasToken, accountVerified, accountFailure, isRepository, recheck } = useSyncProviderCheck(
    selectedSyncPlatform, settingsReady && !isLoading && !loadFailed && selectedSyncPlatform !== 'cloudFolder',
  )

  const needsProgress = usePlatformSwitchStore(state => Boolean(state.platform && (state.step !== 'completed' || state.skipped || state.ignoredFiles.length || state.recovered)))
  const configurationLocked = usePlatformSwitchStore(state => Boolean(state.platform && !['completed', 'error', 'cancelled'].includes(state.step)))
  const hasDraft = useSyncStore(state => Boolean(state.connectionDrafts[selectedSyncPlatform]))
  const canCheck = !hasDraft && selectedSyncPlatform !== 'local' && selectedSyncPlatform !== 'cloudFolder'
  const activeLabel = providerOptions.find(option => option.value === activeProvider)?.label
  const completed = usePlatformSwitchStore(state => state.step === 'completed' && !state.skipped ? state.platform : null)
  const finishedNow = useInputsChanged([completed])
  if ((useInputsChanged([primaryBackupMethod]) || (finishedNow && completed))
    && !embedded && !isLoading && !configurationLocked && !setupReturnRequest) {
    setScreen('overview')
  }

  function navigate(next: SyncScreen, provider: SyncProvider) {
    setTab(provider)
    setScreen(next)
  }

  function showConfiguration() {
    navigate('connection', setupReturnRequest && supportsSelfHostedSync() ? 'selfHosted' : activeProvider)
  }

  const currentSyncState = getCurrentSyncState(selectedSyncPlatform)
  const checkFailed = probeFailed && (isRepository || currentSyncState !== SyncStateEnum.success)
  const waiting = checking || currentSyncState === SyncStateEnum.checking || currentSyncState === SyncStateEnum.creating
  const isFileAutoSyncDisabled = hasDraft || !settingsReady || waiting || checkFailed
    || currentSyncState !== SyncStateEnum.success || (isRepository && !accountVerified)

  function getCurrentSyncState(platform: SyncPlatform) {
    if (providerChecks[platform] === 'checking') return SyncStateEnum.checking
    switch (platform) {
      case 'local':
        return SyncStateEnum.success
      case 'github':
        return syncRepoState
      case 'gitee':
        return giteeSyncRepoState
      case 'gitlab':
        return gitlabSyncProjectState
      case 'gitea':
        return giteaSyncRepoState
      case 's3':
        return s3Connected ? SyncStateEnum.success : SyncStateEnum.fail
      case 'webdav':
        return webdavConnected ? SyncStateEnum.success : SyncStateEnum.fail
      case 'cloudFolder':
        return cloudFolderConnected
          && ((tab === 'oneDrive' && activeCloudFolderProvider === 'oneDrive')
            || (tab === 'iCloud' && activeCloudFolderProvider === 'folder'))
          ? SyncStateEnum.success
          : SyncStateEnum.fail
      case 'selfHosted':
        return selfHostedConnected && selfHostedServiceAvailable !== false ? SyncStateEnum.success : SyncStateEnum.fail
      default:
        return syncRepoState
    }
  }

  function renderSyncContent() {
    switch (tab) {
      case 'local':
        return (
          <p className="text-sm leading-relaxed text-muted-foreground">{t('settings.sync.local.description')}</p>
        )
      case 'github':
        return <GithubSync />
      case 'gitee':
        return <GiteeSync />
      case 'gitlab':
        return <GitlabSync />
      case 'gitea':
        return <GiteaSync />
      case 's3':
        return <S3Sync />
      case 'webdav':
        return <WebDAVSync />
      case 'selfHosted':
        return <SelfHostedSync onSetupLater={onSetupLater} />
      case 'iCloud':
        return isIOS
          ? <ICloudFolderSync onActiveProviderChange={setActiveCloudFolderProvider} />
          : <GithubSync />
      case 'oneDrive':
      case 'cloudFolder':
        return isIOS || isAndroid
          ? <OneDriveCloudFolderSync onActiveProviderChange={setActiveCloudFolderProvider} />
          : <GithubSync />
      default:
        return <GithubSync />
    }
  }

  if (loadFailed) {
    return <MobileState kind="error" title={t('syncOverview.mobile.loadFailed')} onAction={() => {
      setLoadFailed(false)
      setIsLoading(true)
      setReload(value => value + 1)
    }} />
  }

  if (isLoading) return <MobileLoading layout="files" />

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!embedded && needsProgress && <Button type="button" variant="outline" onClick={showPlatformSwitchDetails} className="min-h-11">
        {configurationLocked && <Loader2 className="size-4 animate-spin" />}
        {t('settings.sync.switchPlan.viewProgress')}
      </Button>}
      {!embedded && pendingSetupProfileId && <PendingSelfHostedSetup profileId={pendingSetupProfileId} />}
      <SyncSettingsView
        screen={embedded ? 'connection' : screen}
        current={activeProvider}
        selected={tab}
        options={providerOptions}
        embedded={embedded}
        locked={configurationLocked}
        navigate={navigate}
        connectionForm={renderSyncContent()}
        connectionState={!settingsReady || hasDraft || checkFailed ? SyncStateEnum.fail
          : checking ? SyncStateEnum.checking : currentSyncState}
        hasToken={hasToken}
        accountVerified={accountVerified}
        accountFailure={accountFailure}
        recheck={recheck}
        repositoryError={reposFailed}
        status={<UnifiedSyncStatus mobile onConfigure={showConfiguration} mobileProviderLabel={activeLabel} />}
        connectionStatus={canCheck && <Button type="button" variant="ghost" size="sm"
          className="h-auto min-h-11 max-w-full whitespace-normal text-xs text-muted-foreground" disabled={waiting || !settingsReady}
          onClick={recheck}>
          {waiting ? <Loader2 className="animate-spin" /> : <RefreshCcw />}
          {waiting ? t('syncOverview.checking') : offline && isFileAutoSyncDisabled ? t('mobileFeedback.offlineTransfer')
            : !isFileAutoSyncDisabled ? t(tab === 'selfHosted' ? 'settings.sync.selfHosted.authorized' : 'settings.sync.status.verified')
            : checkFailed || accountFailure ? t('settings.sync.status.failed')
            : accountVerified ? t('settings.sync.services.accountVerified')
            : t(hasToken || tab === activeProvider ? 'settings.sync.status.disconnected' : 'settings.sync.services.verify')}
          <span className="sr-only">{checkFailed ? t('syncOverview.retry') : t('syncOverview.mobile.check')}</span>
        </Button>}
        start={selectedSyncPlatform !== primaryBackupMethod && (!embedded || tab !== 'oneDrive')
          && !(tab === 'selfHosted' && pendingSetupProfileId) && (
            <UsePlatformButton platform={selectedSyncPlatform} onActivate={onActivate} disabled={isFileAutoSyncDisabled} />
          )}
      >
        {isRepoSyncPlatform(tab) && reposFailed && (
          <MobileNotice title={t('syncOverview.mobile.reposFailed')} onRetry={() => setReloadRepos(value => value + 1)} />
        )}
        {isRepoSyncPlatform(tab) && !reposFailed ? (
          <WorkspaceRepoMapping
            platform={tab}
            workspaceOptions={workspaceOptions}
            currentWorkspacePath={workspacePath}
            workspaceRepos={workspaceRepos}
            defaultRepoName={RepoNames.sync}
            onRepoChange={(targetWorkspacePath, repo) => handleWorkspaceRepoChange(targetWorkspacePath, tab, repo)}
          />
        ) : null}
      </SyncSettingsView>
    </div>
  )
}
