'use client'

import { captureBackPreview } from '../../components/back-preview'
import { useMobileNavigation } from '../../components/mobile-navigation'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { Store } from '@tauri-apps/plugin-store'
import { openUrl } from '@tauri-apps/plugin-opener'
import { platform } from '@tauri-apps/plugin-os'

import { ActivityHeatmap } from '@/components/activity/activity-heatmap'
import { UnifiedSyncStatus } from '@/app/core/main/unified-sync-status'
import { PendingSelfHostedSetup } from '@/app/core/setting/sync/components/pending-self-hosted-setup'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { usePendingSelfHostedSetup } from '@/hooks/use-pending-self-hosted-setup'
import { useActivityData } from '@/components/activity/use-activity-data'
import { buildActivityHeatmap } from '@/lib/activity/aggregate'
import type { ActivityDaySummary } from '@/lib/activity/types'
import { SyncStateEnum, type UserInfo } from '@/lib/sync/github.types'
import { getOptionalSyncRepoName } from '@/lib/sync/repo-utils'
import { getGiteaConnection } from '@/lib/sync/gitea-connection'
import { testS3Connection } from '@/lib/sync/s3'
import { testWebDAVConnection } from '@/lib/sync/webdav'
import { testCloudFolderConnection } from '@/lib/sync/cloud-folder'
import type { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'
import useSettingStore, { useSettingsHydrationStore } from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import { cn } from '@/lib/utils'
import { MobileMeActivityDrawer } from './mobile-me-activity-drawer'
import { buildProfileCardData, getBackupProviderName, getCurrentActivityStreak, getCurrentWeekActivityCount } from './mobile-me-helpers'
import { MobileMeProfileCard } from './mobile-me-profile-card'
import { MobileUpdateSettings } from './mobile-update-settings'
import { SettingTab } from './setting-tab'

const MOBILE_HEATMAP_WEEKS = 16
// Scroll events stay in memory. The activity and settings panes have different heights.
const panePositions = new Map<string, number>()
let returnSection = 'activity'

export function MobileMePage({
  embedded = false,
  settled = true,
  settingsSearchHost,
  restoring = false,
  onNavigate,
  onDismiss,
}: {
  embedded?: boolean
  settled?: boolean
  settingsSearchHost?: HTMLElement | null
  restoring?: boolean
  onNavigate?: () => void
  onDismiss?: () => void
}) {
  const tActivity = useTranslations('activity')
  const tMe = useTranslations('mobile.me')
  const tSync = useTranslations('settings.sync')
  const router = useRouter()
  const { settingsPreview, setSettingsPreview } = useMobileNavigation()

  const { data: activityData, selectedDay, setSelectedDay, loading, refreshActivity } = useActivityData(true, settled)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [cloudFolderProvider, setCloudFolderProvider] = useState<CloudFolderConfig['provider']>()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [section, setSection] = useState(() => restoring || (!embedded && settingsPreview) ? returnSection : 'activity')
  const paneKey = (embedded ? 'drawer:' : 'page:') + section
  const hydrated = useSettingsHydrationStore(state => state.status === 'ready')
  const settingsReady = hydrated && settled
  const pendingSetupProfileId = usePendingSelfHostedSetup(!embedded && settingsReady)

  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const githubCustomSyncRepo = useSettingStore(state => state.githubCustomSyncRepo)
  const giteeCustomSyncRepo = useSettingStore(state => state.giteeCustomSyncRepo)
  const gitlabCustomSyncRepo = useSettingStore(state => state.gitlabCustomSyncRepo)
  const giteaCustomSyncRepo = useSettingStore(state => state.giteaCustomSyncRepo)
  const giteaConnectionRevision = useSettingStore(state => state.giteaConnectionRevision)
  const userInfo = useSyncStore(state => state.userInfo)
  const giteeUserInfo = useSyncStore(state => state.giteeUserInfo)
  const gitlabUserInfo = useSyncStore(state => state.gitlabUserInfo)
  const giteaUserInfo = useSyncStore(state => state.giteaUserInfo)

  useEffect(() => {
    if (!settingsReady || (restoring && primaryBackupMethod !== 'cloudFolder')) return

    let cancelled = false
    const isCurrent = () => !cancelled
      && useSettingsHydrationStore.getState().status === 'ready'
      && useSettingStore.getState().primaryBackupMethod === primaryBackupMethod
      && useSettingStore.getState().workspacePath === workspacePath

    async function loadSyncProfile() {
      const store = await Store.load('store.json')
      if (!isCurrent()) return
      const syncState = useSyncStore.getState()
      const settingState = useSettingStore.getState()

      try {
        switch (primaryBackupMethod) {
          case 'github': {
            const accessToken = await store.get<string>('accessToken')
            if (!isCurrent() || !accessToken) return

            syncState.setSyncRepoState(SyncStateEnum.checking)

            const [{ getUserInfo, checkSyncRepoState }, repoName] = await Promise.all([
              import('@/lib/sync/github'),
              getOptionalSyncRepoName('github'),
            ])
            if (!isCurrent()) return
            const user = await getUserInfo()
            if (!isCurrent()) return
            const githubUser = user && typeof user === 'object' && 'data' in user
              ? user.data as UserInfo
              : undefined

            if (!cancelled && githubUser) {
              syncState.setUserInfo(githubUser)
              await settingState.setGithubUsername(githubUser.login)
            }
            if (!isCurrent()) return

            if (!repoName) {
              syncState.setSyncRepoState(SyncStateEnum.fail)
              return
            }

            const repo = await checkSyncRepoState(repoName)
            if (!isCurrent()) return

            if (repo) {
              syncState.setSyncRepoInfo(repo)
              syncState.setSyncRepoState(SyncStateEnum.success)
            } else {
              syncState.setSyncRepoInfo(undefined)
              syncState.setSyncRepoState(SyncStateEnum.fail)
            }
            return
          }
          case 'gitee': {
            const accessToken = await store.get<string>('giteeAccessToken')
            if (!isCurrent() || !accessToken) return

            syncState.setGiteeSyncRepoState(SyncStateEnum.checking)

            const [{ getUserInfo, checkSyncRepoState }, repoName] = await Promise.all([
              import('@/lib/sync/gitee'),
              getOptionalSyncRepoName('gitee'),
            ])
            if (!isCurrent()) return
            const user = await getUserInfo()
            if (!isCurrent()) return
            if (!cancelled && user) {
              syncState.setGiteeUserInfo(user)
            }

            if (!repoName) {
              syncState.setGiteeSyncRepoState(SyncStateEnum.fail)
              return
            }

            const repo = await checkSyncRepoState(repoName)
            if (!isCurrent()) return

            if (repo) {
              syncState.setGiteeSyncRepoInfo(repo)
              syncState.setGiteeSyncRepoState(SyncStateEnum.success)
            } else {
              syncState.setGiteeSyncRepoInfo(undefined)
              syncState.setGiteeSyncRepoState(SyncStateEnum.fail)
            }
            return
          }
          case 'gitlab': {
            const accessToken = await store.get<string>('gitlabAccessToken')
            if (!isCurrent() || !accessToken) return

            syncState.setGitlabSyncProjectState(SyncStateEnum.checking)

            const [{ getUserInfo, checkSyncProjectState }, repoName] = await Promise.all([
              import('@/lib/sync/gitlab'),
              getOptionalSyncRepoName('gitlab'),
            ])
            if (!isCurrent()) return
            const user = await getUserInfo()
            if (!isCurrent()) return
            if (!cancelled && user) {
              syncState.setGitlabUserInfo(user)
              await settingState.setGitlabUsername(user.username)
            }
            if (!isCurrent()) return

            if (!repoName) {
              syncState.setGitlabSyncProjectState(SyncStateEnum.fail)
              return
            }

            const project = await checkSyncProjectState(repoName)
            if (!isCurrent()) return

            if (project) {
              syncState.setGitlabSyncProjectInfo(project)
              syncState.setGitlabSyncProjectState(SyncStateEnum.success)
            } else {
              syncState.setGitlabSyncProjectInfo(undefined)
              syncState.setGitlabSyncProjectState(SyncStateEnum.fail)
            }
            return
          }
          case 'gitea': {
            const { token, revision } = await getGiteaConnection()
            if (!isCurrent() || !token) return

            syncState.setGiteaSyncRepoState(SyncStateEnum.checking)

            const { getUserInfo, checkSyncRepoState } = await import('@/lib/sync/gitea')
            if (!isCurrent()) return
            const user = await getUserInfo(revision)
            await settingState.refreshGiteaConnection()
            const repoName = await getOptionalSyncRepoName('gitea')
            if (!isCurrent() || (await getGiteaConnection()).revision !== revision) return
            syncState.setGiteaUserInfo(user)

            if (!repoName) {
              syncState.setGiteaSyncRepoState(SyncStateEnum.fail)
              return
            }

            const repo = await checkSyncRepoState(repoName, revision)
            if (!isCurrent() || (await getGiteaConnection()).revision !== revision) return

            if (repo) {
              syncState.setGiteaSyncRepoInfo(repo)
              syncState.setGiteaSyncRepoState(SyncStateEnum.success)
            } else {
              syncState.setGiteaSyncRepoInfo(undefined)
              syncState.setGiteaSyncRepoState(SyncStateEnum.fail)
            }
            return
          }
          case 's3': {
            const s3Config = await store.get<S3Config>('s3SyncConfig')
            if (!isCurrent() || !s3Config?.bucket) return

            const connected = await testS3Connection(s3Config).catch(() => false)
            if (isCurrent()) {
              syncState.setS3Connected(connected)
            }
            return
          }
          case 'webdav': {
            const webdavConfig = await store.get<WebDAVConfig>('webdavSyncConfig')
            if (!isCurrent() || !webdavConfig?.url || !webdavConfig?.username || !webdavConfig?.password) return

            const connected = await testWebDAVConnection(webdavConfig).catch(() => false)
            if (isCurrent()) {
              syncState.setWebDAVConnected(connected)
            }
            return
          }
          case 'cloudFolder': {
            const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
            if (!isCurrent()) return
            setCloudFolderProvider(config?.provider)
            if (restoring || !config?.path) return
            const connected = await testCloudFolderConnection(config).catch(() => false)
            if (isCurrent()) syncState.setCloudFolderConnected(connected)
            return
          }
          default:
            return
        }
      } catch (error) {
        if (!isCurrent()) return
        console.error('[MobileMePage] Failed to load sync profile:', error)

        switch (primaryBackupMethod) {
          case 'github':
            syncState.setSyncRepoState(SyncStateEnum.fail)
            break
          case 'gitee':
            syncState.setGiteeSyncRepoState(SyncStateEnum.fail)
            break
          case 'gitlab':
            syncState.setGitlabSyncProjectState(SyncStateEnum.fail)
            break
          case 'gitea':
            syncState.setGiteaSyncRepoState(SyncStateEnum.fail)
            break
          case 's3':
            syncState.setS3Connected(false)
            break
          case 'webdav':
            syncState.setWebDAVConnected(false)
            break
          case 'cloudFolder':
            syncState.setCloudFolderConnected(false)
            break
          default:
            break
        }
      }
    }

    void loadSyncProfile()

    return () => {
      cancelled = true
    }
  }, [
    restoring,
    settingsReady,
    primaryBackupMethod,
    workspacePath,
    githubCustomSyncRepo,
    giteeCustomSyncRepo,
    gitlabCustomSyncRepo,
    giteaCustomSyncRepo,
    giteaConnectionRevision,
  ])

  useLayoutEffect(() => {
    const pane = containerRef.current
    if (!pane) return
    const top = panePositions.get(paneKey) ?? 0
    pane.scrollTop = top
    const frame = requestAnimationFrame(() => { pane.scrollTop = top })
    return () => cancelAnimationFrame(frame)
  }, [paneKey])

  const currentWeekCount = useMemo(() => getCurrentWeekActivityCount(activityData), [activityData])
  const currentStreak = useMemo(() => getCurrentActivityStreak(activityData), [activityData])
  const visibleWeeks = useMemo(
    () => activityData ? buildActivityHeatmap(activityData, MOBILE_HEATMAP_WEEKS) : [],
    [activityData]
  )

  const profile = useMemo(() => buildProfileCardData({
    primaryBackupMethod,
    githubUser: userInfo,
    giteeUser: giteeUserInfo,
    gitlabUser: gitlabUserInfo,
    giteaUser: giteaUserInfo,
    fallbackName: tMe('profile.deviceName'),
    fallbackSubtitle: tMe('profile.deviceSubtitle'),
    streak: currentStreak,
    streakLabel: tMe('profile.streak', { count: currentStreak }),
  }), [primaryBackupMethod, userInfo, giteeUserInfo, gitlabUserInfo, giteaUserInfo, tMe, currentStreak])

  const daySummary = selectedDay && selectedDay.totalCount > 0
    ? tMe('activity.drawerSummary', { total: selectedDay.totalCount, ...selectedDay.counts })
    : tMe('activity.drawerEmpty')

  const profileProviderType = primaryBackupMethod === 'selfHosted' ? 'cloud'
    : ['local', 's3', 'webdav', 'cloudFolder'].includes(primaryBackupMethod) ? 'storage' : 'git'

  const providerName = useMemo(() => {
    if (primaryBackupMethod === 'local') return tMe('sync.localOnly')
    const cloudFolderName = platform() === 'ios' && cloudFolderProvider !== 'oneDrive'
      ? tSync('iCloud.title')
      : tSync('oneDrive.title')
    return getBackupProviderName(
      primaryBackupMethod,
      cloudFolderName,
      tSync('selfHosted.title'),
    )
  }, [cloudFolderProvider, primaryBackupMethod, tMe, tSync])

  function handleNavigate() {
    const pane = containerRef.current
    const sheet = pane?.closest<HTMLElement>('.mobile-me-sheet-surface')
    setSettingsPreview(captureBackPreview(sheet ?? pane))
    returnSection = section
    onNavigate?.()
  }

  function handleSelectDay(day: ActivityDaySummary) {
    setSelectedDay(day)
    setDrawerOpen(true)
  }

  return (
    <div
      id="mobile-me"
      data-me-section={section}
      ref={containerRef}
      className={cn(
        "mobile-setting-screen flex h-full w-full flex-col overflow-y-auto",
        !embedded && "mobile-under-dock-scroll"
      )}
      onScroll={(event) => {
        panePositions.set(paneKey, Math.max(0, event.currentTarget.scrollTop))
      }}
    >
      <div className="flex flex-1 flex-col gap-4 px-3 py-4">
        {pendingSetupProfileId && <PendingSelfHostedSetup profileId={pendingSetupProfileId}
          onContinue={() => {
            handleNavigate()
            router.replace('/mobile/setting/pages/sync')
          }} />}
        <div className="empty:hidden">
          <MobileUpdateSettings />
        </div>

        <div>
          <MobileMeProfileCard
            name={profile.name}
            avatarUrl={profile.avatarUrl}
            providerName={providerName}
            providerType={profileProviderType}
          >
            <UnifiedSyncStatus mobile inProfile mobileProviderLabel={providerName}
              onNavigate={handleNavigate} onDismiss={onDismiss} />
          </MobileMeProfileCard>
        </div>

        <div>
          <Tabs value={section} onValueChange={setSection} className="gap-3">
            <TabsList className="mobile-me-tabs w-full">
              <TabsTrigger value="activity">{tActivity('drawer.title')}</TabsTrigger>
              <TabsTrigger value="settings">{tMe('settings.title')}</TabsTrigger>
            </TabsList>
            <TabsContent value="activity" className="space-y-3">
              <section className="mobile-dock-surface rounded-[1.35rem] p-4">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold">{tActivity('drawer.title')}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {activityData ? tMe('activity.range', { count: MOBILE_HEATMAP_WEEKS }) : tMe('activity.rangePlaceholder')}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={refreshActivity} aria-label={tActivity('refresh')}>
                    <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
                  </Button>
                </div>

                {loading && !activityData ? (
                  <div className="py-10 text-center text-sm text-muted-foreground">{tActivity('loading')}</div>
                ) : activityData ? (
                  <>
                    <ActivityHeatmap
                      weeks={visibleWeeks}
                      selectedDay={selectedDay?.day}
                      onSelectDay={handleSelectDay}
                      compact
                      adaptive
                      labels={{
                        dayCount: tActivity('heatmap.dayCount'),
                        emptyDay: tActivity('heatmap.emptyDay'),
                      }}
                    />
                    <p className="mt-3 text-xs leading-5 text-muted-foreground">{tMe('activity.tip')}</p>
                  </>
                ) : (
                  <div className="py-10 text-center text-sm text-muted-foreground">{tActivity('empty')}</div>
                )}
              </section>

              <section className="grid grid-cols-2 gap-3">
                <div className="mobile-dock-surface rounded-[1.35rem] p-4">
                  <p className="text-xs text-muted-foreground">{tMe('stats.weekly')}</p>
                  <p className="mt-2 text-2xl font-semibold">{currentWeekCount}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{tMe('stats.weeklyHint')}</p>
                </div>
                <div className="mobile-dock-surface rounded-[1.35rem] p-4">
                  <p className="text-xs text-muted-foreground">{tMe('stats.streak')}</p>
                  <p className="mt-2 text-2xl font-semibold">{currentStreak}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{tMe('stats.streakHint')}</p>
                </div>
              </section>
            </TabsContent>
            <TabsContent value="settings">
              <SettingTab
                searchHost={section === 'settings' ? settingsSearchHost : null}
                restoreSheetOnNavigate={embedded}
                onNavigate={handleNavigate}
              />
              {typeof window !== 'undefined' && platform() === 'ios' && (
                <Button variant="link" className="mt-2 h-11 w-full" onClick={() => void openUrl('https://notegen.top/cn/docs/privacy')}>
                  {tMe('privacyPolicy')}
                </Button>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <MobileMeActivityDrawer
        day={selectedDay}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        summaryText={daySummary}
        labels={{
          title: tActivity('detail.title'),
          description: tMe('activity.drawerEmpty'),
          empty: tActivity('detail.empty'),
          records: tActivity('labels.record'),
          writing: tActivity('labels.writing'),
          chats: tActivity('labels.chat'),
          canvas: tActivity('labels.canvas'),
        }}
      />
    </div>
  )
}
