import { appDataDir } from '@tauri-apps/api/path'
import { replaceSyncSnapshot } from './guarded-local-write'
import { mapSyncReads, retrySyncRead } from './sync-recovery'
import { readIndexedSyncItems, type SyncReadProgress } from './sync-item-reader'
import { BaseDirectory, exists, mkdir, readFile, writeFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { deleteFile as deleteGithubFile, getFiles as githubGetFiles, uploadFile as uploadGithubFile } from './github'
import { deleteFile as deleteGiteeFile, getFileCommits as getGiteeFileCommits, getFiles as giteeGetFiles, uploadFile as uploadGiteeFile } from './gitee'
import { deleteFile as deleteGitlabFile, getFileContent as gitlabGetFileContent, getFiles as gitlabGetFiles, uploadFile as uploadGitlabFile } from './gitlab'
import { deleteFile as deleteGiteaFile, getFileContent as giteaGetFileContent, getFiles as giteaGetFiles, uploadFile as uploadGiteaFile } from './gitea'
import { s3Delete, s3Download, s3Upload } from './s3'
import { webdavDelete, webdavDownload, webdavUpload } from './webdav'
import { cloudFolderDelete, cloudFolderDownload, cloudFolderUpload } from './cloud-folder'
import { decodeBase64ToString, getRemoteFileContent, parseSyncJson, syncDataError } from './remote-file'
import { uniqueSnapshotRows } from './snapshot-rows'
import { getDataSyncRepoName } from './repo-utils'
import {
  downloadRemoteBytes,
  getRemoteContentType,
  remoteFileExists,
  uploadRemoteBytes,
  getOneDriveCreateOnlyCondition,
} from './remote-library'
import type { CloudFolderConfig, S3Config, WebDAVConfig, SyncPlatform } from '@/types/sync'
import type { RecordStatement } from '@/db'
import type { Chat, ChatType, Role } from '@/db/chats'
import type { ConversationCompaction } from '@/db/conversation-compactions'
import type { ConversationSyncTombstone } from '@/db/conversation-sync-state'
import { v5 as uuidv5 } from 'uuid'
import { recordSyncTiming } from './sync-timing'
import { conversationArchiveAssignment, conversationArchiveFields, type ConversationArchive } from './conversation-archive'
import { CONVERSATION_ASSETS_DIRECTORY, resolveConversationAssetPath } from '@/lib/conversation-assets'
import { sanitizeChatUiBlocksForSync } from '@/lib/chat-ui/serialization'
import { createSyncTagResolver, normalizeTagBoolean, normalizeTagSnapshot, remapRemoteProtectedTags, projectConversationTagsForRemote, type TagSyncIdentityBaseline } from '@/lib/tag-sync'
import type { Tag } from '@/db/tags'
import { isKnowledgeSourceType, isPortableRecordSourceId } from '@/types/knowledge'

export const CONVERSATION_SYNC_DIRECTORY = '.data/conversations'
export const CONVERSATION_SYNC_INDEX_PATH = `${CONVERSATION_SYNC_DIRECTORY}/index.json`
export const CONVERSATION_SYNC_ITEMS_DIRECTORY = `${CONVERSATION_SYNC_DIRECTORY}/items`
export const CONVERSATION_SYNC_ASSETS_DIRECTORY = '.data/assets/conversations'
export const LEGACY_CHATS_SYNC_PATH = '.data/chats.json'

const LOCAL_CONVERSATION_ASSETS_DIRECTORY = CONVERSATION_ASSETS_DIRECTORY
const CONVERSATION_SYNC_INDEX_FORMAT = 'notegen-conversations-index'
const CONVERSATION_SYNC_ITEM_FORMAT = 'notegen-conversation'
const CONVERSATION_SYNC_VERSION = 1
const HTTP_URL_PATTERN = /^https?:\/\//i
const DATA_URL_PATTERN = /^data:/i
const CONVERSATION_SYNC_VERSIONS_KEY = 'conversationSyncVersions'
const LEGACY_REMOTE_CONVERSATION_NAMESPACE = 'a3d53934-b448-4617-8971-922cf0a73aad'
const CONVERSATION_TAGS_PATH = '.data/tags.json'

export interface ConversationSyncMessage {
  syncId: string
  syncUpdatedAt: number
  tagId?: number
  content?: string
  role: Role
  type: ChatType
  image?: string
  images?: string
  imageAnalyses?: string
  attachments?: string
  inserted: boolean
  createdAt: number
  ragSources?: string
  ragSourceDetails?: string
  agentHistory?: string
  uiBlocks?: string
  thinking?: string
  quoteData?: string
  condensedContent?: string
  condensedAt?: number
  condensedFrom?: string
  originalTokenCount?: number
  originalMessageCount?: number
}

type ConversationSourceChat = Chat & Pick<ConversationSyncMessage, 'condensedFrom' | 'originalTokenCount' | 'originalMessageCount'>

export interface ConversationSyncCompaction {
  summary: string
  coveredThroughMessageSyncId: string
  tailStartMessageSyncId?: string
  sourceTokenCount: number
  summaryTokenCount: number
  model: string
  promptVersion: number
  retainedTurnCount: number
  prunedToolResultCount: number
  prunedToolTokenCount: number
  revision: number
  createdAt: number
}

export interface ConversationSyncItem extends ConversationArchive {
  format: typeof CONVERSATION_SYNC_ITEM_FORMAT
  version: typeof CONVERSATION_SYNC_VERSION
  syncId: string
  syncUpdatedAt: number
  title: string
  createdAt: number
  updatedAt: number
  isPinned: boolean
  messages: ConversationSyncMessage[]
  messageTombstones: ConversationSyncTombstone[]
  compaction: ConversationSyncCompaction | null
}

export interface ConversationSyncIndexEntry extends ConversationArchive {
  syncId: string
  syncUpdatedAt: number
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  isPinned: boolean
  path: string
}

export interface ConversationSyncIndex {
  format: typeof CONVERSATION_SYNC_INDEX_FORMAT
  version: typeof CONVERSATION_SYNC_VERSION
  updatedAt: number
  conversations: ConversationSyncIndexEntry[]
  deleted: ConversationSyncTombstone[]
}

interface ConversationRemoteStorage {
  read: (path: string) => Promise<string | null>
  readAtIndexCommit?: (path: string, indexContent: string) => Promise<string | null>
  write: (path: string, content: string, expectedContent?: string | null) => Promise<boolean>
  remove: (path: string) => Promise<boolean>
}

async function getConversationSyncVersionsKey(store: Store, platform?: SyncPlatform) {
  const provider = platform ?? (await store.get<string>('primaryBackupMethod') || 'github')
  let target: unknown
  if (provider === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    target = config && [config.endpoint, config.region, config.bucket, config.pathPrefix]
  } else if (provider === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    target = config && [config.url, config.pathPrefix, config.username]
  } else if (provider === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    target = config?.path
  } else {
    target = await getDataSyncRepoName(provider as 'github' | 'gitee' | 'gitlab' | 'gitea')
  }
  return `${CONVERSATION_SYNC_VERSIONS_KEY}:${JSON.stringify([provider, target])}`
}

async function getConversationSyncVersions(store: Store) {
  const key = await getConversationSyncVersionsKey(store)
  return await store.get<Record<string, number>>(key) || {}
}

async function setConversationSyncVersions(store: Store, versions: Record<string, number>) {
  await store.set(await getConversationSyncVersionsKey(store), versions)
}

async function getConversationTagIdsKey(store: Store, platform?: SyncPlatform) {
  const provider = platform ?? await store.get<SyncPlatform>('primaryBackupMethod') ?? 'github'
  const identity = await import('./platform-switch-plan').then(module => module.targetIdentity(provider))
  const target = await hashBytes(new TextEncoder().encode(JSON.stringify([identity, await store.get<string>('workspacePath') || ''])))
  return `${await getConversationSyncVersionsKey(store, provider)}:tags:${target}`
}

export async function acceptPlatformSwitchConversationTagIds(ids: Record<string, number>, platform: SyncPlatform, remoteTags: Tag[] = [], localTags?: Tag[]) {
  const store = await Store.load('store.json')
  // Reuse the device-local metadata prefix so aliases are always excluded from
  // settings sync, regardless of the sensitive-settings preference.
  const key = await getConversationTagIdsKey(store, platform)
  await store.set(key, ids)
  const resolvedLocalTags: Tag[] = localTags ?? await import('@/db/tags').then(module => module.getTags()) ?? []
  const local = new Map(resolvedLocalTags.map(tag => [tag.id, tag]))
  const remote = new Map(remoteTags.map(tag => [tag.id, tag]))
  await store.set(`${key}:identity`, Object.fromEntries(Object.entries(ids).flatMap(([source, target]) => {
    const destination = local.get(target), origin = remote.get(Number(source))
    return destination && origin ? [[source, { localId: target, localName: destination.name, remoteName: origin.name }]] : []
  })))
  await store.save()
}

export async function getConversationSyncTagIds(platform?: SyncPlatform) {
  const store = await Store.load('store.json')
  return await store.get<Record<string, number>>(await getConversationTagIdsKey(store, platform)) || {}
}

export async function getConversationSyncTagIdentity(platform?: SyncPlatform) {
  const store = await Store.load('store.json')
  return await store.get<TagSyncIdentityBaseline>(`${await getConversationTagIdsKey(store, platform)}:identity`) || {}
}

function getConversationItemPath(syncId: string) {
  return `${CONVERSATION_SYNC_ITEMS_DIRECTORY}/${syncId}.json`
}

export function conversationSyncIndexEntry(item: ConversationSyncItem): ConversationSyncIndexEntry {
  return {
    syncId: item.syncId,
    syncUpdatedAt: item.syncUpdatedAt,
    title: item.title,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    messageCount: item.messages.length,
    isPinned: item.isPinned,
    ...conversationArchiveFields(item),
    path: getConversationItemPath(item.syncId),
  }
}

function getRemoteSha(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const sha = (value as Record<string, unknown>).sha
  return typeof sha === 'string' ? sha : undefined
}

function decodeRemoteContent(value: unknown, path: string) {
  if (!value) return null
  try { return decodeBase64ToString(getRemoteFileContent(value, path)) }
  catch { throw syncDataError('INVALID_SCHEMA', path) }
}

async function createConversationRemoteStorage(store: Store): Promise<ConversationRemoteStorage | null> {
  const storage = await createRawConversationRemoteStorage(store)
  if (!storage) return null
  const provider = await store.get<string>('primaryBackupMethod') || 'github'
  return { ...storage, read: async path => {
    const content = await storage.read(path)
    if (content === null) return null
    const value = parseSyncJson<unknown>(content, `${provider} / ${path}`)
    const normalized = content.replace(/^\uFEFF/, '')
    const valid = path === CONVERSATION_TAGS_PATH ? Boolean(normalizeTagSnapshot(value))
      : path === CONVERSATION_SYNC_INDEX_PATH ? Boolean(parseConversationSyncIndex(normalized))
      : path === LEGACY_CHATS_SYNC_PATH ? Array.isArray(value) && value.every(item => isRecord(item) && typeof item.createdAt === 'number' && chatRoles.has(item.role as Role) && chatTypes.has(item.type as ChatType))
      : Boolean(parseConversationSyncItem(normalized))
    if (!valid) throw syncDataError('INVALID_SCHEMA', `${provider} / ${path}`)
    return content.replace(/^\uFEFF/, '')
  } }
}

async function createRawConversationRemoteStorage(store: Store): Promise<ConversationRemoteStorage | null> {
  const provider = await store.get<string>('primaryBackupMethod') || 'github'

  if (provider === 'github') {
    const repo = await getDataSyncRepoName('github')
    return {
      read: async path => decodeRemoteContent(await githubGetFiles({ path, repo }), path),
      write: async (path, content, expectedContent) => {
        const existing = await githubGetFiles({ path, repo })
        if (expectedContent !== undefined && decodeRemoteContent(existing, path) !== expectedContent) return false
        return Boolean(await uploadGithubFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync conversation ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const sha = getRemoteSha(await githubGetFiles({ path, repo }))
        return !sha || Boolean(await deleteGithubFile({ path, repo, sha }))
      },
    }
  }

  if (provider === 'gitee') {
    const repo = await getDataSyncRepoName('gitee')
    let indexCommit: { content: string; ref: string } | undefined
    return {
      read: async path => decodeRemoteContent(await giteeGetFiles({ path, repo }), path),
      readAtIndexCommit: async (path, indexContent) => {
        if (!indexCommit || indexCommit.content !== indexContent) {
          const commits: unknown = await getGiteeFileCommits({ path: CONVERSATION_SYNC_INDEX_PATH, repo })
          const ref = Array.isArray(commits) ? getRemoteSha(commits[0]) : undefined
          if (!ref || !/^[a-f0-9]{40}$/i.test(ref)) return null
          const index = await giteeGetFiles({ path: CONVERSATION_SYNC_INDEX_PATH, repo, ref })
          if (decodeRemoteContent(index, CONVERSATION_SYNC_INDEX_PATH)?.replace(/^\uFEFF/, '') !== indexContent) return null
          indexCommit = { content: indexContent, ref }
        }
        const file = await giteeGetFiles({ path, repo, ref: indexCommit.ref })
        return decodeRemoteContent(file, path)?.replace(/^\uFEFF/, '') ?? null
      },
      write: async (path, content, expectedContent) => {
        const existing = await giteeGetFiles({ path, repo })
        if (expectedContent !== undefined && decodeRemoteContent(existing, path) !== expectedContent) return false
        return Boolean(await uploadGiteeFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          // Keep the checked SHA; an unguarded upload refreshes it and can
          // overwrite a concurrent update made after the content comparison.
          guarded: expectedContent !== undefined,
          message: `Sync conversation ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const sha = getRemoteSha(await giteeGetFiles({ path, repo }))
        return !sha || Boolean(await deleteGiteeFile({ path, repo, sha }))
      },
    }
  }

  if (provider === 'gitlab') {
    const repo = await getDataSyncRepoName('gitlab')
    return {
      read: async path => decodeRemoteContent(
        await gitlabGetFileContent({ path, repo }),
        path,
      ),
      write: async (path, content, expectedContent) => {
        const existing = await gitlabGetFiles({ path, repo })
        const existingContent = existing
          ? decodeRemoteContent(await gitlabGetFileContent({ path, repo }), path)
          : null
        if (expectedContent !== undefined && existingContent !== expectedContent) return false
        return Boolean(await uploadGitlabFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync conversation ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await gitlabGetFiles({ path, repo })
        return !existing || Boolean(await deleteGitlabFile({ path, repo }))
      },
    }
  }

  if (provider === 'gitea') {
    const repo = await getDataSyncRepoName('gitea')
    return {
      read: async path => decodeRemoteContent(
        await giteaGetFileContent({ path, repo }),
        path,
      ),
      write: async (path, content, expectedContent) => {
        const existing = await giteaGetFiles({ path, repo })
        const existingContent = existing
          ? decodeRemoteContent(await giteaGetFileContent({ path, repo }), path)
          : null
        if (expectedContent !== undefined && existingContent !== expectedContent) return false
        return Boolean(await uploadGiteaFile({
          file: content,
          repo,
          path,
          sha: getRemoteSha(existing),
          message: `Sync conversation ${path.split('/').pop() || 'data'}`,
        }))
      },
      remove: async path => {
        const existing = await giteaGetFiles({ path, repo })
        return !existing || Boolean(await deleteGiteaFile({ path, repo, sha: getRemoteSha(existing) }))
      },
    }
  }

  if (provider === 's3') {
    const config = await store.get<S3Config>('s3SyncConfig')
    if (!config) return null
    return {
      read: async path => (await s3Download(config, path))?.content ?? null,
      write: async (path, content, expectedContent) => {
        if (expectedContent !== undefined
          && ((await s3Download(config, path))?.content ?? null) !== expectedContent) return false
        return Boolean(await s3Upload(config, path, content))
      },
      remove: async path => s3Delete(config, path),
    }
  }

  if (provider === 'webdav') {
    const config = await store.get<WebDAVConfig>('webdavSyncConfig')
    if (!config) return null
    return {
      read: async path => (await webdavDownload(config, path))?.content ?? null,
      write: async (path, content, expectedContent) => {
        if (expectedContent !== undefined
          && ((await webdavDownload(config, path))?.content ?? null) !== expectedContent) return false
        return Boolean(await webdavUpload(config, path, content))
      },
      remove: async path => webdavDelete(config, path),
    }
  }

  if (provider === 'cloudFolder') {
    const config = await store.get<CloudFolderConfig>('cloudFolderSyncConfig')
    if (!config?.path) return null
    const versions = new Map<string, string | null>()
    return {
      read: async path => {
        const file = await cloudFolderDownload(config, path)
        versions.set(path, file?.etag || null)
        return file?.content ?? null
      },
      write: async (path, content, expectedContent) => {
        if (expectedContent !== undefined) {
          const file = await cloudFolderDownload(config, path)
          if ((file?.content ?? null) !== expectedContent) return false
          versions.set(path, file?.etag || null)
        }
        const condition = config.provider === 'oneDrive' && versions.has(path) ? { version: versions.get(path)! } : undefined
        const result = await cloudFolderUpload(config, path, content, condition)
        versions.set(path, result.etag)
        return Boolean(result)
      },
      remove: async path => cloudFolderDelete(config, path,
        config.provider === 'oneDrive' && versions.has(path) ? { version: versions.get(path)! } : undefined),
    }
  }

  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePersistedImageAnalyses(value?: string) {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(isRecord) : []
  } catch {
    return []
  }
}

function normalizeTombstone(value: unknown): ConversationSyncTombstone | null {
  if (!isRecord(value)) return null
  if ((value.entityType !== 'conversation' && value.entityType !== 'message')
    || typeof value.syncId !== 'string'
    || typeof value.deletedAt !== 'number') return null
  return {
    entityType: value.entityType,
    syncId: value.syncId,
    conversationSyncId: typeof value.conversationSyncId === 'string'
      ? value.conversationSyncId
      : null,
    deletedAt: value.deletedAt,
  }
}

function normalizeIndexEntry(value: unknown): ConversationSyncIndexEntry | null {
  if (!isRecord(value)) return null
  const isPinned = normalizeTagBoolean(value.isPinned)
  if (typeof value.syncId !== 'string' || !value.syncId
    || typeof value.syncUpdatedAt !== 'number'
    || typeof value.title !== 'string'
    || typeof value.createdAt !== 'number'
    || typeof value.updatedAt !== 'number'
    || typeof value.messageCount !== 'number'
    || isPinned === undefined) return null
  return {
    syncId: value.syncId,
    syncUpdatedAt: value.syncUpdatedAt,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    messageCount: value.messageCount,
    isPinned,
    ...conversationArchiveFields(value),
    path: typeof value.path === 'string' ? value.path : getConversationItemPath(value.syncId),
  }
}

export function parseConversationSyncIndex(content: string | null): ConversationSyncIndex | null {
  if (!content) return null
  try {
    const value: unknown = JSON.parse(content)
    if (!isRecord(value)
      || value.format !== CONVERSATION_SYNC_INDEX_FORMAT
      || value.version !== CONVERSATION_SYNC_VERSION
      || !Array.isArray(value.conversations)) return null
    const conversations = uniqueSnapshotRows(value.conversations, 'syncId').map(normalizeIndexEntry)
    const deleted = Array.isArray(value.deleted) ? value.deleted.map(normalizeTombstone) : []
    if (conversations.some(entry => entry === null) || deleted.some(entry => entry === null)) return null
    return {
      format: CONVERSATION_SYNC_INDEX_FORMAT,
      version: CONVERSATION_SYNC_VERSION,
      updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
      conversations: conversations.filter((entry): entry is ConversationSyncIndexEntry => entry !== null),
      deleted: deleted.filter((entry): entry is ConversationSyncTombstone => entry !== null),
    }
  } catch {
    return null
  }
}

const chatTypes = new Set<ChatType>([
  'chat',
  'note',
  'clipboard',
  'clear',
  'condensed',
  'model_change',
])
const chatRoles = new Set<Role>(['system', 'user'])

function optionalString(value: unknown) {
  return typeof value === 'string' ? value : undefined
}

function optionalNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function sanitizeAttachments(value?: string) {
  if (!value) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return undefined
    const sanitized = parsed.flatMap(item => {
      if (!isRecord(item)
        || typeof item.id !== 'string'
        || (item.kind !== 'file' && item.kind !== 'folder')
        || typeof item.name !== 'string'
        || typeof item.readable !== 'boolean') return []
      return [{
        id: item.id,
        kind: item.kind,
        name: item.name,
        size: optionalNumber(item.size),
        extension: optionalString(item.extension),
        readable: item.readable,
        entryCount: optionalNumber(item.entryCount),
        previewTruncated: typeof item.previewTruncated === 'boolean'
          ? item.previewTruncated
          : undefined,
      }]
    })
    return sanitized.length > 0 ? JSON.stringify(sanitized) : undefined
  } catch {
    return undefined
  }
}

function sanitizeRagSourceDetails(value?: string) {
  if (!value) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return undefined
    const pageId = (value: unknown) => typeof value === 'string' && /^(?:source|topic):[a-f0-9]{64}$/.test(value) ? value : undefined
    const sanitized = parsed.flatMap(item => {
      if (!isRecord(item)
        || typeof item.filename !== 'string'
        || typeof item.content !== 'string') return []
      const wikiEvidence = Array.isArray(item.wikiEvidence) ? item.wikiEvidence.flatMap(page => {
        if (!isRecord(page) || !pageId(page.pageId) || typeof page.title !== 'string' || typeof page.content !== 'string') return []
        return [{ pageId: page.pageId, title: page.title, content: page.content, updatedAt: optionalNumber(page.updatedAt),
          pageVersion: typeof page.pageVersion === 'string' && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(page.pageVersion) ? page.pageVersion : undefined }]
      }) : undefined
      return [{
        // A record UUID can be resolved on another device without transferring local paths or row IDs.
        sourceType: isKnowledgeSourceType(item.sourceType) ? item.sourceType : undefined,
        stableId: item.sourceType === 'record' && isPortableRecordSourceId(item.stableId) ? item.stableId : undefined,
        filepath: item.filename, filename: item.filename, content: item.content,
        originalContentHash: typeof item.originalContentHash === 'string' && /^[a-f0-9]{64}$/.test(item.originalContentHash)
          ? item.originalContentHash : undefined,
        updatedAt: optionalNumber(item.updatedAt),
        evidenceKind: item.evidenceKind === 'source' || item.evidenceKind === 'wiki' ? item.evidenceKind : undefined,
        wikiPageId: pageId(item.wikiPageId), wikiEvidence,
      }]
    })
    return sanitized.length > 0 ? JSON.stringify(sanitized) : undefined
  } catch {
    return undefined
  }
}

function normalizeSyncImages(value: unknown): string | undefined {
  const text = optionalString(value)
  if (!text) return text
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) && parsed.every(item => typeof item === 'string') ? JSON.stringify(parsed) : text
  } catch { return undefined }
}
function normalizeSyncImageAnalyses(value: unknown): string | undefined {
  const text = optionalString(value)
  if (!text) return undefined
  const analyses = parsePersistedImageAnalyses(text)
  return analyses.length ? JSON.stringify(analyses) : undefined
}

function normalizeSyncMessage(value: unknown): ConversationSyncMessage | null {
  if (!isRecord(value)) return null
  const inserted = normalizeTagBoolean(value.inserted)
  if (typeof value.syncId !== 'string' || !value.syncId
    || typeof value.syncUpdatedAt !== 'number'
    || typeof value.createdAt !== 'number'
    || inserted === undefined
    || !chatRoles.has(value.role as Role)
    || !chatTypes.has(value.type as ChatType)
    || (value.tagId != null && (typeof value.tagId !== 'number' || !Number.isSafeInteger(value.tagId) || value.tagId < 0))
    || (value.condensedFrom != null && typeof value.condensedFrom !== 'string')
    || [value.originalTokenCount, value.originalMessageCount].some(count => count != null
      && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0))) return null
  return {
    syncId: value.syncId,
    syncUpdatedAt: value.syncUpdatedAt,
    tagId: optionalNumber(value.tagId) ?? 0,
    content: optionalString(value.content),
    role: value.role as Role,
    type: value.type as ChatType,
    image: optionalString(value.image) || undefined,
    images: normalizeSyncImages(value.images),
    imageAnalyses: normalizeSyncImageAnalyses(value.imageAnalyses),
    attachments: sanitizeAttachments(optionalString(value.attachments)),
    inserted,
    createdAt: value.createdAt,
    ragSources: optionalString(value.ragSources),
    ragSourceDetails: sanitizeRagSourceDetails(optionalString(value.ragSourceDetails)),
    agentHistory: optionalString(value.agentHistory),
    uiBlocks: sanitizeChatUiBlocksForSync(optionalString(value.uiBlocks)),
    thinking: optionalString(value.thinking),
    quoteData: optionalString(value.quoteData),
    condensedContent: optionalString(value.condensedContent),
    condensedAt: optionalNumber(value.condensedAt),
    condensedFrom: optionalString(value.condensedFrom),
    originalTokenCount: optionalNumber(value.originalTokenCount),
    originalMessageCount: optionalNumber(value.originalMessageCount),
  }
}

function normalizeCompaction(value: unknown): ConversationSyncCompaction | null {
  if (!isRecord(value)) return null
  if (typeof value.summary !== 'string'
    || typeof value.coveredThroughMessageSyncId !== 'string' || !value.coveredThroughMessageSyncId
    || typeof value.sourceTokenCount !== 'number'
    || typeof value.summaryTokenCount !== 'number'
    || typeof value.model !== 'string'
    || typeof value.promptVersion !== 'number'
    || typeof value.retainedTurnCount !== 'number'
    || typeof value.prunedToolResultCount !== 'number'
    || typeof value.prunedToolTokenCount !== 'number'
    || typeof value.revision !== 'number'
    || typeof value.createdAt !== 'number') return null
  return {
    summary: value.summary,
    coveredThroughMessageSyncId: value.coveredThroughMessageSyncId,
    tailStartMessageSyncId: optionalString(value.tailStartMessageSyncId),
    sourceTokenCount: value.sourceTokenCount,
    summaryTokenCount: value.summaryTokenCount,
    model: value.model,
    promptVersion: value.promptVersion,
    retainedTurnCount: value.retainedTurnCount,
    prunedToolResultCount: value.prunedToolResultCount,
    prunedToolTokenCount: value.prunedToolTokenCount,
    revision: value.revision,
    createdAt: value.createdAt,
  }
}

const compareSyncIds = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0

export function parseConversationSyncItem(content: string | null): ConversationSyncItem | null {
  if (!content) return null
  try {
    const value: unknown = JSON.parse(content)
    const isPinned = isRecord(value) ? normalizeTagBoolean(value.isPinned) : undefined
    if (!isRecord(value)
      || value.format !== CONVERSATION_SYNC_ITEM_FORMAT
      || value.version !== CONVERSATION_SYNC_VERSION
      || typeof value.syncId !== 'string' || !value.syncId
      || typeof value.syncUpdatedAt !== 'number'
      || typeof value.title !== 'string'
      || typeof value.createdAt !== 'number'
      || typeof value.updatedAt !== 'number'
      || isPinned === undefined
      || !Array.isArray(value.messages)) return null
    const messages = uniqueSnapshotRows(value.messages, 'syncId').map(normalizeSyncMessage)
    const messageTombstones = Array.isArray(value.messageTombstones)
      ? value.messageTombstones.map(normalizeTombstone)
      : []
    if (messages.some(message => message === null)
      || messageTombstones.some(tombstone => tombstone === null)) return null
    const compaction = value.compaction === null || value.compaction === undefined
      ? null
      : normalizeCompaction(value.compaction)
    if (value.compaction && !compaction) return null
    const tombstones = new Map<string, ConversationSyncTombstone>()
    for (const tombstone of messageTombstones) {
      if (!tombstone || tombstone.entityType !== 'message' || tombstone.conversationSyncId !== value.syncId) return null
      const previous = tombstones.get(tombstone.syncId)
      if (!previous || previous.deletedAt < tombstone.deletedAt) tombstones.set(tombstone.syncId, tombstone)
    }
    const activeMessages = messages.filter((message): message is ConversationSyncMessage => message !== null && !tombstones.has(message.syncId))
    // Only a confirmed deletion explains a missing summary anchor. An
    // unexplained gap can indicate a truncated message list.
    const anchors = compaction ? [compaction.coveredThroughMessageSyncId, compaction.tailStartMessageSyncId] : []
    const missing = anchors.filter((id): id is string => Boolean(id) && !activeMessages.some(message => message.syncId === id))
    if (missing.some(id => !tombstones.has(id))) return null
    return {
      format: CONVERSATION_SYNC_ITEM_FORMAT,
      version: CONVERSATION_SYNC_VERSION,
      syncId: value.syncId,
      syncUpdatedAt: value.syncUpdatedAt,
      title: value.title,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      isPinned,
      ...conversationArchiveFields(value),
      messages: activeMessages.sort((a, b) => a.createdAt - b.createdAt || compareSyncIds(a.syncId, b.syncId)),
      messageTombstones: [...tombstones.values()].sort((a, b) => compareSyncIds(a.syncId, b.syncId)),
      compaction: missing.length ? null : compaction,
    }
  } catch {
    return null
  }
}

function chatToSyncMessage(chat: ConversationSourceChat): ConversationSyncMessage | null {
  if (!chat.syncId || typeof chat.syncUpdatedAt !== 'number' || !Number.isFinite(chat.syncUpdatedAt)) throw new Error('Invalid local conversation message identity')
  const message = normalizeSyncMessage({
    syncId: chat.syncId,
    syncUpdatedAt: chat.syncUpdatedAt,
    tagId: chat.tagId,
    content: chat.content,
    role: chat.role,
    type: chat.type,
    image: chat.image,
    images: chat.images,
    imageAnalyses: chat.imageAnalyses,
    attachments: sanitizeAttachments(chat.attachments),
    inserted: normalizeTagBoolean(chat.inserted) ?? false,
    createdAt: chat.createdAt,
    ragSources: chat.ragSources,
    ragSourceDetails: sanitizeRagSourceDetails(chat.ragSourceDetails),
    agentHistory: chat.agentHistory,
    uiBlocks: sanitizeChatUiBlocksForSync(chat.uiBlocks),
    thinking: chat.thinking,
    quoteData: chat.quoteData,
    condensedContent: chat.condensedContent,
    condensedAt: chat.condensedAt,
    condensedFrom: chat.condensedFrom,
    originalTokenCount: chat.originalTokenCount,
    originalMessageCount: chat.originalMessageCount,
  })
  if (!message) throw new Error('Invalid local conversation message')
  return message
}

function compactionToSyncValue(
  compaction: ConversationCompaction | null,
  messages: Chat[]
): ConversationSyncCompaction | null {
  if (!compaction) return null
  const covered = messages.find(message => message.id === compaction.coveredThroughChatId)?.syncId
  const tail = compaction.tailStartChatId
    ? messages.find(message => message.id === compaction.tailStartChatId)?.syncId
    : undefined
  if (!covered) return null
  return {
    summary: compaction.summary,
    coveredThroughMessageSyncId: covered,
    tailStartMessageSyncId: tail,
    sourceTokenCount: compaction.sourceTokenCount,
    summaryTokenCount: compaction.summaryTokenCount,
    model: compaction.model,
    promptVersion: compaction.promptVersion,
    retainedTurnCount: compaction.retainedTurnCount,
    prunedToolResultCount: compaction.prunedToolResultCount,
    prunedToolTokenCount: compaction.prunedToolTokenCount,
    revision: compaction.revision,
    createdAt: compaction.createdAt,
  }
}

export async function getLocalConversationSyncItems(): Promise<ConversationSyncItem[]> {
  const db = await import('@/db').then(module => module.getDb())
  const { getAllConversations } = await import('@/db/conversations')
  const { getLatestConversationCompactions } = await import('@/db/conversation-compactions')
  const { getConversationSyncTombstones } = await import('@/db/conversation-sync-state')
  const conversations = await getAllConversations()
  const tombstones = await getConversationSyncTombstones()
  const items: ConversationSyncItem[] = []

  const deletedByConversation = new Map<string, ConversationSyncTombstone[]>()
  for (const tombstone of tombstones) {
    if (tombstone.entityType !== 'message' || !tombstone.conversationSyncId) continue
    const group = deletedByConversation.get(tombstone.conversationSyncId) ?? []
    group.push(tombstone)
    deletedByConversation.set(tombstone.conversationSyncId, group)
  }

  // Limit raw message payloads per database round trip. Preserve both the
  // original conversation order and the per-conversation message ordering.
  const batchSize = 16
  for (let offset = 0; offset < conversations.length; offset += batchSize) {
    const batch = conversations.slice(offset, offset + batchSize)
    const ids = batch.map(conversation => conversation.id)
    if (!ids.every(Number.isSafeInteger)) throw new Error('Invalid local conversation identity')
    const rows = await db.select<Chat[]>(
      `select * from chats where conversationId in (select value from json_each($1))
       order by conversationId, createdAt, syncId`,
      [JSON.stringify(ids)],
    )
    const messagesByConversation = new Map<number, Chat[]>(ids.map(id => [id, []]))
    for (const row of rows) {
      const group = row.conversationId == null ? undefined : messagesByConversation.get(row.conversationId)
      if (!group) throw new Error('Invalid local conversation message identity')
      group.push(row)
    }
    const compactions = await getLatestConversationCompactions(ids)
    for (const conversation of batch) {
      const messages = messagesByConversation.get(conversation.id)!
      items.push({
        format: CONVERSATION_SYNC_ITEM_FORMAT,
        version: CONVERSATION_SYNC_VERSION,
        syncId: conversation.syncId,
        syncUpdatedAt: conversation.syncUpdatedAt,
        title: conversation.title,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        isPinned: normalizeTagBoolean(conversation.isPinned) ?? false,
        ...conversationArchiveFields(conversation),
        messages: messages.map(chatToSyncMessage).filter((message): message is ConversationSyncMessage => message !== null),
        messageTombstones: deletedByConversation.get(conversation.syncId) ?? [],
        compaction: compactionToSyncValue(compactions.get(conversation.id) ?? null, messages),
      })
    }
  }
  return items
}

/** Normalize a publication snapshot without contacting a remote or changing saved messages. */
export async function getPlatformSwitchConversationItems() {
  const items = await getLocalConversationSyncItems()
  return await Promise.all(items.map(async item => {
    const normalized = parseConversationSyncItem(JSON.stringify({
      ...item, messages: await Promise.all(item.messages.map(message => normalizeMessageAssets(message, false))),
    }))
    if (!normalized) throw new Error('Invalid local conversation snapshot')
    return normalized
  }))
}

/** The switch controller has already backed up both sides before calling this. */
export async function replacePlatformSwitchConversations(items: ConversationSyncItem[], tombstones: ConversationSyncTombstone[]) {
  const parsed = items.map(item => parseConversationSyncItem(JSON.stringify(item)))
  if (parsed.some(item => !item)) throw new Error('Invalid conversation snapshot')
  const { executeRecordTransaction, getDb } = await import('@/db')
  const db = await getDb()
  const current = await db.select<Array<{ id: number; syncId: string }>>('select id, syncId from conversations')
  const kept = new Set(items.map(item => item.syncId))
  const { getOptionalConversationCleanupTables } = await import('@/db/conversations')
  const optionalMemoryTables = (await getOptionalConversationCleanupTables())
    .filter(table => table.name !== 'conversation_compactions')
  // Keep surviving conversation IDs so local memory jobs keep their references.
  await executeRecordTransaction([
    { sql: 'delete from conversation_compactions', values: [] },
    { sql: 'delete from chats', values: [] },
    { sql: 'delete from conversation_sync_tombstones', values: [] },
    ...current.filter(item => !kept.has(item.syncId)).flatMap(item => [
      ...optionalMemoryTables.map(table => ({
        sql: `delete from ${table.name} where ${table.column} = $1`, values: [item.id],
      })),
      { sql: 'delete from conversations where id = $1', values: [item.id] },
    ]),
  ])
  await persistMergedConversationItems(parsed.filter((item): item is ConversationSyncItem => item !== null), tombstones, true)
  await refreshConversationStoreAfterSync()
}

export async function acceptPlatformSwitchConversationVersions(items: ConversationSyncItem[], platform: SyncPlatform) {
  const store = await Store.load('store.json')
  await store.set(await getConversationSyncVersionsKey(store, platform), Object.fromEntries(items.map(item => [item.syncId, item.syncUpdatedAt])))
  await store.save()
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function hashBytes(bytes: Uint8Array) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice())))
}

function getExtension(source: string, mimeType?: string) {
  const mimeExtension = mimeType?.split('/')[1]?.split(/[;+]/)[0]
  if (mimeExtension && /^[a-z0-9]+$/i.test(mimeExtension)) {
    return mimeExtension === 'jpeg' ? 'jpg' : mimeExtension
  }
  const withoutQuery = source.split(/[?#]/)[0]
  const extension = withoutQuery.split('.').pop()?.toLowerCase()
  return extension && /^[a-z0-9]+$/.test(extension) ? extension : 'bin'
}

async function readImageSource(source: string): Promise<{ bytes: Uint8Array; mimeType?: string } | null> {
  if (!source || HTTP_URL_PATTERN.test(source) || source.startsWith('blob:')) return null
  if (DATA_URL_PATTERN.test(source)) {
    const match = source.match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/)
    if (!match) return null
    const value = match[3]
    const bytes = match[2]
      ? Uint8Array.from(Buffer.from(value, 'base64'))
      : new TextEncoder().encode(decodeURIComponent(value))
    return { bytes, mimeType: match[1] }
  }

  const path = resolveConversationAssetPath(source)
  if (!path) return null
  try {
    const bytes = await readFile(path, { baseDir: BaseDirectory.AppData })
    return { bytes }
  } catch {
    return null
  }
}

async function ensureLocalConversationAsset(path: string, bytes: Uint8Array, current?: () => boolean) {
  if (!resolveConversationAssetPath(path)) throw new Error('Invalid conversation asset path')
  if (!await exists(LOCAL_CONVERSATION_ASSETS_DIRECTORY, { baseDir: BaseDirectory.AppData })) {
    await mkdir(LOCAL_CONVERSATION_ASSETS_DIRECTORY, {
      baseDir: BaseDirectory.AppData,
      recursive: true,
    })
  }
  if (!await exists(path, { baseDir: BaseDirectory.AppData })) {
    if (current) await replaceSyncSnapshot(await appDataDir(), path, null, bytes, current)
    else await writeFile(path, bytes, { baseDir: BaseDirectory.AppData })
  }
}

async function normalizeAndUploadImageReference(source: string, upload = true) {
  if (!source || HTTP_URL_PATTERN.test(source)) return source
  const createCondition = upload ? await getOneDriveCreateOnlyCondition() : undefined
  const localAssetPath = resolveConversationAssetPath(source)
  if (localAssetPath) {
    const remotePath = `${CONVERSATION_SYNC_ASSETS_DIRECTORY}/${source.split('/').pop() || ''}`
    if (upload && !await remoteFileExists(remotePath, 'data')) {
      const bytes = await readFile(localAssetPath, { baseDir: BaseDirectory.AppData })
      if (await hashBytes(bytes) !== localAssetPath.split('/').pop()?.split('.')[0].toLowerCase()) {
        throw new Error('Invalid conversation image content')
      }
      await uploadRemoteBytes(
        remotePath,
        bytes,
        `Upload conversation asset: ${source}`,
        getRemoteContentType(source),
        'data',
        createCondition,
      )
    }
    return source
  }

  const resolved = await readImageSource(source)
  if (!resolved) {
    throw new Error('A local conversation image could not be read; sync was stopped to avoid exposing a device path')
  }
  const hash = await hashBytes(resolved.bytes)
  const extension = getExtension(source, resolved.mimeType)
  const localPath = `${LOCAL_CONVERSATION_ASSETS_DIRECTORY}/${hash}.${extension}`
  const remotePath = `${CONVERSATION_SYNC_ASSETS_DIRECTORY}/${hash}.${extension}`
  await ensureLocalConversationAsset(localPath, resolved.bytes)
  if (upload && !await remoteFileExists(remotePath, 'data')) {
    await uploadRemoteBytes(
      remotePath,
      resolved.bytes,
      `Upload conversation asset: ${hash}.${extension}`,
      resolved.mimeType || getRemoteContentType(localPath),
      'data',
      createCondition,
    )
  }
  return localPath
}

async function normalizeMessageAssets(
  message: ConversationSyncMessage, upload = true, references = new Map<string, Promise<string>>(),
) {
  const normalize = (source: string) => {
    const pending = references.get(source)
    if (pending) return pending
    const task = normalizeAndUploadImageReference(source, upload)
    references.set(source, task)
    return task
  }

  const image = message.image ? await normalize(message.image) : undefined
  let images = message.images
  if (images) {
    let parsed: unknown
    try { parsed = JSON.parse(images) } catch { images = undefined }
    // A network failure is not malformed legacy JSON. Propagate it before
    // either the local references or the remote message can be replaced.
    if (Array.isArray(parsed) && parsed.every(value => typeof value === 'string')) {
      const normalized: string[] = []
      for (const source of parsed) normalized.push(await normalize(source))
      images = JSON.stringify(normalized)
    }
  }

  let imageAnalyses = message.imageAnalyses
  if (imageAnalyses) {
    const analyses = parsePersistedImageAnalyses(imageAnalyses)
    if (analyses.length > 0) {
      const normalized = []
      for (const analysis of analyses) {
        normalized.push({
          ...analysis,
          sourceUrl: typeof analysis.sourceUrl === 'string' ? await normalize(analysis.sourceUrl) : analysis.sourceUrl,
        })
      }
      imageAnalyses = JSON.stringify(normalized)
    } else {
      imageAnalyses = undefined
    }
  }

  return { ...message, image, images, imageAnalyses }
}

export function getMessageImageReferences(message: Pick<ConversationSyncMessage, 'image' | 'images' | 'imageAnalyses'>) {
  const references = new Set<string>()
  if (message.image) references.add(message.image)
  if (message.images) {
    try {
      const parsed: unknown = JSON.parse(message.images)
      if (Array.isArray(parsed)) {
        for (const value of parsed) if (typeof value === 'string') references.add(value)
      }
    } catch {
      // Invalid legacy JSON is handled by the message renderer.
    }
  }
  for (const analysis of parsePersistedImageAnalyses(message.imageAnalyses)) {
    if (typeof analysis.sourceUrl === 'string') references.add(analysis.sourceUrl)
  }
  return Array.from(references).filter(reference => (
    resolveConversationAssetPath(reference) !== null
  ))
}

async function downloadConversationAssets(items: ConversationSyncItem[], current: () => boolean = () => true) {
  const startedAt = Date.now()
  const references = Array.from(new Set(
    items.flatMap(item => item.messages.flatMap(getMessageImageReferences))
  ))
  let downloaded = 0
  await mapSyncReads(references, async localPath => {
    if (await exists(localPath, { baseDir: BaseDirectory.AppData })) return
    const fileName = localPath.split('/').pop()
    if (!fileName) throw new Error(`Invalid conversation asset path: ${localPath}`)
    const remotePath = `${CONVERSATION_SYNC_ASSETS_DIRECTORY}/${fileName}`
    if (!await retrySyncRead(() => remoteFileExists(remotePath, 'data'), current)) {
      throw new Error(`Missing remote conversation asset: ${remotePath}`)
    }
    const bytes = await retrySyncRead(() => downloadRemoteBytes(remotePath, 'data'), current)
    if (await hashBytes(bytes) !== fileName.split('.')[0].toLowerCase()) throw new Error('Invalid conversation image content')
    await ensureLocalConversationAsset(localPath, bytes, current)
    downloaded += 1
  }, 2)
  recordSyncTiming('conversationAssetsDownload', startedAt, {
    total: references.length,
    downloaded,
  })
}

export async function getConversationBusyCheck() {
  const [{ default: chat }, { agentSessionManager }] = await Promise.all([
    import('@/stores/chat'), import('@/lib/agent/agent-session-manager'),
  ])
  return () => {
    const state = chat.getState()
    return state.loading || state.agentState.isRunning || [...agentSessionManager.getTasks().keys()]
      .some(id => agentSessionManager.get(`conversation:${id}`)?.isStreaming)
  }
}

async function conversationWriteGuard(current?: () => boolean) {
  const busy = await getConversationBusyCheck()
  return () => {
    if (current?.() === false) throw new Error('SYNC_SWITCH_STALE')
    if (busy()) throw new Error('SYNC_LOCAL_BUSY')
  }
}

async function persistNormalizedMessageAssets(messages: ConversationSyncMessage[], assertCurrent: () => void) {
  const db = await import('@/db').then(module => module.getDb())
  for (const message of messages) {
    assertCurrent()
    await db.execute(
      `update chats set image = $1, images = $2, imageAnalyses = $3 where syncId = $4 and syncUpdatedAt = $5`,
      [message.image, message.images, message.imageAnalyses, message.syncId, message.syncUpdatedAt]
    )
  }
}

function mergeTombstones(
  local: ConversationSyncTombstone[],
  remote: ConversationSyncTombstone[],
) {
  const merged = new Map<string, ConversationSyncTombstone>()
  for (const tombstone of [...local, ...remote]) {
    const key = `${tombstone.entityType}:${tombstone.syncId}`
    const existing = merged.get(key)
    if (!existing || tombstone.deletedAt > existing.deletedAt) {
      merged.set(key, tombstone)
    }
  }
  return Array.from(merged.values())
}

function mergeMessages(
  local: ConversationSyncMessage[],
  remote: ConversationSyncMessage[],
  tombstones: ConversationSyncTombstone[],
) {
  const deletedIds = new Set(
    tombstones.filter(tombstone => tombstone.entityType === 'message').map(tombstone => tombstone.syncId)
  )
  const merged = new Map<string, ConversationSyncMessage>()
  for (const message of [...local, ...remote]) {
    if (deletedIds.has(message.syncId)) continue
    const existing = merged.get(message.syncId)
    if (!existing
      || message.syncUpdatedAt > existing.syncUpdatedAt
      || (message.syncUpdatedAt === existing.syncUpdatedAt
        && stableSerialize(message) > stableSerialize(existing))) {
      merged.set(message.syncId, {
        ...message,
        uiBlocks: message.uiBlocks ?? existing?.uiBlocks,
      })
    } else if (existing.uiBlocks === undefined && message.uiBlocks !== undefined) {
      // Older clients omit UI blocks even when updating the rest of a message.
      merged.set(message.syncId, { ...existing, uiBlocks: message.uiBlocks })
    }
  }
  return Array.from(merged.values()).sort((left, right) => (
    left.createdAt - right.createdAt || left.syncId.localeCompare(right.syncId)
  ))
}

function mergeConversationItems(
  local: ConversationSyncItem[],
  remote: ConversationSyncItem[],
  tombstones: ConversationSyncTombstone[],
  baselineVersions: Record<string, number>,
) {
  const deletedConversationIds = new Set(
    tombstones
      .filter(tombstone => tombstone.entityType === 'conversation')
      .map(tombstone => tombstone.syncId)
  )
  const localById = new Map(local.map(item => [item.syncId, item]))
  const remoteById = new Map(remote.map(item => [item.syncId, item]))
  const syncIds = new Set([...localById.keys(), ...remoteById.keys()])
  const merged: ConversationSyncItem[] = []

  for (const syncId of syncIds) {
    if (deletedConversationIds.has(syncId)) continue
    const localItem = localById.get(syncId)
    const remoteItem = remoteById.get(syncId)
    if (localItem && localItem === remoteItem && !localItem.messageTombstones.length) {
      merged.push(localItem)
      continue
    }
    if (!localItem || !remoteItem) {
      merged.push(localItem || remoteItem as ConversationSyncItem)
      continue
    }

    const itemTombstones = mergeTombstones(
      localItem.messageTombstones,
      remoteItem.messageTombstones,
    )
    const metadata = remoteItem.syncUpdatedAt > localItem.syncUpdatedAt
      || (remoteItem.syncUpdatedAt === localItem.syncUpdatedAt
        && stableSerialize(remoteItem) > stableSerialize(localItem))
      ? remoteItem
      : localItem
    const baseline = baselineVersions[syncId] || 0
    const bothChanged = baseline > 0
      && localItem.syncUpdatedAt > baseline
      && remoteItem.syncUpdatedAt > baseline
      && localItem.syncUpdatedAt !== remoteItem.syncUpdatedAt
    const compaction = bothChanged
      ? null
      : (localItem.compaction?.createdAt || 0) >= (remoteItem.compaction?.createdAt || 0)
        ? localItem.compaction
        : remoteItem.compaction
    // 归档和恢复独立于最后一条消息的版本。同一时刻发生冲突时优先恢复。
    const localArchive = localItem.archiveUpdatedAt ?? 0
    const remoteArchive = remoteItem.archiveUpdatedAt ?? 0
    const archive = remoteArchive > localArchive || (remoteArchive === localArchive && remoteItem.archivedAt == null)
      ? remoteItem : localItem
    const summaryAnchorDeleted = compaction && itemTombstones.some(tombstone =>
      tombstone.syncId === compaction.coveredThroughMessageSyncId || tombstone.syncId === compaction.tailStartMessageSyncId)
    const mergedItem: ConversationSyncItem = {
      ...metadata,
      ...conversationArchiveFields(archive),
      messages: mergeMessages(localItem.messages, remoteItem.messages, itemTombstones),
      messageTombstones: itemTombstones,
      compaction: summaryAnchorDeleted ? null : compaction,
    }
    // A union can contain content from both sides while inheriting the newer
    // side's metadata timestamp. Give that newly produced state its own
    // version so other devices do not skip the item based on the old index.
    if (
      stableSerialize(mergedItem) !== stableSerialize(localItem)
      && stableSerialize(mergedItem) !== stableSerialize(remoteItem)
    ) {
      mergedItem.syncUpdatedAt = Math.max(
        localItem.syncUpdatedAt,
        remoteItem.syncUpdatedAt,
        ...mergedItem.messages.map(message => message.syncUpdatedAt),
        ...itemTombstones.map(tombstone => tombstone.deletedAt),
      ) + 1
    }
    merged.push(mergedItem)
  }
  return merged
}

// A committed download can predate per-item receipts. For standalone
// probes and uploads, require proof that the local copy was synchronized.
function conversationDeleteConflicts(
  items: ConversationSyncItem[], deletedIds: Set<string>, versions: Record<string, number>, requireReceipt: boolean,
) {
  const conflicts = new Set<string>()
  for (const item of items) {
    if (!deletedIds.has(item.syncId)) continue
    const version = versions[item.syncId]
    if ((requireReceipt || version != null) && version !== item.syncUpdatedAt) conflicts.add(item.syncId)
  }
  return conflicts
}

function reportDeleteConflict(conflicts: ReadonlySet<string>) {
  const id = conflicts.values().next().value
  if (id !== undefined) throw new Error(`SYNC_CONVERSATION_VERSION: ${getConversationItemPath(id)}`)
}

async function persistConversationDeletes(
  tombstones: ConversationSyncTombstone[], assertCurrent: () => void, observed?: ConversationSyncItem[],
) {
  if (!tombstones.length) return
  const { executeRecordTransaction } = await import('@/db')
  const { getOptionalConversationCleanupTables } = await import('@/db/conversations')
  const cleanup = tombstones.some(item => item.entityType === 'conversation')
    ? await getOptionalConversationCleanupTables() : []
  const before = new Map(observed?.map(item => [item.syncId, item] as const))
  const statements: RecordStatement[] = []
  for (const tombstone of tombstones) {
    const { entityType, syncId, conversationSyncId, deletedAt } = tombstone
    statements.push({
      sql: `insert into conversation_sync_tombstones (entityType, syncId, conversationSyncId, deletedAt)
            values ($1, $2, $3, $4)
            on conflict(entityType, syncId) do update set
              conversationSyncId = excluded.conversationSyncId,
              deletedAt = max(conversation_sync_tombstones.deletedAt, excluded.deletedAt)`,
      values: [entityType, syncId, conversationSyncId, deletedAt],
    })
    if (entityType !== 'conversation') continue
    const item = before.get(syncId)
    if (observed && !item) continue
    // Commit the tombstone and cleanup together. Include message revisions
    // because a chat write can precede the parent's version update.
    const parent = '(select id from conversations where syncId = $1)'
    for (const table of cleanup) {
      statements.push({ sql: `delete from ${table.name} where ${table.column} = ${parent}`, values: [syncId] })
    }
    if (item) {
      statements.push({
        sql: `delete from chats where conversationId = ${parent}
              and (syncId, syncUpdatedAt) in (select json_extract(value, '$[0]'), json_extract(value, '$[1]') from json_each($2))`,
        values: [syncId, JSON.stringify(item.messages.map(message => [message.syncId, message.syncUpdatedAt]))],
        expectedRows: item.messages.length,
      }, {
        sql: `delete from conversations where syncId = $1 and syncUpdatedAt = $2
              and not exists (select 1 from chats where conversationId = conversations.id)`,
        values: [syncId, item.syncUpdatedAt], expectedRows: 1,
      })
    } else {
      statements.push({ sql: `delete from chats where conversationId = ${parent}`, values: [syncId] },
        { sql: 'delete from conversations where syncId = $1', values: [syncId] })
    }
  }
  assertCurrent()
  await executeRecordTransaction(statements)
}

async function persistMergedConversationItems(
  items: ConversationSyncItem[],
  tombstones: ConversationSyncTombstone[],
  replace = false,
  assertCurrent: () => void = () => {},
  observed?: ConversationSyncItem[],
) {
  const db = await import('@/db').then(module => module.getDb())
  await persistConversationDeletes(tombstones, assertCurrent, observed)

  for (const item of items) {
    assertCurrent()
    // 下载旧快照时用户可能已永久删除该对话。按落库时的删除标记裁决，
    // 后续逐条保存消息和摘要时也要确保父会话仍存在。
    const saved = await db.execute(
        `insert into conversations (
           syncId, syncUpdatedAt, title, createdAt, updatedAt, messageCount, isPinned, archivedAt, archiveUpdatedAt
         ) select $1, $2, $3, $4, $5, $6, $7, $8, $9
         where not exists (
           select 1 from conversation_sync_tombstones where entityType = 'conversation' and syncId = $1
         )
         on conflict(syncId) do update set
           ${conversationArchiveAssignment('syncUpdatedAt', replace)},
           title = excluded.title,
           createdAt = excluded.createdAt,
           updatedAt = excluded.updatedAt,
           messageCount = excluded.messageCount,
           isPinned = excluded.isPinned,
           ${conversationArchiveAssignment('archivedAt', replace)},
           ${conversationArchiveAssignment('archiveUpdatedAt', replace)}`,
        [
          item.syncId,
          item.syncUpdatedAt,
          item.title,
          item.createdAt,
          item.updatedAt,
          item.messages.length,
          item.isPinned ? 1 : 0,
          item.archivedAt ?? null,
          item.archiveUpdatedAt ?? null,
        ]
    )
    if (!saved.rowsAffected) continue
    const conversationRows = await db.select<Array<{ id: number }>>(
        'select id from conversations where syncId = $1',
        [item.syncId]
    )
    const conversationId = conversationRows[0]?.id
    if (!conversationId) {
      const removed = await db.select<unknown[]>(
        "select 1 from conversation_sync_tombstones where entityType = 'conversation' and syncId = $1", [item.syncId]
      )
      if (removed.length) continue
      throw new Error(`Failed to persist conversation: ${item.syncId}`)
    }

    for (const message of item.messages) {
      assertCurrent()
      await db.execute(
          `insert into chats (
             syncId, syncUpdatedAt, tagId, conversationId, content, role, type,
             image, images, imageAnalyses, attachments, inserted, createdAt,
             ragSources, ragSourceDetails, agentHistory, thinking, quoteData,
             condensedContent, condensedAt, uiBlocks, condensedFrom, originalTokenCount, originalMessageCount
           ) select
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24
           where exists (select 1 from conversations where id = $4)
             and not exists (select 1 from conversation_sync_tombstones where entityType = 'message' and syncId = $1)
           on conflict(syncId) do update set
             syncUpdatedAt = excluded.syncUpdatedAt,
             tagId = excluded.tagId,
             conversationId = excluded.conversationId,
             content = excluded.content,
             role = excluded.role,
             type = excluded.type,
             image = excluded.image,
             images = excluded.images,
             imageAnalyses = excluded.imageAnalyses,
             attachments = excluded.attachments,
             inserted = excluded.inserted,
             createdAt = excluded.createdAt,
             ragSources = excluded.ragSources,
             ragSourceDetails = excluded.ragSourceDetails,
             agentHistory = excluded.agentHistory,
             thinking = excluded.thinking,
             quoteData = excluded.quoteData,
             uiBlocks = excluded.uiBlocks,
             condensedContent = excluded.condensedContent,
             condensedAt = excluded.condensedAt,
             condensedFrom = excluded.condensedFrom,
             originalTokenCount = excluded.originalTokenCount,
             originalMessageCount = excluded.originalMessageCount`,
          [
            message.syncId,
            message.syncUpdatedAt,
            message.tagId ?? 0,
            conversationId,
            message.content,
            message.role,
            message.type,
            message.image,
            message.images,
            message.imageAnalyses,
            message.attachments,
            message.inserted ? 1 : 0,
            message.createdAt,
            message.ragSources,
            message.ragSourceDetails,
            message.agentHistory,
            message.thinking,
            message.quoteData,
            message.condensedContent,
            message.condensedAt,
            message.uiBlocks ?? null,
            message.condensedFrom ?? null,
            message.originalTokenCount ?? null,
            message.originalMessageCount ?? null,
          ]
      )
    }

    for (const tombstone of item.messageTombstones) {
      assertCurrent()
      await db.execute(
          `insert into conversation_sync_tombstones (
             entityType, syncId, conversationSyncId, deletedAt
           ) values ($1, $2, $3, $4)
           on conflict(entityType, syncId) do update set
             conversationSyncId = excluded.conversationSyncId,
             deletedAt = max(conversation_sync_tombstones.deletedAt, excluded.deletedAt)`,
          [tombstone.entityType, tombstone.syncId, tombstone.conversationSyncId, tombstone.deletedAt]
      )
      await db.execute('delete from chats where syncId = $1', [tombstone.syncId])
    }

    assertCurrent()
    await db.execute('delete from conversation_compactions where conversationId = $1', [conversationId])
    if (item.compaction) {
      const covered = await db.select<Array<{ id: number }>>(
          'select id from chats where syncId = $1 and conversationId = $2',
          [item.compaction.coveredThroughMessageSyncId, conversationId]
      )
      const tail = item.compaction.tailStartMessageSyncId
        ? await db.select<Array<{ id: number }>>(
          'select id from chats where syncId = $1 and conversationId = $2',
          [item.compaction.tailStartMessageSyncId, conversationId]
        )
        : []
      if (covered[0]) {
        await db.execute(
            `insert into conversation_compactions (
               conversationId, summary, coveredThroughChatId, tailStartChatId,
               sourceTokenCount, summaryTokenCount, model, promptVersion,
               retainedTurnCount, prunedToolResultCount, prunedToolTokenCount,
               revision, createdAt
             ) select $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
               where exists (select 1 from conversations where id = $1)`,
            [
              conversationId,
              item.compaction.summary,
              covered[0].id,
              tail[0]?.id,
              item.compaction.sourceTokenCount,
              item.compaction.summaryTokenCount,
              item.compaction.model,
              item.compaction.promptVersion,
              item.compaction.retainedTurnCount,
              item.compaction.prunedToolResultCount,
              item.compaction.prunedToolTokenCount,
              item.compaction.revision,
              item.compaction.createdAt,
            ]
        )
      }
    }
  }
}

async function refreshConversationStoreAfterSync(changed?: ReadonlySet<string>) {
  const { default: useChatStore, conversationToResume } = await import('@/stores/chat')
  const state = useChatStore.getState()
  const activeId = state.currentConversationId
  const stillActive = () => {
    const latest = useChatStore.getState()
    return latest.currentConversationId === activeId && latest.chats === state.chats
      && !latest.loading && !latest.agentState.isRunning
  }
  await state.initConversations()
  const refreshed = useChatStore.getState()
  if (!activeId || !stillActive()) return
  const current = refreshed.conversations.find(item => item.id === activeId)
  if (current) {
    if (!changed) {
      await state.switchConversation(activeId, stillActive)
      return
    }
    if (!changed.has(current.syncId)) return
    // Avoid re-activating the agent or clearing quotes and draft state.
    const chats = await import('@/db/chats').then(module => module.getChatsByConversation(activeId))
    if (stillActive()) useChatStore.setState({ chats })
    return
  }
  const next = conversationToResume(refreshed.conversations)
  if (state.currentConversationId && next) {
    await state.switchConversation(next.id, stillActive)
  } else if (state.currentConversationId) {
    useChatStore.setState({ currentConversationId: null, chats: [] })
  }
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => (
      `${JSON.stringify(key)}:${stableSerialize(value[key])}`
    )).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function conversationIndexFingerprint(index: ConversationSyncIndex) {
  return stableSerialize({
    conversations: index.conversations
      .map(entry => [entry.syncId, entry.syncUpdatedAt, entry.messageCount,
        ...(entry.archiveUpdatedAt == null ? [] : [entry.archiveUpdatedAt, entry.archivedAt])])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    deleted: index.deleted
      .map(tombstone => [tombstone.entityType, tombstone.syncId, tombstone.deletedAt])
      .sort((left, right) => String(left[1]).localeCompare(String(right[1]))),
  })
}

export async function getLocalConversationSyncFingerprint() {
  const db = await import('@/db').then(module => module.getDb())
  const [conversations, tombstones] = await Promise.all([
    db.select<Array<{
      syncId: string
      syncUpdatedAt: number
      title: string
      createdAt: number
      updatedAt: number
      messageCount: number
      isPinned: number | boolean
      archivedAt: number | null
      archiveUpdatedAt: number | null
    }>>(
      `select
         conversations.syncId,
         conversations.syncUpdatedAt,
         conversations.title,
         conversations.createdAt,
         conversations.updatedAt,
         (select count(*) from chats where chats.conversationId = conversations.id) as messageCount,
         conversations.isPinned,
         conversations.archivedAt,
         conversations.archiveUpdatedAt
       from conversations`,
      []
    ),
    import('@/db/conversation-sync-state').then(module => module.getConversationSyncTombstones()),
  ])
  return conversationIndexFingerprint({
    format: CONVERSATION_SYNC_INDEX_FORMAT,
    version: CONVERSATION_SYNC_VERSION,
    updatedAt: 0,
    conversations: conversations.map(conversation => ({
      syncId: conversation.syncId,
      syncUpdatedAt: conversation.syncUpdatedAt,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messageCount: conversation.messageCount,
      isPinned: normalizeTagBoolean(conversation.isPinned) ?? false,
      ...conversationArchiveFields(conversation),
      path: getConversationItemPath(conversation.syncId),
    })),
    deleted: tombstones.filter(tombstone => tombstone.entityType === 'conversation'),
  })
}

export function getRemoteConversationSyncFingerprint(content: string | null) {
  const index = parseConversationSyncIndex(content)
  return index ? conversationIndexFingerprint(index) : null
}

export async function hasRemoteConversationSyncData() {
  const store = await Store.load('store.json')
  const storage = await createConversationRemoteStorage(store)
  if (!storage) return false
  return Boolean(
    await storage.read(CONVERSATION_SYNC_INDEX_PATH)
    || await storage.read(LEGACY_CHATS_SYNC_PATH)
  )
}

export function legacyChatsToItems(content: string): ConversationSyncItem[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('Invalid legacy conversation data')
  }
  if (!Array.isArray(parsed)) throw new Error('Invalid legacy conversation data')
  const groups = new Map<string, Array<Record<string, unknown>>>()
  for (const value of parsed) {
    if (!isRecord(value)
      || typeof value.createdAt !== 'number'
      || !chatRoles.has(value.role as Role)
      || !chatTypes.has(value.type as ChatType)) continue
    const key = typeof value.conversationId === 'number'
      ? String(value.conversationId)
      : `tag-${typeof value.tagId === 'number' ? value.tagId : 0}`
    groups.set(key, [...(groups.get(key) || []), value])
  }

  return Array.from(groups.entries()).map(([legacyId, values]) => {
    const sorted = [...values].sort((left, right) => (
      Number(left.createdAt) - Number(right.createdAt)
    ))
    const syncId = uuidv5(`legacy-conversation:${legacyId}`, LEGACY_REMOTE_CONVERSATION_NAMESPACE)
    const messages = sorted.flatMap((value, index) => {
      const normalized = normalizeSyncMessage({
        ...value,
        syncId: typeof value.syncId === 'string'
          ? value.syncId
          : uuidv5(
            stableSerialize(['legacy-message', legacyId, index, value.createdAt, value.role, value.type, value.content]),
            LEGACY_REMOTE_CONVERSATION_NAMESPACE,
          ),
        syncUpdatedAt: typeof value.syncUpdatedAt === 'number'
          ? value.syncUpdatedAt
          : value.createdAt,
        inserted: normalizeTagBoolean(value.inserted) ?? false,
      })
      if (!normalized) throw syncDataError('INVALID_SCHEMA', LEGACY_CHATS_SYNC_PATH)
      return [normalized]
    })
    const createdAt = messages[0]?.createdAt || Date.now()
    const updatedAt = messages.at(-1)?.createdAt || createdAt
    return {
      format: CONVERSATION_SYNC_ITEM_FORMAT,
      version: CONVERSATION_SYNC_VERSION,
      syncId,
      syncUpdatedAt: updatedAt,
      title: groups.size === 1 ? '历史对话' : `历史对话 ${legacyId}`,
      createdAt,
      updatedAt,
      isPinned: false,
      messages,
      messageTombstones: [],
      compaction: null,
    }
  })
}

function getLegacyConversationContentSignature(item: ConversationSyncItem) {
  return stableSerialize(item.messages.map(message => [
    message.createdAt,
    message.role,
    message.type,
    message.content || '',
  ]))
}

function deduplicateLegacyItems(
  localItems: ConversationSyncItem[],
  legacyItems: ConversationSyncItem[],
) {
  const localBySignature = new Map<string, ConversationSyncItem[]>()
  for (const item of localItems) {
    const signature = getLegacyConversationContentSignature(item)
    localBySignature.set(signature, [...(localBySignature.get(signature) || []), item])
  }
  const usedLocalIds = new Set<string>()
  return legacyItems.map(item => {
    const local = localBySignature.get(getLegacyConversationContentSignature(item))
      ?.find(candidate => !usedLocalIds.has(candidate.syncId))
    if (!local || local.messages.length !== item.messages.length) return item
    usedLocalIds.add(local.syncId)
    return {
      ...item,
      syncId: local.syncId,
      syncUpdatedAt: Math.max(item.syncUpdatedAt, local.syncUpdatedAt),
      title: local.title,
      createdAt: local.createdAt,
      updatedAt: Math.max(item.updatedAt, local.updatedAt),
      isPinned: local.isPinned,
      ...conversationArchiveFields(local),
      messages: item.messages.map((message, index) => ({
        ...message,
        syncId: local.messages[index].syncId,
        syncUpdatedAt: Math.max(message.syncUpdatedAt, local.messages[index].syncUpdatedAt),
      })),
    }
  })
}

function matchesConversationIndex(item: ConversationSyncItem, entry: ConversationSyncIndexEntry) {
  return item.syncId === entry.syncId && item.syncUpdatedAt === entry.syncUpdatedAt
    && item.messages.length === entry.messageCount && item.archiveUpdatedAt === entry.archiveUpdatedAt
    && item.archivedAt === entry.archivedAt
}

async function readCommittedConversation(
  storage: ConversationRemoteStorage,
  indexContent: string,
  entry: ConversationSyncIndexEntry,
) {
  const content = await storage.readAtIndexCommit?.(entry.path, indexContent)
  const item = parseConversationSyncItem(content ?? null)
  if (!item || !matchesConversationIndex(item, entry)) {
    throw new Error(`SYNC_CONVERSATION_BEHIND: ${entry.path}`)
  }
  return item
}

async function readRemoteConversationItems(
  storage: ConversationRemoteStorage,
  index: ConversationSyncIndex,
  localItems: ConversationSyncItem[],
  baselineVersions: Record<string, number>,
  tags: ConversationTagContext,
  snapshot: { store: Store; indexContent: string; restarted?: boolean; current?: () => boolean; progress?: SyncReadProgress },
): Promise<{ items: ConversationSyncItem[]; deleted: ConversationSyncTombstone[]; tags: ConversationTagContext; indexContent: string }> {
  const items: ConversationSyncItem[] = []
  const localById = new Map(localItems.map(item => [item.syncId, item]))
  const pending = index.conversations.filter(entry => {
    const local = localById.get(entry.syncId)
    return !tags.stableMapping || !local || !matchesConversationIndex(local, entry)
      || baselineVersions[entry.syncId] !== entry.syncUpdatedAt
  })
  const downloaded = await readIndexedSyncItems(snapshot.store, CONVERSATION_SYNC_ITEMS_DIRECTORY, pending, storage.read,
    (entry, content) => {
      const item = parseConversationSyncItem(content)
      if (content !== null && !item) throw syncDataError('INVALID_SCHEMA', entry.path)
      // Only mismatches need original bytes for the interrupted-upload check.
      return { item, content: item?.syncUpdatedAt === entry.syncUpdatedAt ? null : content }
    }, snapshot.current ?? (() => true), snapshot.progress)
  let rechecked = false
  for (const entry of index.conversations) {
    const fetched = downloaded.get(entry)
    if (!fetched) {
      items.push(localById.get(entry.syncId)!)
      continue
    }
    const { content } = fetched
    let item = fetched.item
    if (item && item.syncId !== entry.syncId) throw new Error(`SYNC_CONVERSATION_IDENTITY: ${entry.path}`)
    if (!item || item.syncUpdatedAt !== entry.syncUpdatedAt) {
      // Writers publish items before the index. Restart at most once if a
      // concurrent writer committed a new index (including new tombstones).
      if (!rechecked) {
        rechecked = true
        await new Promise<void>(resolve => setTimeout(resolve, 500))
        const latestContent = await storage.read(CONVERSATION_SYNC_INDEX_PATH)
        if (latestContent === null) throw new Error(`SYNC_CONVERSATION_MISSING: ${CONVERSATION_SYNC_INDEX_PATH}`)
        if (latestContent !== snapshot.indexContent) {
          if (snapshot.restarted) throw new Error(`SYNC_CONVERSATION_VERSION: ${entry.path}`)
          const latest = parseConversationSyncIndex(latestContent)
          if (!latest) throw syncDataError('INVALID_SCHEMA', CONVERSATION_SYNC_INDEX_PATH)
          const refreshedTags = await prepareConversationTagContext(storage, snapshot.store, false)
          return readRemoteConversationItems(storage, latest, localItems, baselineVersions, {
            ...refreshedTags,
            stableMapping: tags.stableMapping && refreshedTags.stableMapping,
          }, { ...snapshot, indexContent: latestContent, restarted: true })
        }
      }
      const confirmed = await storage.read(entry.path)
      item = parseConversationSyncItem(confirmed)
      if (!item) throw new Error(`SYNC_CONVERSATION_MISSING: ${entry.path}`)
      if (item.syncId !== entry.syncId) throw new Error(`SYNC_CONVERSATION_IDENTITY: ${entry.path}`)
      if (item.syncUpdatedAt !== entry.syncUpdatedAt) {
        if (confirmed !== content || entry.path !== getConversationItemPath(entry.syncId)
          || /[\\/]/.test(entry.syncId)
          || !Number.isSafeInteger(item.syncUpdatedAt) || !Number.isSafeInteger(entry.syncUpdatedAt)
          || item.syncUpdatedAt <= 0 || entry.syncUpdatedAt < 0) {
          throw new Error(`SYNC_CONVERSATION_VERSION: ${entry.path}`)
        }
        // An interrupted upload can leave a valid newer item at its canonical
        // path. Merge its real version, never substitute the index timestamp.
        // A file behind the index cannot account for the committed messages.
        if (item.syncUpdatedAt < entry.syncUpdatedAt) {
          item = await readCommittedConversation(storage, snapshot.indexContent, entry)
        } else if (item.messages.length + item.messageTombstones.length < entry.messageCount) {
          throw new Error(`SYNC_CONVERSATION_VERSION: ${entry.path}`)
        }
      }
    }
    items.push(tags.toLocal(item))
  }
  return { items, deleted: index.deleted, tags, indexContent: snapshot.indexContent }
}

interface ConversationTagContext {
  localItems: ConversationSyncItem[]
  stableMapping: boolean
  hasMissingRemoteTags: (item: ConversationSyncItem) => boolean
  toLocal: (item: ConversationSyncItem) => ConversationSyncItem
  toRemote: (item: ConversationSyncItem) => ConversationSyncItem
  persistDependencies: (items: ConversationSyncItem[]) => Promise<void>
}

async function prepareConversationTagContext(storage: ConversationRemoteStorage, store: Store, publish: boolean, items: ConversationSyncItem[] = []): Promise<ConversationTagContext> {
  const { getTags } = await import('@/db/tags')
  const local = normalizeTagSnapshot(await getTags())
  const localItems = items.map(createSyncTagResolver(local).conversation)
  const content = await storage.read(CONVERSATION_TAGS_PATH)
  const remote = content === null ? [] : normalizeTagSnapshot(JSON.parse(content))
  const key = await getConversationTagIdsKey(store)
  const previous = await store.get<Record<string, number>>(key) || {}
  const reconciled = remapRemoteProtectedTags(remote, local, previous, await store.get<TagSyncIdentityBaseline>(`${key}:identity`) || {})
  // Decode existing messages using the tags from before this upload. New
  // dependencies may reuse numbers that belonged to deleted remote tags.
  const remoteReferences = createSyncTagResolver(reconciled.tags, reconciled.ids)
  const tags = [...new Map([
    ...reconciled.tags.map(tag => [tag.id, tag] as const), ...local.map(tag => [tag.id, tag] as const),
  ]).values()]
  const required = new Set([
    ...Object.values(reconciled.ids), ...localItems.flatMap(item => item.messages.flatMap(message => message.tagId ? [message.tagId] : [])),
  ])
  // A remote-only message can need the fallback during a concurrent merge.
  if (publish && items.length && remoteReferences.untagged) required.add(remoteReferences.untagged)
  const projection = projectConversationTagsForRemote(tags.filter(tag => required.has(tag.id)), remote, reconciled.ids)
  // Add missing dependencies before publishing any messages, preserving every
  // target tag and record that is outside conversation synchronization.
  if (publish && stableSerialize(projection.tags) !== stableSerialize(remote)
    && !await storage.write(CONVERSATION_TAGS_PATH, JSON.stringify(projection.tags), content)) {
    throw new Error('Conversation tag dependencies changed during synchronization')
  }
  const localIds = new Set(local.map(tag => tag.id))
  const additions = new Map<number, Tag>(tags.filter(tag => !localIds.has(tag.id)).map(tag => [tag.id, tag]))
  const remoteToLocal = publish ? projection.ids : reconciled.ids
  await acceptPlatformSwitchConversationTagIds(remoteToLocal, await store.get<SyncPlatform>('primaryBackupMethod') || 'github',
    publish ? projection.tags : remote, tags)
  const toRemote = (item: ConversationSyncItem) => ({
    ...item, messages: item.messages.map(message => {
      if (message.tagId == null || message.tagId === 0) return message
      const id = projection.localToRemote[String(message.tagId)]
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('SYNC_SWITCH_MISSING_REFERENCE')
      return { ...message, tagId: id }
    }),
  })
  return {
    localItems,
    stableMapping: stableSerialize(previous) === stableSerialize(reconciled.ids),
    hasMissingRemoteTags: item => item.messages.some(message =>
      message.tagId != null && message.tagId > 0 && reconciled.ids[String(message.tagId)] === undefined),
    toLocal: remoteReferences.conversation,
    toRemote,
    persistDependencies: async desired => {
      const required = new Set(desired.flatMap(item => item.messages.flatMap(message => message.tagId ? [message.tagId] : [])))
      const incoming = [...additions.values()].filter(tag => required.has(tag.id))
      if (!incoming.length) return
      await import('@/db').then(module => module.executeRecordTransaction(incoming.map(tag => ({
        sql: 'insert into tags (id, name, isLocked, isPin, sortOrder) values ($1,$2,$3,$4,$5)',
        values: [tag.id, tag.name, tag.isLocked ? 1 : 0, tag.isPin ? 1 : 0, tag.sortOrder ?? 0],
        expectedRows: 1,
      }))))
      for (const tag of incoming) additions.delete(tag.id)
      await import('@/stores/tag').then(module => module.default.getState().fetchTags())
    },
  }
}

export async function uploadConversations(current: () => boolean = () => true) {
  const startedAt = Date.now()
  const store = await Store.load('store.json')
  const storage = await createConversationRemoteStorage(store)
  if (!storage) return false
  const [rawItems, tombstones] = await Promise.all([
    getLocalConversationSyncItems(),
    import('@/db/conversation-sync-state').then(module => module.getConversationSyncTombstones()),
  ])
  const tags = await prepareConversationTagContext(storage, store, true, rawItems)
  const items = tags.localItems
  const remoteIndexContent = await storage.read(CONVERSATION_SYNC_INDEX_PATH)
  const remoteIndex = parseConversationSyncIndex(remoteIndexContent)
  if (remoteIndexContent && !remoteIndex) return false
  const remoteEntries = new Map(remoteIndex?.conversations.map(entry => [entry.syncId, entry]) || [])
  const versions = await getConversationSyncVersions(store)
  const conversationTombstones = mergeTombstones(
    tombstones.filter(tombstone => tombstone.entityType === 'conversation'),
    remoteIndex?.deleted || [],
  )
  const deletedIds = new Set(conversationTombstones.filter(item => item.entityType === 'conversation').map(item => item.syncId))
  const localIds = new Set(rawItems.map(item => item.syncId))
  const incomingDeletes = conversationTombstones.filter(item => item.entityType === 'conversation' && localIds.has(item.syncId))
  reportDeleteConflict(conversationDeleteConflicts(rawItems, deletedIds, versions, true))
  const activeItems = items.filter(item => !deletedIds.has(item.syncId))
  const publishedItems: ConversationSyncItem[] = []
  const indexOnlyUpdates = new Map<string, string>()
  const appliedRemoteDuringUpload = new Set<string>()
  const assetReferences = new Map<string, Promise<string>>()
  const assertCurrent = await conversationWriteGuard(current)

  for (const item of activeItems) {
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const itemStartedAt = Date.now()
    const remoteEntry = remoteEntries.get(item.syncId)
    // A previous attempt may have published the item but not its index entry.
    // Inspect the actual file even without an index entry, and use that exact
    // snapshot both for merging and for the conditional write below.
    const remoteItemPath = remoteEntry?.path ?? getConversationItemPath(item.syncId)
    const expectedRemoteItemContent = await storage.read(remoteItemPath)
    if (remoteEntry && expectedRemoteItemContent === null) return false
    const rawRemoteItem = expectedRemoteItemContent !== null
      ? parseConversationSyncItem(expectedRemoteItemContent)
      : null
    const parsedRemoteItem = rawRemoteItem ? tags.toLocal(rawRemoteItem) : null
    if (expectedRemoteItemContent !== null
      && (!parsedRemoteItem || parsedRemoteItem.syncId !== item.syncId)) return false
    const remoteMatchesLocal = parsedRemoteItem !== null
      && stableSerialize(parsedRemoteItem) === stableSerialize(item)
    // A download may already have recovered a newer item. Publish the missing
    // index update during normal upload without rewriting the same file.
    // Equality after fallback can hide a dangling reference in the original file.
    if (remoteEntry && remoteMatchesLocal && rawRemoteItem && !tags.hasMissingRemoteTags(rawRemoteItem)
      && versions[item.syncId] === item.syncUpdatedAt
      && remoteEntry.syncUpdatedAt <= item.syncUpdatedAt && remoteItemPath === getConversationItemPath(item.syncId)) {
      if (remoteEntry.syncUpdatedAt < item.syncUpdatedAt && expectedRemoteItemContent !== null) {
        indexOnlyUpdates.set(remoteItemPath, expectedRemoteItemContent)
      }
      publishedItems.push(item)
      recordSyncTiming('conversationItemUpload', itemStartedAt, {
        messages: item.messages.length,
        mode: 'unchanged',
      })
      continue
    }
    if (remoteEntry && parsedRemoteItem && parsedRemoteItem.syncUpdatedAt < remoteEntry.syncUpdatedAt
      && item.syncUpdatedAt < remoteEntry.syncUpdatedAt) {
      throw new Error(`SYNC_CONVERSATION_BEHIND: ${remoteItemPath}`)
    }
    let itemToPublish = item
    if (parsedRemoteItem && (
      versions[item.syncId] !== parsedRemoteItem.syncUpdatedAt
      || !remoteMatchesLocal
    )) {
      const remoteItem = parsedRemoteItem
      await downloadConversationAssets([remoteItem], current)
      const mergedTombstones = mergeTombstones(
        tombstones,
        remoteItem.messageTombstones,
      )
      itemToPublish = mergeConversationItems(
        [item],
        [remoteItem],
        mergedTombstones,
        versions,
      )[0]
      await import('@/db/conversation-sync-state').then(module => (
        module.observeConversationSyncTimestamp(Math.max(
          itemToPublish.syncUpdatedAt,
          ...itemToPublish.messages.map(message => message.syncUpdatedAt),
          ...mergedTombstones.map(tombstone => tombstone.deletedAt),
        ))
      ))
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      await tags.persistDependencies([itemToPublish])
      // The item carries its message tombstones. Conversation removals
      // are committed separately once we have rechecked the remote index.
      await persistMergedConversationItems([itemToPublish], [], false, assertCurrent)
      appliedRemoteDuringUpload.add(item.syncId)
    }
    const normalizedMessages: ConversationSyncMessage[] = []
    for (const message of itemToPublish.messages) {
      if (!current()) throw new Error('SYNC_SWITCH_STALE')
      normalizedMessages.push(await normalizeMessageAssets(message, true, assetReferences))
    }
    const normalizedItem = { ...itemToPublish, messages: normalizedMessages }
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    const changedAssets = normalizedMessages.filter((message, index) => {
      const before = itemToPublish.messages[index]
      return before.image !== message.image || before.images !== message.images || before.imageAnalyses !== message.imageAnalyses
    })
    if (changedAssets.length) await persistNormalizedMessageAssets(changedAssets, assertCurrent)
    assertCurrent()
    if (!await storage.write(
      getConversationItemPath(item.syncId),
      JSON.stringify(tags.toRemote(normalizedItem)),
      expectedRemoteItemContent,
    )) {
      return false
    }
    publishedItems.push(normalizedItem)
    recordSyncTiming('conversationItemUpload', itemStartedAt, {
      messages: normalizedItem.messages.length,
      mode: 'uploaded',
    })
  }

  const index: ConversationSyncIndex = {
    format: CONVERSATION_SYNC_INDEX_FORMAT,
    version: CONVERSATION_SYNC_VERSION,
    updatedAt: Date.now(),
    conversations: Array.from(new Map([
      ...(remoteIndex?.conversations || [])
        .filter(entry => !deletedIds.has(entry.syncId))
        .map(entry => [entry.syncId, entry] as const),
      ...publishedItems.map(item => [item.syncId, conversationSyncIndexEntry(item)] as const),
    ]).values()),
    deleted: conversationTombstones,
  }
  // The index is the commit point. Refuse to publish over an index that changed
  // since it was read, then remove tombstoned items only after readers can see
  // the tombstones and no longer depend on those files.
  for (const [path, expected] of indexOnlyUpdates) {
    if (await storage.read(path) !== expected) throw new Error(`SYNC_CONVERSATION_VERSION: ${path}`)
  }
  assertCurrent()
  const sameIndex = remoteIndex && stableSerialize({ ...remoteIndex, updatedAt: index.updatedAt }) === stableSerialize(index)
  const serializedIndex = sameIndex && remoteIndexContent ? remoteIndexContent : JSON.stringify(index)
  if (!sameIndex && !await storage.write(
    CONVERSATION_SYNC_INDEX_PATH,
    serializedIndex,
    remoteIndexContent,
  )) {
    return false
  }
  if (await storage.read(CONVERSATION_SYNC_INDEX_PATH) !== serializedIndex) return false
  // A concurrent deletion can arrive during an upload without a subsequent
  // download. Apply it before dropping the previous per-conversation receipt.
  if (incomingDeletes.length) {
    await persistConversationDeletes(incomingDeletes, assertCurrent, rawItems)
    for (const item of incomingDeletes) appliedRemoteDuringUpload.add(item.syncId)
  }
  for (const syncId of deletedIds) {
    if (!await storage.remove(getConversationItemPath(syncId))) {
      console.warn(`Failed to clean up tombstoned conversation item: ${syncId}`)
    }
  }
  await setConversationSyncVersions(store, Object.fromEntries(
    publishedItems.map(item => [item.syncId, item.syncUpdatedAt])
  ))
  await store.save()
  if (appliedRemoteDuringUpload.size) await refreshConversationStoreAfterSync(appliedRemoteDuringUpload)
  recordSyncTiming('conversationsUpload', startedAt, {
    total: activeItems.length,
    published: publishedItems.length,
    deleted: deletedIds.size,
  })
  return true
}

export async function downloadConversations(options: {
  publishMerged?: boolean
  current?: () => boolean
  progress?: SyncReadProgress
  indexContent?: string
} = {}) {
  const startedAt = Date.now()
  const store = await Store.load('store.json')
  const storage = await createConversationRemoteStorage(store)
  if (!storage) return false
  try {
    const [rawItems, localTombstones] = await Promise.all([
      getLocalConversationSyncItems(),
      import('@/db/conversation-sync-state').then(module => module.getConversationSyncTombstones()),
    ])
    let tags = await prepareConversationTagContext(storage, store, false, rawItems)
    const { localItems } = tags
    const indexContent = options.indexContent ?? await storage.read(CONVERSATION_SYNC_INDEX_PATH)
    const index = parseConversationSyncIndex(indexContent)
    const versions = await getConversationSyncVersions(store)
    let remoteItems: ConversationSyncItem[]
    let remoteTombstones: ConversationSyncTombstone[]
    let migratedLegacy = false
    let conflicts = new Set<string>()
    let observedIndex = indexContent
    if (index && indexContent) {
      const snapshot = await readRemoteConversationItems(storage, index, localItems, versions, tags, { store, indexContent, current: options.current, progress: options.progress })
      if (snapshot.deleted.length) {
        const deleted = new Set(snapshot.deleted.filter(item => item.entityType === 'conversation').map(item => item.syncId))
        conflicts = conversationDeleteConflicts(rawItems, deleted, versions, options.indexContent !== undefined)
      }
      tags = snapshot.tags
      observedIndex = snapshot.indexContent
      // Keep edits on the device and continue applying independent chats.
      remoteItems = snapshot.items.filter(item => !conflicts.has(item.syncId))
      remoteTombstones = snapshot.deleted.filter(item => !conflicts.has(item.syncId))
    } else {
      if (indexContent) throw new Error('Invalid remote conversation index')
      const legacyContent = await storage.read(LEGACY_CHATS_SYNC_PATH)
      if (!legacyContent) return true
      remoteItems = deduplicateLegacyItems(localItems, legacyChatsToItems(legacyContent).map(tags.toLocal))
      remoteTombstones = []
      migratedLegacy = true
    }

    await downloadConversationAssets(remoteItems, options.current)
    const tombstones = mergeTombstones(localTombstones, remoteTombstones)
    const remoteById = new Map(remoteItems.map(item => [item.syncId, item]))
    const remoteTombstoneKeys = new Set([
      ...remoteTombstones,
      ...remoteItems.flatMap(item => item.messageTombstones),
    ].map(tombstone => (
      `${tombstone.entityType}:${tombstone.syncId}:${tombstone.deletedAt}`
    )))
    const localNeedsUpload = localItems.some(item => (
      versions[item.syncId] !== item.syncUpdatedAt
      && remoteById.get(item.syncId)?.syncUpdatedAt !== item.syncUpdatedAt
    )) || localTombstones.some(tombstone => !remoteTombstoneKeys.has(
      `${tombstone.entityType}:${tombstone.syncId}:${tombstone.deletedAt}`
    ))
    const merged = mergeConversationItems(localItems, remoteItems, tombstones, versions)
    // 旧端可能仅更新了消息，上传合并后的归档标记以便其他设备也能恢复。
    const needsArchiveUpload = merged.some(item => {
      const remote = remoteById.get(item.syncId)
      return remote && item.archiveUpdatedAt != null
        && (item.archiveUpdatedAt !== remote.archiveUpdatedAt || item.archivedAt !== remote.archivedAt)
    })
    const localById = new Map(localItems.map(item => [item.syncId, item]))
    const changedItems = merged.filter(item => {
      const previous = localById.get(item.syncId)
      return !previous || (previous !== item && stableSerialize(previous) !== stableSerialize(item))
    })
    const storedDeletes = new Set(localTombstones.map(item => stableSerialize(item)))
    const changedDeletes = tombstones.filter(item => !storedDeletes.has(stableSerialize(item))
      || (item.entityType === 'conversation' && localById.has(item.syncId)))
    const changedIds = new Set([...changedItems.map(item => item.syncId),
      ...changedDeletes.filter(item => item.entityType === 'conversation').map(item => item.syncId)])
    const hasChanges = changedItems.length > 0 || changedDeletes.length > 0
    const nextVersions = Object.fromEntries(remoteItems.map(item => [item.syncId, item.syncUpdatedAt]))
    for (const id of conflicts) {
      if (versions[id] != null) nextVersions[id] = versions[id]
    }
    const versionsChanged = stableSerialize(nextVersions) !== stableSerialize(versions)
    if (hasChanges || versionsChanged) {
      // Attachments may take longer than the index and message reads combined.
      // Verify the exact index (including any restart) before touching SQLite.
      if (await storage.read(CONVERSATION_SYNC_INDEX_PATH) !== observedIndex) throw new Error('SYNC_INDEX_CHANGED')
    }
    if (hasChanges) {
      const assertCurrent = await conversationWriteGuard(options.current)
      assertCurrent()
      const observedTimestamp = Math.max(
        0,
        ...merged.map(item => item.syncUpdatedAt),
        ...merged.flatMap(item => item.messages.map(message => message.syncUpdatedAt)),
        ...tombstones.map(tombstone => tombstone.deletedAt),
      )
      await import('@/db/conversation-sync-state').then(module => (
        module.observeConversationSyncTimestamp(observedTimestamp)
      ))
      if (options.current?.() === false) throw new Error('SYNC_SWITCH_STALE')
      await tags.persistDependencies(merged)
      if (options.current?.() === false) throw new Error('SYNC_SWITCH_STALE')
      await persistMergedConversationItems(changedItems, changedDeletes, false, assertCurrent, rawItems)
    }
    if (options.current?.() === false) throw new Error('SYNC_SWITCH_STALE')
    if (versionsChanged) {
      await setConversationSyncVersions(store, nextVersions)
      await store.save()
    }
    if (changedIds.size) await refreshConversationStoreAfterSync(changedIds)
    if (options.current?.() === false) throw new Error('SYNC_SWITCH_STALE')
    // The domain receipt must not advance past an unresolved deletion.
    reportDeleteConflict(conflicts)
    if (options.publishMerged !== false && (migratedLegacy || localNeedsUpload || needsArchiveUpload) && !await uploadConversations(options.current)) {
      throw new Error('Failed to upload merged conversation data')
    }
    recordSyncTiming('conversationsDownload', startedAt, {
      remote: remoteItems.length,
      merged: merged.length,
      tombstones: tombstones.length,
    })
    return true
  } catch (error) {
    throw error
  }
}
