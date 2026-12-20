import { exists, readFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { getDb } from '@/db'
import { getWikiMeta, isWikiPageDeletionCurrent } from '@/db/wiki'
import { getCurrentEditorWorkspaceRoot, runEditorPathWriteTransaction } from '@/lib/editor-deactivation'
import emitter from '@/lib/emitter'
import { getFilePathOptions } from '@/lib/workspace'
import { setLocalRecordedSha } from '@/lib/sync/auto-sync'
import { androidCloudFolderWorkspaceDownloadBytes, androidCloudFolderWorkspaceUpload } from '@/lib/sync/cloud-folder'
import { WIKI_SYNC_COMMIT_MESSAGE } from '@/lib/sync/commit-message'
import { sameFileBytes } from '@/lib/sync/file-content'
import { fileSyncContentHash, getFileSyncProof, getFileSyncProofKey, recordFileSyncProof } from '@/lib/sync/file-sync-proof'
import { readVersionedWorkspaceFile, uploadGuardedWorkspaceFile, type WorkspaceRemotePlatform } from '@/lib/sync/guarded-workspace-upload'
import { getPathMoveConfiguration } from '@/lib/sync/path-move-configuration'
import { getRemoteFileMetadata, listRemoteLibraryFiles } from '@/lib/sync/remote-library'
import { getSyncMetadataKey } from '@/lib/sync/sync-context'
import { isSyncStaleError } from '@/lib/sync/sync-stale-error'
import { prepareWorkspacePathUpload } from '@/lib/sync/workspace-path-moves'
import { captureWorkspaceRemoteWriteGuard } from '@/lib/sync/workspace-remote-write-guard'
import useSyncStore from '@/stores/sync'
import type { CloudFolderConfig } from '@/types/sync'
import { WIKI_ROOT_FOLDER, type WikiContext } from '@/types/wiki'
import { assertWikiContextCurrent, captureWikiWorkspaceGuard } from './context'
import { parseWikiMarkdown, readWikiIndexPagePaths } from './file-format'
import type { CatalogEntry } from './legacy-uploads'
import { ensureWikiWorkspaceRelativePath, isWikiFolderPath } from './path'

interface UploadRevision {
  id: number
  path: string
  hash: string
  baseHash: string | null
  isIndex: number
  manualOnly: number
}

interface WikiUploadResult { pending: string[]; error?: string }

let tableReady: Promise<void> | undefined
const uploads = new Map<string, Promise<WikiUploadResult>>()

async function journal() {
  const db = await getDb()
  tableReady ??= db.execute(`create table if not exists wiki_pending_uploads(
    id integer primary key autoincrement, workspace text not null, target text not null,
    path text not null, hash text not null, base_hash text, is_index integer not null,
    manual_only integer not null default 0)`).then(() => undefined)
    .catch(error => { tableReady = undefined; throw error })
  await tableReady
  return db
}

async function resolveTarget(context: WikiContext) {
  if (context.provider === 'local' || context.provider === 'selfHosted') return null
  const target = await getPathMoveConfiguration()
  if (!target || target.provider === 'selfHosted' || target.provider !== context.provider) return null
  return { platform: target.provider, key: await fileSyncContentHash(JSON.stringify([target.provider, target.identity])) }
}

/** Register only bytes authored by a Wiki write, before the filesystem can commit them. */
export async function preparePendingWikiUpload(contextId: string, path: string, before: string | null, text: string): Promise<number | null> {
  const context = await assertWikiContextCurrent(contextId)
  const target = await resolveTarget(context).catch(() => null)
  if (!target) return null // System sync folders and self-hosted workspaces own their writes.
  const safePath = ensureWikiWorkspaceRelativePath(path)
  const [db, hash, baseHash] = await Promise.all([
    journal(), fileSyncContentHash(text), before === null ? null : fileSyncContentHash(before),
  ])
  const isIndex = /^notegen-wiki-origin: "index"\r?$/m.test(text) && /^notegen-wiki-data:/m.test(text)
  const row = await db.execute('insert into wiki_pending_uploads(workspace,target,path,hash,base_hash,is_index) values($1,$2,$3,$4,$5,$6)',
    [context.id, target.key, safePath, hash, baseHash, Number(isIndex)])
  if (!row.lastInsertId) throw new Error('WIKI_UPLOAD_JOURNAL_UNAVAILABLE')
  return row.lastInsertId
}

export async function cancelPendingWikiUpload(revision: number | null) {
  if (revision !== null) await (await journal()).execute('delete from wiki_pending_uploads where id=$1', [revision])
}

/** Old local files are adopted only by a manual, create-only recovery. */
export async function queueMissingLegacyWikiFile(workspace: string, target: string, path: string, hash: string, isIndex: boolean) {
  const db = await journal()
  await db.execute(`insert into wiki_pending_uploads(workspace,target,path,hash,is_index,manual_only)
    select $1,$2,$3,$4,$5,1 where not exists(
      select 1 from wiki_pending_uploads where workspace=$1 and target=$2 and path=$3)`, [workspace, target, path, hash, Number(isIndex)])
}

/** Only an explicit delete or move retires a path; an incomplete directory listing cannot. */
export async function relocatePendingWikiUploads(context: WikiContext, oldPath: string, newPath?: string) {
  const old = ensureWikiWorkspaceRelativePath(oldPath)
  const db = await journal()
  const where = "where workspace=$1 and (path=$2 or instr(path,$2 || '/')=1)"
  if (newPath) {
    const next = ensureWikiWorkspaceRelativePath(newPath)
    await db.execute(`delete from wiki_pending_uploads ${where} and manual_only=1`, [context.id, old])
    await db.execute(`update wiki_pending_uploads set path=$3 || substr(path,length($2)+1) ${where}`, [context.id, old, next])
  } else {
    await db.execute(`delete from wiki_pending_uploads ${where}`, [context.id, old])
  }
}

async function autoPushEnabled() {
  const [settings, sync] = await Promise.all([Store.load('store.json'), Store.load('sync_config.json')])
  const config = await sync.get<{ autoSync?: boolean; autoPushOnSave?: boolean }>('config')
  return await settings.get<string>('autoSync') !== 'disabled' && config?.autoSync !== false && config?.autoPushOnSave !== false
}

/** Read after any editor write/rollback has released the path. A journal entry alone cannot publish bytes. */
async function readLocalSnapshot(path: string, workspaceRoot: string): Promise<{ bytes?: Uint8Array; ready: boolean }> {
  let bytes: Uint8Array | undefined
  const ready = await runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
    if (hasQueuedSave()) return false
    const file = await getFilePathOptions(path)
    if (await exists(file.path, { baseDir: file.baseDir })) bytes = await readFile(file.path, { baseDir: file.baseDir })
    return !hasQueuedSave()
  }, workspaceRoot)
  return { bytes, ready }
}

function hasLocalBaseline(group: UploadRevision[], hash: string, remoteHash: string) {
  const ancestors = new Set([hash])
  for (let index = group.length - 1; index >= 0; index--) {
    const row = group[index]
    if (row.baseHash && ancestors.has(row.hash)) ancestors.add(row.baseHash)
  }
  return ancestors.has(remoteHash)
}

async function uploadAndroidFile(
  config: CloudFolderConfig, path: string, bytes: Uint8Array, baseline: Uint8Array | null, assertCurrent: () => Promise<void>,
) {
  // SAF has no HTTP-style conditional write. Check the bytes again inside the same lock used by other NoteGen writes.
  await prepareWorkspacePathUpload(path)
  await androidCloudFolderWorkspaceUpload(config, path, bytes, {
    version: baseline ? await fileSyncContentHash(baseline) : null,
  }, async () => {
    await assertCurrent()
    const current = await androidCloudFolderWorkspaceDownloadBytes(config, path)
    if (baseline === null ? current !== null : !current || !sameFileBytes(current.content, baseline)) {
      throw new Error('WIKI_UPLOAD_REMOTE_CHANGED')
    }
    await assertCurrent()
  })
  const accepted = await androidCloudFolderWorkspaceDownloadBytes(config, path)
  if (!accepted || !sameFileBytes(accepted.content, bytes)) throw new Error('WIKI_UPLOAD_REMOTE_CHANGED')
  return accepted.etag
}

async function missingIndexPages(path: string, bytes: Uint8Array, accepted: Set<string>, platform: WorkspaceRemotePlatform) {
  const links = readWikiIndexPagePaths(new TextDecoder().decode(bytes), path).filter(link => !accepted.has(link))
  let listed: Set<string> | undefined
  if (links.filter(isWikiFolderPath).length > 1) {
    const files = await listRemoteLibraryFiles({ folderPath: WIKI_ROOT_FOLDER, scope: 'workspace', platform })
    listed = new Set(files.map(file => file.path))
  }
  const missing: string[] = []
  for (const link of links) {
    const present = listed && isWikiFolderPath(link) ? listed.has(link) : await getRemoteFileMetadata(link, 'workspace', platform)
    if (!present) missing.push(link)
  }
  return missing
}

/** The manual action may drain authored files even when automatic push is disabled. */
export async function flushPendingWikiUploads(
  context: WikiContext, manual: boolean, onStart?: () => Promise<void>,
): Promise<WikiUploadResult> {
  if (!manual && !await autoPushEnabled()) return { pending: [] }
  const isCurrent = captureWikiWorkspaceGuard()
  const target = await resolveTarget(context)
  if (!target) return { pending: [] }
  const scope = JSON.stringify([context.id, target.key])
  const previous = uploads.get(scope)
  const task = (previous ?? Promise.resolve()).catch(() => {}).then(() => drainUploads(context, target, isCurrent, manual, onStart))
  uploads.set(scope, task)
  try { return await task }
  finally { if (uploads.get(scope) === task) uploads.delete(scope) }
}

async function drainUploads(
  context: WikiContext, target: { key: string; platform: WorkspaceRemotePlatform },
  isCurrent: () => boolean, manual: boolean, onStart?: () => Promise<void>,
): Promise<WikiUploadResult> {
  const { key, platform } = target
  const db = await journal()
  const revisions = await db.select<UploadRevision[]>(
    `select id,path,hash,base_hash as baseHash,is_index as isIndex,manual_only as manualOnly from wiki_pending_uploads
     where workspace=$1 and target=$2 and (manual_only=0 or $3=1) order by id`, [context.id, key, Number(manual)])
  if (!revisions.length) return { pending: [] }
  await onStart?.()
  const store = await Store.load('store.json')
  const folder = platform === 'cloudFolder' ? await store.get<CloudFolderConfig>('cloudFolderSyncConfig') : null
  const saf = folder && folder.provider !== 'oneDrive' ? folder : null
  const root = await getCurrentEditorWorkspaceRoot()
  const assertCurrent = async () => {
    const current = await assertWikiContextCurrent(context.id)
    if (!isCurrent() || current.provider !== platform || (await resolveTarget(current))?.key !== key
      || await store.get('platformSwitchRecovery') || !isCurrent()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  }
  const paths = new Map<string, UploadRevision[]>()
  for (const row of revisions) {
    const group = paths.get(row.path) ?? []
    group.push(row)
    paths.set(row.path, group)
  }
  const pending = new Set<string>()
  const accepted = new Set<string>()
  let batchError: string | undefined
  function markAccepted(path: string, version: string) {
    accepted.add(path)
    if (platform === 's3') useSyncStore.getState().updateS3FileEtag(path, version)
    if (platform === 'webdav') useSyncStore.getState().updateWebDAVFileEtag(path, version)
    emitter.emit('sync-push-completed', { path, success: true, sha: version })
  }

  // A provider switch changes the upload journal's target, not the local Wiki.
  // Keep the index revision as the retry record until every dependency exists.
  async function createLinkedPage(candidate: CatalogEntry, checkIndex: () => Promise<void>) {
    const { path } = candidate
    const { canRecoverMissingWikiPath, verifyIndexedWikiPage } = await import('./legacy-uploads')
    if (paths.has(path) || !await canRecoverMissingWikiPath(context.id, path, platform)) return false
    const { bytes, ready } = await readLocalSnapshot(path, root)
    if (!ready || !bytes) return false
    const entry = await verifyIndexedWikiPage(context.id, candidate, bytes)
    if (!entry) return false
    const proofKey = await getFileSyncProofKey(path, platform)
    if (!proofKey) return false
    const metadataKey = await getSyncMetadataKey(path, platform)
    const guard = await captureWorkspaceRemoteWriteGuard(path, platform, true, bytes)
    const beforeCreate = async () => {
      await checkIndex()
      await guard?.()
      if (!await canRecoverMissingWikiPath(context.id, path, platform)
        || await isWikiPageDeletionCurrent(context.id, entry.page.id, entry.page.inputHash, entry.source)) {
        throw new Error('WIKI_LEGACY_UPLOAD_CANCELLED')
      }
    }
    // A partial listing cannot authorize a replacement. Recheck the exact path
    // and require absence again inside the provider's conditional write.
    if (await getRemoteFileMetadata(path, 'workspace', platform)) return false
    const version = saf
      ? await uploadAndroidFile(saf, path, bytes, null, beforeCreate)
      : await uploadGuardedWorkspaceFile(path, bytes, platform, null, WIKI_SYNC_COMMIT_MESSAGE, metadataKey, beforeCreate)
    await assertCurrent()
    await recordFileSyncProof(proofKey, bytes, version, isCurrent)
    await setLocalRecordedSha(path, version, metadataKey)
    markAccepted(path, version)
    return true
  }

  const ordered = [...paths].sort(([, left], [, right]) => Number(left.some(row => row.isIndex)) - Number(right.some(row => row.isIndex)))
  for (const [path, group] of ordered) {
    await assertCurrent()
    try {
      const { bytes, ready } = await readLocalSnapshot(path, root)
      await assertCurrent()
      if (!ready) {
        pending.add(path)
        continue
      }
      const hash = bytes ? await fileSyncContentHash(bytes) : null
      const active = [...group].reverse().find(row => row.hash === hash)
      const lastId = group[group.length - 1].id
      if (!bytes || !active) {
        const proofKey = bytes && await getFileSyncProofKey(path, platform)
        const superseded = proofKey && (await getFileSyncProof(proofKey))?.hash === hash
        await assertCurrent()
        // A crash before the filesystem committed leaves the exact base on disk.
        // A verified ordinary upload/pull can also supersede every earlier draft.
        await db.execute('delete from wiki_pending_uploads where workspace=$1 and target=$2 and path=$3 and id<=$4 and (manual_only=1 or base_hash is $5 or $6=1)',
          [context.id, key, path, lastId, hash, Number(Boolean(superseded))])
        continue
      }
      if (active.isIndex && pending.size) {
        pending.add(path)
        continue
      }
      const proofKey = await getFileSyncProofKey(path, platform)
      if (!proofKey) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
      const proof = await getFileSyncProof(proofKey)
      const metadataKey = await getSyncMetadataKey(path, platform)
      const guardLocal = await captureWorkspaceRemoteWriteGuard(path, platform, true, bytes)
      const beforeWrite = async () => {
        await assertCurrent()
        await guardLocal?.()
        const rows = await db.select<Array<{ id: number }>>(
          'select id from wiki_pending_uploads where id=$1 and path=$2', [active.id, path])
        if (!rows.length) throw new Error('WIKI_UPLOAD_RELOCATED')
      }
      await beforeWrite()
      const found = await getRemoteFileMetadata(path, 'workspace', platform)
      const remote = found ? await readVersionedWorkspaceFile(path, platform) : null
      const remoteHash = remote && await fileSyncContentHash(remote.content)
      const identical = remote !== null && remoteHash === hash
      if (!identical) {
        if (active.manualOnly && (remote || proof)) {
          await cancelPendingWikiUpload(active.id)
          continue
        }
        const compatible = remoteHash ? remoteHash === proof?.hash || hasLocalBaseline(group, active.hash, remoteHash) : !proof
        if (!compatible) {
          batchError = 'WIKI_SYNC_FILE_CONFLICT'
          pending.add(path)
          continue
        }
      }
      if (active.isIndex) {
        const missing = await missingIndexPages(path, bytes, accepted, platform)
        if (missing.length) {
          const previous = remote ? new TextDecoder().decode(remote.content) : ''
          const canRepair = !active.manualOnly && !identical
            && await getWikiMeta<string>(context.id, 'markdown-index-path') === path
            && (!remote || parseWikiMarkdown(previous, context.id)?.kind === 'index')
          // An old link may represent a deletion on another device, even if
          // this device never received the file or a sync receipt.
          const priorLinks = new Set(readWikiIndexPagePaths(previous, path))
          const { indexRecoveryPages } = await import('./legacy-uploads')
          const candidates = canRepair
            ? await indexRecoveryPages(context.id, key, active.id, missing.filter(link => !priorLinks.has(link)))
            : undefined
          for (const link of missing) {
            const candidate = candidates?.get(link)
            if (!candidate || priorLinks.has(link) || !await createLinkedPage(candidate, beforeWrite)) pending.add(link)
          }
          // The batch can take long enough for another device to remove a
          // previously accepted page. Publish only after a fresh inventory.
          if (!pending.size) {
            for (const link of await missingIndexPages(path, bytes, new Set(), platform)) pending.add(link)
          }
          if (pending.size) {
            pending.add(path)
            continue
          }
        }
      }
      let version: string
      if (remote && identical) {
        version = remote.version // Includes a crash between remote acceptance and local acknowledgement.
      } else {
        const guardWrite = active.manualOnly ? async () => {
          await beforeWrite()
          const { canRecoverMissingWikiPath } = await import('./legacy-uploads')
          if (!await canRecoverMissingWikiPath(context.id, path, platform)) throw new Error('WIKI_LEGACY_UPLOAD_CANCELLED')
        } : beforeWrite
        version = saf
          ? await uploadAndroidFile(saf, path, bytes, remote?.content ?? null, guardWrite)
          : await uploadGuardedWorkspaceFile(path, bytes, platform, remote?.version ?? null, WIKI_SYNC_COMMIT_MESSAGE, metadataKey, guardWrite)
      }
      await beforeWrite()
      await recordFileSyncProof(proofKey, bytes, version, isCurrent)
      await setLocalRecordedSha(path, version, metadataKey)
      await beforeWrite()
      await db.execute('delete from wiki_pending_uploads where workspace=$1 and target=$2 and path=$3 and id<=$4',
        [context.id, key, path, lastId])
      if (active.isIndex) {
        await db.execute('delete from wiki_meta where context_id=$1 and key=$2', [context.id, 'index-recovery:' + key])
      }
      await assertCurrent()
      markAccepted(path, version)
    } catch (error) {
      await assertCurrent()
      const code = error instanceof Error ? error.message : error
      const deferred = isSyncStaleError(error) || code === 'WIKI_UPLOAD_RELOCATED'
        || code === 'WIKI_LEGACY_UPLOAD_CANCELLED' || code === 'WIKI_SYNC_CONTEXT_CHANGED'
      if (!deferred) batchError ??= code === 'WIKI_UPLOAD_REMOTE_CHANGED' ? 'WIKI_SYNC_FILE_CONFLICT' : 'WIKI_SYNC_TRANSFER_FAILED'
      pending.add(path)
    }
  }
  return { pending: [...pending], error: batchError }
}
