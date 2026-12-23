'use client'

import useSettingStore from "@/stores/setting"
import { useEffect, useLayoutEffect, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import dynamic from "next/dynamic"
import { applyThemeColors } from "@/lib/theme-utils"
import { applyAppFontFamily } from "@/lib/font-settings"
import dayjs from "dayjs"
import zh from "dayjs/locale/zh-cn";
import en from "dayjs/locale/en";
import de from "dayjs/locale/de";
import ja from "dayjs/locale/ja";
import ptBR from "dayjs/locale/pt-br";
import { useI18n } from "@/hooks/useI18n"
import { clearImageUrlCaches } from '@/lib/utils'
import { clearThumbnailPaths } from '@/lib/record-image-thumbnail'
import { releaseIdleMarkdownResources } from '@/app/core/main/editor/markdown/markdown-lexer-async'
import { onForegroundIdle } from './foreground'
import { useMobilePreview } from '@/stores/mobile-preview'
import { TooltipProvider } from "@/components/ui/tooltip";
import './mobile-styles.css'
import useImageStore from "@/stores/imageHosting";
import { MobileGlobalSearch } from './components/mobile-global-search'
import { MobileRecordingBar } from './record/mobile-recording-bar'
import { MobileNavigationProvider } from './components/mobile-navigation'
import { MobileChatSessionProvider } from '@/contexts/mobile-chat-session'
import { AppFootbar } from "@/components/app-footbar"
import { MobileStatusBar } from "@/components/mobile-statusbar"
import { listTextSizes, TextSizeProvider, useTextSize } from "@/contexts/text-size-context"
import { SelfHostedSyncStatusProvider } from "@/contexts/self-hosted-sync-status"
import { MobileViewport } from "@/components/mobile-viewport"
import { useAppLaunchReady } from "@/components/app-launch"
import { MobileModeProvider } from "@/hooks/use-mobile"
import { MobileLoading, MobileNotice } from "./components/mobile-feedback"
import { useTranslations } from "next-intl"
import AppStatus from "@/components/app-status"
import useArticleStore from "@/stores/article"
import useMarkStore from "@/stores/mark"
import useCanvasStore from "@/stores/canvas"
import { InitialSetupScreen } from '@/components/initial-setup/initial-setup-screen'
import { useInitialSetupStore } from '@/stores/initial-setup'

const PluginHostBridge = dynamic(
  () => import('@/components/plugins/plugin-host-bridge').then(module => module.PluginHostBridge),
  { ssr: false },
)
const ChatScheduleRuntime = dynamic(
  () => import('@/components/chat-ui/chat-schedule-runtime').then(module => module.ChatScheduleRuntime),
  { ssr: false },
)

const WritingScreen = dynamic(
  () => import('./writing/writing-screen').then(module => module.WritingScreen),
  {
    ssr: false,
    loading: () => <MobileLoading layout="files" />,
  },
)
const MobileRecordWorkspace = dynamic(
  () => import('./record/mobile-record-detail').then(module => module.MobileRecordWorkspace),
  { ssr: false, loading: () => <MobileLoading layout="records" /> },
)
const MobileCanvasEditorScreen = dynamic(
  () => import('./canvas/editor/page').then(module => module.MobileCanvasEditorScreen),
  { ssr: false },
)
const MemoryAutoNotifications = dynamic(
  () => import('@/components/memories/memory-auto-notifications').then(module => module.MemoryAutoNotifications),
  { ssr: false },
)
const SyncConfirmDialog = dynamic(
  () => import('@/components/sync-confirm-dialog').then(module => module.SyncConfirmDialog),
  { ssr: false },
)
const MobileUpdateChecker = dynamic(
  () => import('./components/mobile-update-prompt').then(module => module.MobileUpdateChecker),
  { ssr: false },
)
const ControlText = dynamic(
  () => import('@/app/core/main/mark/control-text').then(module => module.ControlText),
  { ssr: false },
)
const ControlRecording = dynamic(
  () => import('@/app/core/main/mark/control-recording').then(module => module.ControlRecording),
  { ssr: false },
)
const ControlImage = dynamic(
  () => import('@/app/core/main/mark/control-image').then(module => module.ControlImage),
  { ssr: false },
)
const ControlLink = dynamic(
  () => import('@/app/core/main/mark/control-link').then(module => module.ControlLink),
  { ssr: false },
)
const MobilePreview = dynamic(
  () => import('./preview/mobile-preview').then(module => module.MobilePreview),
  { ssr: false },
)
const MobileTransfers = dynamic(
  () => import('./transfer/mobile-transfers').then(module => module.MobileTransfers),
  { ssr: false },
)
const ControlFile = dynamic(
  () => import('@/app/core/main/mark/control-file').then(module => module.ControlFile),
  { ssr: false },
)
const ControlTodo = dynamic(
  () => import('@/app/core/main/mark/control-todo').then(module => module.ControlTodo),
  { ssr: false },
)

function MobileListTypography() {
  const { fileManagerTextSize: fileSize, recordTextSize: recordSize } = useTextSize()
  useLayoutEffect(() => {
    const style = document.documentElement.style
    style.setProperty('--mobile-file-size', (listTextSizes.get(fileSize) ?? 14) + 'px')
    style.setProperty('--mobile-record-size', (listTextSizes.get(recordSize) ?? 14) + 'px')
    return () => {
      style.removeProperty('--mobile-file-size')
      style.removeProperty('--mobile-record-size')
    }
  }, [fileSize, recordSize])
  return null
}

function PreviewHost() {
  const open = useMobilePreview(state => Boolean(state.session))
  return open ? <MobilePreview /> : null
}

function OptionalServices() {
  const [ready, setReady] = useState(false)
  useEffect(() => onForegroundIdle(() => setReady(true)), [])
  return ready ? <><MobileUpdateChecker /><MemoryAutoNotifications /></> : null
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const isWritingRoute = pathname === '/mobile/writing'
  const isRecordListRoute = pathname === '/mobile/record'
  const isRecordDetailRoute = pathname === '/mobile/record/detail'
  const isCanvasEditorRoute = pathname === '/mobile/canvas/editor'
  const routeMarkId = Number(searchParams.get('id'))
  const routeCanvasId = searchParams.get('id')?.trim() || ''
  const activeMarkId = useMarkStore(state => state.activeMarkId)
  const activeCanvasId = useCanvasStore(state => state.activeCanvasId)
  const validMarkId = Number.isSafeInteger(routeMarkId) && routeMarkId > 0 ? routeMarkId : null
  const cachedMarkId = isRecordDetailRoute ? validMarkId : activeMarkId
  const cachedCanvasId = isCanvasEditorRoute ? routeCanvasId : activeCanvasId
  const [hasWritingCache, setHasWritingCache] = useState(isWritingRoute)
  const customThemeColors = useSettingStore(state => state.customThemeColors)
  const appFontFamily = useSettingStore(state => state.appFontFamily)
  const { currentLocale } = useI18n()
  const [pluginsReady, setPluginsReady] = useState(false)
  const [startupAttempt, setStartupAttempt] = useState(0)
  const [startupFailed, setStartupFailed] = useState(false)
  const feedback = useTranslations('mobileFeedback')
  const setupHydrated = useInitialSetupStore(state => state.hydrated)
  const setupVisible = useInitialSetupStore(state => state.visible)
  const showSetup = pluginsReady && setupVisible
  useAppLaunchReady(startupFailed || (setupHydrated && (!setupVisible || pluginsReady)))
  if (isWritingRoute && !hasWritingCache) setHasWritingCache(true)

  useEffect(() => {
    const activeElement = document.activeElement
    if (!(activeElement instanceof HTMLElement)) return

    const hiddenRootIds = [
      !isRecordDetailRoute ? 'mobile-record-detail' : null,
      !isCanvasEditorRoute ? 'mobile-canvas-editor' : null,
    ].filter((id): id is string => Boolean(id))

    for (const hiddenRootId of hiddenRootIds) {
      const hiddenRoot = document.getElementById(hiddenRootId)
      if (hiddenRoot?.contains(activeElement)) {
        activeElement.blur()
        return
      }
    }
  }, [isCanvasEditorRoute, isRecordDetailRoute])

  useEffect(() => {
    if (isWritingRoute) {
      return
    }

    const writingRoot = document.getElementById('mobile-writing')
    const activeElement = document.activeElement
    if (writingRoot && activeElement instanceof HTMLElement && writingRoot.contains(activeElement)) {
      activeElement.blur()
    }
  }, [isWritingRoute])

  useEffect(() => {
    const trimCaches = () => {
      clearImageUrlCaches()
      clearThumbnailPaths()
      releaseIdleMarkdownResources()
    }
    const visibility = () => { if (document.hidden) trimCaches() }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', trimCaches)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', trimCaches)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let cancelMaintenance: (() => void) | undefined
    let stopWiki: (() => void) | undefined

    // The local welcome flag is independent of workspace access and indexing.
    void useInitialSetupStore.getState().hydrate()
    if (startupAttempt === 0) void import('@/lib/event-report').then(({ reportAppStart }) => reportAppStart())

    const initializeApp = async () => {
      let coreReady = false
      try {
        const [{ initAllDatabases }, { platform }] = await Promise.all([
          import('@/db'),
          import('@tauri-apps/plugin-os'),
        ])
        if (platform() === 'ios') {
          try {
            const { restoreSavedIOSFolderAccess } = await import('@/lib/sync/cloud-folder')
            await restoreSavedIOSFolderAccess()
          } catch (error) {
            console.error('Failed to restore the iOS cloud folder authorization:', error)
          }
        }
        await useSettingStore.getState().initSettingData()
        if (cancelled) return
        // AppRuntime already subscribes the push queue before settings hydrate.
        void import('@/lib/mcp/init').then(({ initMcp }) => {
          if (!cancelled) return initMcp()
        }).catch(error => console.error('Failed to initialize MCP:', error))
        void useImageStore.getState().initMainHosting()
        await initAllDatabases()
        if (cancelled) return
        const { resumeWorkspacePathMoves } = await import('@/lib/sync/workspace-path-moves')
        resumeWorkspacePathMoves()
        coreReady = true
        setPluginsReady(true)
        if (platform() !== 'ios') {
          const { refreshSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/lifecycle')
          await refreshSelfHostedSyncRuntime()
        }
        if (cancelled) return
        const runMaintenance = async () => {
          const { runMemoryMaintenance } = await import('@/lib/memory/auto-memory')
          if (cancelled) return
          await runMemoryMaintenance()
          const { reconcileMemoryEmbeddingModel, reindexPendingMemories } = await import('@/db/memories')
          if (cancelled) return
          await reconcileMemoryEmbeddingModel()
          if (!cancelled) await reindexPendingMemories()
        }
        const initializeIndex = async () => {
          const { default: vector } = await import('@/stores/vector')
          if (cancelled) return
          await vector.getState().initVectorDb()
          if (!cancelled) await useArticleStore.getState().initVectorIndexedFiles()
        }
        cancelMaintenance = onForegroundIdle(() => {
          void runMaintenance().catch(error => console.error('Mobile memory maintenance failed:', error))
          void initializeIndex().catch(error => console.error('Mobile index initialization failed:', error))
        })
        // WritingScreen and loadFileTree restore the workspace when first needed.
        // Opening chat alone should not read the last article or pull it from sync.
        const { initAutoDataSyncRuntime } = await import('@/lib/sync/auto-data-sync-queue')
        if (!cancelled) await initAutoDataSyncRuntime()
        if (cancelled) return
        const { initWikiRuntime } = await import('@/lib/wiki/runtime')
        const cleanupWiki = await initWikiRuntime()
        if (cancelled) { cleanupWiki(); return }
        stopWiki = cleanupWiki
      } catch (error) {
        if (!cancelled && !coreReady) setStartupFailed(true)
        console.error('Failed to initialize mobile app:', error)
      }
    }

    void initializeApp()

    return () => {
      cancelled = true
      cancelMaintenance?.()
      stopWiki?.()
    }
  }, [startupAttempt])

  useEffect(() => {
    switch (currentLocale) {
      case 'zh':
        dayjs.locale(zh);
        break;
      case 'en':
        dayjs.locale(en);
        break;
      case 'de':
        dayjs.locale(de);
        break;
      case 'ja':
        dayjs.locale(ja);
        break;
      case 'pt-BR':
        dayjs.locale(ptBR);
        break;
      default:
        break;
    }
  }, [currentLocale])

  // 应用自定义主题颜色
  useEffect(() => {
    applyThemeColors(customThemeColors)
  }, [customThemeColors])

  // 应用字体
  useEffect(() => {
    applyAppFontFamily(appFontFamily)
  }, [appFontFamily])

  const hideFootbar = pathname.startsWith('/mobile/setting/pages')

  const usesCachedRoute = isWritingRoute
    || isRecordListRoute
    || isRecordDetailRoute
    || isCanvasEditorRoute

  return (
    <MobileModeProvider mobile>
      <TextSizeProvider>
        <MobileViewport />
        <MobileListTypography />
        <MobileStatusBar />
        <AppStatus />
        <MobileNavigationProvider>
          <MobileChatSessionProvider>
            <TooltipProvider>
              <div inert={showSetup} aria-hidden={showSetup} className="mobile-app-shell flex flex-col">
                <MobileRecordingBar />
                {startupFailed && <div className="px-3">
                  <MobileNotice title={feedback('initialization')} onRetry={() => {
                    setStartupFailed(false)
                    setStartupAttempt(value => value + 1)
                  }} />
                </div>}
                <SelfHostedSyncStatusProvider>
                  {!showSetup && <MobileGlobalSearch />}
                  <main className="mobile-app-main flex flex-1 w-full overflow-clip">
                    {hasWritingCache ? (
                      <div
                        className={isWritingRoute ? "h-full w-full min-w-0" : "hidden"}
                        inert={!isWritingRoute} aria-hidden={!isWritingRoute}
                      >
                        <WritingScreen isActive={isWritingRoute} />
                      </div>
                    ) : null}
                    {isRecordListRoute || cachedMarkId !== null ? (
                      <div
                        className={isRecordListRoute || isRecordDetailRoute ? "h-full w-full min-w-0" : "hidden"}
                        inert={!isRecordListRoute && !isRecordDetailRoute} aria-hidden={!isRecordListRoute && !isRecordDetailRoute}
                      >
                        <MobileRecordWorkspace
                          markId={isRecordListRoute ? null : cachedMarkId}
                          isActive={isRecordListRoute || isRecordDetailRoute}
                        />
                      </div>
                    ) : null}
                    {cachedCanvasId || isCanvasEditorRoute ? (
                      <div
                        className={isCanvasEditorRoute ? "h-full w-full min-w-0" : "hidden"}
                        inert={!isCanvasEditorRoute} aria-hidden={!isCanvasEditorRoute}
                      >
                        <MobileCanvasEditorScreen canvasId={cachedCanvasId ?? ''} />
                      </div>
                    ) : null}
                    {!usesCachedRoute ? children : null}
                  </main>
                </SelfHostedSyncStatusProvider>
                {!hideFootbar ? (
                  <div className="mobile-footbar">
                    <AppFootbar />
                  </div>
                ) : null}
              </div>
              {/* 隐藏的记录工具组件，用于监听事件 */}
              <div inert={showSetup} className="absolute opacity-0 pointer-events-none -z-50">
                <ControlText setupCapturePath="/mobile/record" showTrigger={false} />
                <ControlRecording />
                <ControlImage />
                <ControlLink />
                <ControlFile />
                <ControlTodo />
              </div>
              {pluginsReady && setupHydrated && !setupVisible && <MobileTransfers />}
              <PreviewHost />
            </TooltipProvider>
          </MobileChatSessionProvider>
        </MobileNavigationProvider>
        <SyncConfirmDialog />
        <InitialSetupScreen ready={pluginsReady} />
        {pluginsReady && <OptionalServices />}
        {pluginsReady && !showSetup && <ChatScheduleRuntime />}
        {pluginsReady && <PluginHostBridge ready locale={currentLocale} />}
      </TextSizeProvider>
    </MobileModeProvider>
  );
}
