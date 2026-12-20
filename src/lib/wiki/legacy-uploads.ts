import { exists, lstat, readFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { getDb } from '@/db'
import { getWikiMeta, isWikiPageDeletionCurrent, setWikiMeta } from '@/db/wiki'
import { getFilePathOptions } from '@/lib/workspace'
import { fileSyncContentHash, getFileSyncProof, getFileSyncProofKey } from '@/lib/sync/file-sync-proof'
import type { WorkspaceRemotePlatform } from '@/lib/sync/guarded-workspace-upload'
import { getPathMoveConfiguration } from '@/lib/sync/path-move-configuration'
import { getRemoteFileMetadata, listRemoteLibraryFiles } from '@/lib/sync/remote-library'
import { getSyncMetadataKey } from '@/lib/sync/sync-context'
import { getPendingWorkspacePathMoves } from '@/lib/sync/workspace-path-moves'
import { isFileDeletionPending } from '@/stores/file-deletion'
import useSyncStore from '@/stores/sync'
import type { WikiContext, WikiSourceRevision } from '@/types/wiki'
import { WIKI_ROOT_FOLDER } from '@/types/wiki'
import { citeSingleWikiSource } from './citations'
import { assertWikiContextCurrent } from './context'
import { parseWikiMarkdown, readWikiIndexPagePaths, type WikiMarkdownDocument } from './file-format'
import { ensureWikiWorkspaceRelativePath, isWikiFolderPath } from './path'
import { queueMissingLegacyWikiFile } from './pending-uploads'
import { wikiHash } from './sources'

export interface CatalogEntry { id: string; path: string; inputHash: string; hash: string; conflicted?: boolean }
type PageDocument = Extract<WikiMarkdownDocument, { kind: 'page' }>

function isManagedPath(path: string) {
  if (typeof path !== 'string' || !/\.md$/i.test(path) || path.split('/').some(part => part.startsWith('.'))) return false
  try { return ensureWikiWorkspaceRelativePath(path) === path } catch { return false }
}

async function readDocument(path: string, contextId: string) {
  const file = await getFilePathOptions(path)
  const options = { baseDir: file.baseDir }
  if (!await exists(file.path, options)) return null
  const info = await lstat(file.path, options)
  if (info.isSymlink || !info.isFile) return null
  const bytes = await readFile(file.path, options)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
  if (!header || header.split(/\r?\n/).some(line => !/^notegen-wiki-(origin|data|source-date):/.test(line))) return null
  const doc = parseWikiMarkdown(text, contextId)
  return doc && !doc.edited ? { doc, text, hash: await fileSyncContentHash(bytes) } : null
}

interface IndexRecovery {
  revision: number
  pages: CatalogEntry[]
}

/** Passive reconciliation can adopt newly edited files between retries.
 * Freeze the eligible paths and hashes for this authored index, per target. */
export async function indexRecoveryPages(contextId: string, target: string, revision: number, missing: string[]) {
  const key = 'index-recovery:' + target
  const saved = await getWikiMeta<IndexRecovery>(contextId, key)
  if (saved?.revision === revision) return new Map(saved.pages.map(entry => [entry.path, entry]))
  const [catalog, reserved, removed, deleted] = await Promise.all([
    getWikiMeta<CatalogEntry[]>(contextId, 'markdown-catalog'),
    getWikiMeta<Record<string, string>>(contextId, 'markdown-page-paths'),
    getWikiMeta<string[]>(contextId, 'markdown-deleted-paths'),
    getWikiMeta<Record<string, string>>(contextId, 'markdown-deleted'),
  ])
  const paths = new Set(missing)
  const pages = (catalog ?? []).filter(({ id, path, conflicted, hash }) =>
    paths.has(path) && hash && !conflicted && isManagedPath(path) && reserved?.[id] === path
    && !deleted?.[id] && !removed?.some(root => path === root || path.startsWith(root + '/')))
  await setWikiMeta(contextId, key, { revision, pages })
  return new Map(pages.map(entry => [entry.path, entry]))
}

/** An authored index may reference a page received from another provider.
 * Verify its exact catalogued revision, including any edits, without adopting
 * arbitrary Markdown links or relaxing recovery for untracked legacy files. */
export async function verifyIndexedWikiPage(contextId: string, entry: CatalogEntry, bytes: Uint8Array) {
  const { path } = entry
  if (!entry.hash || !isManagedPath(path)) return null
  const reserved = await getWikiMeta<Record<string, string>>(contextId, 'markdown-page-paths')
  if (reserved?.[entry.id] !== path) return null
  const file = await getFilePathOptions(path)
  const info = await lstat(file.path, { baseDir: file.baseDir })
  if (info.isSymlink || !info.isFile || await fileSyncContentHash(bytes) !== entry.hash) return null
  const doc = parseWikiMarkdown(new TextDecoder('utf-8', { fatal: true }).decode(bytes), contextId)
  if (doc?.kind !== 'page') return null
  const { page } = doc
  if (page.status === 'archived' || page.id !== entry.id || page.inputHash !== entry.inputHash || page.filePath !== path) return null
  const source = page.kind === 'source' ? page.sourceRefs[0] : undefined
  if (await isWikiPageDeletionCurrent(contextId, page.id, page.inputHash, source)) return null
  return { page, source }
}

export async function canRecoverMissingWikiPath(contextId: string, path: string, platform: WorkspaceRemotePlatform) {
  if (isFileDeletionPending(path)) return false
  const sync = useSyncStore.getState()
  if ((platform === 's3' && sync.s3FileEtags[path]) || (platform === 'webdav' && sync.webdavFileEtags[path])) return false
  const [key, proofKey, legacy, deleted, moves, store] = await Promise.all([
    getSyncMetadataKey(path, platform), getFileSyncProofKey(path, platform), getWikiMeta(contextId, 'markdown-remote-file:' + path),
    getWikiMeta<string[]>(contextId, 'markdown-deleted-paths'), getPendingWorkspacePathMoves(), Store.load('store.json'),
  ])
  const affected = (root: string) => path === root || path.startsWith(root + '/')
  if (legacy || deleted?.some(affected) || moves.some(move => affected(move.source) || affected(move.target))
    || !proofKey || await getFileSyncProof(proofKey)) return false
  // An empty recorded SHA is persisted by an explicit delete. Its presence matters.
  for (const name of ['syncedFileShas', 'lastSyncTimes', 'lastRestoreTimes']) {
    const values = await store.get<Record<string, unknown>>(name)
    if (values && (Object.hasOwn(values, key) || Object.hasOwn(values, path))) return false
  }
  return true
}

/** v0.40 retained its AI segment cache locally. Receiving a Markdown revision
 * creates pages/revisions and a catalog but never populates that cache or the
 * per-source write marker. Aggregate token usage does not identify a file. */
export async function recoverLegacyWikiUploads(context: WikiContext, isCurrent: () => boolean) {
  const target = await getPathMoveConfiguration()
  if (!target || target.provider === 'selfHosted' || target.provider !== context.provider) return
  const platform = target.provider
  const targetKey = await fileSyncContentHash(JSON.stringify([platform, target.identity]))
  const assertCurrent = async () => {
    const current = await assertWikiContextCurrent(context.id)
    if (!isCurrent() || current.provider !== platform || (await getPathMoveConfiguration())?.identity !== target.identity || !isCurrent()) {
      throw new Error('WIKI_SYNC_CONTEXT_CHANGED')
    }
  }
  const [catalog, reserved, indexPath, deleted] = await Promise.all([
    getWikiMeta<CatalogEntry[]>(context.id, 'markdown-catalog'), getWikiMeta<Record<string, string>>(context.id, 'markdown-page-paths'),
    getWikiMeta<string>(context.id, 'markdown-index-path'), getWikiMeta<Record<string, string>>(context.id, 'markdown-deleted'),
  ])
  if (!catalog?.length || !reserved) return
  const db = await getDb()
  const markerPrefix = 'markdown-deleted-source:'
  const marks = await db.select<Array<{ key: string }>>(`select key from wiki_meta where context_id=$1
    and instr(key,$2)=1 and value='null' and exists(select 1 from wiki_segments where context_id=$1)`, [context.id, markerPrefix])
  if (!marks.length) return
  const locallyWrittenSources = new Set(marks.map(row => row.key.slice(markerPrefix.length)))
  const candidates = catalog.filter(entry => !entry.conflicted && !deleted?.[entry.id] && isManagedPath(entry.path) && reserved[entry.id] === entry.path)
  if (!candidates.length) return
  await assertCurrent()
  const listed = new Set((await listRemoteLibraryFiles({ scope: 'workspace', folderPath: WIKI_ROOT_FOLDER, platform })).map(file => file.path))
  const paths = [...candidates.map(entry => entry.path), ...(indexPath && isManagedPath(indexPath) ? [indexPath] : [])]
  const missing = new Set<string>()
  for (const path of paths) {
    if (isWikiFolderPath(path) && listed.has(path)) continue
    await assertCurrent()
    const present = !isWikiFolderPath(path) && await getRemoteFileMetadata(path, 'workspace', platform)
    if (!present && await canRecoverMissingWikiPath(context.id, path, platform)) missing.add(path)
  }
  if (!missing.size) return
  const needsSourceProofs = Boolean(indexPath && missing.has(indexPath)) || candidates.some(entry => entry.id.startsWith('topic:') && missing.has(entry.path))
  const documents: Array<{ path: string; hash: string; doc: PageDocument }> = []
  for (const entry of candidates) {
    if (!missing.has(entry.path) && !(needsSourceProofs && entry.id.startsWith('source:'))) continue
    await assertCurrent()
    const file = await readDocument(entry.path, context.id).catch(() => null)
    if (file?.doc.kind !== 'page' || file.hash !== entry.hash) continue
    const page = file.doc.page
    if (page.status === 'ready' && page.id === entry.id && page.inputHash === entry.inputHash && page.filePath === entry.path) {
      documents.push({ path: entry.path, hash: file.hash, doc: file.doc })
    }
  }
  if (!documents.length) return
  const summaries = documents.map(file => file.doc.page.body)
  const matches = await db.select<Array<{ summary: string }>>(`select distinct json_extract(payload,'$.summary') as summary
    from wiki_segments where context_id=$1 and json_valid(payload)
    and json_extract(payload,'$.summary') in (select value from json_each($2))`, [context.id, JSON.stringify(summaries)])
  const generated = new Set(matches.map(row => row.summary))
  const sources = new Map<string, WikiSourceRevision>()
  const verified = new Map<string, string>()
  for (const { path, hash, doc } of documents) {
    const revision = doc.revision
    if (doc.page.kind !== 'source' || !revision || !locallyWrittenSources.has(revision.source.stableId)
      || doc.page.id !== 'source:' + wikiHash(revision.source.stableId) || revision.inputHash !== doc.page.inputHash
      || revision.outputHash !== doc.page.outputHash || !generated.has(revision.summary)) continue
    sources.set(revision.source.stableId, revision)
    verified.set(path, hash)
  }
  for (const { path, hash, doc } of documents) {
    const page = doc.page
    if (page.kind !== 'topic' || !page.topicKey) continue
    const refs = page.sourceRefs
    if (!refs.some(ref => sources.get(ref.stableId)?.source.contentHash === ref.contentHash)) continue
    const source = refs.length === 1 ? sources.get(refs[0].stableId) : undefined
    const body = source?.contributions.filter(item => item.topicKey === page.topicKey).map(item => item.content).join('\n\n')
    if (generated.has(page.body) || (body && citeSingleWikiSource(body) === page.body)) verified.set(path, hash)
  }
  for (const [path, hash] of verified) if (missing.has(path)) {
    await assertCurrent()
    await queueMissingLegacyWikiFile(context.id, targetKey, path, hash, false)
  }
  if (indexPath && missing.has(indexPath)) {
    await assertCurrent()
    const file = await readDocument(indexPath, context.id).catch(() => null)
    if (file?.doc.kind === 'index' && readWikiIndexPagePaths(file.text, indexPath).some(link => verified.has(link))) {
      await assertCurrent()
      await queueMissingLegacyWikiFile(context.id, targetKey, indexPath, file.hash, true)
    }
  }
}
