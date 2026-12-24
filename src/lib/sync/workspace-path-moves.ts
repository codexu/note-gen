import { exists, lstat } from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { Store } from '@tauri-apps/plugin-store'
import { assertSyncableWorkspaceFile } from '@/config/sync-exclusions'
import emitter from '@/lib/emitter'
import { getCurrentEditorWorkspaceRoot, markEditorPathTreeMutation } from '@/lib/editor-deactivation'
import { getGitMoveCommitMessage } from './commit-message'
import { getFilePathOptions } from '@/lib/workspace'
import type { CloudFolderConfig, S3Config, WebDAVConfig } from '@/types/sync'
import { getPathMoveConfiguration, type PathMoveProvider } from './path-move-configuration'
import { moveGitPlatformPath, isGitPlatformPathSnapshot } from './git-platform-path-move'
import { s3MovePath, type S3PathIdentity } from './s3'
import { moveCloudFolderPath } from './cloud-folder-path-move'
import type { Proxy } from '@tauri-apps/plugin-http'
import { webdavMovePath, type WebDAVPathIdentity } from './webdav'
import { canResumeTransfer, recoveryDelay } from './sync-recovery'
import { isSyncHidden } from './sync-scheduling'
import { syncQuotaDelay } from './sync-http-error'
import { syncStaleError } from './sync-stale-error'
import { workspaceMoveHash } from './move-content'
import { moveGithubPath, type GitPathEntry } from './github-path-migration-commit'
import {
  applyPathMoveMetadata,
  capturePathMoveMetadata,
  combineGitMoveMetadata,
  type PathMoveMetadata,
  rebindPathMoveMetadata,
} from './path-move-metadata'

interface PathMove {
  id: string
  source: string
  target: string
  ready: boolean
  metadata: PathMoveMetadata
  expected?: unknown
}

interface MoveContext {
  key: string
  provider: PathMoveProvider
  journalName: string
  webdav?: WebDAVConfig
  s3?: S3Config
  cloudFolder?: CloudFolderConfig
  proxy?: Proxy
}

let pending: Promise<unknown> = Promise.resolve()

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation, operation)
  pending = result.catch(() => undefined)
  return result
}

// Snapshot the tail without holding a lock while reading an image.
export async function waitForWorkspacePathWrites() {
  await pending
}

/** Keep the final local pull write and its rollback outside a path move. */
export function runWorkspacePathPullWrite<T>(write: () => Promise<T>): Promise<T> {
  return serialize(write)
}

function isWorkspacePath(path: string): boolean {
  return Boolean(path) && !path.includes('\\') && !/^[a-z]:/i.test(path)
    && path.split('/').every(part => part && !part.startsWith('.'))
}

function readMoves(value: unknown): PathMove[] {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value) || !value.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false
    const item = entry as Record<string, unknown>
    return typeof item.id === 'string' && typeof item.source === 'string' && isWorkspacePath(item.source)
      && typeof item.target === 'string' && isWorkspacePath(item.target)
      && typeof item.ready === 'boolean' && item.metadata && typeof item.metadata === 'object'
  })) throw new Error('远端重命名记录无效，已停止远端操作')
  return value as PathMove[]
}

/** Keep pending operations bound to the original workspace and remote account. */
async function getMoveContext(): Promise<MoveContext | null> {
  const settings = await Store.load('store.json')
  const configuration = await getPathMoveConfiguration()
  if (!configuration) return null
  const { provider } = configuration
  const root = await getFilePathOptions('')
  if (provider === 'github') {
    // Retain the namespace used by the original GitHub journal.
    return {
      provider, key: JSON.stringify([root.path, root.baseDir, configuration.owner, configuration.repo]),
      journalName: 'github_path_moves.json',
    }
  }
  const proxyUrl = await settings.get<string>('proxy')
  const webdav = provider === 'webdav' ? await settings.get<WebDAVConfig>('webdavSyncConfig') : undefined
  const s3 = provider === 's3' ? await settings.get<S3Config>('s3SyncConfig') : undefined
  const cloudFolder = provider === 'cloudFolder' ? await settings.get<CloudFolderConfig>('cloudFolderSyncConfig') : undefined
  if ((provider === 'webdav' && !webdav) || (provider === 's3' && !s3) || (provider === 'cloudFolder' && !cloudFolder)) {
    throw syncStaleError({ stage: 'apply', check: 'configuration' })
  }
  return {
    provider, key: JSON.stringify([root.path, root.baseDir, provider, configuration.identity]),
    journalName: 'workspace_path_moves.json',
    webdav: webdav ? { ...webdav } : undefined,
    s3: s3 ? { ...s3 } : undefined,
    cloudFolder: cloudFolder ? { ...cloudFolder } : undefined,
    proxy: proxyUrl ? { all: proxyUrl } : undefined,
  }
}

export async function getWorkspacePathMoveContext(): Promise<string | null> {
  return (await getMoveContext())?.key || null
}

async function assertContext(context: MoveContext): Promise<void> {
  const settings = await Store.load('store.json')
  if (context.key !== await getWorkspacePathMoveContext() || await settings.get('platformSwitchRecovery')) {
    throw syncStaleError({ stage: 'apply', check: 'configuration' })
  }
}

async function localExists(path: string): Promise<boolean> {
  const options = await getFilePathOptions(path)
  return exists(options.path, { baseDir: options.baseDir })
}

/** exists() can also be false on access errors. Only retire a journal entry
 * for a confirmed missing path in an available workspace. */
async function moveTargetExists(path: string): Promise<boolean> {
  const options = await getFilePathOptions(path)
  if (await exists(options.path, { baseDir: options.baseDir })) return true
  const root = await getFilePathOptions('')
  if (!(await lstat(root.path, { baseDir: root.baseDir })).isDirectory) {
    throw syncStaleError({ stage: 'apply', path, check: 'configuration' })
  }
  try {
    await lstat(options.path, { baseDir: options.baseDir })
  } catch (error) {
    const missing = /(?:\(os error [23]\)|\bENOENT\b|no such file or directory|(?:file|path) not found)\s*$/i.test(String(error))
    if (missing) return false
    throw error
  }
  // The target reappeared or is a dangling link. Don't move or retire it.
  throw syncStaleError({ stage: 'apply', path, source: 'local', check: 'version' })
}

async function localFileMatchesGitBlob(path: string, version: unknown): Promise<boolean> {
  if (typeof version !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(version)) return false
  const options = await getFilePathOptions(path)
  const fsOptions = { baseDir: options.baseDir }
  const info = await lstat(options.path, fsOptions)
  return info.isFile && !info.isSymlink
    && !!await workspaceMoveHash(await getCurrentEditorWorkspaceRoot(), path, version)
}

function destination(entry: PathMove, later: PathMove[]): string {
  return pathAfterMoves(entry.target, later)
}

function pathAfterMoves(path: string, later: PathMove[]): string {
  return later.reduce((current, move) => current === move.source || current.startsWith(`${move.source}/`)
    ? `${move.target}${current.slice(move.source.length)}` : current, path)
}

/** A crash can leave A → B completed locally and B → C only prepared.
 * Resolve unstarted steps from the tail before using them to redirect B
 * (or any of its children) to a destination that was never created. */
async function discardUnstartedMoves(entries: PathMove[]): Promise<void> {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    if (entry.ready || entry.expected !== undefined) continue
    const later = entries.slice(index + 1)
    if (await localExists(pathAfterMoves(entry.source, later))
      && !await moveTargetExists(destination(entry, later))) {
      entries.splice(index, 1)
    }
  }
}

async function reportMove(context: MoveContext, path: string, error?: unknown): Promise<void> {
  if (context.key !== await getWorkspacePathMoveContext()) return
  const settings = await Store.load('store.json')
  const workspacePath = (await settings.get<string>('workspacePath') || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  emitter.emit('sync-directory-completed', {
    path, workspacePath, provider: context.provider, success: error === undefined,
    error: error === undefined ? undefined
      : `本地已重命名，${context.provider} 远端重命名待重试：${error instanceof Error ? error.message : String(error)}`,
  })
}

/** Run only after the complete local transaction (including media rewrites).
 * Holding the journal lock also prevents another local rename during a remote
 * snapshot commit. Remote failure never rolls back a successful local move. */
export async function withWorkspacePathMoves<T>(
  moves: Array<{ source: string; target: string }>, move: () => Promise<T>, singleMoveConfirmedOnReturn = false,
): Promise<T> {
  const result = await serialize(async () => {
    const context = await getMoveContext()
    if (!context) return { value: await move(), context: null }
    await assertContext(context)
    const journal = await Store.load(context.journalName)
    const previous = readMoves(await journal.get(context.key))
    const additions: PathMove[] = []
    for (const { source, target } of moves) {
      if (!isWorkspacePath(source) || !isWorkspacePath(target) || source === target) continue
      if (context.provider === 'selfHosted') {
        // Reject an invalid destination before persisting a rename intent or
        // changing local files. Legacy source names may be repaired in place.
        await invoke<string>('self_hosted_move_source_path', { relativePath: source })
        await invoke('self_hosted_portable_path', { relativePath: target })
      }
      const options = await getFilePathOptions(source)
      const info = await lstat(options.path, { baseDir: options.baseDir })
      if (info.isSymlink || !(info.isFile || info.isDirectory)) continue
      additions.push({
        id: crypto.randomUUID(), source, target, ready: false,
        metadata: await capturePathMoveMetadata(source, target),
      })
    }
    if (!additions.length) return { value: await move(), context: null }
    const workspaceRoot = await getCurrentEditorWorkspaceRoot()
    await assertContext(context)
    await journal.set(context.key, [...previous, ...additions])
    await journal.save()
    const markMovedPaths = () => {
      for (const { source, target } of additions) {
        markEditorPathTreeMutation(source, workspaceRoot)
        markEditorPathTreeMutation(target, workspaceRoot)
      }
    }
    markMovedPaths()
    let value: T
    try { value = await move() }
    catch (error) {
      // A complete local rollback cancels this batch. A partial rollback keeps
      // prepared records; recovery checks the actual paths before doing work.
      const rolledBack = (await Promise.all(additions.map(async entry =>
        await localExists(entry.source) && !await localExists(entry.target)))).every(Boolean)
      if (rolledBack) {
        await journal.set(context.key, previous)
        await journal.save()
      }
      throw error
    } finally {
      markMovedPaths()
    }
    try {
      await assertContext(context)
      const next = [...previous, ...additions]
      for (const entry of additions) {
        const sourceExists = await localExists(entry.source)
        const targetExists = await localExists(entry.target)
        if (sourceExists && !targetExists) {
          next.splice(next.indexOf(entry), 1) // Unstarted or rolled back item.
          continue
        }
        // The single-move callback returns only after the local move. A new
        // file at the original name does not undo that move.
        if (targetExists && (!sourceExists || (context.provider === 'gitea' && singleMoveConfirmedOnReturn))) {
          await applyPathMoveMetadata(entry.metadata)
          entry.ready = true
        }
      }
      await journal.set(context.key, next)
      await journal.save()
    } catch (error) {
      await reportMove(context, additions[0].target, error)
    }
    return { value, context }
  })
  if (result.context) {
    // This call is outside the local rollback boundary and outside its lock.
    try { await retryWorkspacePathMoves() } catch { /* Reported with a retry action. */ }
  }
  return result.value
}

export function withWorkspacePathMove<T>(source: string, target: string, move: () => Promise<T>): Promise<T> {
  return withWorkspacePathMoves([{ source, target }], move, true)
}

function overlaps(left: string, right: string) {
  const a = left.normalize('NFC').toLowerCase()
  const b = right.normalize('NFC').toLowerCase()
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
}

async function combineUnstartedGitMoves(entries: PathMove[], context: MoveContext) {
  const [first, second] = entries
  const provider = context.provider
  if (!second || (provider !== 'github' && provider !== 'gitee' && provider !== 'gitlab' && provider !== 'gitea')
    || first.target !== second.source || !first.ready || !second.ready
    || first.expected !== undefined || second.expected !== undefined
    || [first, second].some(item => item.metadata.source !== item.source || item.metadata.target !== item.target
      || item.metadata.context?.provider !== provider)) return false
  const paths = [first.source, first.target, second.target]
  if (paths.some((path, i) => paths.slice(i + 1).some(other => overlaps(path, other)))
    || entries.slice(2).some(move => paths.some(path => overlaps(path, move.source) || overlaps(path, move.target)))) return false
  const metadata = combineGitMoveMetadata(first.metadata, second.metadata)
  if (!metadata || await moveTargetExists(first.source) || await moveTargetExists(first.target)
    || !await moveTargetExists(second.target)) return false
  // No intermediate user file or directory may be absorbed by the shortcut.
  // An uncertain lookup falls back to ordinary ordered replay.
  const { workspacePathCheck } = await import('./remote-library')
  try {
    const check = await workspacePathCheck(provider)
    if (await check(first.target) || await check(second.target)) return false
    const isFolder = Object.keys(metadata.stores.syncedFileShas.source).some(path => path.startsWith(first.source + '/'))
    const source = await check(first.source, isFolder)
    if (!source?.version || (!isFolder && source.version !== metadata.stores.syncedFileShas.source[first.source])) return false
  } catch (error) {
    if (canResumeTransfer(error)) throw error
    return false
  }
  await assertContext(context)
  entries.splice(0, 2, { ...first, target: second.target, metadata })
  return true
}

let retry: { key: string; attempts: number; until: number; timer: ReturnType<typeof setTimeout> } | undefined
function scheduleMoveRetry(context: MoveContext, error: unknown) {
  if (!canResumeTransfer(error) || typeof window === 'undefined') return
  const attempts = retry?.key === context.key ? retry.attempts : 0
  const delay = Math.max(recoveryDelay(error, attempts), syncQuotaDelay(context.provider, true))
  if (retry) clearTimeout(retry.timer)
  const timer = setTimeout(() => {
    if (retry?.timer !== timer || isSyncHidden() || navigator.onLine === false) return
    void retryWorkspacePathMoves(undefined, context.key).catch(() => { /* Retry state is owned by the journal. */ })
  }, delay)
  retry = { key: context.key, attempts: attempts + 1, until: Date.now() + delay, timer }
}

/** Startup, online, manual retry and normal uploads share the ordered queue.
 * Pure remote moves preserve remote bytes, including directory-only children. */
export function retryWorkspacePathMoves(path?: string, expectedContext?: string): Promise<void> {
  return serialize(async () => {
    const context = await getMoveContext()
    if (!context || (expectedContext && context.key !== expectedContext)) return
    if (expectedContext && (isSyncHidden() || navigator.onLine === false
      || await (await Store.load('store.json')).get('autoSync') === 'disabled')) return
    await assertContext(context)
    const journal = await Store.load(context.journalName)
    const entries = readMoves(await journal.get(context.key))
    if (!entries.length) return
    if (path && !entries.some(entry => overlaps(path, entry.source) || overlaps(path, entry.target))) return
    const quota = syncQuotaDelay(context.provider, true)
    if (quota > 0) {
      const error = new Error('HTTP 429 Retry-After: ' + Math.ceil(quota / 1000))
      scheduleMoveRetry(context, error)
      throw error
    }
    if (path && retry?.key === context.key && retry.until > Date.now()) throw new Error('SYNC_LOCAL_BUSY')
    const saveMoves = async () => {
      await assertContext(context)
      await journal.set(context.key, entries)
      await journal.save()
    }
    const originalCount = entries.length
    await discardUnstartedMoves(entries)
    if (entries.length !== originalCount) await saveMoves()
    const finishMove = async (path: string) => {
      entries.shift()
      await saveMoves()
      await reportMove(context, path)
    }
    while (entries.length) {
      if (path && context.provider !== 'selfHosted') {
        // A failed rename elsewhere must not block a save. Never jump over
        // a dependency, an unfinished local move or a case/Unicode alias.
        const index = entries.findIndex(move => overlaps(path, move.source) || overlaps(path, move.target))
        if (index < 0) return
        const next = entries[index]
        if (index > 0 && next.ready && entries.slice(0, index).every(earlier =>
          earlier.ready && [next.source, next.target].every(name =>
            !overlaps(name, earlier.source) && !overlaps(name, earlier.target)))) {
          entries.unshift(...entries.splice(index, 1))
        }
      }
      const entry = entries[0]
      const finalTarget = destination(entry, entries.slice(1))
      try {
        await assertContext(context)
        if (await combineUnstartedGitMoves(entries, context)) {
          await saveMoves()
          continue
        }
        const sourceExists = await localExists(entry.source)
        // Older clients kept retrying even after the local destination was
        // deleted. Follow later renames first: A → B → C still needs B on
        // the remote when only C exists locally.
        if (!await moveTargetExists(finalTarget)) {
          // A remote operation may have started before the local path vanished.
          // Retain its frozen snapshot outside the active queue without issuing
          // another remote move or trying to undo a partially completed one.
          if (entry.expected !== undefined) {
            await assertContext(context)
            await journal.set(`interrupted:${context.key}:${entry.id}`, entry)
          }
          await finishMove(finalTarget)
          continue
        }
        const sourceReused = sourceExists && finalTarget !== entry.source
        const sourceVersions: Record<string, string | number> = entry.metadata.stores?.syncedFileShas?.source ?? {}
        const canReuseSource = context.provider === 'gitea' && sourceReused && (entry.ready
          // An older journal may have stopped before applying metadata. The
          // recorded Git blob can still prove which local file was moved.
          || await localFileMatchesGitBlob(finalTarget, sourceVersions[entry.source]))
        if (sourceReused && !canReuseSource) {
          throw new Error(`本地两份文件均已保留。请将旧路径移到其他位置后重试：${entry.source} → ${finalTarget}`)
        }
        if (!entry.ready) {
          await applyPathMoveMetadata(entry.metadata)
          entry.ready = true
          await saveMoves()
        }
        const assertCurrent = async () => {
          await assertContext(context)
          return await localExists(finalTarget)
            && (canReuseSource || finalTarget === entry.source || !await localExists(entry.source))
        }
        const rememberSource = async (expected: unknown) => {
          await assertContext(context)
          if (canReuseSource && isGitPlatformPathSnapshot(expected)) {
            const versionsMatch = expected.files.every(file => {
              const path = file.path ? `${entry.source}/${file.path}` : entry.source
              const version = sourceVersions[path]
              return typeof version === 'string' && version.toLowerCase() === file.sha
            })
            if (!versionsMatch && !(expected.root.type === 'blob' && await localFileMatchesGitBlob(finalTarget, expected.root.sha))) {
              throw new Error(`旧路径已有本地文件，远端源版本无法确认，已保留所有文件：${entry.source}`)
            }
          }
          entry.expected = expected
          await saveMoves()
        }
        const mapVersion = (file: { path: string; sourceVersion: string; targetVersion: string; sourceHash: string; targetHash: string }) => {
          const suffix = file.path ? `/${file.path}` : ''
          const target = `${entry.target}${suffix}`
          return {
            source: `${entry.source}${suffix}`, target,
            localTarget: pathAfterMoves(target, entries.slice(1)),
            sourceVersion: file.sourceVersion, targetVersion: file.targetVersion,
            sourceHash: file.sourceHash, targetHash: file.targetHash,
          }
        }
        if (context.provider === 'github') {
          if (entry.expected !== undefined && (!entry.expected || typeof entry.expected !== 'object' || !('sha' in entry.expected))) {
            throw new Error('GitHub 重命名版本记录无效')
          }
          await moveGithubPath({
            source: entry.source, target: entry.target, expected: entry.expected as GitPathEntry | undefined,
            message: await getGitMoveCommitMessage(entry.source, entry.target, finalTarget),
            rememberSource, assertCurrent,
          })
        } else if (context.provider === 'gitee' || context.provider === 'gitlab' || context.provider === 'gitea') {
          if (entry.expected !== undefined && !isGitPlatformPathSnapshot(entry.expected)) throw new Error('Git 重命名版本记录无效')
          await moveGitPlatformPath(context.provider, entry.source, entry.target, {
            message: await getGitMoveCommitMessage(entry.source, entry.target, finalTarget),
            expected: entry.expected, rememberSource, assertCurrent,
          })
        } else if (context.provider === 'webdav') {
          if (entry.expected !== undefined && (!entry.expected || typeof entry.expected !== 'object' || !('digest' in entry.expected))) {
            throw new Error('WebDAV 重命名版本记录无效')
          }
          if (!context.webdav) throw new Error('WebDAV 同步未配置')
          const result = await webdavMovePath(context.webdav, entry.source, entry.target, {
            expected: entry.expected as WebDAVPathIdentity | undefined, rememberSource, assertCurrent,
          }, context.proxy)
          if (result.status === 'moved') await rebindPathMoveMetadata(entry.metadata, (result.files || []).map(mapVersion), finalTarget)
        } else if (context.provider === 's3') {
          if (!context.s3) throw new Error('S3 同步未配置')
          const result = await s3MovePath(context.s3, entry.source, entry.target, {
            expected: entry.expected as S3PathIdentity | undefined, rememberSource, assertCurrent,
          }, context.proxy)
          if (result.status === 'moved') await rebindPathMoveMetadata(entry.metadata, (result.files || []).map(mapVersion), finalTarget)
        } else if (context.provider === 'cloudFolder') {
          if (!context.cloudFolder || (entry.expected !== undefined && typeof entry.expected !== 'string')) {
            throw new Error('云文件夹重命名记录无效')
          }
          const acceptedVersions = Object.fromEntries(Object.entries(entry.metadata.stores.syncedFileShas.source)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
          const result = await moveCloudFolderPath(context.cloudFolder, entry.source, entry.target, {
            expected: entry.expected, rememberSource, assertCurrent, acceptedVersions,
          })
          if (result.status === 'moved') await rebindPathMoveMetadata(entry.metadata, (result.files || []).map(file => ({
            ...file, localTarget: pathAfterMoves(file.target, entries.slice(1)),
          })), finalTarget)
        } else {
          const { moveSelfHostedRemotePath } = await import('@/lib/self-hosted-sync/path-move')
          await moveSelfHostedRemotePath(entry.source, entry.target, {
            expected: entry.expected, rememberSource, assertCurrent,
          })
        }
        await finishMove(finalTarget)
      } catch (error) {
        scheduleMoveRetry(context, error)
        if (!canResumeTransfer(error) || (retry?.attempts ?? 0) >= 4) await reportMove(context, finalTarget, error)
        throw error
      }
    }
    if (retry?.key === context.key) {
      clearTimeout(retry.timer)
      retry = undefined
    }
    if (context.provider === 'selfHosted') {
      const { getSelfHostedSyncRuntime } = await import('@/lib/self-hosted-sync/runtime')
      await getSelfHostedSyncRuntime().wake('workspace:path-moves-completed')
    }
  })
}

/** Uploads must not create a new path before its pending remote rename. */
export async function prepareWorkspacePathUpload(path: string): Promise<void> {
  assertSyncableWorkspaceFile(path)
  await retryWorkspacePathMoves(path)
  // A queued upload for an old path must not recreate it after a rename.
  if (await getWorkspacePathMoveContext() && !await localExists(path)) {
    throw new Error(`本地路径已变化，已取消上传：${path}`)
  }
}

export function resumeWorkspacePathMoves(): void {
  void retryWorkspacePathMoves().catch(error => console.warn('Remote path move remains pending', error))
}

/** Outbox materialization reads this without acquiring the rename lock. Its
 * own pending path commands may be running while a rename is being replayed. */
export async function getPendingWorkspacePathMoves(): Promise<Array<{ source: string; target: string }>> {
  const context = await getMoveContext()
  if (!context) return []
  const journal = await Store.load(context.journalName)
  return readMoves(await journal.get(context.key)).map(({ source, target }) => ({ source, target }))
}

/** Inspect the destination's dormant journal before an authoritative switch. */
export async function hasPendingSelfHostedWorkspacePathMoves(workspaceIds: string[], profileId: string) {
  const journal = await Store.load('workspace_path_moves.json')
  for (const [key, value] of await journal.entries()) {
    let context: unknown
    try { context = JSON.parse(key) as unknown } catch { continue }
    if (!Array.isArray(context) || context[2] !== 'selfHosted' || typeof context[3] !== 'string') continue
    let identity: unknown
    try { identity = JSON.parse(context[3]) as unknown } catch { continue }
    if (!Array.isArray(identity) || identity[1] !== profileId || !workspaceIds.includes(String(identity[0]))) continue
    if (readMoves(value).length) return true
  }
  return false
}
