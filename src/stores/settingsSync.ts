import type { RemoteWriteCondition } from '@/lib/sync/write-condition'
import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'
import { filterSyncData, mergeSyncData, shouldExcludeFromSync } from '@/config/sync-exclusions'
import { uploadFile as uploadGithubFile, getFiles as githubGetFiles, decodeBase64ToString } from '@/lib/sync/github'
import { uploadFile as uploadGiteeFile, getFiles as giteeGetFiles } from '@/lib/sync/gitee'
import { uploadFile as uploadGitlabFile, getFiles as gitlabGetFiles, getFileContent as gitlabGetFileContent } from '@/lib/sync/gitlab'
import { uploadFile as uploadGiteaFile, getFiles as giteaGetFiles, getFileContent as giteaGetFileContent } from '@/lib/sync/gitea'
import { getRemoteFileContent, isMissingRemoteFileError, parseSyncJson } from '@/lib/sync/remote-file'
import { normalizeRecordToolbarOrder } from '@/lib/record-display-preferences'
import { getDataSyncRepoName } from '@/lib/sync/repo-utils'
import { s3Download, s3Upload } from '@/lib/sync/s3'
import { webdavDownload, webdavUpload } from '@/lib/sync/webdav'
import { cloudFolderDownload, cloudFolderUpload } from '@/lib/sync/cloud-folder'
import { setAutoDataSyncApplyingRemote } from '@/lib/sync/auto-data-sync-queue'
import type { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'

type SettingsSyncProvider = 'local' | 'github' | 'gitee' | 'gitlab' | 'gitea' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'
type GitSettingsSyncProvider = Exclude<SettingsSyncProvider, 'local' | 's3' | 'webdav' | 'cloudFolder' | 'selfHosted'>
type RemoteFileEntry = {
  name?: string
  path?: string
  type?: string
  sha?: string
}
interface SettingsDownloadOptions {
  allowMissingRemote?: boolean
  current?: () => boolean
}
function debugSettingsSync(message: string, details?: Record<string, unknown>) {
  void message
  void details
}

function isRemoteFileEntry(value: unknown): value is RemoteFileEntry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getRemoteFileSha(file: unknown, filename: string): string | undefined {
  if (Array.isArray(file)) {
    return file.find((entry: unknown) => (
      isRemoteFileEntry(entry) &&
      entry.name === filename &&
      typeof entry.sha === 'string'
    ))?.sha
  }

  if (isRemoteFileEntry(file) && typeof file.sha === 'string') {
    return file.sha
  }

  return undefined
}

interface SettingsSyncState {
  syncState: boolean
  setSyncState: (syncState: boolean) => void
  
  lastSyncTime: string
  setLastSyncTime: (lastSyncTime: string) => void
  
  uploadSettings: (condition?: RemoteWriteCondition) => Promise<boolean>
  downloadSettings: (options?: SettingsDownloadOptions) => Promise<boolean>
}

const useSettingsSyncStore = create<SettingsSyncState>((set) => ({
  syncState: false,
  setSyncState: (syncState) => set({ syncState }),
  
  lastSyncTime: '',
  setLastSyncTime: (lastSyncTime) => set({ lastSyncTime }),
  
  /**
   * 上传配置到远程仓库
   * 会自动过滤掉不应同步的字段（如工作区路径等）
   */
  uploadSettings: async (condition) => {
    try {
      const store = await Store.load('store.json')
      const primaryBackupMethod = await store.get<SettingsSyncProvider>('primaryBackupMethod') || 'github'
      if (primaryBackupMethod === 'local') return false
      if (primaryBackupMethod === 'selfHosted') {
        const [{ enqueueSelfHostedSettingChange }, { getSelfHostedSyncRuntime }] = await Promise.all([
          import('@/db/self-hosted-sync'), import('@/lib/self-hosted-sync/runtime'),
        ])
        await enqueueSelfHostedSettingChange('manual-settings-upload')
        void getSelfHostedSyncRuntime().wake('settings:manual-upload')
        return true
      }
      const excludeSensitiveConfig = await store.get<boolean>('excludeSensitiveConfig') !== false
      debugSettingsSync('upload started', {
        provider: primaryBackupMethod,
        excludeSensitiveConfig,
      })
      
      // 获取所有配置项
      const allSettings: Record<string, unknown> = {}
      const entries = await store.entries()
      
      for (const [key, value] of entries) {
        allSettings[key] = value
      }
      
      // 过滤掉不应同步的字段
      const syncableSettings = filterSyncData(allSettings, { excludeSensitiveConfig })
      debugSettingsSync('settings filtered for upload', {
        totalKeys: Object.keys(allSettings).length,
        syncableKeys: Object.keys(syncableSettings).length,
        path: '.data/settings.json',
      })
      
      // 转换为 JSON 字符串
      const content = JSON.stringify(syncableSettings, null, 2)
      
      if (primaryBackupMethod === 's3') {
        const config = await store.get<S3Config>('s3SyncConfig')
        if (!config) {
          return false
        }

        const result = await s3Upload(config, '.data/settings.json', content)
        debugSettingsSync('s3 upload result', { success: Boolean(result) })
        if (result) {
          set({ lastSyncTime: new Date().toISOString() })
          return true
        }

        return false
      }

      if (primaryBackupMethod === 'webdav') {
        const config = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (!config) {
          return false
        }

        const result = await webdavUpload(config, '.data/settings.json', content)
        debugSettingsSync('webdav upload result', { success: Boolean(result) })
        if (result) {
          set({ lastSyncTime: new Date().toISOString() })
          return true
        }

        return false
      }

      if (primaryBackupMethod === 'cloudFolder') {
        const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (!config?.path) return false
        const result = await cloudFolderUpload(config, '.data/settings.json', content, condition)
        if (result) {
          set({ lastSyncTime: new Date().toISOString() })
          return true
        }
        return false
      }

      // 获取仓库名称
      const repoName = await getDataSyncRepoName(primaryBackupMethod as GitSettingsSyncProvider)
      
      // 根据主要备份方式选择上传函数
      let uploadFile: typeof uploadGithubFile
      let getFiles: typeof githubGetFiles
      
      switch (primaryBackupMethod) {
        case 'gitee':
          uploadFile = uploadGiteeFile
          getFiles = giteeGetFiles
          break
        case 'gitlab':
          uploadFile = uploadGitlabFile
          getFiles = gitlabGetFiles
          break
        case 'gitea':
          uploadFile = uploadGiteaFile
          getFiles = giteaGetFiles
          break
        default:
          uploadFile = uploadGithubFile
          getFiles = githubGetFiles
      }
      
      // 上传到远程仓库
      const settingsPath = '.data/settings.json'
      const existingFile = await getFiles({
        path: settingsPath,
        repo: repoName,
      })
      const existingSha = getRemoteFileSha(existingFile, 'settings.json')
      debugSettingsSync('git upload target resolved', {
        provider: primaryBackupMethod,
        path: settingsPath,
        hasExistingSha: Boolean(existingSha),
      })
      const result = await uploadFile({
        file: content,
        filename: 'settings.json',
        repo: repoName,
        path: settingsPath,
        sha: existingSha,
      })
      debugSettingsSync('git upload result', {
        provider: primaryBackupMethod,
        success: Boolean(result),
      })
      
      if (result) {
        // 更新最后同步时间
        const now = new Date().toISOString()
        set({ lastSyncTime: now })
        return true
      }
      
      return false
    } catch (error) {
      if (error instanceof Error && /SYNC_(?:SWITCH|ONEDRIVE)_/.test(error.message)) throw error
      console.error('Failed to upload settings:', error)
      debugSettingsSync('upload failed', {
        message: error instanceof Error ? error.message : 'unknown error',
      })
      return false
    }
  },
  
  /**
   * 从远程仓库下载配置
   * 会保留本地的排除字段（如工作区路径等）
   */
  downloadSettings: async (options: SettingsDownloadOptions = {}) => {
    try {
      const store = await Store.load('store.json')
      const primaryBackupMethod = await store.get<SettingsSyncProvider>('primaryBackupMethod') || 'github'
      if (primaryBackupMethod === 'local') return false
      if (primaryBackupMethod === 'selfHosted') {
        const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
        await getSelfHostedSyncRuntime().wake('settings:manual-download')
        return true
      }
      const excludeSensitiveConfig = await store.get<boolean>('excludeSensitiveConfig') !== false
      debugSettingsSync('download started', {
        provider: primaryBackupMethod,
        excludeSensitiveConfig,
      })
      
      // 获取本地配置（用于保留排除字段）
      const localSettings: Record<string, unknown> = {}
      const entries = await store.entries()
      
      for (const [key, value] of entries) {
        localSettings[key] = value
      }
      
      let remoteSettings: Record<string, unknown> | null = null

      if (primaryBackupMethod === 's3') {
        const config = await store.get<S3Config>('s3SyncConfig')
        if (!config) {
          return false
        }

        const file = await s3Download(config, '.data/settings.json')
        debugSettingsSync('s3 download result', { success: Boolean(file) })
        if (!file) {
          return Boolean(options.allowMissingRemote)
        }

        remoteSettings = parseSyncJson<Record<string, unknown>>(file.content, `${primaryBackupMethod} / .data/settings.json`, 'object')
      } else if (primaryBackupMethod === 'webdav') {
        const config = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (!config) {
          return false
        }

        const file = await webdavDownload(config, '.data/settings.json')
        debugSettingsSync('webdav download result', { success: Boolean(file) })
        if (!file) {
          return Boolean(options.allowMissingRemote)
        }

        remoteSettings = parseSyncJson<Record<string, unknown>>(file.content, `${primaryBackupMethod} / .data/settings.json`, 'object')
      } else if (primaryBackupMethod === 'cloudFolder') {
        const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (!config?.path) return false
        const file = await cloudFolderDownload(config, '.data/settings.json')
        if (!file) return Boolean(options.allowMissingRemote)
        remoteSettings = parseSyncJson<Record<string, unknown>>(file.content, `${primaryBackupMethod} / .data/settings.json`, 'object')
      }

      // 获取仓库名称
      const repoName = primaryBackupMethod === 's3' || primaryBackupMethod === 'webdav' || primaryBackupMethod === 'cloudFolder'
        ? ''
        : await getDataSyncRepoName(primaryBackupMethod as GitSettingsSyncProvider)

      // 根据主要备份方式选择获取函数
      let getFiles: typeof githubGetFiles

      switch (primaryBackupMethod) {
        case 'gitee':
          getFiles = giteeGetFiles
          break
        case 'gitlab':
          getFiles = gitlabGetFiles
          break
        case 'gitea':
          getFiles = giteaGetFiles
          break
        default:
          getFiles = githubGetFiles
      }
      
      // 从远程仓库获取配置文件
      if (!remoteSettings) {
        const settingsPath = '.data/settings.json'
        const files = primaryBackupMethod === 'gitlab'
          ? await gitlabGetFileContent({ path: settingsPath, repo: repoName })
          : primaryBackupMethod === 'gitea'
          ? await giteaGetFileContent({ path: settingsPath, repo: repoName })
          : await getFiles({
              path: settingsPath,
              repo: repoName,
            })

        if (!files) {
          debugSettingsSync('git download result', {
            provider: primaryBackupMethod,
            success: false,
            skippedMissingRemote: Boolean(options.allowMissingRemote),
          })
          return Boolean(options.allowMissingRemote)
        }

        debugSettingsSync('git download result', {
          provider: primaryBackupMethod,
          success: true,
        })

        // 解码 base64 内容
        const content = decodeBase64ToString(getRemoteFileContent(files, settingsPath))
        remoteSettings = parseSyncJson<Record<string, unknown>>(content, `${primaryBackupMethod} / ${settingsPath}`, 'object')
      }

      if (!remoteSettings) {
        return false
      }
      
      // 合并配置：使用远程配置，但保留本地的排除字段
      const mergedSettings = mergeSyncData(localSettings, remoteSettings, { excludeSensitiveConfig })
      if (Object.hasOwn(remoteSettings, 'recordToolbarConfig') && !shouldExcludeFromSync('recordToolbarConfig', { excludeSensitiveConfig })) {
        mergedSettings.recordToolbarConfig = normalizeRecordToolbarOrder(remoteSettings.recordToolbarConfig)
      }
      debugSettingsSync('settings merged from remote', {
        localKeys: Object.keys(localSettings).length,
        remoteKeys: Object.keys(remoteSettings).length,
        mergedKeys: Object.keys(mergedSettings).length,
      })
      
      // Do not restore a stale settings snapshot over edits made during the request.
      if (options.current?.() === false) throw new Error('SYNC_SWITCH_STALE')
      // 保存合并后的配置到本地
      setAutoDataSyncApplyingRemote(true)
      try {
        for (const [key, value] of Object.entries(mergedSettings)) {
          // Device/session fields may have changed since this download began.
          // Preserve the live value rather than rewriting our stale local copy.
          if (!Object.hasOwn(remoteSettings, key) || shouldExcludeFromSync(key, { excludeSensitiveConfig })) continue
          await store.set(key, value)
        }
        await store.save()
      } finally {
        setAutoDataSyncApplyingRemote(false)
      }
      
      // 更新最后同步时间
      const now = new Date().toISOString()
      set({ lastSyncTime: now })
      
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      if (options.allowMissingRemote && isMissingRemoteFileError(message)) {
        debugSettingsSync('download skipped because remote settings file is missing', {
          message,
        })
        return true
      }

      console.error('Failed to download settings:', error)
      debugSettingsSync('download failed', {
        message,
      })
      throw error
    }
  }
}))

export default useSettingsSyncStore
