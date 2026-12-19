import { Store } from '@tauri-apps/plugin-store'
import type { CloudFolderConfig, SyncPlatform } from '@/types/sync'
import { downloadRemoteBytesWithVersion, uploadRemoteBytes, getRemoteContentType, getRemoteFileMetadata } from './remote-library'
import { gitBlobVersion, normalizeRemoteVersion } from './remote-content-cache'
import { getFileSyncProof, getFileSyncProofKey, recordFileSyncProof } from './file-sync-proof'
import { getSyncMetadataKey } from './sync-context'
import { syncStaleError, withSyncStaleContext, type SyncStaleDetails } from './sync-stale-error'
import { prepareWorkspacePathUpload } from './workspace-path-moves'
import { sameFileBytes, syncContentBytes } from './file-content'
import { hasStrongWebDAVEtag } from './webdav'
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
  let uploadedVersion: string
  try {
    uploadedVersion = await uploadRemoteBytes(
      path, bytes, message, getRemoteContentType(path), 'workspace',
      { version: expectedVersion }, platform, beforeWrite || platform === 'webdav' ? assertBeforeWrite : undefined,
    )
  }
  catch (error) { throw withSyncStaleContext(error, { stage: 'apply', path, source: 'remote', check: 'version', expected: { sha: expectedVersion, exists: expectedVersion !== null } }) }
  // A version returned by the conditional write is already bound to our bytes.
  // Keep it even if another writer advances the remote immediately afterwards.
  if ((platform === 'webdav' ? hasStrongWebDAVEtag(uploadedVersion) : normalizeRemoteVersion(uploadedVersion)) && uploadedVersion !== 'uploaded'
    && uploadedVersion !== expectedVersion) {
    if (await store.get('primaryBackupMethod') !== platform
      || (expectedMetadataKey && await getSyncMetadataKey(path, platform) !== expectedMetadataKey)) throw syncStaleError({ stage: 'apply', path, check: 'configuration' })
    return uploadedVersion
  }
  // Some WebDAV servers omit ETag on PUT. Verify the bytes and bind their GET
  // version instead of recording a placeholder or accepting another writer's HEAD.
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

/** A different remote attachment needs a receipt from an earlier transfer.
 * A successful HEAD or a remembered local hash alone is never permission. */
export async function uploadWorkspaceAsset(
  path: string, bytes: Uint8Array, platform: SyncPlatform, isCurrent: () => boolean = () => true,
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
  if (!identical && (remote ? !proof?.version || proof.version !== remote.version : !!proof)) {
    throw syncStaleError({ stage: 'apply', path, source: 'remote', check: 'version' })
  }
  await check()
  const version = remote && identical ? remote.version : await uploadGuardedWorkspaceFile(
    path, bytes, platform, remote?.version ?? null, 'Upload file: ' + path, metadataKey, check,
  )
  await check()
  await recordFileSyncProof(key, bytes, version, isCurrent)
  await check()
  await setLocalRecordedSha(path, version, metadataKey, previous)
  if (await getLocalRecordedSha(path, metadataKey) !== version) throw new Error('SYNC_SWITCH_STALE')
  return version
}
