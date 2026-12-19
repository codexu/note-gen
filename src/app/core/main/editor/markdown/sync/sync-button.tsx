'use client'

import { ArrowUpCircle, CheckCircle, Loader2, XCircle } from 'lucide-react'
import { useCallback, useEffect, useState, useRef } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { toast } from '@/hooks/use-toast'
import useArticleStore from '@/stores/article'
import useSyncStore from '@/stores/sync'
import useSettingStore from '@/stores/setting'
import { useShallow } from 'zustand/react/shallow'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { getFilePathOptions } from '@/lib/workspace'
import { isSyncConfigured } from '@/lib/sync/sync-manager'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import { prepareActiveEditorDeactivationDurably } from '@/lib/editor-deactivation'
import emitter, { type Events } from '@/lib/emitter'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { useSyncActivity } from '@/stores/sync-activity'

interface PushSyncOptions {
  getMarkdown?: () => string
  prepareExternalAction?: () => boolean
}

function getDocumentSyncContext(state: ReturnType<typeof useSettingStore.getState>) {
  return {
    workspacePath: state.workspacePath,
    primaryBackupMethod: state.primaryBackupMethod,
    githubCustomSyncRepo: state.githubCustomSyncRepo,
    giteeCustomSyncRepo: state.giteeCustomSyncRepo,
    gitlabCustomSyncRepo: state.gitlabCustomSyncRepo,
    giteaCustomSyncRepo: state.giteaCustomSyncRepo,
    accessToken: state.accessToken,
    githubUsername: state.githubUsername,
    giteeAccessToken: state.giteeAccessToken,
    gitlabAccessToken: state.gitlabAccessToken,
    gitlabUsername: state.gitlabUsername,
    gitlabInstanceType: state.gitlabInstanceType,
    gitlabCustomUrl: state.gitlabCustomUrl,
    giteaAccessToken: state.giteaAccessToken,
    giteaUsername: state.giteaUsername,
    giteaInstanceType: state.giteaInstanceType,
    giteaCustomUrl: state.giteaCustomUrl,
  }
}

let documentSyncContextRevision = 0

export function useDocumentSyncConfiguration() {
  const context = useSettingStore(useShallow(getDocumentSyncContext))
  const contextSnapshotRef = useRef<{ context: typeof context; key: string } | null>(null)
  if (!contextSnapshotRef.current || contextSnapshotRef.current.context !== context) {
    contextSnapshotRef.current = { context, key: `document-sync:${++documentSyncContextRevision}` }
  }
  const scope = useSyncActivity(state => state.scope)
  const contextKey = contextSnapshotRef.current.key + (scope ?? '')
  const providerCheck = useSyncStore(state => state.providerChecks[context.primaryBackupMethod])
  const settingsOpen = useSettingsDialogStore(state => state.open)
  const [configuration, setConfiguration] = useState({ key: '', configured: false })

  useEffect(() => {
    let cancelled = false
    if (context.primaryBackupMethod === 'local' || context.primaryBackupMethod === 'selfHosted') {
      setConfiguration({ key: contextKey, configured: false })
      return
    }
    isSyncConfigured().then(configured => {
      if (!cancelled) setConfiguration({ key: contextKey, configured })
    }).catch(() => {
      if (!cancelled) setConfiguration({ key: contextKey, configured: false })
    })
    return () => { cancelled = true }
  }, [contextKey, context.primaryBackupMethod, providerCheck, settingsOpen])

  const isContextCurrent = useCallback(() => {
    const current = getDocumentSyncContext(useSettingStore.getState())
    return useSyncActivity.getState().scope === scope && (Object.keys(context) as Array<keyof typeof context>).every(key => current[key] === context[key])
  }, [context, scope])

  return { configured: configuration.key === contextKey && configuration.configured, contextKey, isContextCurrent }
}

export function usePushSync({ getMarkdown, prepareExternalAction }: PushSyncOptions = {}) {
  const t = useTranslations()
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const [isLoading, setIsLoading] = useState(false)
  const { configured: isConfigured, contextKey, isContextCurrent } = useDocumentSyncConfiguration()
  const activeContext = `${contextKey}:${activeFilePath ?? ''}`
  const activeContextRef = useRef(activeContext)
  activeContextRef.current = activeContext
  const mountedRef = useRef(false)
  const pushInFlightRef = useRef(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [showError, setShowError] = useState(false)
  const [lastPushTime, setLastPushTime] = useState<Date | null>(null)
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setIsLoading(false)
    setShowSuccess(false)
    setShowError(false)
    setLastPushTime(null)
    return () => {
      if (successTimerRef.current) clearTimeout(successTimerRef.current)
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
    }
  }, [activeContext])

  // 监听推送开始事件
  useEffect(() => {
    const handlePushStarted = (event: { path: string }) => {
      if (activeFilePath && event.path === activeFilePath && activeContextRef.current === activeContext && isContextCurrent()) {
        setIsLoading(true)
      }
    }
    emitter.on('sync-push-started', handlePushStarted)
    return () => {
      emitter.off('sync-push-started', handlePushStarted)
    }
  }, [activeFilePath, activeContext, isContextCurrent])

  // 监听推送完成事件
  useEffect(() => {
    const handlePushCompleted = (event: Events['sync-push-completed']) => {
      if (activeFilePath && event.path === activeFilePath && activeContextRef.current === activeContext && isContextCurrent()) {
        setIsLoading(false)
        if (event.superseded || event.conflict) {
          setShowSuccess(false)
          setShowError(false)
          return
        }
        if (event.success) {
          // 显示成功状态
          setShowError(false)
          setShowSuccess(true)
          setLastPushTime(new Date())
          // 5秒后恢复
          if (successTimerRef.current) {
            clearTimeout(successTimerRef.current)
          }
          successTimerRef.current = setTimeout(() => {
            setShowSuccess(false)
          }, 5000)
        } else {
          // 显示失败状态
          setShowSuccess(false)
          setShowError(true)
          // 5秒后恢复
          if (errorTimerRef.current) {
            clearTimeout(errorTimerRef.current)
          }
          errorTimerRef.current = setTimeout(() => {
            setShowError(false)
          }, 5000)
        }
      }
    }
    emitter.on('sync-push-completed', handlePushCompleted)
    return () => {
      emitter.off('sync-push-completed', handlePushCompleted)
      if (successTimerRef.current) {
        clearTimeout(successTimerRef.current)
      }
      if (errorTimerRef.current) {
        clearTimeout(errorTimerRef.current)
      }
    }
  }, [activeFilePath, activeContext, isContextCurrent])

  // Push to remote
  const handlePush = useCallback(async () => {
    if (!activeFilePath || !isConfigured || isLoading || pushInFlightRef.current) return
    if (prepareExternalAction && !prepareExternalAction()) return
    const current = () => mountedRef.current && isContextCurrent() && activeContextRef.current === activeContext
      && useArticleStore.getState().activeFilePath === activeFilePath
    pushInFlightRef.current = true
    setIsLoading(true)
    try {
      if (!await prepareActiveEditorDeactivationDurably(activeFilePath) || !current()) return
      await useArticleStore.getState().flushPendingArticleSave(activeFilePath)
      if (!current()) return
      const options = await getFilePathOptions(activeFilePath)
      const disk = await readTextFile(options.path, { baseDir: options.baseDir })
      if (!current()) return
      if (getMarkdown && getMarkdown() !== disk) throw new Error(t('syncOverview.activity.saveFailed'))
      await getSyncPushQueue().retry([activeFilePath])
      if (current() && useSyncActivity.getState().files.get(activeFilePath)?.phase === 'conflict') {
        useSyncActivity.setState({ requested: activeFilePath })
      }
    } catch (error) {
      if (current()) toast({ title: t('syncOverview.document.failed'),
        description: error instanceof Error ? error.message : String(error), variant: 'destructive' })
    } finally {
      pushInFlightRef.current = false
      if (current()) setIsLoading(false)
    }
  }, [activeFilePath, activeContext, getMarkdown, isConfigured, isContextCurrent, isLoading, prepareExternalAction, t])

  return {
    configured: isConfigured,
    contextKey,
    isContextCurrent,
    path: activeFilePath,
    busy: isLoading,
    error: showError,
    success: showSuccess,
    lastPushTime,
    push: handlePush,
  }
}

export function SyncButton(props: PushSyncOptions) {
  const a = useTranslations('syncOverview.activity')
  const t = useTranslations('syncOverview.document')
  const locale = useLocale()
  const offline = useSyncActivity(state => state.offline)
  const {
    configured: isConfigured,
    path: activeFilePath,
    busy: isLoading,
    error: showError,
    success: showSuccess,
    lastPushTime,
    push: handlePush,
  } = usePushSync(props)

  const phase = useSyncActivity(state => activeFilePath && state.files.get(activeFilePath)?.phase)
  if (!isConfigured || !activeFilePath || phase === 'conflict') return null

  // 格式化时间
  const formatTime = (date: Date) => {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }

  return (
    <div className="flex items-center gap-1.5">
      {/* 上传中显示文字 */}
      {isLoading && (
        <span className="text-xs text-muted-foreground flex items-center gap-1">
          <Loader2 size={12} className="animate-spin" />
          {a('uploading')}
        </span>
      )}

      {/* 成功推送状态 */}
      {showSuccess && !isLoading && (
        <span className="text-xs text-green-500 flex items-center gap-1 animate-pulse">
          <CheckCircle size={12} />
          {lastPushTime && formatTime(lastPushTime)}
        </span>
      )}

      {/* 失败推送状态 */}
      {showError && !isLoading && (
        <span className="text-xs text-red-500 flex items-center gap-1">
          <XCircle size={12} />
          {t('failed')}
        </span>
      )}

      {/* 同步按钮 */}
      {!showSuccess && !showError && !isLoading && (
        <button
          onClick={handlePush}
          disabled={isLoading || offline}
          className={cn(
            'p-0.5 rounded transition-colors flex items-center gap-1 text-muted-foreground hover:text-foreground hover:bg-muted'
          )}
          title={offline ? a('offline') : t('upload')}
        >
          <ArrowUpCircle size={14} />
          <span className="text-xs">{a('pushLabel')}</span>
        </button>
      )}
    </div>
  )
}

export default SyncButton
