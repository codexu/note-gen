'use client'

import { composingKey, desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { FileOperationDialogs } from './main/file/file-operation-dialogs'
import { CloseBehaviorGuard } from "@/components/close-behavior-guard"
import useSettingStore, { useSettingsHydrationStore } from "@/stores/setting"
import { useAppLaunchReady } from '@/components/app-launch'
import { useEffect, useRef, useState } from "react";
import { initAllDatabases } from "@/db"
import dayjs from "dayjs"
import zh from "dayjs/locale/zh-cn";
import en from "dayjs/locale/en";
import de from "dayjs/locale/de";
import ja from "dayjs/locale/ja";
import ptBR from "dayjs/locale/pt-br";
import { useI18n } from "@/hooks/useI18n"
import useVectorStore from "@/stores/vector"
import useImageStore from "@/stores/imageHosting"
import useShortcutStore, { handleForegroundShortcut } from "@/stores/shortcut"
import useEditorShortcutStore from "@/stores/editor-shortcut"
import useUpdateStore from "@/stores/update"
import initQuickRecordText from "@/lib/shortcut/quick-record-text"
import { useRouter, usePathname, useSearchParams } from "next/navigation"
import AppStatus from '@/components/app-status'
import initShowWindow from "@/lib/shortcut/show-window"
import { initMcp } from "@/lib/mcp/init"
import { reportAppStart } from "@/lib/event-report"
import { TitleBar } from "@/components/title-bar"
import { Store } from '@tauri-apps/plugin-store'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { TextSizeProvider } from "@/contexts/text-size-context"
import { SyncConfirmDialog } from "@/components/sync-confirm-dialog"
import { applyThemeColors } from "@/lib/theme-utils"
import { applyAppFontFamily } from "@/lib/font-settings"
import emitter from "@/lib/emitter"
import { isEditableKeyboardTarget } from "@/lib/is-editable-keyboard-target"
import useArticleStore from "@/stores/article"
import { resolveOpenedMarkdownPath } from "@/lib/opened-files"
import { useToast } from "@/hooks/use-toast"
import { initAutoDataSyncRuntime } from "@/lib/sync/auto-data-sync-queue"
import { initManagedBackupRuntime } from "@/lib/backup/managed-backup"
import { useSidebarStore } from "@/stores/sidebar"
import { useTranslations } from "next-intl"
import { SelfHostedSyncStatusProvider } from "@/contexts/self-hosted-sync-status"
import { SettingsDialog } from "./setting/components/settings-dialog"
import { settingSections, type SettingSection, useSettingsDialogStore } from "@/stores/settings-dialog"
import { MemoryAutoNotifications } from "@/components/memories/memory-auto-notifications"
import { ChatScheduleRuntime } from '@/components/chat-ui/chat-schedule-runtime'
import { WebClipperBridge } from "@/components/web-clipper-bridge"
import { LocalMcpBridge } from "@/components/local-mcp-bridge"
import { PluginCommandPalette } from "@/components/plugins/plugin-command-palette"
import { PluginHostBridge } from "@/components/plugins/plugin-host-bridge"
import { PluginDialogHost } from "@/components/plugins/plugin-dialog-host"
import { DesktopScreenshotBridge } from "@/components/desktop-screenshot-bridge"
import { InitialSetupScreen } from '@/components/initial-setup/initial-setup-screen'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { getRecordTabPath } from './main/mark/mark-record-tab'

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { initSettingData, uiScale, customThemeColors, recordToolbarConfig, appFontFamily } = useSettingStore()
  const { initMainHosting } = useImageStore()
  const { currentLocale } = useI18n()
  const { initShortcut, activeShortcuts, initialized: shortcutsInitialized, recordingShortcut } = useShortcutStore()
  const screenshotShortcut = activeShortcuts.find((shortcut) => shortcut.key === 'screenshotRecord')?.value ?? ''
  const { initEditorShortcuts } = useEditorShortcutStore()
  const { initVectorDb } = useVectorStore()
  const { initUpdateStore, checkForUpdates } = useUpdateStore()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const lastContentPathRef = useRef('/core/main')
  const { openSettings } = useSettingsDialogStore()
  const openPluginInstall = useSettingsDialogStore((state) => state.openPluginInstall)
  const t = useTranslations()
  const { toast } = useToast()
  const [pluginsReady, setPluginsReady] = useState(false)
  const [startupFailed, setStartupFailed] = useState(false)
  const [appearanceReady, setAppearanceReady] = useState(false)
  const setupHydrated = useInitialSetupStore(state => state.hydrated)
  const setupVisible = useInitialSetupStore(state => state.visible)
  const showSetup = pluginsReady && setupVisible
  useAppLaunchReady(startupFailed || (setupHydrated && (setupVisible ? pluginsReady : appearanceReady)))

  useEffect(() => {
    let cancelled = false
    // Full settings hydration can wait for remote model configuration. Restore
    // just the local appearance before revealing an existing user's workspace.
    async function restoreAppearance() {
      const store = await Store.load('store.json')
      const [scale, font, colors] = await Promise.all([
        store.get<number>('uiScale'),
        store.get<string>('appFontFamily'),
        store.get<typeof customThemeColors>('customThemeColors'),
      ])
      if (cancelled || useSettingsHydrationStore.getState().status !== 'loading') return
      useSettingStore.setState(state => ({
        uiScale: scale ?? state.uiScale,
        appFontFamily: font ?? state.appFontFamily,
        customThemeColors: colors ?? state.customThemeColors,
      }))
    }
    void restoreAppearance().catch(error => console.error('Failed to restore appearance:', error))
      .finally(() => { if (!cancelled) setAppearanceReady(true) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    let unlistenPluginInstall: (() => void) | undefined
    const handlePluginInstall = (request: { pluginId?: unknown }) => {
      if (typeof request.pluginId === 'string') openPluginInstall(request.pluginId)
    }
    const registerPluginInstallListener = async () => {
      const window = getCurrentWindow()
      unlistenPluginInstall = await window.listen<{ pluginId: string }>('plugin-install-request', (event) => handlePluginInstall(event.payload))
      const pending = await invoke<Array<{ pluginId: string }>>('drain_pending_plugin_install_requests')
      if (!cancelled) pending.forEach(handlePluginInstall)
    }
    void registerPluginInstallListener()
    return () => {
      cancelled = true
      unlistenPluginInstall?.()
    }
  }, [openPluginInstall])

  useEffect(() => {
    let cancelled = false
    let unlistenOpenFiles: (() => void) | undefined

    const openMarkdownFiles = async (paths: string[]) => {
      if (paths.length === 0) {
        return
      }

      const articleStore = useArticleStore.getState()
      let openedCount = 0

      for (const path of paths) {
        const resolvedPath = await resolveOpenedMarkdownPath(path)
        if (!resolvedPath) {
          continue
        }

        await articleStore.setActiveFilePath(resolvedPath)
        openedCount += 1
      }

      if (openedCount > 0 && pathname !== '/core/main') {
        router.replace('/core/main')
      }

      if (openedCount === 0) {
        toast({
          title: '无法打开文件',
          description: '请选择存在的 Markdown 文件',
          variant: 'destructive',
        })
      }
    }

    const registerOpenFileListener = async () => {
      const window = getCurrentWindow()
      const unlisten = await window.listen<string[]>('open-files', (event) => {
        void openMarkdownFiles(event.payload)
      })

      if (cancelled) {
        unlisten()
        return
      }
      unlistenOpenFiles = unlisten

      const pendingPaths = await invoke<string[]>('drain_pending_open_files')
      await openMarkdownFiles(pendingPaths)
    }

    void registerOpenFileListener()

    return () => {
      cancelled = true
      unlistenOpenFiles?.()
    }
  }, [pathname, router, toast])

  useEffect(() => {
    const recordToolLabels: Record<string, string> = {
      text: t('record.mark.type.text'),
      recording: t('record.mark.type.recording'),
      scan: t('record.mark.type.screenshot'),
      image: t('record.mark.type.image'),
      link: t('record.mark.type.link'),
      file: t('record.mark.type.file'),
      todo: t('record.mark.type.todo'),
    }

    void invoke('update_tray_record_toolbar_config', {
      screenshotShortcut: shortcutsInitialized ? screenshotShortcut : undefined,
      shortcutRecording: Boolean(recordingShortcut),
      config: recordToolbarConfig.map((item) => ({
        ...item,
        label: recordToolLabels[item.id] || item.id,
      })),
      labels: {
        quickRecord: t('tray.quickRecord'),
        moreRecord: t('tray.moreRecord'),
        open: t('tray.open'),
        showMain: t('tray.showMain'),
        newNote: t('tray.newNote'),
        newFolder: t('tray.newFolder'),
        settings: t('tray.settings'),
        window: t('tray.window'),
        pinToggle: t('tray.pinToggle'),
        hideWindow: t('tray.hideWindow'),
        quit: t('tray.quit'),
      },
    }).catch((error) => {
      console.debug('Failed to sync tray record toolbar config:', error)
    })
  }, [recordToolbarConfig, screenshotShortcut, shortcutsInitialized, recordingShortcut, t])

  useEffect(() => {
    let cancelled = false
    let unlistenTrayAction: (() => void) | undefined
    let unlistenOpenSettings: (() => void) | undefined

    const navigateToMain = async () => {
      const store = await Store.load('store.json')
      await store.set('currentPage', '/core/main')
      await store.save()

      if (pathname !== '/core/main') {
        router.replace('/core/main')
      }
    }

    const showSidebarTab = async (tab: 'files' | 'notes') => {
      await navigateToMain()

      const sidebar = useSidebarStore.getState()
      if (!sidebar.leftSidebarVisible) {
        await sidebar.toggleLeftSidebar()
      }
      await useSidebarStore.getState().setLeftSidebarTab(tab)
    }

    const togglePin = async () => {
      const store = await Store.load('store.json')
      const currentPin = await store.get<boolean>('pin')
      const nextPin = !currentPin

      await getCurrentWindow().setAlwaysOnTop(nextPin)
      await store.set('pin', nextPin)
      await store.save()
      emitter.emit('window-pin-changed', nextPin)
    }

    const ensureFileTreeLoaded = async () => {
      const articleStore = useArticleStore.getState()
      if (articleStore.fileTree.length === 0) {
        await articleStore.loadFileTree()
      }
    }

    const handleTrayAction = async (action: string) => {
      if ((action === 'new-note' || action === 'new-folder') && desktopShortcutBlocked()) return
      switch (action) {
        case 'new-note':
          await showSidebarTab('files')
          await ensureFileTreeLoaded()
          await useArticleStore.getState().newFile()
          break
        case 'new-folder':
          await showSidebarTab('files')
          await ensureFileTreeLoaded()
          await useArticleStore.getState().newFolder()
          break
        case 'record-audio':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-recording')
          break
        case 'record-screenshot':
        case 'screenshot':
          emitter.emit('desktop-screenshot-trigger')
          break
        case 'record-text':
        case 'text':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-text')
          break
        case 'record-link':
        case 'link':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-link')
          break
        case 'record-image':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-image')
          break
        case 'record-file':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-file')
          break
        case 'record-todo':
          await showSidebarTab('notes')
          emitter.emit('toolbar-shortcut-todo')
          break
        case 'pin-window':
        case 'pin':
          await togglePin()
          break
        default:
          break
      }
    }

    const registerTrayListeners = async () => {
      const window = getCurrentWindow()
      const trayActionUnlisten = await window.listen<string>('tray-action', (event) => {
        void handleTrayAction(event.payload)
      })
      const openSettingsUnlisten = await window.listen<string>('open-settings', () => {
        if (!desktopShortcutBlocked()) openSettings()
      })

      if (cancelled) {
        trayActionUnlisten()
        openSettingsUnlisten()
        return
      }

      unlistenTrayAction = trayActionUnlisten
      unlistenOpenSettings = openSettingsUnlisten
    }

    void registerTrayListeners()

    return () => {
      cancelled = true
      unlistenTrayAction?.()
      unlistenOpenSettings?.()
    }
  }, [openSettings, pathname, router])

  useEffect(() => {
    if (pathname.startsWith('/core/setting')) {
      const pathSection = pathname.split('/')[3]
      const querySection = searchParams.get('anchor')
      const requestedSection = pathSection || querySection
      const normalizedSection = requestedSection === 'dev' ? 'general' : requestedSection
      const section = settingSections.includes(normalizedSection as SettingSection)
        ? normalizedSection as SettingSection
        : undefined

      openSettings(section)
      router.replace(lastContentPathRef.current)
      return
    }

    lastContentPathRef.current = pathname
  }, [openSettings, pathname, router, searchParams])

  // 重定向旧路径到新的 /core/main
  useEffect(() => {
    async function redirectOldPaths() {
      if (pathname === '/core/article' || pathname === '/core/record') {
        const store = await Store.load('store.json')
        await store.set('currentPage', '/core/main')
        await store.save()
        router.replace('/core/main')
      }
    }
    redirectOldPaths()
  }, [pathname, router])

  useEffect(() => {
    let cancelled = false
    let stopManagedBackup: (() => void) | undefined
    let stopQuickRecord: (() => void) | undefined
    let stopShowWindow: (() => void) | undefined
    let stopWiki: (() => void) | undefined

    void useInitialSetupStore.getState().hydrate()
    void reportAppStart()

    const initializeApp = async () => {
      try {
        await initSettingData()
        if (cancelled) return
        void initMcp()
        initMainHosting()

        // 先完成数据库和默认工作区初始化，避免首次启动时其他逻辑抢先读取空目录或未建表数据库。
        await initAllDatabases()
        if (cancelled) return
        // Bind actions before accepting hotkeys, independently of indexing and sync.
        stopShowWindow = initShowWindow()
        const cleanupQuickRecord = await initQuickRecordText().catch((error) => {
          console.error('Failed to initialize quick recording:', error)
          return undefined
        })
        if (cancelled) {
          cleanupQuickRecord?.()
          return
        }
        stopQuickRecord = cleanupQuickRecord
        window.addEventListener('keydown', handleForegroundShortcut, true)
        void initShortcut().catch((error) => console.error('Failed to initialize global shortcuts:', error))
        initEditorShortcuts()
        const { resumeWorkspacePathMoves } = await import('@/lib/sync/workspace-path-moves')
        resumeWorkspacePathMoves()
        setPluginsReady(true)
        const { refreshSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/lifecycle')
        await refreshSelfHostedSyncRuntime()
        const { runMemoryMaintenance } = await import('@/lib/memory/auto-memory')
        void runMemoryMaintenance()
        const {
          reconcileMemoryEmbeddingModel,
          reindexPendingMemories,
        } = await import('@/db/memories')
        await reconcileMemoryEmbeddingModel()
        void reindexPendingMemories()
        await initAutoDataSyncRuntime()
        if (cancelled) return
        const { initWikiRuntime } = await import('@/lib/wiki/runtime')
        const cleanupWiki = await initWikiRuntime()
        if (cancelled) { cleanupWiki(); return }
        stopWiki = cleanupWiki
        stopManagedBackup = initManagedBackupRuntime()

        await initVectorDb()
        if (cancelled) return
        await useArticleStore.getState().initVectorIndexedFiles()
        if (cancelled) return

        await initUpdateStore()
        if (cancelled) return
        checkForUpdates()
      } catch (error) {
        if (!cancelled) setStartupFailed(true)
        console.error('Failed to initialize app core:', error)
      }
    }

    void initializeApp()

    return () => {
      cancelled = true
      window.removeEventListener('keydown', handleForegroundShortcut, true)
      stopShowWindow?.()
      stopManagedBackup?.()
      stopQuickRecord?.()
      stopWiki?.()
    }
  }, [])

  // 应用界面缩放
  useEffect(() => {
    if (uiScale && uiScale !== 100) {
      document.documentElement.style.fontSize = `${uiScale}%`
    }
  }, [uiScale])

  // 应用字体
  useEffect(() => {
    applyAppFontFamily(appFontFamily)
  }, [appFontFamily])

  // 应用自定义主题颜色
  useEffect(() => {
    applyThemeColors(customThemeColors)
  }, [customThemeColors])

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

  // 记录编辑快捷键、编辑器和侧栏搜索，以及浏览器后退键拦截。
  useEffect(() => {
    // Radix listens for Escape at document capture, before a field's own key handler.
    const protectEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (composingKey(event)) {
        event.stopPropagation()
      } else if (useShortcutStore.getState().recordingShortcut) {
        event.preventDefault()
        event.stopPropagation()
        if (event.target instanceof HTMLElement) event.target.blur()
      }
    }
    const handleRecordShortcut = (e: KeyboardEvent) => {
      if (pathname !== '/core/main' || useInitialSetupStore.getState().visible
        || e.defaultPrevented || e.isComposing || (!e.metaKey && !e.ctrlKey) || e.altKey || e.shiftKey) return

      const key = e.key.toLowerCase()
      if (key !== 'f' && key !== 's') return

      const target = e.target instanceof Element ? e.target : null
      const markId = Number(target?.closest<HTMLElement>('[data-record-detail]')?.dataset.recordDetail)
      if (!Number.isSafeInteger(markId) || markId <= 0 || desktopShortcutBlocked(e)) return
      if (target?.closest('.math-draft')) return

      e.preventDefault()
      e.stopPropagation()
      if (key === 'f') emitter.emit('editor-search-trigger', { filePath: getRecordTabPath(markId) })
      else if (!e.repeat) emitter.emit('record-editor-save-requested', { markId })
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (useInitialSetupStore.getState().visible || composingKey(e)) return
      // 搜索快捷键：Cmd+F (macOS) 或 Ctrl+F (Windows/Linux)
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (desktopShortcutBlocked(e)) return

        // 检查焦点是否在编辑器内
        const target = e.target instanceof Element ? e.target : null
        if (target?.closest('.math-draft')) return
        const isFocusInEditor = Boolean(target?.closest('#aritcle-md-editor'))

        // 如果焦点在编辑器内，触发编辑器搜索
        if (isFocusInEditor) {
          e.preventDefault()
          // 触发编辑器内搜索
          emitter.emit('editor-search-trigger')
          return
        }

        if (isEditableKeyboardTarget(target) && !target?.closest('[data-workspace-search]')) return

        // 否则聚焦左侧栏搜索
        e.preventDefault()
        if (pathname !== '/core/main') router.push('/core/main')
        void useSidebarStore.getState().requestSidebarSearchFocus()
        return
      }

      // 如果按下 Backspace 键，且不在可编辑元素中
      if (e.key === 'Backspace') {
        const editableTarget = isEditableKeyboardTarget(e.target)
        if (editableTarget) {
          return
        }

        // 否则阻止默认的后退行为
        e.preventDefault()
      }

    }

    window.addEventListener('keydown', protectEscape, true)
    window.addEventListener('keydown', handleRecordShortcut, true)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', protectEscape, true)
      window.removeEventListener('keydown', handleRecordShortcut, true)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [pathname, router])

  return (
    <TextSizeProvider>
      <TitleBar minimal={showSetup} menuReady={pluginsReady} />
      {!showSetup && <AppStatus />}
      <SelfHostedSyncStatusProvider>
        <main inert={showSetup} aria-hidden={showSetup} className="flex flex-1 flex-col overflow-hidden w-full h-[calc(100vh_-_var(--title-bar-height))] mt-[var(--title-bar-height)]">
          <FileOperationDialogs />
          {children}
        </main>
        {!showSetup && <SettingsDialog />}
        <InitialSetupScreen ready={pluginsReady} />
      </SelfHostedSyncStatusProvider>
      <SyncConfirmDialog />
      <MemoryAutoNotifications />
      {pluginsReady && !showSetup && <ChatScheduleRuntime />}
      <WebClipperBridge />
      <DesktopScreenshotBridge ready={pluginsReady} />
      <LocalMcpBridge />
      <PluginHostBridge ready={pluginsReady} locale={currentLocale} />
      <PluginCommandPalette />
      <PluginDialogHost />
      <CloseBehaviorGuard />
    </TextSizeProvider>
  );
}
