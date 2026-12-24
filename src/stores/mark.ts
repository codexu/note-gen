import type { RemoteWriteCondition } from '@/lib/sync/write-condition'
import {
  getAllMarks,
  getMarkPreviews,
  getMarks,
  getTrashMarkPreviews,
  type Mark,
  type MarkUpdateOptions,
  type MarkUpdateSnapshot,
  updateMark,
  updateMarkIfCurrent as writeMarkIfCurrent,
} from '@/db/marks'
import { normalizeRemoteRecordSnapshot, replaceRecordSnapshot } from '@/db/record-snapshot'
import { isMobileDevice } from '@/lib/check'
import { normalizeTagRules, preserveLegacyRecordTags, reconcileTagRules, recordTagIds, type TagRules } from '@/lib/record-tags'
import type { Tag } from '@/db/tags'
import { uploadFile as uploadGithubFile, getFiles as githubGetFiles, decodeBase64ToString } from '@/lib/sync/github';
import { uploadFile as uploadGiteeFile, getFiles as giteeGetFiles } from '@/lib/sync/gitee';
import { uploadFile as uploadGitlabFile, getFiles as gitlabGetFiles, getFileContent as gitlabGetFileContent } from '@/lib/sync/gitlab';
import { uploadFile as uploadGiteaFile, getFiles as giteaGetFiles, getFileContent as giteaGetFileContent } from '@/lib/sync/gitea';
import { s3Upload, s3Download } from '@/lib/sync/s3'
import { webdavUpload, webdavDownload } from '@/lib/sync/webdav'
import { cloudFolderDownload, cloudFolderUpload } from '@/lib/sync/cloud-folder'
import { CloudFolderConfig, WebDAVConfig } from '@/types/sync'
import { getDataSyncRepoName } from '@/lib/sync/repo-utils';
import { getRemoteFileContent, isMissingRemoteFileError, parseSyncJson, syncDataError } from '@/lib/sync/remote-file';
import { Store } from '@tauri-apps/plugin-store';
import { create, type StoreApi } from 'zustand'
import { S3Config } from '@/types/sync'
import { normalizeRecordFilters } from '@/app/core/main/mark/mark-filters'
import { setAutoDataSyncApplyingRemote } from '@/lib/sync/auto-data-sync-queue'
import useArticleStore from './article'

interface RecordDataDownloadOptions {
  fetchOnly?: boolean
  allowMissingRemote?: boolean
  deferRefresh?: boolean
  preserveLegacyTags?: boolean
}

export interface MarkQueue {
  queueId: string
  tagId: number
  type: Mark["type"]
  progress: string
  startTime: number
}

export type RecordTimePreset = 'all' | 'today' | 'last7Days' | 'last30Days'

export interface RecordFilters {
  search: string
  selectedTypes: Mark["type"][]
  timePreset: RecordTimePreset
  tagId: number | 'all'
  tagRules: TagRules
}

const DEFAULT_RECORD_FILTERS: RecordFilters = {
  search: '',
  selectedTypes: [],
  timePreset: 'all',
  tagId: 'all',
  tagRules: normalizeTagRules(),
}

async function persistRecordFilters(recordFilters: RecordFilters) {
  const store = await Store.load('store.json')
  await store.set('recordFilters', recordFilters)
  await store.save()
}

let recordFiltersInitialization: Promise<void> | undefined
let recordListRequest = 0

// Refresh the mounted mobile query only. A hidden tab reads its first
// relevant page when it next becomes active.
let mobileReader: (() => Promise<void>) | undefined
export function registerMobileRecordReader(read: () => Promise<void>) {
  mobileReader = read
  return () => { if (mobileReader === read) mobileReader = undefined }
}

// A refresh returns fresh SQLite objects even when the preview is unchanged.
// Keep row identity across refreshes, including insertions and deletions.
export function mergeMarkPreviews(current: Mark[], previews: Mark[]) {
  const previous = new Map(current.map(mark => [mark.id, mark]))
  return previews.map(mark => {
    const old = previous.get(mark.id)
    const content = mark.content || ''
    if (old && old.type === mark.type && old.content === content && old.desc === mark.desc
      && old.url === mark.url && old.deleted === mark.deleted && old.createdAt === mark.createdAt
      && old.sourceId === mark.sourceId && old.tagId === mark.tagId && old.tagUpdatedAt === mark.tagUpdatedAt
      && old.tagIds?.length === mark.tagIds?.length && old.tagIds?.every((id, index) => id === mark.tagIds?.[index])) {
      return old
    }
    return { ...mark, content }
  })
}

async function fetchVisibleMarks(trashState: boolean) {
  if (trashState) {
    const res = await getAllMarks()
    return res.map(item => ({
      ...item,
      content: item.content || ''
    })).filter((item) => item.deleted === 1)
  }

  const store = await Store.load('store.json')
  const currentTagId = await store.get<number>('currentTagId')
  if (!currentTagId) {
    return []
  }

  const res = await getMarks(currentTagId)
  return res.map(item => ({
    ...item,
    content: item.content || ''
  })).filter((item) => item.deleted === 0)
}

interface MarkState {
  trashState: boolean
  setTrashState: (flag: boolean, options?: { deferFetch?: boolean }) => Promise<void>

  marks: Mark[]
  updateMark: (mark: Mark, options?: { optimistic?: boolean }) => Promise<void>
  updateMarkIfCurrent: (mark: Mark, expected: MarkUpdateSnapshot, options?: MarkUpdateOptions) => Promise<boolean>
  setMarks: (marks: Mark[]) => void
  fetchMarks: () => Promise<void>
  fetchAllTrashMarks: () => Promise<void>
  fetchMarkPreviews: (allTags?: boolean) => Promise<void>
  fetchTrashMarkPreviews: () => Promise<void>

  allMarks: Mark[]
  fetchAllMarks: () => Promise<void>

  queues: MarkQueue[]
  addQueue: (mark: MarkQueue) => void
  setQueue: (queueId: string, mark: Partial<MarkQueue>) => void
  removeQueue: (queueId: string) => void

  // 多选状态
  selectedMarkIds: Set<number>
  setSelectedMarkIds: (ids: Set<number>) => void
  toggleMarkSelection: (id: number) => void
  clearSelection: () => void
  selectAll: () => void
  isMultiSelectMode: boolean
  setMultiSelectMode: (mode: boolean) => void
  visibleMarkIds: number[]
  visibleFilters?: RecordFilters
  setVisibleMarkIds: (ids: number[], filters?: RecordFilters) => void
  pendingScrollMarkId: number | null
  setPendingScrollMarkId: (id: number | null) => void
  highlightedMarkId: number | null
  setHighlightedMarkId: (id: number | null) => void
  activeMarkId: number | null
  setActiveMarkId: (id: number | null) => void
  clearActiveMark: () => void

  recordFilters: RecordFilters
  setRecordSearch: (search: string) => void
  toggleRecordType: (type: Mark["type"]) => void
  setRecordTimePreset: (preset: RecordTimePreset) => void
  setRecordTagId: (tagId: number | 'all') => void
  setRecordTagRules: (rules: TagRules) => void
  recordTagFiltersAdjusted: boolean
  reconcileRecordTagFilters: (tags: Tag[]) => Promise<void>
  resetRecordFilters: () => void
  hasActiveRecordFilters: () => boolean
  initRecordFilters: () => Promise<void>

  // 同步
  syncState: boolean
  setSyncState: (syncState: boolean) => void
  lastSyncTime: string
  setLastSyncTime: (lastSyncTime: string) => void
  uploadMarks: (condition?: RemoteWriteCondition, marksOverride?: Mark[]) => Promise<boolean>
  downloadMarks: (options?: RecordDataDownloadOptions) => Promise<Mark[]>
}

function publishMarkUpdate(set: StoreApi<MarkState>['setState'], mark: Mark) {
  function mergeMark(item: Mark) {
    if (item.id !== mark.id) return item
    return {
      ...item,
      ...mark,
      tagIds: recordTagIds({ tagId: mark.tagId, tagIds: recordTagIds(item).filter(id => id !== item.tagId) }),
      tagUpdatedAt: item.tagUpdatedAt,
    }
  }

  set(state => ({ marks: state.marks.map(mergeMark), allMarks: state.allMarks.map(mergeMark) }))
  void useArticleStore.getState().updateRecordTab(mark)
}

const useMarkStore = create<MarkState>((set, get) => ({
  trashState: false,
  setTrashState: async (flag, options) => {
    recordListRequest++
    set({ trashState: flag, marks: [] })
    if (options?.deferFetch) {
      return
    }
    if (isMobileDevice()) return
    const marks = await fetchVisibleMarks(flag)
    set({ marks })
  },

  marks: [],
  updateMark: async (mark, { optimistic = true } = {}) => {
    if (!optimistic) await updateMark(mark)
    publishMarkUpdate(set, mark)
    if (optimistic) await updateMark(mark)
    void mobileReader?.().catch(error => console.error('Record preview refresh failed:', error))
  },
  updateMarkIfCurrent: async (mark, expected, options) => {
    if (!await writeMarkIfCurrent(mark, expected, options)) return false
    publishMarkUpdate(set, mark)
    void mobileReader?.().catch(error => console.error('Record preview refresh failed:', error))
    return true
  },
  setMarks: (marks) => {
    set({ marks })
  },
  fetchMarks: async () => {
    if (isMobileDevice()) {
      if (get().trashState) await get().fetchTrashMarkPreviews()
      else await get().fetchMarkPreviews()
      return
    }
    const request = ++recordListRequest
    const decodeRes = await fetchVisibleMarks(get().trashState)
    if (request === recordListRequest) set({ marks: decodeRes })
  },
  fetchAllTrashMarks: async () => {
    if (isMobileDevice()) return mobileReader?.()
    const request = ++recordListRequest
    const decodeRes = await fetchVisibleMarks(true)
    if (request === recordListRequest) set({ marks: decodeRes })
  },
  fetchMarkPreviews: async (allTags = false) => {
    if (isMobileDevice()) return mobileReader?.()
    const request = ++recordListRequest
    let tagId: number | undefined
    const { tagRules, tagId: filter } = get().recordFilters
    if (!allTags && !tagRules.include.length && !tagRules.exclude.length && filter === 'all') {
      const store = await Store.load('store.json')
      tagId = await store.get<number>('currentTagId')
      if (!tagId) {
        if (request === recordListRequest) set({ marks: [] })
        return
      }
    }
    const previews = await getMarkPreviews(tagId)
    if (request === recordListRequest) set({ marks: mergeMarkPreviews(get().marks, previews) })
  },
  fetchTrashMarkPreviews: async () => {
    if (isMobileDevice()) return mobileReader?.()
    const request = ++recordListRequest
    const previews = await getTrashMarkPreviews()
    if (request === recordListRequest) set({ marks: mergeMarkPreviews(get().marks, previews) })
  },

  allMarks: [],
  fetchAllMarks: async () => {
    const res = await getAllMarks()
    const decodeRes = res.map(item => {
      return {
        ...item,
        content: item.content || ''
      }
    }).filter((item) => item.deleted === 0)
    set({ allMarks: decodeRes })
  },

  queues: [],
  addQueue: (mark) => {
    set((state) => {
      return {
        queues: [mark, ...state.queues]
      }
    })
  },
  setQueue: (queueId, mark) => {
    set((state) => {
      return {
        queues: state.queues.map(item => {
          if (item.queueId === queueId) {
            return {
              ...item,
              ...mark
            }
          }
          return item
        })
      }
    })
  },
  removeQueue: (queueId) => {
    set((state) => {
      return {
        queues: state.queues.filter(item => item.queueId !== queueId)
      }
    })
  },

  // 多选状态
  selectedMarkIds: new Set<number>(),
  setSelectedMarkIds: (ids) => {
    set({ selectedMarkIds: ids })
  },
  toggleMarkSelection: (id) => {
    set((state) => {
      const newSelectedIds = new Set(state.selectedMarkIds)
      if (newSelectedIds.has(id)) {
        newSelectedIds.delete(id)
      } else {
        newSelectedIds.add(id)
      }
      return { selectedMarkIds: newSelectedIds }
    })
  },
  clearSelection: () => {
    set({ selectedMarkIds: new Set<number>(), isMultiSelectMode: false })
  },
  selectAll: () => {
    const allIds = new Set(get().visibleMarkIds)
    set({ selectedMarkIds: allIds, isMultiSelectMode: true })
  },
  isMultiSelectMode: false,
  setMultiSelectMode: (mode) => {
    set({ isMultiSelectMode: mode })
    if (!mode) {
      set({ selectedMarkIds: new Set<number>() })
    }
  },
  visibleMarkIds: [],
  setVisibleMarkIds: (ids, filters) => {
    set({ visibleMarkIds: ids, visibleFilters: filters })
  },
  pendingScrollMarkId: null,
  setPendingScrollMarkId: (id) => {
    set({ pendingScrollMarkId: id })
  },
  highlightedMarkId: null,
  setHighlightedMarkId: (id) => {
    set({ highlightedMarkId: id })
  },
  activeMarkId: null,
  setActiveMarkId: (id) => {
    set({ activeMarkId: id })
  },
  clearActiveMark: () => {
    set({ activeMarkId: null })
  },

  recordFilters: DEFAULT_RECORD_FILTERS,
  setRecordSearch: (search) => {
    set((state) => {
      const recordFilters = {
        ...state.recordFilters,
        search,
      }
      void persistRecordFilters(recordFilters)
      return { recordFilters }
    })
  },
  toggleRecordType: (type) => {
    set((state) => {
      const selectedTypes = state.recordFilters.selectedTypes.includes(type)
        ? state.recordFilters.selectedTypes.filter((item) => item !== type)
        : [...state.recordFilters.selectedTypes, type]

      const recordFilters = {
        ...state.recordFilters,
        selectedTypes,
      }
      void persistRecordFilters(recordFilters)

      return {
        recordFilters,
      }
    })
  },
  setRecordTimePreset: (preset) => {
    set((state) => {
      const recordFilters = {
        ...state.recordFilters,
        timePreset: preset,
      }
      void persistRecordFilters(recordFilters)
      return { recordFilters }
    })
  },
  setRecordTagId: (tagId) => {
    set((state) => {
      const recordFilters = {
        ...state.recordFilters,
        tagId,
      }
      void persistRecordFilters(recordFilters)
      return { recordFilters, recordTagFiltersAdjusted: false }
    })
  },
  resetRecordFilters: () => {
    const recordFilters = {
      ...DEFAULT_RECORD_FILTERS,
      tagId: get().recordFilters.tagId,
    }
    void persistRecordFilters(recordFilters)
    set({
      recordFilters,
      recordTagFiltersAdjusted: false,
    })
  },
  setRecordTagRules: (rules) => {
    const recordFilters = { ...get().recordFilters, tagRules: normalizeTagRules(rules) }
    set({ recordFilters, recordTagFiltersAdjusted: false })
    void persistRecordFilters(recordFilters)
  },
  recordTagFiltersAdjusted: false,
  reconcileRecordTagFilters: async (tags) => {
    await get().initRecordFilters()
    const store = await Store.load('store.json')
    const savedTags = await store.get<Tag[]>('recordFilterTags')
    const previous = Array.isArray(savedTags) ? savedTags.filter(tag => tag && typeof tag.name === 'string' && Number.isSafeInteger(tag.id)) : []
    const filters = get().recordFilters
    const previousScope = previous.find(tag => tag.id === filters.tagId)
    const scope = (previousScope && tags.find(tag => tag.name === previousScope.name)) || tags.find(tag => tag.id === filters.tagId)
    const recordFilters: RecordFilters = {
      ...filters,
      tagId: filters.tagId === 'all' ? 'all' : scope?.id ?? 'all',
      tagRules: reconcileTagRules(filters.tagRules, previous, tags),
    }
    if (JSON.stringify(filters) !== JSON.stringify(recordFilters)) {
      set({ recordFilters, recordTagFiltersAdjusted: true })
      await persistRecordFilters(recordFilters)
    }
    await store.set('recordFilterTags', tags.map(({ id, name }) => ({ id, name })))
    await store.save()
  },
  hasActiveRecordFilters: () => {
    const { recordFilters } = get()
    return Boolean(
      recordFilters.search.trim() ||
      recordFilters.selectedTypes.length > 0 ||
      recordFilters.timePreset !== 'all'
    )
  },
  initRecordFilters: async () => {
    recordFiltersInitialization ??= (async () => {
      const store = await Store.load('store.json')
      const savedFilters = await store.get<RecordFilters>('recordFilters')
      set({ recordFilters: normalizeRecordFilters(savedFilters) })
    })().catch(error => { recordFiltersInitialization = undefined; throw error })
    await recordFiltersInitialization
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
  uploadMarks: async (condition, marksOverride) => {
    set({ syncState: true })
    try {
      const path = '.data'
      const filename = 'marks.json'
      const marks = marksOverride ?? await getAllMarks()
      const store = await Store.load('store.json');
      const primaryBackupMethod = await store.get<string>('primaryBackupMethod') || 'github';
      const content = JSON.stringify(marks)
      const identical = (file: unknown) => !!file && typeof file === 'object' && 'content' in file
        && typeof file.content === 'string' && decodeBase64ToString(file.content) === content
      let files;
      let res;
      const fullPath = `${path}/${filename}`;
      switch (primaryBackupMethod) {
        case 'github':
          const githubRepoName = await getDataSyncRepoName('github')
          files = await githubGetFiles({ path: fullPath, repo: githubRepoName })
          if (identical(files)) return true
          res = await uploadGithubFile({
            guarded: true,
            file: content,
            repo: githubRepoName,
            path: fullPath,
            sha: Array.isArray(files) ? undefined : files?.sha,
          })
          break;
        case 'gitee':
          const giteeRepoName = await getDataSyncRepoName('gitee')
          files = await giteeGetFiles({ path: fullPath, repo: giteeRepoName })
          if (identical(files)) return true
          res = await uploadGiteeFile({
            file: content,
            repo: giteeRepoName,
            path: fullPath,
            sha: Array.isArray(files) ? undefined : files?.sha,
            guarded: true,
          })
          break
        case 'gitlab': {
          const gitlabRepoName = await getDataSyncRepoName('gitlab')
          try {
            files = await gitlabGetFiles({ path, repo: gitlabRepoName })
          } catch (e) {
            if (marksOverride) throw e
            console.error('[mark store] GitLab getFiles error:', e)
          }

          // 如果目录不存在（files 为 null），先创建目录标记文件
          if (!files) {
            try {
              await uploadGitlabFile({
                file: '',
                repo: gitlabRepoName,
                path,
                filename: '.gitkeep',
                sha: '',
              })
            } catch {
              // Ignore .gitkeep creation failures; the main upload path reports errors below.
            }
            // 重新获取文件列表
            files = await gitlabGetFiles({ path, repo: gitlabRepoName })
          }

          const markFile = Array.isArray(files)
            ? files.find(file => file.name === filename)
            : (files?.name === filename ? files : undefined)
          try {
            res = await uploadGitlabFile({
              file: content,
              repo: gitlabRepoName,
              path,
              filename,
              sha: markFile?.sha || '',
            })
          } catch (e) {
            if (marksOverride) throw e
            console.error('[mark store] GitLab uploadFile error:', e)
          }
          break;
        }
        case 'gitea':
          const giteaRepoName = await getDataSyncRepoName('gitea')
          files = await giteaGetFiles({ path, repo: giteaRepoName })
          const giteaMarkFile = Array.isArray(files)
            ? files.find(file => file.name === filename)
            : (files?.name === filename ? files : undefined)
          if (identical(giteaMarkFile)) return true
          res = await uploadGiteaFile({
            guarded: true,
            file: content,
            repo: giteaRepoName,
            path,
            filename,
            sha: giteaMarkFile?.sha || '',
          })
          break;
        case 's3': {
          const s3Config = await store.get<S3Config>('s3SyncConfig')
          if (s3Config) {
            const s3Key = `${path}/${filename}`
            res = await s3Upload(s3Config, s3Key, content)
          }
          break;
        }
        case 'webdav': {
          const webdavConfig = await store.get<WebDAVConfig>('webdavSyncConfig')
          if (webdavConfig) {
            const webdavKey = `${path}/${filename}`
            res = await webdavUpload(webdavConfig, webdavKey, content)
          }
          break;
        }
        case 'cloudFolder': {
          const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
          if (config?.path) res = await cloudFolderUpload(config, fullPath, content, condition)
          break
        }
      }
      return Boolean(res)
    } catch (error) {
      if (marksOverride || (error instanceof Error && /SYNC_(?:SWITCH|ONEDRIVE)_/.test(error.message))) throw error
      console.error('[mark store] uploadMarks error:', error)
      return false
    } finally {
      set({ syncState: false })
    }
  },
  downloadMarks: async (options: RecordDataDownloadOptions = {}) => {
    const path = '.data'
    const filename = 'marks.json'
    const store = await Store.load('store.json');
    const primaryBackupMethod = await store.get<string>('primaryBackupMethod') || 'github';
    let result: Mark[] = []
    let hasRemoteData = false
    let files;
    switch (primaryBackupMethod) {
      case 'github':
        const githubRepoName = await getDataSyncRepoName('github')
        files = await githubGetFiles({ path: `${path}/${filename}`, repo: githubRepoName })
        break;
      case 'gitee':
        const giteeRepoName = await getDataSyncRepoName('gitee')
        files = await giteeGetFiles({ path: `${path}/${filename}`, repo: giteeRepoName })
        break;
      case 'gitlab':
        const gitlabRepoName = await getDataSyncRepoName('gitlab')
        files = await gitlabGetFileContent({ path: `${path}/${filename}`, repo: gitlabRepoName })
        break;
      case 'gitea':
        const giteaRepoName = await getDataSyncRepoName('gitea')
        files = await giteaGetFileContent({ path: `${path}/${filename}`, repo: giteaRepoName })
        break;
      case 's3': {
        const s3Config = await store.get<S3Config>('s3SyncConfig')
        if (s3Config) {
          const s3Key = `${path}/${filename}`
          const s3Result = await s3Download(s3Config, s3Key)
          if (s3Result) {
            // S3 返回的 content 是字符串，直接解析
            result = parseSyncJson<Mark[]>(s3Result.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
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
            result = parseSyncJson<Mark[]>(webdavResult.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
            hasRemoteData = true
          }
        }
        break;
      }
      case 'cloudFolder': {
        const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
        const cloudResult = config?.path ? await cloudFolderDownload(config, `${path}/${filename}`) : null
        if (cloudResult) {
          result = parseSyncJson<Mark[]>(cloudResult.content, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
          hasRemoteData = true
        }
        break
      }
    }
    // S3 已经直接解析到 result 了，这里处理 Git 平台
    if (files) {
      try {
        const configJson = decodeBase64ToString(getRemoteFileContent(files, `${path}/${filename}`))
        result = parseSyncJson<Mark[]>(configJson, `${primaryBackupMethod} / ${path}/${filename}`, 'array')
        hasRemoteData = true
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error'
        if (!options.allowMissingRemote || !isMissingRemoteFileError(message)) {
          throw error
        }
      }
    }
    if (hasRemoteData) {
      try { result = normalizeRemoteRecordSnapshot(result) }
      catch { throw syncDataError('INVALID_SCHEMA', `${primaryBackupMethod} / ${path}/${filename}`) }
      if (options.fetchOnly) return result
      if (options.preserveLegacyTags !== false) result = preserveLegacyRecordTags(result, await getAllMarks())
      setAutoDataSyncApplyingRemote(true)
      try {
        await replaceRecordSnapshot(result)
        if (!options.deferRefresh) {
          await get().fetchMarks()
        }
      } finally {
        setAutoDataSyncApplyingRemote(false)
      }
    }
    set({ syncState: false })
    if (options.fetchOnly && !hasRemoteData && !options.allowMissingRemote) throw new Error('SYNC_RECORDS_MISSING')
    return options.fetchOnly && !hasRemoteData ? getAllMarks() : result
  },
}))

export default useMarkStore
