// Receive Wiki Markdown through the ordinary workspace transport, including pages
// that the shared index links to outside Wiki/.
import { exists, readFile, readTextFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import emitter from '@/lib/emitter'
import { getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision } from '@/lib/editor-deactivation'
import { getFilePathOptions } from '@/lib/workspace'
import { fileSyncContentHash, getFileSyncProof, getFileSyncProofKey, recordFileSyncProof } from '@/lib/sync/file-sync-proof'
import { sameFileBytes } from '@/lib/sync/file-content'
import { getPathMoveConfiguration } from '@/lib/sync/path-move-configuration'
import { downloadRemoteBytesWithVersion, getRemoteFileMetadata, listRemoteLibraryFiles, type RemoteLibraryFile } from '@/lib/sync/remote-library'
import { gitBlobVersion, normalizeRemoteVersion } from '@/lib/sync/remote-content-cache'
import { getSyncManager } from '@/lib/sync/sync-manager'
import { isSyncStaleError } from '@/lib/sync/sync-stale-error'
import { getWikiMeta } from '@/db/wiki'
import { isFileDeletionPending } from '@/stores/file-deletion'
import type { SyncPlatform } from '@/types/sync'
import { WIKI_ROOT_FOLDER, type WikiContext } from '@/types/wiki'
import { getLegacyWikiContextId } from './context'
import { parseWikiMarkdown, readWikiIndexPagePaths, serializeWikiIndexFile } from './file-format'
import { ensureWikiWorkspaceRelativePath, isWikiFolderPath } from './path'
import { compareWikiKeys } from './sources'

interface LegacyFileProof { target: string; hash: string; version: string }
interface WikiFileBatch { pending: string[]; conflicts: string[]; error?: string }
let lastPull: { key: string; at: number; isCurrent: () => boolean } | undefined

export async function pullRemoteWikiFiles(
  context: WikiContext, manual: boolean, onProgress: (checked: number, total: number, transferring: boolean) => Promise<void>,
  isCurrent: () => boolean,
): Promise<WikiFileBatch> {
  const platform = context.provider as SyncPlatform
  const target = await getPathMoveConfiguration()
  if (!target || target.provider !== platform) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  const key = JSON.stringify([context.id, platform, target.identity])
  if (!manual && lastPull?.key === key && lastPull.isCurrent() && Date.now() - lastPull.at < 15_000) return { pending: [], conflicts: [] }
  // A fresh inventory supersedes the previous one, even if this attempt fails.
  lastPull = undefined
  const workspaceRoot = await getCurrentEditorWorkspaceRoot()
  const store = await Store.load('store.json')
  const assertCurrent = async () => {
    if (!isCurrent() || await store.get('platformSwitchRecovery')
      || (await getPathMoveConfiguration())?.identity !== target.identity
      || (await store.get('primaryBackupMethod')) !== platform || !isCurrent()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
  }
  const [catalog, indexPath, deletedPaths, legacyTarget] = await Promise.all([
    getWikiMeta<Array<{ path: string }>>(context.id, 'markdown-catalog'),
    getWikiMeta<string>(context.id, 'markdown-index-path'),
    getWikiMeta<string[]>(context.id, 'markdown-deleted-paths'), getLegacyWikiContextId(),
  ])
  const knownPaths = new Set([...(catalog ?? []).map(entry => entry.path), ...(indexPath ? [indexPath] : [])])
  const skipped = (path: string) => isFileDeletionPending(path)
    || deletedPaths?.some(deleted => path === deleted || path.startsWith(deleted + '/'))
  await assertCurrent()
  const files = await listRemoteLibraryFiles({ scope: 'workspace', folderPath: WIKI_ROOT_FOLDER, platform })
  const listed = new Map(files.map(file => [file.path, file]))
  let checked = 0
  let transferStarted: Promise<void> | undefined
  const pending = new Set<string>()
  const conflicts = new Set<string>()
  const linkedPages = new Set<string>()
  let batchError: string | undefined
  const recordFailure = (error: unknown) => {
    if (!isSyncStaleError(error)) batchError = 'WIKI_SYNC_TRANSFER_FAILED'
  }
  const collectIndexLinks = (text: string, path: string) => {
    if (/^notegen-wiki-origin: "index"\r?$/m.test(text)) {
      for (const linked of readWikiIndexPagePaths(text, path)) linkedPages.add(linked)
    }
  }
  const manager = getSyncManager()
  const pull = async (file: RemoteLibraryFile) => {
    await assertCurrent()
    const path = ensureWikiWorkspaceRelativePath(file.path)
    if (skipped(path)) return
    const revision = getEditorPathMutationRevision(path)
    const options = await getFilePathOptions(path)
    const localExists = await exists(options.path, { baseDir: options.baseDir })
    if (!localExists && knownPaths.has(path)) return // A local delete or move can still be in flight.
    const proofKey = await getFileSyncProofKey(path, platform)
    let expectedHash: string | undefined
    let expectedRemoteHash: string | undefined
    if (localExists) {
      const receipt = proofKey && await getFileSyncProof(proofKey)
      const legacy = !receipt ? await getWikiMeta<LegacyFileProof>(context.id, 'markdown-remote-file:' + path) : null
      const previous = receipt || (legacy?.target === legacyTarget ? legacy : null)
      const version = normalizeRemoteVersion(file.sha)
      if (version && normalizeRemoteVersion(previous?.version) === version) return
      const bytes = await readFile(options.path, { baseDir: options.baseDir })
      expectedHash = await fileSyncContentHash(bytes)
      if (previous?.hash !== expectedHash || !version) {
        // A bulk download or older client may have left no receipt. Compare
        // exact bytes before accepting a baseline; never overwrite local edits.
        if (version && ['github', 'gitlab', 'gitee', 'gitea'].includes(platform)
          && await gitBlobVersion(bytes, version.length) === version) {
          await assertCurrent()
          await recordFileSyncProof(proofKey, bytes, file.sha, isCurrent)
          return
        }
        const remote = await downloadRemoteBytesWithVersion(path, 'workspace', platform)
        await assertCurrent()
        if (sameFileBytes(remote.content, bytes)) {
          await recordFileSyncProof(proofKey, bytes, remote.version, isCurrent)
          return
        }
        if (previous?.hash !== expectedHash) {
          // v0.40 can create an empty index before the shared copy arrives.
          // Only replace the exact, unedited default document, with a real remote index.
          const local = new TextDecoder().decode(bytes)
          const index = parseWikiMarkdown(local, context.id)
          const emptyDefault = index?.kind === 'index' && !index.settings.started && !index.settings.scopes.length
            && !index.settings.generation && !Object.keys(index.settings.languageClock).length
            && local.replace(/\r\n/g, '\n') === serializeWikiIndexFile(index.settings, { topic: [], source: [] }, null)
          if (!emptyDefault || parseWikiMarkdown(new TextDecoder().decode(remote.content), context.id)?.kind !== 'index') {
            conflicts.add(path)
            return
          }
          expectedRemoteHash = await fileSyncContentHash(remote.content)
        }
      }
    }
    await assertCurrent()
    transferStarted ??= onProgress(checked, listed.size, true)
    await transferStarted
    if (!isCurrent()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
    const result = await manager.pullFile(path, revision, { expectedHash, expectedRemoteHash, expectedMissing: !localExists, proofKey })
    if (!result.success || result.action !== 'pull' || result.content === undefined) {
      // An editor save or deletion can defer the pull without a transfer failure.
      if (!result.success && result.action === 'pull') recordFailure(result.error?.replace(/^Error: /, ''))
      pending.add(path)
      return
    }
    await assertCurrent()
    collectIndexLinks(result.content, path)
    emitter.emit('sync-content-updated', { path, content: result.content, workspaceRoot })
  }
  let lastReport = Date.now()
  const attempt = async (file: RemoteLibraryFile) => {
    try { await pull(file) } catch (cause) {
      await assertCurrent()
      recordFailure(cause)
      pending.add(file.path)
    }
    checked++
    if (Date.now() - lastReport >= 800) {
      lastReport = Date.now()
      await onProgress(checked, listed.size, Boolean(transferStarted))
    }
  }
  const indexFiles = files.filter(file => file.path === indexPath || /\/索引(?:-\d+)?\.md$/i.test(file.path))
  if (files.length) await onProgress(0, files.length, false)
  // A renamed index can itself be outside Wiki/. Use the remembered location when available.
  const addOutsideFile = async (path: string) => {
    if (!isCurrent()) throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
    if (isWikiFolderPath(path) || listed.has(path) || skipped(path)
      || path.split('/').some(part => part.startsWith('.')) || !/\.md$/i.test(path)) return
    try {
      const meta = await getRemoteFileMetadata(path, 'workspace', platform)
      if (meta) listed.set(path, { path, sha: meta.version ?? '', size: meta.size })
    } catch (cause) {
      await assertCurrent()
      recordFailure(cause)
      pending.add(path)
    }
  }
  if (indexPath && !listed.has(indexPath)) {
    await addOutsideFile(indexPath)
    const file = listed.get(indexPath)
    if (file) indexFiles.push(file)
  }
  const processed = new Set<string>()
  for (const file of indexFiles) {
    await attempt(file)
    processed.add(file.path)
    if (skipped(file.path)) continue
    const options = await getFilePathOptions(file.path)
    if (!await exists(options.path, { baseDir: options.baseDir })) continue
    const text = await readTextFile(options.path, { baseDir: options.baseDir })
    collectIndexLinks(text, file.path)
  }
  for (const path of knownPaths) await addOutsideFile(path)
  for (const path of linkedPages) await addOutsideFile(path)
  const remaining = [...listed.values()].filter(file => !processed.has(file.path)).sort((a, b) => compareWikiKeys(a.path, b.path))
  let next = 0
  const worker = async () => {
    while (next < remaining.length) await attempt(remaining[next++])
  }
  await Promise.all(Array.from({ length: Math.min(3, remaining.length) }, worker))
  // Newly downloaded, renamed indexes can reveal pages outside the listed subtree.
  for (const path of linkedPages) {
    if (listed.has(path) || isWikiFolderPath(path)) continue
    await addOutsideFile(path)
    const file = listed.get(path)
    if (file) await attempt(file)
  }
  await assertCurrent()
  if (!pending.size && !conflicts.size) lastPull = { key, at: Date.now(), isCurrent }
  return { pending: [...pending], conflicts: [...conflicts], error: batchError }
}
