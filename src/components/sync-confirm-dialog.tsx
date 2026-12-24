'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { IgnoreSyncFailureButton, RestoreRemoteButton } from '@/components/record-sync-status-banner'
import {
  retryAutoDataSync,
  subscribeAutoDataSyncState,
  type AutoDataSyncState,
} from '@/lib/sync/auto-data-sync-queue'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { syncErrorText, useSyncActivity } from '@/stores/sync-activity'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { usePlatformSwitchStore } from '@/stores/sync-platform-switch'
import useSettingStore from '@/stores/setting'
import { toast } from '@/hooks/use-toast'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Calendar, User, GitMerge, ArrowDownToLine, ArrowUpFromLine, X } from 'lucide-react'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import 'dayjs/locale/zh-cn'
import 'dayjs/locale/en'
import 'dayjs/locale/ja'
import 'dayjs/locale/pt-br'
import 'dayjs/locale/de'
import { useI18n } from '@/hooks/useI18n'
import { useSyncConfirmStore } from '@/stores/sync-confirm'
import { useIsMobile } from '@/hooks/use-mobile'
import { isMobileDevice as checkIsMobileDevice } from '@/lib/check'

// Mounted once by the layout, even when no status panel is visible.
function DataSyncIssueDialog({ fileDialogOpen }: { fileDialogOpen: boolean }) {
  const t = useTranslations('syncOverview')
  const settings = useTranslations('settings.sync')
  const errors = useTranslations('settings.sync.switchPlan')
  const [issue, setIssue] = useState<AutoDataSyncState | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const offline = useSyncActivity(state => state.offline)
  const setup = useInitialSetupStore(state => !state.hydrated || state.visible)
  const switching = usePlatformSwitchStore(state => Boolean(state.platform && state.step !== 'completed'))
  const method = useSettingStore(state => state.primaryBackupMethod)

  useEffect(() => {
    // A batch can report a domain failure before it starts the next download.
    // Wait for the final status so the dialog doesn't flash between domains.
    let pending: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeAutoDataSyncState(next => {
      clearTimeout(pending)
      if (next.phase === 'failed') {
        pending = setTimeout(() => setIssue(next), 250)
      } else {
        setIssue(null)
        if (next.phase === 'idle' && !next.backgroundRetryDomains.length) setDismissed(null)
      }
    })
    return () => {
      clearTimeout(pending)
      unsubscribe()
    }
  }, [])

  // Finishing another category can republish the same outstanding issue.
  const issueKey = issue && JSON.stringify([method, issue.affectedDomains, issue.lastError,
    issue.syncMode === 'manual' ? issue.lastFailedAt : null])
  if (!issue || dismissed === issueKey || fileDialogOpen || setup || switching
    || method === 'local' || method === 'selfHosted') return null

  const domains = issue.affectedDomains.map(domain => t(domain)).join(t('typeSeparator'))
  const reason = issue.lastError && syncErrorText(formatSyncDataError(issue.lastError, errors))
  async function retry() {
    setDismissed(null)
    setRetrying(true)
    try {
      await retryAutoDataSync()
    } catch (error) {
      toast({ title: t('failed'), description: syncErrorText(error), variant: 'destructive' })
    } finally {
      setRetrying(false)
    }
  }

  return (
    <AlertDialog open onOpenChange={open => { if (!open) setDismissed(issueKey) }}>
      <AlertDialogContent className="sync-conflict-dialog max-h-[85dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {[domains, t('failed')].filter(Boolean).join(' · ')}
          </AlertDialogTitle>
          <AlertDialogDescription className="max-h-[35dvh] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
            {reason || t('activity.other')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <details key={issueKey} className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">{settings('recoveryTools')}</summary>
          <p className="my-2 text-xs leading-relaxed text-muted-foreground">{settings('restoreFromRemoteHint')}</p>
          <RestoreRemoteButton disabled={retrying} onStart={() => setDismissed(issueKey)} />
        </details>
        {domains && <p className="text-sm text-muted-foreground">{t('ignoreHint')}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>{settings('autoDataSyncConflictLater')}</AlertDialogCancel>
          {domains && <IgnoreSyncFailureButton failedAt={issue.lastFailedAt} />}
          <Button type="button" disabled={offline || retrying} onClick={() => void retry()}>
            {retrying ? t('syncing') : t('retry')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// 初始化 dayjs 插件
dayjs.extend(relativeTime)

export function SyncConfirmDialog() {
  const { currentLocale } = useI18n()
  const isMobile = useIsMobile() || checkIsMobileDevice()
  const {
    isOpen,
    dialogType,
    fileName,
    commitInfo,
    onConfirm,
    onCancel,
    onKeepLocal,
    onMerge,
    onIgnore,
    hideConfirmDialog,
  } = useSyncConfirmStore()

  const getLocale = () => {
    switch (currentLocale) {
      case 'zh': return 'zh-cn'
      case 'ja': return 'ja'
      case 'pt-BR': return 'pt-br'
      case 'de': return 'de'
      default: return 'en'
    }
  }

  const formatDate = (date: Date) => {
    return dayjs(date).locale(getLocale()).fromNow()
  }

  const handleConfirm = () => {
    onConfirm?.()
    hideConfirmDialog()
  }

  const handleCancel = () => {
    onCancel?.()
    hideConfirmDialog()
  }

  const handleKeepLocal = () => {
    onKeepLocal?.()
    hideConfirmDialog()
  }

  const handleMerge = () => {
    onMerge?.()
    hideConfirmDialog()
  }

  const handleIgnore = () => {
    onIgnore?.()
    hideConfirmDialog()
  }

  const isPullDialog = dialogType === 'pull'
  const isConflictDialog = dialogType === 'conflict'

  return (
    <>
      <DataSyncIssueDialog fileDialogOpen={isOpen} />
      {isMobile ? (
        <Drawer open={isOpen} onOpenChange={hideConfirmDialog}>
          <DrawerContent className="max-h-[85vh]">
            {isPullDialog && (
              <>
                <DrawerHeader>
                  <DrawerTitle className="flex items-center gap-2">
                    <ArrowDownToLine className="h-5 w-5" />
                    检测到远程文件更新
                  </DrawerTitle>
                  <DrawerDescription>
                    文件 <span className="font-mono bg-muted px-1 rounded">{fileName}</span> 有远程更新
                  </DrawerDescription>
                </DrawerHeader>

                <div className="flex flex-col gap-4 overflow-y-auto px-4">
                  {commitInfo && (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-medium">最新提交信息</h4>
                        <Badge variant="outline" className="text-xs">
                          {commitInfo.sha.slice(0, 7)}
                        </Badge>
                      </div>

                      <div className="flex flex-col gap-3 rounded-lg bg-muted/30 p-4">
                        <div>
                          <p className="text-sm font-medium mb-1">提交消息</p>
                          <p className="text-sm">{commitInfo.message}</p>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between text-sm text-muted-foreground gap-2">
                          <div className="flex items-center gap-4">
                            <div className="flex items-center gap-1">
                              <User className="h-4 w-4" />
                              {commitInfo.author}
                            </div>
                            <div className="flex items-center gap-1">
                              <Calendar className="h-4 w-4" />
                              {formatDate(commitInfo.date)}
                            </div>
                          </div>

                          {(commitInfo.additions !== undefined || commitInfo.deletions !== undefined) && (
                            <div className="flex items-center gap-2">
                              {commitInfo.additions !== undefined && commitInfo.additions > 0 && (
                                <Badge variant="secondary">
                                  +{commitInfo.additions}
                                </Badge>
                              )}
                              {commitInfo.deletions !== undefined && commitInfo.deletions > 0 && (
                                <Badge variant="destructive" className="text-xs">
                                  -{commitInfo.deletions}
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <DrawerFooter className="flex-row gap-2">
                  {onIgnore && (
                    <Button variant="outline" onClick={handleIgnore} className="flex-1">
                      忽略
                    </Button>
                  )}
                  <Button variant="outline" onClick={handleCancel} className="flex-1">
                    取消
                  </Button>
                  <Button onClick={handleConfirm} className="flex-1">
                    确认拉取
                  </Button>
                </DrawerFooter>
              </>
            )}

            {isConflictDialog && (
              <>
                <DrawerHeader>
                  <DrawerTitle className="flex items-center gap-2">
                    <GitMerge className="h-5 w-5" />
                    文件冲突检测
                  </DrawerTitle>
                  <DrawerDescription>
                    文件 <span className="font-mono bg-muted px-1 rounded">{fileName}</span> 存在冲突
                  </DrawerDescription>
                </DrawerHeader>

                <div className="flex flex-col gap-4 overflow-y-auto px-4">
                  {commitInfo && (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-medium">远程版本信息</h4>
                        <Badge variant="outline" className="text-xs">
                          {commitInfo.sha.slice(0, 7)}
                        </Badge>
                      </div>

                      <div className="flex flex-col gap-2 rounded-lg bg-muted/30 p-4">
                        <div>
                          <p className="text-sm font-medium mb-1">提交消息</p>
                          <p className="text-sm">{commitInfo.message}</p>
                        </div>
                        <div className="flex items-center gap-4 text-sm text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <User className="h-4 w-4" />
                            {commitInfo.author}
                          </div>
                          <div className="flex items-center gap-1">
                            <Calendar className="h-4 w-4" />
                            {formatDate(commitInfo.date)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  <Alert>
                    <AlertDescription>
                      请选择如何处理此冲突：保留本地版本、保留远程版本，或取消后手动合并。
                    </AlertDescription>
                  </Alert>
                </div>

                <DrawerFooter className="flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2 w-full">
                    <Button variant="outline" onClick={handleKeepLocal} className="gap-2">
                      <ArrowUpFromLine className="h-4 w-4" />
                      保留本地
                    </Button>
                    <Button variant="default" onClick={handleConfirm} className="gap-2">
                      <ArrowDownToLine className="h-4 w-4" />
                      保留远程
                    </Button>
                  </div>
                  {onMerge && (
                    <Button variant="secondary" onClick={handleMerge} className="w-full gap-2">
                      <GitMerge className="h-4 w-4" />
                      合并两者
                    </Button>
                  )}
                  <Button variant="ghost" onClick={handleCancel} className="w-full gap-2">
                    <X className="h-4 w-4" />
                    取消
                  </Button>
                </DrawerFooter>
              </>
            )}

          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={isOpen} onOpenChange={hideConfirmDialog}>
          <DialogContent className="max-w-2xl">
            {isPullDialog && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <ArrowDownToLine className="h-5 w-5" />
                    检测到远程文件更新
                  </DialogTitle>
                  <DialogDescription>
                    文件 <span className="font-mono bg-muted px-1 rounded">{fileName}</span> 有远程更新
                  </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-4 py-4">
                  {commitInfo && (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-medium">最新提交信息</h4>
                        <Badge variant="outline" className="text-xs">
                          {commitInfo.sha.slice(0, 7)}
                        </Badge>
                      </div>

                      <div className="flex flex-col gap-3 rounded-lg bg-muted/30 p-4">
                        <div>
                          <p className="text-sm font-medium mb-1">提交消息</p>
                          <p className="text-sm">{commitInfo.message}</p>
                        </div>

                        <div className="flex items-center justify-between text-sm text-muted-foreground">
                          <div className="flex items-center gap-4">
                            <div className="flex items-center gap-1">
                              <User className="h-4 w-4" />
                              {commitInfo.author}
                            </div>
                            <div className="flex items-center gap-1">
                              <Calendar className="h-4 w-4" />
                              {formatDate(commitInfo.date)}
                            </div>
                          </div>

                          {(commitInfo.additions !== undefined || commitInfo.deletions !== undefined) && (
                            <div className="flex items-center gap-2">
                              {commitInfo.additions !== undefined && commitInfo.additions > 0 && (
                                <Badge variant="secondary">
                                  +{commitInfo.additions}
                                </Badge>
                              )}
                              {commitInfo.deletions !== undefined && commitInfo.deletions > 0 && (
                                <Badge variant="destructive" className="text-xs">
                                  -{commitInfo.deletions}
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <DialogFooter>
                  {onIgnore && (
                    <Button variant="outline" onClick={handleIgnore}>
                      忽略
                    </Button>
                  )}
                  <Button variant="outline" onClick={handleCancel}>
                    取消
                  </Button>
                  <Button onClick={handleConfirm}>
                    确认拉取
                  </Button>
                </DialogFooter>
              </>
            )}

            {isConflictDialog && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <GitMerge className="h-5 w-5" />
                    文件冲突检测
                  </DialogTitle>
                  <DialogDescription>
                    文件 <span className="font-mono bg-muted px-1 rounded">{fileName}</span> 存在冲突
                  </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-4 py-4">
                  {commitInfo && (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-medium">远程版本信息</h4>
                        <Badge variant="outline" className="text-xs">
                          {commitInfo.sha.slice(0, 7)}
                        </Badge>
                      </div>

                      <div className="flex flex-col gap-2 rounded-lg bg-muted/30 p-4">
                        <div>
                          <p className="text-sm font-medium mb-1">提交消息</p>
                          <p className="text-sm">{commitInfo.message}</p>
                        </div>
                        <div className="flex items-center gap-4 text-sm text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <User className="h-4 w-4" />
                            {commitInfo.author}
                          </div>
                          <div className="flex items-center gap-1">
                            <Calendar className="h-4 w-4" />
                            {formatDate(commitInfo.date)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  <Alert>
                    <AlertDescription>
                      请选择如何处理此冲突：保留本地版本、保留远程版本，或取消后手动合并。
                    </AlertDescription>
                  </Alert>
                </div>

                <DialogFooter className="gap-2">
                  <Button variant="outline" onClick={handleKeepLocal} className="gap-2">
                    <ArrowUpFromLine className="h-4 w-4" />
                    保留本地
                  </Button>
                  {onMerge && (
                    <Button variant="secondary" onClick={handleMerge} className="gap-2">
                      <GitMerge className="h-4 w-4" />
                      合并两者
                    </Button>
                  )}
                  <Button variant="default" onClick={handleConfirm} className="gap-2">
                    <ArrowDownToLine className="h-4 w-4" />
                    保留远程
                  </Button>
                  <Button variant="ghost" onClick={handleCancel} className="gap-2">
                    <X className="h-4 w-4" />
                    取消
                  </Button>
                </DialogFooter>
              </>
            )}

          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
