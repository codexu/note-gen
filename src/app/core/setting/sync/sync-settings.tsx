'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { supportsSelfHostedSync } from '@/lib/check'
import { Store } from '@tauri-apps/plugin-store'
import { Loader2, RefreshCcw } from 'lucide-react'
import { useSyncProviderOptions } from '@/hooks/use-sync-provider-options'
import { SyncSettingsView, type SyncScreen } from './components/sync-settings-view'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'

import { UnifiedSyncStatus } from '@/app/core/main/unified-sync-status'
import { Button } from '@/components/ui/button'
import { GiteeSync } from './gitee-sync'
import { GiteaSync } from './gitea-sync'
import { GithubSync } from './github-sync'
import { GitlabSync } from './gitlab-sync'
import { S3Sync } from './s3-sync'
import { WebDAVSync } from './webdav-sync'
import { CloudFolderSync } from './cloud-folder-sync'
import { SelfHostedSync } from './self-hosted-sync'
import { PendingSelfHostedSetup } from './components/pending-self-hosted-setup'
import { UsePlatformButton } from './components/use-platform-button'
import { restorePlatformSwitchRecovery, showPlatformSwitchDetails, usePlatformSwitchStore, useSelfHostedSetupReturnStore } from '@/stores/sync-platform-switch'
import { WorkspaceRepoMapping } from './components/workspace-repo-mapping'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { RepoNames, SyncStateEnum } from '@/lib/sync/github.types'
import { useSyncProviderCheck } from '@/hooks/use-sync-provider-check'
import { usePendingSelfHostedSetup } from '@/hooks/use-pending-self-hosted-setup'
import type { SyncRepoPlatform, WorkspaceSyncRepos } from '@/lib/sync/workspace-repos'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import type { SyncPlatform, SyncProvider } from '@/types/sync'

export function SyncSettings({ selectedPlatform, onActivate, onSetupLater }: {
  selectedPlatform?: SyncPlatform
  onActivate?: () => void
  onSetupLater?: () => void
} = {}) {
  const t = useTranslations()
  const pathname = usePathname()
  const syncSettingsOpen = useSettingsDialogStore(state => state.open && state.activeSection === 'sync')
  const embedded = selectedPlatform !== undefined
  const active = embedded || syncSettingsOpen || pathname === '/core/setting/sync'
  const settingsReady = useSettingsHydrationStore(state => state.status === 'ready')
  const pendingSetupProfileId = usePendingSelfHostedSetup(active && settingsReady)
  const setupReturnRequest = useSelfHostedSetupReturnStore(state => state.request)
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
    providerChecks,
    connectionDrafts,
  } = useSyncStore()

  const [settingsPlatform, setPlatform] = useState<SyncPlatform>(primaryBackupMethod)
  const [screen, setScreen] = useState<SyncScreen>('overview')
  const requestedPlatform = selectedPlatform ?? (screen === 'overview' ? primaryBackupMethod : settingsPlatform)
  const platform = requestedPlatform === 'selfHosted' && !supportsSelfHostedSync() ? 'local' : requestedPlatform
  const providerOptions = useSyncProviderOptions()
  const navigate = useCallback((next: SyncScreen, provider: SyncProvider) => {
    if (provider === 'iCloud' || provider === 'oneDrive') return
    setPlatform(provider)
    setScreen(next)
  }, [])
  const activeSwitch = usePlatformSwitchStore(state => state.step === 'completed' ? null : state.platform)
  const completedSwitch = usePlatformSwitchStore(state => state.step === 'completed' && !state.skipped ? state.platform : null)
  const configureCurrent = useCallback(() => {
    navigate('connection', primaryBackupMethod)
  }, [navigate, primaryBackupMethod])
  const needsProgress = usePlatformSwitchStore(state => Boolean(state.platform && (state.step !== 'completed' || state.skipped || state.ignoredFiles.length || state.recovered)))
  const configurationLocked = usePlatformSwitchStore(state => Boolean(state.platform && !['completed', 'error', 'cancelled'].includes(state.step)))
  const completedNow = useInputsChanged([completedSwitch])
  if ((useInputsChanged([primaryBackupMethod, active], true) || (completedNow && completedSwitch)) && !embedded && active && !activeSwitch) {
    setScreen('overview')
  }
  const [isLoading, setIsLoading] = useState(!embedded)
  const [workspaceRepos, setWorkspaceRepos] = useState<Record<string, WorkspaceSyncRepos>>({})

  if (useInputsChanged([active, embedded, isLoading, selectedPlatform, setupReturnRequest], true) && active && !isLoading && setupReturnRequest && (!embedded || selectedPlatform === 'selfHosted')) {
    if (!embedded) setPlatform('selfHosted')
    setScreen('connection')
  }

  const workspaceOptions = useMemo(
    () => Array.from(new Set([workspacePath, '', ...workspaceHistory])),
    [workspaceHistory, workspacePath],
  )
  const workspaceReposLoaded = workspaceOptions.every(path => workspaceRepos[path] !== undefined)

  useEffect(() => {
    let cancelled = false

    async function loadWorkspaceRepos() {
      const { getWorkspaceSyncRepos } = await import('@/lib/sync/workspace-repos')
      const entries = await Promise.all(workspaceOptions.map(async (path) => {
        return [path, await getWorkspaceSyncRepos(path)] as const
      }))
      if (!cancelled) setWorkspaceRepos(Object.fromEntries(entries))
    }

    void loadWorkspaceRepos()
    return () => {
      cancelled = true
    }
  }, [workspaceOptions])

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
    if (embedded) return
    async function loadPrimaryBackupMethod() {
      try {
        await restorePlatformSwitchRecovery()
        const store = await Store.load('store.json')
        const savedMethod = await store.get<SyncPlatform>('primaryBackupMethod')
        if (savedMethod) {
          const target = usePlatformSwitchStore.getState().platform || savedMethod
          setPlatform(target)
          setScreen(target === savedMethod ? 'overview' : 'connection')
        }
      } catch (error) {
        console.error('Failed to load primary backup method:', error)
      } finally {
        setIsLoading(false)
      }
    }

    void loadPrimaryBackupMethod()
  }, [embedded])

  const { checking, hasToken, accountVerified, accountFailure, isRepository, recheck } = useSyncProviderCheck(
    platform, active && !isLoading && settingsReady,
  )

  function getSyncState(targetPlatform: SyncPlatform) {
    if (connectionDrafts[targetPlatform]) return SyncStateEnum.fail
    if (checking || providerChecks[targetPlatform] === 'checking') return SyncStateEnum.checking
    if (isRepository && !accountVerified) return SyncStateEnum.fail

    switch (targetPlatform) {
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
        return cloudFolderConnected ? SyncStateEnum.success : SyncStateEnum.fail
      case 'selfHosted':
        return selfHostedConnected ? SyncStateEnum.success : SyncStateEnum.fail
    }
  }

  const currentSyncState = getSyncState(platform)
  const isAutoSyncDisabled = currentSyncState !== SyncStateEnum.success
  const currentPlatformName = providerOptions.find(option => option.value === platform)?.label ?? platform

  function renderSyncContent() {
    if (isLoading || !settingsReady) return null
    switch (platform) {
      case 'local':
        return (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t(primaryBackupMethod === 'local' ? 'settings.sync.firstConnection' : 'settings.sync.local.description')}
          </p>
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
      case 'cloudFolder':
        return <CloudFolderSync />
      case 'selfHosted':
        return <SelfHostedSync active={active && (embedded || screen === 'connection')} onSetupLater={onSetupLater} />
    }
  }

  function renderStatusBadge(state: SyncStateEnum) {
    const isChecking = state === SyncStateEnum.checking || state === SyncStateEnum.creating
    const label = state === SyncStateEnum.success
      ? t(platform === 'selfHosted' ? 'settings.sync.selfHosted.authorized' : 'settings.sync.status.verified')
      : state === SyncStateEnum.checking
        ? t('settings.sync.checking')
        : state === SyncStateEnum.creating
          ? t('settings.sync.creating')
          : accountFailure ? t('settings.sync.status.failed')
          : accountVerified ? t('settings.sync.services.accountVerified')
          : t(hasToken || platform === primaryBackupMethod ? 'settings.sync.status.disconnected' : 'settings.sync.services.verify')
    const refreshHint = t('settings.sync.workspaceConnection.platformRefreshHint')

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            asChild
            variant={state === SyncStateEnum.success ? 'ghost' : isChecking ? 'secondary' : 'outline'}
          >
            <button
              type="button"
              className={cn(
                'cursor-pointer disabled:cursor-wait disabled:opacity-70',
                state === SyncStateEnum.success && 'text-muted-foreground',
                !isChecking && 'hover:bg-muted'
              )}
              disabled={isChecking || Boolean(connectionDrafts[platform])}
              aria-label={`${currentPlatformName}: ${label}. ${refreshHint}`}
              onClick={recheck}
            >
              {isChecking ? (
                <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCcw data-icon="inline-start" aria-hidden="true" />
              )}
              {label}
            </button>
          </Badge>
        </TooltipTrigger>
        <TooltipContent>{refreshHint}</TooltipContent>
      </Tooltip>
    )
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!embedded && needsProgress && <Button type="button" variant="outline" onClick={showPlatformSwitchDetails}>
        {configurationLocked && <Loader2 className="size-4 animate-spin" />}
        {t('settings.sync.switchPlan.viewProgress')}
      </Button>}
      {!embedded && pendingSetupProfileId && <PendingSelfHostedSetup profileId={pendingSetupProfileId} />}
      <SyncSettingsView
        screen={embedded ? 'connection' : screen}
        current={primaryBackupMethod}
        selected={platform}
        options={providerOptions}
        embedded={embedded}
        locked={configurationLocked}
        navigate={navigate}
        connectionForm={renderSyncContent()}
        connectionState={settingsReady ? currentSyncState : SyncStateEnum.fail}
        hasToken={hasToken}
        accountVerified={accountVerified}
        accountFailure={accountFailure}
        recheck={recheck}
        status={<UnifiedSyncStatus onConfigure={configureCurrent} />}
        connectionStatus={platform !== 'local' && !connectionDrafts[platform] && renderStatusBadge(currentSyncState)}
        start={!(platform === 'selfHosted' && pendingSetupProfileId) && platform !== primaryBackupMethod && (
          <UsePlatformButton platform={platform} onActivate={onActivate} disabled={!settingsReady || isAutoSyncDisabled} />
        )}
      >
        {platform !== 'local' && platform !== 's3' && platform !== 'webdav' && platform !== 'cloudFolder' && platform !== 'selfHosted' ? (
          workspaceReposLoaded ? <WorkspaceRepoMapping
            active={active}
            platform={platform}
            workspaceOptions={workspaceOptions}
            currentWorkspacePath={workspacePath}
            workspaceRepos={workspaceRepos}
            defaultRepoName={RepoNames.sync}
            onRepoChange={(targetWorkspacePath, repo) => handleWorkspaceRepoChange(targetWorkspacePath, platform, repo)}
          /> : <div data-sync-step-state="checking" className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t('settings.sync.checking')}
          </div>
        ) : null}
      </SyncSettingsView>
    </div>
  )
}
