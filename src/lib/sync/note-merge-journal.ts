import { appDataDir } from '@tauri-apps/api/path'
import { BaseDirectory, exists, lstat, readDir, readFile, remove, rename } from '@tauri-apps/plugin-fs'
import { validSyncPath } from '@/stores/sync-activity'
import { fileSyncContentHash } from './file-sync-proof'
import { replaceSyncSnapshot } from './guarded-local-write'

export type MergePlan = {
  scope: string
  key: string
  path: string
  baseVersion: string
  remoteVersion: string
  base: string
  local: string
  remote: string
  result: string
}
export type MergeSide = 'base' | 'local' | 'remote' | 'result'
export type MergeStatus = 'pending' | 'confirmed' | 'automatic' | 'review'
export type MergeFile = { scope: string; name: string; at: number; hash: string; status: MergeStatus }
const fs = { baseDir: BaseDirectory.AppData }
const digest = /^[a-f0-9]{64}$/
const pattern = /^(\d{13})-([a-f0-9]{64})\.(pending|confirmed|automatic|review)$/
const maxBytes = 3 * 1024 * 1024
const active = new Set<string>()

function directory(scope: string) {
  if (!digest.test(scope)) throw new Error('Invalid merge scope')
  return 'sync-note-merges/v1/' + scope
}

export async function mergeFiles(scope: string) {
  const dir = directory(scope)
  const files: MergeFile[] = []
  if (!await exists(dir, fs)) return files
  for (const entry of await readDir(dir, fs)) {
    const match = pattern.exec(entry.name)
    if (!match || entry.isSymlink || !entry.isFile) continue
    files.push({ scope, name: entry.name, at: Number(match[1]), hash: match[2], status: match[3] as MergeStatus })
  }
  return files.sort((a, b) => b.at - a.at)
}

export async function readMergeFile(file: MergeFile) {
  const match = pattern.exec(file.name)
  if (!match || match[2] !== file.hash || match[3] !== file.status) throw new Error('Invalid merge filename')
  const target = directory(file.scope) + '/' + file.name
  const info = await lstat(target, fs)
  if (info.isSymlink || !info.isFile || info.size > maxBytes) throw new Error('Invalid merge file')
  const bytes = await readFile(target, fs)
  if (await fileSyncContentHash(bytes) !== file.hash) throw new Error('Invalid merge checksum')
  const data: MergePlan & { automatic: boolean } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!data || data.scope !== file.scope || !digest.test(data.key) || !validSyncPath(data.path)
    || !/\.md$/i.test(data.path) || typeof data.automatic !== 'boolean'
    || ![data.base, data.local, data.remote, data.result, data.baseVersion, data.remoteVersion]
      .every(value => typeof value === 'string' && !!value)) throw new Error('Invalid merge data')
  return data
}

// Never prune an in-flight bundle. One native, checksummed, create-only write
// pins all originals even when the normal baseline cache rotates immediately.
export async function beginMerge(plan: MergePlan, automatic: boolean, current: () => boolean) {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...plan, automatic }))
  if (bytes.length > maxBytes || !current() || active.has(plan.key)) throw new Error('SYNC_LOCAL_BUSY')
  active.add(plan.key)
  try {
    const hash = await fileSyncContentHash(bytes)
    const at = Date.now()
    const file: MergeFile = { scope: plan.scope, name: at + '-' + hash + '.pending', at, hash, status: 'pending' }
    const target = directory(plan.scope) + '/' + file.name
    await replaceSyncSnapshot(await appDataDir(), target, null, bytes, current)
    await readMergeFile(file)
    return file
  } catch (error) {
    active.delete(plan.key)
    throw error
  }
}

export function mergeInProgress(key: string) {
  return active.has(key)
}

export function releaseMerge(key: string) {
  active.delete(key)
}

export async function finishMerge(file: MergeFile, status: Exclude<MergeStatus, 'pending'>) {
  if (file.status !== 'pending') throw new Error('Invalid merge state')
  await readMergeFile(file)
  const dir = directory(file.scope)
  await rename(dir + '/' + file.name, dir + '/' + file.name.replace(/pending$/, status),
    { oldPathBaseDir: fs.baseDir, newPathBaseDir: fs.baseDir })
  // Keep the most recent 32 completed or superseded operations per target.
  const files = await mergeFiles(file.scope)
  for (const old of files.filter(entry => entry.status !== 'pending').slice(32)) {
    await remove(dir + '/' + old.name, fs).catch(() => {})
  }
}
