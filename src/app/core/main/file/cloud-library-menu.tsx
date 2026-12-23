'use client'

import { confirm } from '@tauri-apps/plugin-dialog'
import { ArrowDownAZ, Calendar, Clock, Link2, Cloud, Database, DatabaseZap, Download, EllipsisVertical, LoaderCircle, PackageOpen, RefreshCw, SortAsc, SortDesc, Upload } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { linkPreference } from './file-moves'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ResponsiveActionMenu, type ResponsiveActionMenuItem } from '@/components/responsive-action-menu'
import { toast } from '@/hooks/use-toast'
import useArticleStore from '@/stores/article'
import type { SortDirection, SortType } from '@/stores/article'
import useCloudLibraryStore from '@/stores/cloud-library'
import { trackLibraryTransfer } from '@/stores/sync-activity'
import useSettingStore from '@/stores/setting'
import useVectorStore from '@/stores/vector'
import { cn } from '@/lib/utils'
import { getSyncConfiguration } from './file-tree-action-policy'

type CloudLibraryMenuSortOptions = {
  direction: SortDirection
  setDirection: (direction: SortDirection) => Promise<void>
  setType: (type: SortType) => Promise<void>
  type: SortType
}

export function CloudLibraryMenu({
  className,
  actions = [],
  sortOptions,
  onRefresh,
  onOpenSyncSettings,
  refreshing = false,
}: {
  className?: string
  actions?: ResponsiveActionMenuItem[]
  sortOptions?: CloudLibraryMenuSortOptions
  onRefresh?: () => void
  onOpenSyncSettings?: () => void
  refreshing?: boolean
}) {
  const t = useTranslations('article.file.cloudLibrary')
  const tToolbar = useTranslations('article.file.toolbar')
  const tOperations = useTranslations('article.file.operations')
  const [updateLinks, setUpdateLinks] = useState(() =>
    typeof window === 'undefined' || localStorage.getItem(linkPreference) !== 'off'
  )
  const tSync = useTranslations('settings.sync')
  const router = useRouter()
  const supportsManualTransfers = useSettingStore(state => state.primaryBackupMethod !== 'selfHosted')
  const {
    loadFileTree,
    loadRemoteSyncFiles,
    markFileRemote,
    initVectorIndexedFiles,
    syncStaticAssets,
    initSyncStaticAssets,
    setSyncStaticAssets,
    showCloudFiles,
    initShowCloudFiles,
    setShowCloudFiles,
    showAssetsFolders,
    initShowAssetsFolders,
    setShowAssetsFolders,
  } = useArticleStore()
  const { processAllDocuments, isProcessing, isAutoVectorEnabled, setAutoVectorEnabled } = useVectorStore()
  const {
    operation,
    pullAllFiles,
    uploadAllFiles,
    uploadKnowledgeBase,
    downloadKnowledgeBase,
  } = useCloudLibraryStore()
  const busy = operation !== null || isProcessing

  useEffect(() => {
    void initSyncStaticAssets()
    void initShowCloudFiles()
    void initShowAssetsFolders()
  }, [initShowAssetsFolders, initShowCloudFiles, initSyncStaticAssets])

  async function ensureSyncConfigured() {
    const sync = await getSyncConfiguration()
    if (sync.configured) return true

    toast({
      description: sync.reason === 'missing-repository'
        ? tSync('repositoryRequired')
        : tSync('status.unconfigured'),
      variant: 'destructive',
    })
    onOpenSyncSettings?.()
    router.replace('/mobile/setting/pages/sync')
    return false
  }

  async function handlePullAll() {
    if (!supportsManualTransfers || !await ensureSyncConfigured()) return
    try {
      const result = await trackLibraryTransfer('pull-files', '', report =>
        pullAllFiles(report, { includeStaticAssets: true }))
      await loadFileTree()
      toast({
        title: t('pullComplete'),
        description: t('pullResult', {
          downloaded: result.downloaded,
          skipped: result.skipped,
          failed: result.failed.length,
        }),
        variant: result.failed.length > 0 ? 'destructive' : 'default',
      })
    } catch (error) {
      toast({
        title: t('operationFailed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  async function handleUploadAll() {
    if (!supportsManualTransfers || !await ensureSyncConfigured()) return
    const accepted = await confirm(t(syncStaticAssets ? 'uploadFilesWithAssetsWarning' : 'uploadFilesWarning'), {
      title: t('uploadFiles'),
      kind: 'warning',
    })
    if (!accepted) return

    try {
      const result = await trackLibraryTransfer('upload-files', '',
        report => uploadAllFiles(report, { includeStaticAssets: syncStaticAssets }),
        progress => {
          if (progress.phase === 'uploaded' && progress.path && progress.sha) {
            markFileRemote(progress.path, progress.sha)
          }
        }
      )
      await loadFileTree({ skipRemoteSync: true })
      await loadRemoteSyncFiles()
      toast({
        title: t('uploadFilesComplete'),
        description: t('uploadFilesResult', {
          uploaded: result.uploaded,
          failed: result.failed.length,
        }),
        variant: result.failed.length > 0 ? 'destructive' : 'default',
      })
    } catch (error) {
      toast({
        title: t('operationFailed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  async function handleUploadKnowledgeBase() {
    if (!await ensureSyncConfigured()) return
    const accepted = await confirm(t('uploadPrivacyWarning'), {
      title: t('uploadKnowledgeBase'),
      kind: 'warning',
    })
    if (!accepted) return

    try {
      const manifest = await uploadKnowledgeBase()
      toast({
        title: t('uploadComplete'),
        description: t('knowledgeResult', {
          documents: manifest.documentCount,
          vectors: manifest.vectorCount,
        }),
      })
    } catch (error) {
      toast({
        title: t('operationFailed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  async function handleDownloadKnowledgeBase() {
    if (!await ensureSyncConfigured()) return
    const accepted = await confirm(t('downloadOverwriteWarning'), {
      title: t('downloadKnowledgeBase'),
      kind: 'warning',
    })
    if (!accepted) return

    try {
      const result = await downloadKnowledgeBase()
      await initVectorIndexedFiles()
      toast({
        title: t('downloadComplete'),
        description: result.missingSourceFiles.length > 0
          ? t('missingSources', { count: result.missingSourceFiles.length })
          : t('knowledgeResult', {
              documents: result.manifest.documentCount,
              vectors: result.manifest.vectorCount,
            }),
      })
    } catch (error) {
      toast({
        title: t('operationFailed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  return (
    <ResponsiveActionMenu
      title={t('more')}
      desktopAlign="start"
      desktopClassName="w-72"
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('relative focus-visible:border-transparent focus-visible:ring-0', className)}
          disabled={busy}
          aria-label={t('more')}
          title={t('more')}
        >
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <EllipsisVertical className="size-4" />}
        </Button>
      }
      items={[
        ...actions,
        ...(onRefresh ? [{
          key: 'refresh-files',
          label: tToolbar('refresh'),
          icon: <RefreshCw />,
          onSelect: onRefresh,
          disabled: refreshing,
        }] : []),
        {
          key: 'show-assets-folders',
          label: t('showAssetsFolders'),
          icon: <PackageOpen />,
          groupLabel: t('fileView'),
          keepOpen: true,
          onSelect: () => setShowAssetsFolders(!showAssetsFolders),
          selected: showAssetsFolders,
        },
        {
          key: 'show-remote',
          label: t('showRemoteFiles'),
          icon: <Cloud />,
          keepOpen: true,
          onSelect: () => setShowCloudFiles(!showCloudFiles),
          end: (
            <Switch
              className="ml-auto"
              checked={showCloudFiles}
              onClick={event => event.stopPropagation()}
              onCheckedChange={checked => void setShowCloudFiles(checked)}
              aria-label={t('showRemoteFiles')}
            />
          ),
        },
        {
          key: 'update-links',
          label: tOperations('updateLinks'),
          icon: <Link2 />,
          keepOpen: true,
          selected: updateLinks,
          onSelect: () => {
            localStorage.setItem(linkPreference, updateLinks ? 'off' : 'on')
            setUpdateLinks(!updateLinks)
          },
        },
        {
          key: 'static-assets',
          label: t('syncStaticAssets'),
          icon: <PackageOpen />,
          keepOpen: true,
          onSelect: () => setSyncStaticAssets(!syncStaticAssets),
          end: (
            <Switch
              className="ml-auto"
              checked={syncStaticAssets}
              onClick={event => event.stopPropagation()}
              onCheckedChange={checked => void setSyncStaticAssets(checked)}
              aria-label={t('syncStaticAssets')}
            />
          ),
        },
        ...(sortOptions ? [{
          key: 'sort-name',
          label: tToolbar('sortByName'),
          icon: <ArrowDownAZ />,
          selected: sortOptions.type === 'name',
          separatorBefore: true,
          groupLabel: tToolbar('sort'),
          onSelect: () => sortOptions.setType('name'),
        }, {
          key: 'sort-created',
          label: tToolbar('sortByCreated'),
          icon: <Calendar />,
          selected: sortOptions.type === 'created',
          onSelect: () => sortOptions.setType('created'),
        }, {
          key: 'sort-modified',
          label: tToolbar('sortByModified'),
          icon: <Clock />,
          selected: sortOptions.type === 'modified',
          onSelect: () => sortOptions.setType('modified'),
        }, {
          key: 'sort-direction',
          label: sortOptions.direction === 'asc' ? tToolbar('sortDesc') : tToolbar('sortAsc'),
          icon: sortOptions.direction === 'asc' ? <SortDesc /> : <SortAsc />,
          onSelect: () => sortOptions.setDirection(sortOptions.direction === 'asc' ? 'desc' : 'asc'),
        }] : []),
        ...(supportsManualTransfers ? [{
          key: 'upload-files',
          label: t('uploadFiles'),
          icon: <Upload />,
          separatorBefore: true,
          groupLabel: t('syncFiles'),
          onSelect: handleUploadAll,
          disabled: busy,
        },
        { key: 'download-files', label: t('downloadFiles'), icon: <Download />, onSelect: handlePullAll, disabled: busy }] : []),
        {
          key: 'auto-vector',
          label: t('autoUpdate'),
          icon: <DatabaseZap />,
          separatorBefore: true,
          groupLabel: t('knowledgeBase'),
          keepOpen: true,
          onSelect: () => setAutoVectorEnabled(!isAutoVectorEnabled),
          end: (
            <Switch
              className="ml-auto"
              checked={isAutoVectorEnabled}
              onClick={event => event.stopPropagation()}
              onCheckedChange={checked => void setAutoVectorEnabled(checked)}
              aria-label={t('autoUpdate')}
            />
          ),
        },
        { key: 'recalculate', label: t('recalculate'), icon: <Database />, onSelect: processAllDocuments, disabled: busy },
        { key: 'upload-kb', label: t('uploadKnowledgeBase'), icon: <Upload />, onSelect: handleUploadKnowledgeBase, disabled: busy },
        { key: 'download-kb', label: t('downloadKnowledgeBase'), icon: <Download />, onSelect: handleDownloadKnowledgeBase, disabled: busy },
      ]}
    />
  )
}
