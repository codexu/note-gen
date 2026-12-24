import { BaseDirectory, exists, lstat, mkdir, readDir, readFile, readTextFile, remove, writeFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { Store } from '@tauri-apps/plugin-store'
import useSettingStore from '@/stores/setting'
import { useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import { captureFileSyncWorkspaceGuard, fileSyncContentHash, getFileSyncProof, getFileSyncProofKey } from './file-sync-proof'
import { sameFileBytes, syncContentBytes } from './file-content'
import { mergeFiles, readMergeFile, type MergeFile, type MergeSide } from './note-merge-journal'
import { replaceSyncSnapshot } from './guarded-local-write'

// Disposable baselines and recovery copies have separate budgets. Neither
// participates in synchronization, version decisions or deletion detection.
const maxCopies = 512
export const maxCopyBytes = 128 * 1024 ** 2
const root = 'sync-note-recovery/v1'
const fs = { baseDir: BaseDirectory.AppData }
const digest = /^[a-f0-9]{64}$/
const pattern = /^(\d+)-(base|local|remote)-([a-f0-9]{64})-([a-f0-9]{64})-(\d+)\.md$/
type Kind = 'base' | 'local' | 'remote'
type Entry = { name: string; key: string; hash: string; at: number; kind: Kind; size: number }
export type NoteRecovery = { path: string; scope: string } & (
  | (Entry & { merge?: never })
  | { merge: MergeFile; kind: MergeSide; at: number; key: string; name: string }
)
let tail: Promise<void> = Promise.resolve()
let inventory: { scope: string; files: Entry[] } | undefined

function serial<T>(action: () => Promise<T>) {
  const result = tail.then(action)
  tail = result.then(() => {}, () => {})
  return result
}

function parseEntry(name: string): Entry | null {
  const match = pattern.exec(name)
  if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[5]))) return null
  return { name, at: Number(match[1]), kind: match[2] as Kind, key: match[3], hash: match[4], size: Number(match[5]) }
}

// Keep large binary copies outside the older client's 128 MiB pruning pass.
// Use the same scoped filenames and labels. Older clients skip subdirectories.
async function attachmentEntries(scope: string) {
  if (!digest.test(scope)) throw new Error('Invalid recovery scope')
  const dir = `${root}/${scope}/attachments`
  const result: Entry[] = []
  if (!await exists(dir, fs)) return result
  const directory = await lstat(dir, fs)
  if (directory.isSymlink || !directory.isDirectory) throw new Error('Invalid attachment recovery directory')
  for (const file of await readDir(dir, fs)) {
    const entry = file.isFile && !file.isSymlink && parseEntry(file.name)
    if (entry && entry.kind === 'local') result.push({ ...entry, name: 'attachments/' + file.name })
  }
  return result
}

export function keepAttachmentSnapshot(
  workspaceRoot: string, scope: string, path: string, key: string, hash: string, size: number, current: () => boolean,
) {
  return serial(async () => {
    if (!digest.test(hash) || !Number.isSafeInteger(size) || size < 0
      || !await matchesScope(scope, path, key) || !current()) throw new Error('SYNC_SWITCH_STALE')
    const files = await attachmentEntries(scope)
    const previous = files.find(file => file.key === key && file.hash === hash && file.size === size)
    const recoveryName = previous?.name.slice('attachments/'.length) ?? `${Date.now()}-local-${key}-${hash}-${size}.md`
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    await invoke('copy_sync_attachment', { workspaceRoot, relativePath: path, recoveryScope: scope, recoveryName, restoreTo: null })
    if (!current()) throw new Error('SYNC_SWITCH_STALE')
    return 'attachments/' + recoveryName
  })
}

async function entries(scope: string) {
  if (!digest.test(scope)) throw new Error('Invalid recovery scope')
  if (inventory?.scope === scope) return inventory.files
  const dir = `${root}/${scope}`
  const files: Entry[] = []
  if (await exists(dir, fs)) {
    for (const file of await readDir(dir, fs)) {
      const entry = file.isFile && !file.isSymlink && parseEntry(file.name)
      if (entry) files.push(entry)
    }
  }
  files.sort((a, b) => b.at - a.at)
  inventory = { scope, files }
  return files
}

async function verifiedBytes(scope: string, entry: Entry) {
  const file = `${root}/${scope}/${entry.name}`
  const info = await lstat(file, fs)
  if (info.isSymlink || !info.isFile || info.size !== entry.size || info.size > 128 * 1024 ** 2) {
    throw new Error('Invalid recovery file')
  }
  const bytes = await readFile(file, fs)
  if (await fileSyncContentHash(bytes) !== entry.hash) throw new Error('Invalid recovery content')
  return bytes
}

async function prune(scope: string, files: Entry[]) {
  const seen = new Set<string>()
  const retained: Entry[] = []
  const removed = new Set<string>()
  let bases = 0, copies = 0, baseBytes = 0, copyBytes = 0
  for (const file of files) {
    const base = file.kind === 'base'
    const keep = base
      ? !seen.has(file.key) && bases < 512 && baseBytes + file.size <= 64 * 1024 ** 2
      : copies < maxCopies && copyBytes + file.size <= maxCopyBytes
    if (keep) {
      if (base) { seen.add(file.key); bases++; baseBytes += file.size }
      else { copies++; copyBytes += file.size }
      retained.push(file)
    } else {
      await remove(`${root}/${scope}/${file.name}`, fs).catch(() => {})
      removed.add(file.key)
    }
  }
  inventory = { scope, files: retained }
  for (const key of removed) {
    if (!retained.some(file => file.key === key)) await remove(`${root}/${scope}/${key}.txt`, fs).catch(() => {})
  }
}

async function matchesScope(scope: string, path: string, key: string) {
  const platform = useSettingStore.getState().primaryBackupMethod
  return validSyncPath(path) && digest.test(scope) && digest.test(key)
    && scope === await getFileSyncProofKey('', platform) && key === await getFileSyncProofKey(path, platform)
    && platform === useSettingStore.getState().primaryBackupMethod
}

// Required before replacing different bytes. A cache miss can be ignored,
// a failed pre-write backup cannot.
export function keepNoteSnapshot(
  path: string, key: string, content: string | Uint8Array, kind: Kind, current: () => boolean, fillOnly = false, preserveCopies = false,
) {
  const workspace = captureFileSyncWorkspaceGuard()
  const platform = useSettingStore.getState().primaryBackupMethod
  return serial(async () => {
    // Keep the existing byte snapshot and original path label for attachments.
    // Only a guarded incoming deletion may add a non-note recovery copy.
    if (!/\.md$/i.test(path) && !(kind === 'local' && preserveCopies && content instanceof Uint8Array)) return
    const scope = await getFileSyncProofKey('', platform)
    if (!scope || !await matchesScope(scope, path, key) || !workspace() || !current()) throw new Error('SYNC_SWITCH_STALE')
    const bytes = syncContentBytes(content)
    if (bytes.length > (kind === 'base' ? 64 : 128) * 1024 ** 2) throw new Error('Note exceeds local recovery budget')
    const hash = await fileSyncContentHash(bytes)
    const dir = `${root}/${scope}`
    const files = await entries(scope)
    if (fillOnly && kind === 'base') {
      const bases = files.filter(file => file.kind === 'base' && file.key !== key)
      if (bases.length >= 512 || bases.reduce((n, file) => n + file.size, bytes.length) > 64 * 1024 ** 2) return
    }
    const previous = files.find(file => file.key === key && file.kind === kind && file.hash === hash)
    if (preserveCopies) {
      // A large incoming removal must not evict earlier recovery copies
      // in the same batch. Leave the source in place when the budget is full.
      const copies = files.filter(file => file.kind !== 'base' && file !== previous)
      if (copies.length >= maxCopies || copies.reduce((sum, file) => sum + file.size, bytes.length) > maxCopyBytes) return
    }
    await mkdir(dir, { ...fs, recursive: true })
    const label = `${dir}/${key}.txt`
    if (!await exists(label, fs)) await writeTextFile(label, path, { ...fs, createNew: true })
    const info = await lstat(label, fs)
    if (info.isSymlink || !info.isFile || info.size > 16_384 || await readTextFile(label, fs) !== path) throw new Error('Invalid recovery path')
    if (previous) {
      const saved = await verifiedBytes(scope, previous).catch(() => null)
      if (saved && sameFileBytes(bytes, saved)) return previous.name
    }
    if (!workspace() || !current()) throw new Error('SYNC_SWITCH_STALE')
    const at = Math.max(Date.now(), (files[0]?.at ?? 0) + 1)
    const entry = parseEntry(`${at}-${kind}-${key}-${hash}-${bytes.length}.md`)
    if (!entry) throw new Error('Invalid recovery entry')
    const target = `${dir}/${entry.name}`
    await writeFile(target, bytes, { ...fs, createNew: true })
    try {
      await verifiedBytes(scope, entry)
    } catch (error) {
      await remove(target, fs).catch(() => {})
      throw error
    }
    if (previous) {
      files.splice(files.indexOf(previous), 1)
      await remove(`${dir}/${previous.name}`, fs).catch(() => {})
    }
    files.unshift(entry)
    await prune(scope, files)
    return entry.name
  })
}

// Old clients have only a receipt. Never manufacture a base from edited text.
export async function cacheAcceptedNote(path: string, key: string, bytes: string | Uint8Array, current: () => boolean) {
  if (!/\.md$/i.test(path) || !current()) return
  const proof = await getFileSyncProof(key)
  if (!proof?.version || proof.hash !== await fileSyncContentHash(bytes) || !current()) return
  await keepNoteSnapshot(path, key, bytes, 'base', current)
}

export async function readAcceptedNote(scope: string, key: string, hash: string) {
  return serial(async () => {
    const file = (await entries(scope)).find(item => item.kind === 'base' && item.key === key && item.hash === hash)
    return file ? await verifiedBytes(scope, file).catch(() => null) : null
  })
}

export async function listNoteRecovery(scope: string, limit: number) {
  return serial(async () => {
    inventory = undefined
    const files = [...await entries(scope), ...await attachmentEntries(scope)].sort((a, b) => b.at - a.at)
    const labels = new Map<string, string>()
    const result: NoteRecovery[] = []
    for (const file of files) {
      if (result.length > limit) break
      const labelKey = (file.name.startsWith('attachments/') ? 'attachments/' : '') + file.key
      if (!labels.has(labelKey)) {
        const label = `${root}/${scope}/${labelKey}.txt`
        const info = await lstat(label, fs).catch(() => null)
        const path = info?.isFile && !info.isSymlink && info.size < 16_384
          ? await readTextFile(label, fs).catch(() => '') : ''
        labels.set(labelKey, path)
      }
      const path = labels.get(labelKey)!
      if (path && validSyncPath(path) && (file.kind === 'local' || /\.md$/i.test(path))) result.push({ ...file, scope, path })
    }
    for (const merge of await mergeFiles(scope)) {
      if (result.length > limit && merge.at < result[limit].at) break
      const plan = await readMergeFile(merge).catch(() => null)
      if (!plan) continue
      for (const kind of ['result', 'local', 'remote', 'base'] as const) {
        result.push({ path: plan.path, scope, key: plan.key, merge, kind, at: merge.at, name: merge.name + '-' + kind })
      }
      result.sort((a, b) => b.at - a.at)
    }
    return result.slice(0, limit + 1)
  })
}

export async function readNoteRecovery(item: NoteRecovery) {
  if (item.merge) {
    const plan = await readMergeFile(item.merge)
    if (plan.scope !== item.scope || plan.path !== item.path || plan.key !== item.key
      || !await matchesScope(item.scope, item.path, item.key)) throw new Error('SYNC_SWITCH_STALE')
    return syncContentBytes(plan[item.kind])
  }
  const file = parseEntry(item.name)
  if (!file || file.key !== item.key || file.hash !== item.hash || !await matchesScope(item.scope, item.path, item.key)) {
    throw new Error('SYNC_SWITCH_STALE')
  }
  return verifiedBytes(item.scope, file)
}

// Restoration never replaces the original or acknowledges a sync. Keep
// relative references working by placing the copy alongside the note.
export async function restoreNoteCopy(item: NoteRecovery, label: string) {
  const workspace = captureFileSyncWorkspaceGuard()
  const current = () => workspace() && useSyncActivity.getState().scope === item.scope
  const { getCurrentEditorWorkspaceRoot } = await import('@/lib/editor-deactivation')
  const { default: articles } = await import('@/stores/article')
  const parent = item.path.slice(0, item.path.lastIndexOf('/') + 1)
  const filename = item.path.slice(parent.length)
  const dot = filename.lastIndexOf('.')
  const extension = dot > 0 ? filename.slice(dot) : ''
  const name = Array.from(filename.slice(0, filename.length - extension.length)).slice(0, 42).join('')
  const path = parent + name + ' (' + label + ' ' + crypto.randomUUID().slice(0, 8) + ')' + extension
  const workspaceRoot = await getCurrentEditorWorkspaceRoot()
  if (!validSyncPath(path) || !current() || await (await Store.load('store.json')).get('platformSwitchRecovery')) {
    throw new Error('SYNC_SWITCH_STALE')
  }
  if (!item.merge && item.name.startsWith('attachments/')) {
    const recoveryName = item.name.slice('attachments/'.length)
    const file = parseEntry(recoveryName)
    if (!file || file.kind !== 'local' || file.key !== item.key || file.hash !== item.hash
      || !await matchesScope(item.scope, item.path, item.key) || !current()) throw new Error('SYNC_SWITCH_STALE')
    await invoke('copy_sync_attachment', {
      workspaceRoot, relativePath: item.path, recoveryScope: item.scope, recoveryName, restoreTo: path,
    })
  } else {
    const bytes = await readNoteRecovery(item)
    if (!current() || await (await Store.load('store.json')).get('platformSwitchRecovery')) throw new Error('SYNC_SWITCH_STALE')
    await replaceSyncSnapshot(workspaceRoot, path, null, bytes, current)
  }
  if (current()) await articles.getState().loadFileTree({ skipRemoteSync: true })
  return path
}
