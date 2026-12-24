import { open, lstat } from '@tauri-apps/plugin-fs'
import { getFilePathOptions } from '@/lib/workspace'
import { UploadCancelled, type ConfirmOverwrite } from './write-condition'
import { UploadBody } from './upload-body'
import { Store } from '@tauri-apps/plugin-store'
import type { CloudFolderConfig, SyncPlatform, S3Config, WebDAVConfig } from '@/types/sync'
import { downloadRemoteBytesWithVersion, uploadRemoteBytes, getRemoteContentType, getRemoteFileMetadata, remoteAttachmentDigest } from './remote-library'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { getFileSyncProof, getFileSyncProofKey, recordFileSyncProof, recordStreamedAssetProof, captureFileSyncWorkspaceGuard, fileSyncProofInvalidated } from './file-sync-proof'
import { getSyncMetadataKey } from './sync-context'
import { syncStaleError, withSyncStaleContext, type SyncStaleDetails } from './sync-stale-error'
import { prepareWorkspacePathUpload } from './workspace-path-moves'
import { sameFileBytes, syncContentBytes } from './file-content'
import { s3Upload } from './s3'
import { webdavUpload, hasStrongWebDAVEtag } from './webdav'
import { captureWorkspaceRemoteWriteGuard } from './workspace-remote-write-guard'

export type WorkspaceRemotePlatform = Exclude<SyncPlatform, 'local' | 'selfHosted'>

/** Explicit overwrite captures a usable version before preparing the write. */
export async function getWorkspaceOverwriteVersion(path: string, platform: WorkspaceRemotePlatform): Promise<string | null> {
  const metadata = await getRemoteFileMetadata(path, 'workspace', platform)
  if (!metadata) return null
  if (platform === 'webdav' ? hasStrongWebDAVEtag(metadata.version) : normalizeRemoteVersion(metadata.version)) {
    return metadata.version
  }
  return (await readVersionedWorkspaceFile(path, platform)).version
}

/** Bind the accepted version to the bytes actually read, never a later HEAD. */
export async function readVersionedWorkspaceFile(path: string, platform: WorkspaceRemotePlatform, stage: SyncStaleDetails['stage'] = 'scan') {
  let file: Awaited<ReturnType<typeof downloadRemoteBytesWithVersion>>
  try { file = await downloadRemoteBytesWithVersion(path, 'workspace', platform) }
  catch (error) { throw withSyncStaleContext(error, { stage, path, source: 'remote' }, true) }
  // Apache can emit a weak ETag while the resource's mtime is within the
  // current second. Re-read the bytes with their version after that window;
  // never promote a weak validator into a strong If-Match condition.
  for (let attempt = 0; platform === 'webdav' && /^W\//i.test(file.version || '') && attempt < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1100))
    file = await downloadRemoteBytesWithVersion(path, 'workspace', platform)
  }
  if (['github', 'gitee', 'gitlab', 'gitea'].includes(platform)) {
    const version = await gitBlobVersion(file.content, file.version?.length === 64 ? 64 : 40)
    if (file.version && normalizeRemoteVersion(file.version) !== version) throw syncStaleError({
      stage, path, source: 'remote', check: 'content',
      expected: { sha: normalizeRemoteVersion(file.version) }, actual: { sha: version, size: file.content.length },
    })
    return { content: file.content, version }
  }
  if (!(platform === 'webdav' ? hasStrongWebDAVEtag(file.version) : normalizeRemoteVersion(file.version))) {
    throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
  }
  return { content: file.content, version: file.version! }
}

// A preview can be read even when the backend cannot guarantee an
// If-Match write. Never use a weak or absent validator for an overwrite.
export async function readNoteSnapshot(path: string, platform: WorkspaceRemotePlatform) {
  try {
    const file = await readVersionedWorkspaceFile(path, platform)
    const writable = platform !== 'cloudFolder'
      || (await (await Store.load('store.json')).get<CloudFolderConfig>('cloudFolderSyncConfig'))?.provider === 'oneDrive'
    return { ...file, writable }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'SYNC_SWITCH_CONDITIONAL_UNSUPPORTED') throw error
    const file = await downloadRemoteBytesWithVersion(path, 'workspace', platform)
    return { content: file.content, version: file.version ?? '', writable: false }
  }
}

export async function findMatchingWorkspaceVersion(path: string, content: Uint8Array, platform: WorkspaceRemotePlatform) {
  const remote = await readVersionedWorkspaceFile(path, platform).catch(() => null)
  if (remote && sameFileBytes(remote.content, content)) return remote.version
}

/** Normal writes use the last accepted version; explicit overwrites pass a
 * freshly captured version. Transport retries must keep that same condition. */
export async function uploadGuardedWorkspaceFile(
  path: string, content: string | Uint8Array, platform: WorkspaceRemotePlatform,
  expectedVersion: string | null, message: string, expectedMetadataKey?: string,
  beforeWrite?: () => Promise<void>,
  observed?: { content: Uint8Array; version: string },
): Promise<string> {
  await beforeWrite?.()
  await prepareWorkspacePathUpload(path)
  const store = await Store.load('store.json')
  if (await store.get('primaryBackupMethod') !== platform || await store.get('platformSwitchRecovery')
    || (expectedMetadataKey && await getSyncMetadataKey(path, platform) !== expectedMetadataKey)) {
    throw syncStaleError({ stage: 'apply', path, check: 'configuration' })
  }
  if (expectedVersion === 'uploaded' || expectedVersion?.startsWith('uploaded:')
    || (platform === 'webdav' && expectedVersion !== null && !hasStrongWebDAVEtag(expectedVersion))) {
    throw syncStaleError({ stage: 'apply', path, source: 'remote', check: 'version', expected: { sha: expectedVersion } })
  }
  const webdavLocalGuard = platform === 'webdav' && !beforeWrite
    ? await captureWorkspaceRemoteWriteGuard(path, platform, true, content) : undefined
  const assertBeforeWrite = async () => {
    await beforeWrite?.()
    await webdavLocalGuard?.()
    if (await store.get('primaryBackupMethod') !== platform || await store.get('platformSwitchRecovery')
      || (expectedMetadataKey && await getSyncMetadataKey(path, platform) !== expectedMetadataKey)) {
      throw syncStaleError({ stage: 'apply', path, check: 'configuration' })
    }
    await beforeWrite?.()
  }
  await assertBeforeWrite()
  const bytes = syncContentBytes(content)
  const note = /\.md$/i.test(path)
  if (note && expectedVersion) {
    const key = await getFileSyncProofKey(path, platform)
    if (!key) throw new Error('SYNC_SWITCH_STALE')
    const previous = observed ?? await readVersionedWorkspaceFile(path, platform)
    if (normalizeRemoteVersion(previous.version) !== normalizeRemoteVersion(expectedVersion)) {
      throw syncStaleError({ stage: 'apply', path, source: 'remote', check: 'version' })
    }
    if (!sameFileBytes(previous.content, bytes)) {
      const { keepNoteSnapshot } = await import('./note-recovery')
      await keepNoteSnapshot(path, key, previous.content, 'remote', () => true)
    }
    await assertBeforeWrite()
  }
  let uploadedVersion: string
  try {
    uploadedVersion = await uploadRemoteBytes(
      path, bytes, message, getRemoteContentType(path), 'workspace',
      { version: expectedVersion }, platform, beforeWrite || platform === 'webdav' ? assertBeforeWrite : undefined,
    )
  }
  catch (error) { throw withSyncStaleContext(error, { stage: 'apply', path, source: 'remote', check: 'version', expected: { sha: expectedVersion, exists: expectedVersion !== null } }) }
  // A Git blob id can prove the exact uploaded bytes without another GET.
  const git = ['github', 'gitee', 'gitlab', 'gitea'].includes(platform)
  const verified = !note || (git && normalizeRemoteVersion(uploadedVersion) === await gitBlobVersion(bytes, uploadedVersion?.length))
  if (verified && (platform === 'webdav' ? hasStrongWebDAVEtag(uploadedVersion) : normalizeRemoteVersion(uploadedVersion)) && uploadedVersion !== 'uploaded'
    && uploadedVersion !== expectedVersion) {
    if (await store.get('primaryBackupMethod') !== platform
      || (expectedMetadataKey && await getSyncMetadataKey(path, platform) !== expectedMetadataKey)) throw syncStaleError({ stage: 'apply', path, check: 'configuration' })
    return uploadedVersion
  }
  // Opaque versions do not prove the note's content. Read back the bytes
  // before acknowledging a write, including after an ambiguous response.
  const accepted = await readVersionedWorkspaceFile(path, platform, 'verify')
  if (!sameFileBytes(accepted.content, bytes)) {
    throw syncStaleError({
      stage: 'verify', path, source: 'remote', check: 'content',
      expected: { sha: await gitBlobVersion(bytes), size: bytes.length },
      actual: { sha: await gitBlobVersion(accepted.content), size: accepted.content.length },
    })
  }
  if (await store.get('primaryBackupMethod') !== platform
    || (expectedMetadataKey && await getSyncMetadataKey(path, platform) !== expectedMetadataKey)) throw syncStaleError({ stage: 'verify', path, check: 'configuration' })
  return accepted.version
}

// Freeze the local bytes before acquiring the remote write lock. The
// conditional upload, ambiguous response check and readback use this same
// immutable body. No platform switch or note overwrite uses this shortcut.
export async function streamLargeAsset(
  path: string, platform: SyncPlatform, current: () => boolean = () => true, confirmOverwrite?: ConfirmOverwrite,
) {
  if ((platform !== 's3' && platform !== 'webdav') || /\.md$/i.test(path)) return
  const workspace = captureFileSyncWorkspaceGuard()
  const options = await getFilePathOptions(path)
  const info = await lstat(options.path, { baseDir: options.baseDir })
  if (!info.isFile || info.isSymlink) throw new Error('SYNC_SWITCH_STALE')
  if (info.size < 8 * 1024 ** 2) return
  const key = await getFileSyncProofKey(path, platform)
  if (!key || !workspace() || !current()) throw new Error('SYNC_SWITCH_STALE')
  const metadataKey = await getSyncMetadataKey(path, platform)
  const store = await Store.load('store.json')
  const body = await UploadBody.open(info.size)
  try {
    const file = await open(options.path, { read: true, baseDir: options.baseDir })
    try {
      const buffer = new Uint8Array(256 * 1024)
      while (body.byteLength < info.size) {
        if (!current() || !workspace()) throw new Error('SYNC_SWITCH_STALE')
        const length = await file.read(buffer)
        if (!length) throw new Error('SYNC_SWITCH_STALE')
        await body.append(buffer.subarray(0, length))
      }
    } finally { await file.close() }
    if (body.byteLength !== info.size) throw new Error('SYNC_SWITCH_STALE')
    const guard = await captureWorkspaceRemoteWriteGuard(path, platform, true, body)
    const check = async () => {
      if (!guard || key !== await getFileSyncProofKey(path, platform)
        || await fileSyncProofInvalidated(key) || !current() || !workspace()) throw new Error('SYNC_SWITCH_STALE')
      await guard()
      if (!current() || !workspace()) throw new Error('SYNC_SWITCH_STALE')
    }
    const { getLocalRecordedSha, setLocalRecordedSha } = await import('./auto-sync')
    const previous = await getLocalRecordedSha(path, metadataKey)
    const proof = await getFileSyncProof(key)
    await check()
    const remote = await remoteAttachmentDigest(path, platform)
    const same = remote && remote.content.hash === body.hash && remote.content.byteLength === body.byteLength
    if (remote && !hasStrongWebDAVEtag(remote.etag)) throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
    let version = remote?.etag
    if (!same) {
      // A legacy client may have saved only the accepted version. Treat a
      // missing remote file as a possible deletion even without a byte proof.
      if (remote && confirmOverwrite) {
        await check()
        await authorizeReplacement(path, platform, remote.etag, confirmOverwrite, check)
      } else if (remote ? !proof?.version || proof.version !== remote.etag || (previous && previous !== remote.etag)
        : !!proof || !!previous) throw new Error('SYNC_SWITCH_STALE')
      const condition = { version: remote?.etag ?? null }
      const type = getRemoteContentType(path)
      const upload = async () => {
        if (platform === 's3') {
          const config = await store.get<S3Config>('s3SyncConfig')
          if (!config) throw new Error('SYNC_SWITCH_STALE')
          return s3Upload(config, path, body, undefined, type, condition, check)
        }
        const config = await store.get<WebDAVConfig>('webdavSyncConfig')
        if (!config) throw new Error('SYNC_SWITCH_STALE')
        return webdavUpload(config, path, body, undefined, type, condition, check)
      }
      const result = await upload()
      const verified = await remoteAttachmentDigest(path, platform)
      if (!result || !verified || !hasStrongWebDAVEtag(verified.etag) || verified.content.hash !== body.hash
        || verified.content.byteLength !== body.byteLength || (result.etag && result.etag !== verified.etag)) {
        throw new Error('SYNC_SWITCH_STALE')
      }
      version = verified.etag
    }
    if (!version) throw new Error('SYNC_SWITCH_STALE')
    await check()
    await setLocalRecordedSha(path, version, metadataKey, previous)
    if (await getLocalRecordedSha(path, metadataKey) !== version || key !== await getFileSyncProofKey(path, platform)
      || !current() || !workspace()) throw new Error('SYNC_SWITCH_STALE')
    await recordStreamedAssetProof(key, body.hash, version, () => current() && workspace())
    if (!current() || !workspace() || key !== await getFileSyncProofKey(path, platform)) throw new Error('SYNC_SWITCH_STALE')
    return version
  } finally { await body.close() }
}

// Consent applies only to the version compared with the local bytes. Keep
// this same precondition on the eventual write, even after another lookup.
async function authorizeReplacement(
  path: string, platform: WorkspaceRemotePlatform, version: string,
  confirmOverwrite: ConfirmOverwrite, check: () => Promise<void>,
) {
  if (!await confirmOverwrite()) throw new UploadCancelled()
  await check()
  const latest = await getRemoteFileMetadata(path, 'workspace', platform)
  if (!latest || normalizeRemoteVersion(latest.version) !== normalizeRemoteVersion(version)) {
    throw syncStaleError({ stage: 'apply', path, source: 'remote', check: 'version' })
  }
  await check()
}

/** Background uploads require a receipt. Only an explicit single-file upload may ask for consent. */
export async function uploadWorkspaceAsset(
  path: string, bytes: Uint8Array, platform: SyncPlatform, isCurrent: () => boolean = () => true,
  options?: { confirmOverwrite?: ConfirmOverwrite; syncReferences?: () => Promise<void> },
) {
  if (platform === 'local' || platform === 'selfHosted') throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
  const key = await getFileSyncProofKey(path, platform)
  if (!key) throw new Error('SYNC_SWITCH_STALE')
  const metadataKey = await getSyncMetadataKey(path, platform)
  const guard = await captureWorkspaceRemoteWriteGuard(path, platform, true, bytes)
  const check = async () => {
    await guard?.()
    if (key !== await getFileSyncProofKey(path, platform) || !isCurrent()) throw new Error('SYNC_SWITCH_STALE')
  }
  await check()
  const { getLocalRecordedSha, setLocalRecordedSha } = await import('./auto-sync')
  const previous = await getLocalRecordedSha(path, metadataKey)
  const proof = await getFileSyncProof(key)
  const metadata = await getRemoteFileMetadata(path, 'workspace', platform)
  const remote = metadata ? await readVersionedWorkspaceFile(path, platform) : null
  const identical = remote && sameFileBytes(remote.content, bytes)
  if (!identical && remote && options?.confirmOverwrite) {
    await check()
    await authorizeReplacement(path, platform, remote.version, options.confirmOverwrite, check)
  } else if (!identical && (remote ? !proof?.version || proof.version !== remote.version : !!proof)) {
    throw syncStaleError({ stage: 'apply', path, source: 'remote', check: 'version' })
  }
  await check()
  if (options?.syncReferences) {
    await options.syncReferences()
    await check()
  }
  const version = remote && identical ? remote.version : await uploadGuardedWorkspaceFile(
    path, bytes, platform, remote?.version ?? null, 'Upload file: ' + path, metadataKey, check, remote ?? undefined,
  )
  await check()
  await recordFileSyncProof(key, bytes, version, isCurrent, path)
  await check()
  await setLocalRecordedSha(path, version, metadataKey, previous)
  if (await getLocalRecordedSha(path, metadataKey) !== version) throw new Error('SYNC_SWITCH_STALE')
  return version
}
