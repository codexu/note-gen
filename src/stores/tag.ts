import { isMobileDevice } from '@/lib/check'
import type { RemoteWriteCondition } from '@/lib/sync/write-condition'
import { Tag, delTag, getTags } from '@/db/tags'
import { tagSnapshotStatements } from '@/db/record-snapshot'
import { executeRecordTransaction } from '@/db'
import { uploadFile as uploadGithubFile, getFiles as githubGetFiles, decodeBase64ToString } from '@/lib/sync/github'
import { uploadFile as uploadGiteeFile, getFiles as giteeGetFiles } from '@/lib/sync/gitee'
import { uploadFile as uploadGitlabFile, getFiles as gitlabGetFiles, getFileContent as gitlabGetFileContent } from '@/lib/sync/gitlab'
import { uploadFile as uploadGiteaFile, getFiles as giteaGetFiles, getFileContent as giteaGetFileContent } from '@/lib/sync/gitea'
import { s3Upload, s3Delete, s3HeadObject, s3Download } from '@/lib/sync/s3'
import { webdavUpload, webdavDelete, webdavHeadObject, webdavDownload } from '@/lib/sync/webdav'
import { cloudFolderDownload, cloudFolderUpload } from '@/lib/sync/cloud-folder'
import { getDataSyncRepoName } from '@/lib/sync/repo-utils'
import { getRemoteFileContent, isMissingRemoteFileError, parseSyncJson, syncDataError } from '@/lib/sync/remote-file'
import { normalizeTagSnapshot } from '@/lib/tag-sync'
import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'
import { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'
import { setAutoDataSyncApplyingRemote } from '@/lib/sync/auto-data-sync-queue'

interface RecordDataDownloadOptions {
  fetchOnly?: boolean
  allowMissingRemote?: boolean
}

let tagRefresh: Promise<void> = Promise.resolve()

interface TagState {
  currentTagId: number
  setCurrentTagId: (id: number) => Promise<void>
  initTags: () => Promise<void>

  currentTag?: Tag
  getCurrentTag: () => void

  tags: Tag[]
  fetchTags: () => Promise<void>

  deleteTag: (id: number) => Promise<void>

  // 同步
  syncState: boolean
  setSyncState: (syncState: boolean) => void
  lastSyncTime: string
  setLastSyncTime: (lastSyncTime: string) => void
  uploadTags: (condition?: RemoteWriteCondition, tagsOverride?: Tag[]) => Promise<boolean>
  downloadTags: (options?: RecordDataDownloadOptions) => Promise<Tag[]>
}

const useTagStore = create<TagState>((set, get) => ({
  // 当前选择的 tag
  currentTagId: 1,
  setCurrentTagId: async(currentTagId: number) => {
    set({ currentTagId })
    const store = await Store.load('store.json');
    await store.set('currentTagId', currentTagId)
  },
  initTags: async () => {
    const store = await Store.load('store.json');
    const currentTagId = await store.get<number>('currentTagId')
    if (currentTagId) set({ currentTagId })
    get().getCurrentTag()
  },

  currentTag: undefined,
  getCurrentTag: () => {
    const tags = get().tags
    const getcurrentTagId = get().currentTagId
    const currentTag = tags.find((tag) => tag.id === getcurrentTagId)
    set({ currentTag })
  },

  // 所有 tag
  tags: [],
  fetchTags: async () => {
    const refresh = tagRefresh.catch(() => {}).then(async () => {
      const tags = await getTags(!isMobileDevice())
      const { default: marks } = await import('./mark')
      await marks.getState().reconcileRecordTagFilters(tags)
      set({ tags })
      if (tags.length && !tags.some(tag => tag.id === get().currentTagId)) {
        await get().setCurrentTagId(tags.find(tag => tag.isLocked)?.id ?? tags[0].id)
      }
      get().getCurrentTag()
    })
    tagRefresh = refresh
    await refresh
  },

  deleteTag: async (id: number) => {
    await delTag(id)
    await get().fetchTags()
    await get().setCurrentTagId(get().tags[0].id)
  },

  // 同步
  syncState: false,
  setSyncState: (syncState) => {
    set({ syncState })
  },
  lastSyncTime: '',
  setLastSyncTime: (lastSyncTime) => {
    set({ lastSyncTime })
  },
  uploadTags: async (condition, tagsOverride) => {
    set({ syncState: true })
    const path = '.data'
    const filename = 'tags.json'
    const tags = tagsOverride ?? await getTags()
    const store = await Store.load('store.json');
    const primaryBackupMethod = await store.get<string>('primaryBackupMethod') || 'github';
    let result = false
    let res;
    let files: any;
    const fullPath = `${path}/${filename}`;
    switch (primaryBackupMethod) {
      case 'github':
        const githubRepo = await getDataSyncRepoName('github')
        files = await githubGetFiles({ path: fullPath, repo: githubRepo })
        res = await uploadGithubFile({
          file: JSON.stringify(tags),
          repo: githubRepo,
          path: fullPath,
          sha: files?.sha,
        })
        break;
      case 'gitee':
        const giteeRepo = await getDataSyncRepoName('gitee')
        files = await giteeGetFiles({ path: fullPath, repo: giteeRepo })
        res = await uploadGiteeFile({
          file: JSON.stringify(tags),
          repo: giteeRepo,
          path: fullPath,
          sha: files?.sha,
        })
        break;
      case 'gitlab': {
        const gitlabRepo = await getDataSyncRepoName('gitlab')
        files = await gitlabGetFiles({ path, repo: gitlabRepo })

        // 如果目录不存在（files 为 null），先创建目录标记文件
        if (!files) {
          try {
            await uploadGitlabFile({
              file: '',
              repo: gitlabRepo,
              path,
              filename: '.gitkeep',
              sha: '',
            })
          } catch {
            // Ignore .gitkeep creation failures; the main upload path reports errors below.
          }
          // 重新获取文件列表
          files = await gitlabGetFiles({ path, repo: gitlabRepo })
        }

        const tagFile = Array.isArray(files)
          ? files.find(file => file.name === filename)
          : (files?.name === filename ? files : undefined)
        res = await uploadGitlabFile({
          file: JSON.stringify(tags),
          repo: gitlabRepo,
          path,
          filename,
          sha: tagFile?.sha || '',
        })
        break;
      }
      case 'gitea':
        const giteaRepo = await getDataSyncRepoName('gitea')
        files = await giteaGetFiles({ path, repo: giteaRepo })
        const giteaTagFile = Array.isArray(files)
          ? files.find(file => file.name === filename)
          : (files?.name === filename ? files : undefined)
        res = await uploadGiteaFile({
          file: JSON.stringify(tags),
          repo: giteaRepo,
          path,
          filename,
          sha: giteaTagFile?.sha || '',
        })
        break;
      case 's3': {
        const s3Config = await store.get<S3Config>('s3SyncConfig')
        if (s3Config) {
          const s3Key = `${path}/${filename}`
          const existingFile = await s3HeadObject(s3Config, s3Key)
          if (existingFile) {
            await s3Delete(s3Config, s3Key)
          }
          res = await s3Upload(s3Config, s3Key, JSON.stringify(tags))
        }
        break;
      }
      case 'webdav': {
        const webdavConfig = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (webdavConfig) {
          const webdavKey = `${path}/${filename}`
          const existingFile = await webdavHeadObject(webdavConfig, webdavKey)
          if (existingFile) {
            await webdavDelete(webdavConfig, webdavKey)
          }
          res = await webdavUpload(webdavConfig, webdavKey, JSON.stringify(tags))
        }
        break;
      }
      case 'cloudFolder': {
        const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        if (config?.path) res = await cloudFolderUpload(config, fullPath, JSON.stringify(tags), condition)
        break
      }
    }
    if (res) {
      result = true
    }
    set({ syncState: false })
    return result
  },
  downloadTags: async (options: RecordDataDownloadOptions = {}) => {
    const path = '.data'
    const filename = 'tags.json'
    const store = await Store.load('store.json');
    const primaryBackupMethod = await store.get<string>('primaryBackupMethod') || 'github';
    let result: Tag[] = []
    let hasRemoteData = false
    let files;
    switch (primaryBackupMethod) {
      case 'github':
        const githubRepo = await getDataSyncRepoName('github')
        files = await githubGetFiles({ path: `${path}/${filename}`, repo: githubRepo })
        break;
      case 'gitee':
        const giteeRepo = await getDataSyncRepoName('gitee')
        files = await giteeGetFiles({ path: `${path}/${filename}`, repo: giteeRepo })
        break;
      case 'gitlab':
        const gitlabRepo = await getDataSyncRepoName('gitlab')
        files = await gitlabGetFileContent({ path: `${path}/${filename}`, repo: gitlabRepo })
        break;
      case 'gitea':
        const giteaRepo2 = await getDataSyncRepoName('gitea')
        files = await giteaGetFileContent({ path: `${path}/${filename}`, repo: giteaRepo2 })
        break;
      case 's3': {
        const s3Config = await store.get<S3Config>('s3SyncConfig')
        if (s3Config) {
          const s3Key = `${path}/${filename}`
          const s3Result = await s3Download(s3Config, s3Key)
          if (s3Result) {
            // S3 返回的 content 是字符串，直接解析
            result = parseSyncJson<Tag[]>(s3Result.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
            hasRemoteData = true
          }
        }
        break;
      }
      case 'webdav': {
        const webdavConfig = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (webdavConfig) {
          const webdavKey = `${path}/${filename}`
          const webdavResult = await webdavDownload(webdavConfig, webdavKey)
          if (webdavResult) {
            result = parseSyncJson<Tag[]>(webdavResult.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
            hasRemoteData = true
          }
        }
        break;
      }
      case 'cloudFolder': {
        const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        const cloudResult = config?.path ? await cloudFolderDownload(config, `${path}/${filename}`) : null
        if (cloudResult) {
          result = parseSyncJson<Tag[]>(cloudResult.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
          hasRemoteData = true
        }
        break
      }
    }
    // S3 已经直接解析到 result 了，这里处理 Git 平台
    if (files) {
      try {
        const configJson = decodeBase64ToString(getRemoteFileContent(files, `${path}/${filename}`))
        result = parseSyncJson<Tag[]>(configJson, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
        hasRemoteData = true
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error'
        if (!options.allowMissingRemote || !isMissingRemoteFileError(message)) {
          throw error
        }
      }
    }
    if (hasRemoteData) {
      try { result = normalizeTagSnapshot(result) }
      catch { throw syncDataError('INVALID_SCHEMA', `${primaryBackupMethod} / ${path}/${filename}`) }
      const statements = tagSnapshotStatements(result)
      if (options.fetchOnly) return result
      setAutoDataSyncApplyingRemote(true)
      try {
        await executeRecordTransaction(statements)
        await get().fetchTags()
        const tags = get().tags
        if (tags.length > 0 && !tags.some(tag => tag.id === get().currentTagId)) {
          await get().setCurrentTagId(tags[0].id)
        }
        get().getCurrentTag()
      } finally {
        setAutoDataSyncApplyingRemote(false)
      }
    }
    set({ syncState: false })
    return options.fetchOnly && !hasRemoteData ? getTags() : result
  },
}))

export default useTagStore
