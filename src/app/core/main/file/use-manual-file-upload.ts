'use client'

import { confirm } from '@tauri-apps/plugin-dialog'
import { useTranslations } from 'next-intl'
import { uploadLocalLibraryFile, uploadLocalLibraryFolder, type PullAllProgress } from '@/lib/sync/remote-library'
import { UploadCancelled } from '@/lib/sync/write-condition'
import { trackLibraryTransfer } from '@/stores/sync-activity'

export function useManualFileUpload() {
  const t = useTranslations('article.file.context')
  const common = useTranslations('common')

  return async (path: string) => {
    try {
      return await trackLibraryTransfer('upload-files', path, () =>
        uploadLocalLibraryFile(path, () => confirm(t('overwriteRemoteMessage', { path }), {
          title: t('overwriteRemoteTitle'),
          kind: 'warning',
          okLabel: t('overwriteRemoteAction'),
          cancelLabel: common('cancel'),
        })))
    } catch (error) {
      if (error instanceof UploadCancelled) return null
      throw error
    }
  }
}

export function useManualFolderUpload() {
  const t = useTranslations('article.file.context')

  return (folder: string, onProgress: (progress: PullAllProgress) => void) =>
    trackLibraryTransfer('upload-files', folder, report =>
      uploadLocalLibraryFolder(folder, report, path => confirm(t('folderConflictMessage', { folder, path }), {
        title: t('folderConflictTitle'),
        kind: 'warning',
        okLabel: t('folderOverwriteAll'),
        cancelLabel: t('folderSkipAll'),
      })), onProgress)
}
