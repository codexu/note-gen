'use client'

import { MobileLoading, MobileNotice, MobileState } from '@/app/mobile/components/mobile-feedback'
import { useSyncActivity } from '@/stores/sync-activity'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { supportsSelfHostedSync } from '@/lib/check'
import { FileDown, Loader2, RefreshCcw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import { confirm } from '@tauri-apps/plugin-dialog'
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
import { restorePlatformSwitchRecovery, usePlatformSwitchStore, useSelfHostedSetupReturnStore } from '@/stores/sync-platform-switch'
import { WorkspaceRepoMapping } from '@/app/core/setting/sync/components/workspace-repo-mapping'
import { DataSyncOverview } from '@/app/core/setting/sync/components/data-sync-overview'
import { UnifiedSyncStatus } from '@/app/core/main/unified-sync-status'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Button } from '@/components/ui/button'
import { OneDriveCloudFolderSync } from '@/app/mobile/setting/pages/sync/android-cloud-folder-sync'
import { ICloudFolderSync } from '@/app/mobile/setting/pages/sync/ios-cloud-folder-sync'
import { RecordSyncStatusBanner } from '@/components/record-sync-status-banner'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useSyncProviderOptions } from '@/hooks/use-sync-provider-options'
import { usePendingSelfHostedSetup } from '@/hooks/use-pending-self-hosted-setup'
import { RepoNames, SyncStateEnum } from '@/lib/sync/github.types'
import { checkSyncProviderStatus } from '@/lib/sync/provider-status'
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
    autoSync,
    setAutoSync,
    autoRecordSyncEnabled,
    setAutoRecordSyncEnabled,
    autoSettingsSyncEnabled,
    setAutoSettingsSyncEnabled,
    autoConversationSyncEnabled,
    setAutoConversationSyncEnabled,
    excludeSensitiveConfig,
    setExcludeSensitiveConfig,
    autoPullOnOpen,
    setAutoPullOnOpen,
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

  const [settingsTab, setTab] = useState<SyncProvider>(primaryBackupMethod)
  const requestedTab = selectedPlatform ?? settingsTab
  const tab = requestedTab === 'selfHosted' && !supportsSelfHostedSync() ? 'local' : requestedTab
  const [isLoading, setIsLoading] = useState(!embedded)
  const [activeCloudFolderProvider, setActiveCloudFolderProvider] = useState<'folder' | 'oneDrive' | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [reposFailed, setReposFailed] = useState(false)
  const [reloadRepos, setReloadRepos] = useState(0)
  const [checkRevision, setCheckRevision] = useState(0)
  const [checking, setChecking] = useState(false)
  const [checkFailed, setCheckFailed] = useState(false)
  const platformSection = useRef<HTMLElement>(null)
  const [workspaceRepos, setWorkspaceRepos] = useState<Record<string, WorkspaceSyncRepos>>({})
  const selectedTabRef = useRef(tab)
  useLayoutEffect(() => {
    selectedTabRef.current = tab
  })

  if (useInputsChanged([embedded, isLoading, setupReturnRequest], true)) {
    if (supportsSelfHostedSync() && !embedded && !isLoading && setupReturnRequest) setTab('selfHosted')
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
    async function loadPrimaryBackupMethod() {
      try {
        await restorePlatformSwitchRecovery()
        const store = await Store.load('store.json')
        const savedMethod = await store.get<SyncPlatform>('primaryBackupMethod')
        const cloudFolderConfig = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (cancelled) return
        setActiveCloudFolderProvider(
          cloudFolderConfig?.path
            ? cloudFolderConfig.provider === 'oneDrive' ? 'oneDrive' : 'folder'
            : null,
        )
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
        }
      } catch {
        if (!cancelled) setLoadFailed(true)
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    void loadPrimaryBackupMethod()
    return () => { cancelled = true }
  }, [embedded, isAndroid, isIOS, reload])

  const selectedSyncPlatform = toSyncPlatform(tab)

  useEffect(() => {
    if (!settingsReady || isLoading || loadFailed || selectedSyncPlatform === 'local') return
    // The iCloud and OneDrive panels restore and check their own matching
    // provider. A generic cloud-folder check could probe the other service.
    if (selectedSyncPlatform === 'cloudFolder') return
    let active = true
    const isActive = () => active
      && selectedTabRef.current === tab
      && useSettingsHydrationStore.getState().status === 'ready'
      && useSettingStore.getState().workspacePath === workspacePath
    void checkSyncProviderStatus(selectedSyncPlatform, { isActive }).catch(() => {
      // A store read can fail before the provider check even starts.
      if (isActive()) setCheckFailed(true)
    }).finally(() => {
      if (isActive()) setChecking(false)
    })
    return () => { active = false }
  }, [isLoading, loadFailed, selectedSyncPlatform, settingsReady, tab, workspacePath, checkRevision])

  const canCheck = selectedSyncPlatform !== 'local' && selectedSyncPlatform !== 'cloudFolder'
  if (useInputsChanged([isLoading, loadFailed, settingsReady, tab, workspacePath, checkRevision], true)) {
    setCheckFailed(false)
    setChecking(canCheck && settingsReady && !isLoading && !loadFailed)
  }
  const activeProvider = primaryBackupMethod !== 'cloudFolder' ? primaryBackupMethod
    : isIOS && activeCloudFolderProvider !== 'oneDrive' ? 'iCloud' : 'oneDrive'
  const activeLabel = providerOptions.find(option => option.value === activeProvider)?.label
  const showPreferences = (embedded || tab === activeProvider) && tab !== 'local' && tab !== 'selfHosted'

  function showConfiguration() {
    const target = usePlatformSwitchStore.getState().platform
    const pending = useSelfHostedSetupReturnStore.getState().request
    if (pending && supportsSelfHostedSync()) setTab('selfHosted')
    else if (target === 'cloudFolder') setTab(isIOS && activeCloudFolderProvider !== 'oneDrive' ? 'iCloud' : 'oneDrive')
    else if (target || primaryBackupMethod !== 'local') setTab(target || activeProvider)
    platformSection.current?.scrollIntoView({ block: 'start' })
  }

  const currentSyncState = getCurrentSyncState(selectedSyncPlatform)
  const waiting = checking || currentSyncState === SyncStateEnum.checking || currentSyncState === SyncStateEnum.creating
  if (useInputsChanged([currentSyncState, providerChecks[selectedSyncPlatform]]) && currentSyncState === SyncStateEnum.success) {
    setCheckFailed(false)
  }
  const isFileAutoSyncDisabled = !settingsReady || waiting || checkFailed || currentSyncState !== SyncStateEnum.success
  const isCloudFolderTab = selectedSyncPlatform === 'cloudFolder'
  const supportsCloudFolderFileSync = tab === 'oneDrive'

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

  function handleTabChange(value: string) {
    const nextTab = value as SyncProvider
    setTab(nextTab)
  }

  async function handleExcludeSensitiveConfigChange(checked: boolean) {
    if (!checked) {
      const accepted = await confirm(t('settings.sync.autoDataSyncPrivacyDisableConfirm'), {
        title: t('settings.sync.autoDataSyncPrivacyTitle'),
        kind: 'warning',
      })
      if (!accepted) return
    }

    await setExcludeSensitiveConfig(checked)
  }

  function renderSyncContent() {
    switch (tab) {
      case 'local':
        return (
          <Item variant="outline">
            <ItemContent>
              <ItemTitle>{t('settings.sync.local.title')}</ItemTitle>
              <ItemDescription>{t('settings.sync.local.description')}</ItemDescription>
            </ItemContent>
          </Item>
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
    <div className="flex flex-col gap-6">
      {!embedded && <UnifiedSyncStatus mobile onConfigure={showConfiguration} mobileProviderLabel={activeLabel} />}
      {!embedded && pendingSetupProfileId && <PendingSelfHostedSetup profileId={pendingSetupProfileId} />}
      <section ref={platformSection} className="flex scroll-mt-3 flex-col gap-3">
        {!embedded && <h2 className="text-sm font-semibold">{t('settings.sync.platformSettings')}</h2>}
        <div className={embedded ? 'contents' : 'mobile-settings-panel flex flex-col gap-3'}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!embedded && <div className="min-w-0 flex-[1_1_10rem]">
              <ResponsiveSelect
                title={t('settings.sync.selectPlatform')}
                value={tab}
                onValueChange={handleTabChange}
                placeholder={t('settings.sync.selectPlatform')}
                className="h-11"
                options={[...providerOptions].sort((first, second) =>
                  Number(second.value === activeProvider) - Number(first.value === activeProvider)).map(option => ({
                  ...option,
                  group: t(option.value === activeProvider ? 'syncOverview.mobile.active' : 'syncOverview.mobile.others'),
                }))}
              />
            </div>}
            {!(isCloudFolderTab && primaryBackupMethod === 'cloudFolder' && tab !== activeProvider)
              && (!embedded || tab !== 'oneDrive') && !(tab === 'selfHosted' && pendingSetupProfileId) && <div className="min-w-0 max-w-full [&>button]:h-auto [&>button]:min-h-11 [&>button]:w-full [&>button]:whitespace-normal sm:[&>button]:w-auto">
              <UsePlatformButton
                platform={selectedSyncPlatform}
                onActivate={onActivate}
                disabled={isFileAutoSyncDisabled}
              />
            </div>}
          </div>
          {!embedded && tab !== activeProvider && activeLabel && (
            <p className="text-sm leading-relaxed text-muted-foreground">{t('syncOverview.mobile.viewing', { name: activeLabel })}</p>
          )}
          {canCheck && <div className="flex items-center gap-3 rounded-xl bg-muted/60 px-3 py-1">
            <div role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm">
              {waiting && <Loader2 className="size-4 shrink-0 animate-spin" />}
              {waiting ? t('syncOverview.checking') : offline && isFileAutoSyncDisabled ? t('mobileFeedback.offlineTransfer')
                : !isFileAutoSyncDisabled
                ? t('syncOverview.mobile.connected') : t('syncOverview.mobile.unverified')}
            </div>
            <Button variant="ghost" size="sm" className="min-h-11" disabled={waiting || !settingsReady}
              onClick={() => setCheckRevision(value => value + 1)}>
              {checkFailed ? t('syncOverview.retry') : t('syncOverview.mobile.check')}
            </Button>
          </div>}
        </div>
        {renderSyncContent()}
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
      </section>

      {tab === 'selfHosted' && <Alert>
        <RefreshCcw />
        <AlertTitle>{t('settings.sync.selfHosted.automaticSyncTitle')}</AlertTitle>
        <AlertDescription>{t('settings.sync.selfHosted.automaticSyncDescription')}</AlertDescription>
      </Alert>}

      {showPreferences ? <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t('settings.sync.noteSettings')}</h2>

        <ItemGroup>
          <Item variant="outline">
            <ItemMedia variant="icon"><RefreshCcw className="size-4" /></ItemMedia>
            <ItemContent>
              <ItemTitle>{t('settings.sync.autoSync')}</ItemTitle>
              <ItemDescription>{t('settings.sync.autoSyncDesc')}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <ResponsiveSelect
                title={t('settings.sync.autoSync')}
                value={autoSync}
                onValueChange={(value) => setAutoSync(value)}
                disabled={isFileAutoSyncDisabled || (isCloudFolderTab && !supportsCloudFolderFileSync)}
                className="min-w-32"
                placeholder={t('settings.sync.autoSyncOptions.placeholder')}
                options={[
                  { value: 'disabled', label: t('settings.sync.autoSyncOptions.disabled') },
                  { value: '2', label: t('settings.sync.autoSyncOptions.2s') },
                  { value: '3', label: t('settings.sync.autoSyncOptions.3s') },
                  { value: '5', label: t('settings.sync.autoSyncOptions.5s') },
                  { value: '10', label: t('settings.sync.autoSyncOptions.10s') },
                  { value: '20', label: t('settings.sync.autoSyncOptions.20s') },
                  { value: '30', label: t('settings.sync.autoSyncOptions.30s') },
                  { value: '60', label: t('settings.sync.autoSyncOptions.1m') },
                  { value: '120', label: t('settings.sync.autoSyncOptions.2m') },
                ]}
              />
            </ItemActions>
          </Item>

          <Item variant="outline">
            <ItemMedia variant="icon"><FileDown className="size-4" /></ItemMedia>
            <ItemContent>
              <ItemTitle>{t('settings.sync.autoPullOnOpen')}</ItemTitle>
              <ItemDescription>{t('settings.sync.autoPullOnOpenDesc')}</ItemDescription>
            </ItemContent>
            <ItemActions className="mobile-setting-inline-action">
              <Switch
                aria-label={t('settings.sync.autoPullOnOpen')}
                checked={autoPullOnOpen}
                onCheckedChange={setAutoPullOnOpen}
                disabled={isFileAutoSyncDisabled || (isCloudFolderTab && !supportsCloudFolderFileSync)}
              />
            </ItemActions>
          </Item>
        </ItemGroup>
      </section> : null}

      {showPreferences && <DataSyncOverview
        mobile
        autoRecordSyncEnabled={autoRecordSyncEnabled}
        autoSettingsSyncEnabled={autoSettingsSyncEnabled}
        autoConversationSyncEnabled={autoConversationSyncEnabled}
        excludeSensitiveConfig={excludeSensitiveConfig}
        onRecordSyncChange={setAutoRecordSyncEnabled}
        onSettingsSyncChange={setAutoSettingsSyncEnabled}
        onConversationSyncChange={setAutoConversationSyncEnabled}
        onSensitiveConfigChange={handleExcludeSensitiveConfigChange}
      />}
      {showPreferences && autoRecordSyncEnabled ? <RecordSyncStatusBanner showWaitingProvider /> : null}
    </div>
  )
}
