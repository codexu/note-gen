import { Store } from '@tauri-apps/plugin-store'
import emitter from '@/lib/emitter'
import { isWikiFolderPath } from '@/lib/wiki/path'
import { dismissTransfer, updateTransfer, useSyncActivity, validSyncPath, type SyncItem } from '@/stores/sync-activity'
import type { SyncPlatform } from '@/types/sync'
import type { CommitHint, RemoteDirectoryEntry } from './directory-listing'
import { fileSyncContentHash } from './file-sync-proof'
import { hasInvalidFileNameChars } from './filename-utils'
import { isMissingMovePath } from './move-content'
import { normalizeRemoteVersion } from './remote-content-cache'
import type { RemoteLibraryFile } from './remote-library'
import { estimateProgress } from './sync-progress'
import { syncMetadataKey, type getCurrentSyncContext } from './sync-context'

type Context = Awaited<ReturnType<typeof getCurrentSyncContext>>
type Directory = { version: string; due: number; added: boolean }
type CachedDirectory = {
  path: string
  version: string
  complete: boolean
  added: boolean
  // Missing means never listed. An empty array means a successful empty listing.
  notes?: [string, string][]
}
type Changes = {
  removed: [string, string][]; added: [string, string][]; protected: string[]
  folders?: { removed: [string, string][]; added: string[] }
}
type Inventory = { format: 1; directories: CachedDirectory[]; checksum: string; changes?: Changes }
const inventoryFile = 'sync_remote_inventory.json'

function treeVersion(value: string) {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) && !/^0+$/.test(value)
}

function parentPath(path: string) {
  return path.substring(0, path.lastIndexOf('/'))
}

function parentFolders(paths: Iterable<string>) {
  const result = new Set<string>()
  for (const path of paths) {
    for (let parent = parentPath(path); parent && !result.has(parent); parent = parentPath(parent)) result.add(parent)
  }
  return result
}

function noteVersion(provider: string, file: RemoteLibraryFile) {
  // The file tree falls back to the filename for WebDAV without an ETag.
  const sha = provider === 'webdav' && file.sha === file.path.slice(file.path.lastIndexOf('/') + 1) ? '' : file.sha
  const version = normalizeRemoteVersion(sha)
  if (version) return { version, observed: version }
  // Switch inventories use ISO dates, the cloud-folder browser uses milliseconds.
  const modified = provider === 'cloudFolder' && file.modifiedAt && !/^\d+$/.test(file.modifiedAt)
    ? String(Date.parse(file.modifiedAt)) : file.modifiedAt
  return { version, observed: JSON.stringify([sha, modified, file.size]) }
}

function inventoryChecksum(scope: string, directories: CachedDirectory[], changes?: Changes) {
  // Store may reorder object keys. Bind a stable representation to this target
  // so a partial or misplaced cache cannot make old notes look newly added.
  return fileSyncContentHash(JSON.stringify([scope, directories.map(row => [
    row.path, row.version, row.complete, row.added, row.notes,
  ]), ...(changes ? [changes.removed, changes.added, changes.protected] : []),
  ...(changes?.folders ? [changes.folders.removed, changes.folders.added] : [])]))
}

async function writeInventory(scope: string, directories: CachedDirectory[], isCurrent: () => boolean, changes?: Changes) {
  const checksum = await inventoryChecksum(scope, directories, changes)
  const store = await Store.load(inventoryFile)
  if (!isCurrent()) return false
  await store.set(scope, { format: 1, directories, checksum, changes } satisfies Inventory)
  await store.save()
  return true
}

function watchable(path: string) {
  return validSyncPath(path) && !hasInvalidFileNameChars(path) && !isWikiFolderPath(path)
    && !path.split('/').some(part => part.trim() !== part || part.endsWith('.') || part.toLowerCase() === 'skills')
}

// Listings only schedule fresh comparisons. They are never write receipts.
export class RemoteNoteWatch {
  private directories = new Map<string, Directory>()
  private listings = new Map<string, Map<string, string | null>>()
  private dirty = false
  private savedUpdates?: ReadonlyMap<string, string>
  private removed = new Map<string, string>()
  private added = new Map<string, string>()
  private protectedPaths = new Set<string>()
  private removedFolders = new Map<string, string>()
  private addedFolders = new Set<string>()
  private flatFolders?: Set<string>
  // Pending folder names already survive restarts. Keep attachment paths in
  // memory only and rediscover them from those folders after interruption.
  private reviewedFolders = new Set<string>()
  private retry = new Map<string, { attempts: number; due: number }>()
  private reviewRecovery = true
  private recentFolders = new Map<string, number>()
  private deletionCandidates = new Set<string>()
  private requireFreshListing = false
  private attachments = new Set<string>()
  private reusable = new Map<string, RemoteDirectoryEntry[]>()
  private incomplete = new Set<string>()
  private newNotes = new Map<string, { version: string; transfer?: SyncItem }>()
  private sawRoot = false
  private skippedTree = false
  private observedHead?: string
  private hint?: CommitHint
  private visibleDirectory?: string
  private listed = new Set<string>()
  private reviewedReceipts = false
  private listedHead?: string
  private listedAt = 0
  private dataTree?: string
  private probeAfter = 0
  private changed = false
  private deferredSince = 0
  private revisitConflicts = true
  private advanced = false

  private constructor(readonly scope: string) {}

  static async seed(
    scope: string, provider: string, versions: ReadonlyMap<string, string>, files: readonly RemoteLibraryFile[],
  ) {
    const flat = provider === 's3' || provider === 'cloudFolder'
    if (!flat && !versions.has('')) return
    const rows = new Map<string, CachedDirectory>()
    rows.set('', { path: '', version: '', complete: false, added: false, notes: [] })
    for (const [path, sha] of versions) {
      if (!path || !watchable(path)) continue
      const version = treeVersion(sha) ? sha : ''
      rows.set(path, { path, version, complete: !!version, added: false, notes: [] })
    }
    for (const file of files) {
      if (!/\.md$/i.test(file.path) || !watchable(file.path)) continue
      const row = rows.get(flat ? '' : parentPath(file.path))
      if (!row) return
      row.notes?.push([file.path, noteVersion(provider, file).observed])
    }
    await writeInventory(scope, [...rows.values()], () => true)
  }

  static async load(scope: string) {
    const watch = new RemoteNoteWatch(scope)
    try {
      const store = await Store.load(inventoryFile)
      const data = await store.get<Inventory>(scope)
      if (data?.format === 1 && Array.isArray(data.directories)
        && data.checksum === await inventoryChecksum(scope, data.directories, data.changes) && watch.restore(data)) return watch
    } catch { /* An unavailable cache must not block synchronization. */ }
    return new RemoteNoteWatch(scope)
  }

  private restore(data: Inventory) {
    for (const { path, version, complete, added, notes } of data.directories) {
      if (typeof path !== 'string' || (path && !watchable(path)) || this.directories.has(path) || this.listings.has(path)
        || typeof version !== 'string' || (version && !treeVersion(version))
        || typeof complete !== 'boolean' || typeof added !== 'boolean'
        || (complete && (!version || !notes)) || (added && notes !== undefined)) return false
      if (path) this.directories.set(path, { version, due: complete ? Infinity : 0, added })
      if (path && !complete) this.incomplete.add(path)
      if (notes === undefined) continue
      if (!Array.isArray(notes)) return false
      const listing = new Map<string, string | null>()
      for (const item of notes) {
        if (!Array.isArray(item) || item.length !== 2) return false
        const [name, observed] = item
        if (!watchable(name) || !/\.md$/i.test(name) || typeof observed !== 'string'
          || (path && parentPath(name) !== path) || (complete && !observed) || listing.has(name)) return false
        listing.set(name, observed)
      }
      this.listings.set(path, listing)
    }
    // Only accept directories reachable through previously listed parents.
    if (!this.listings.has('')) return false
    for (const path of this.directories.keys()) {
      const parent = this.listings.get(parentPath(path))
      if (!parent || parent.has(path)) return false
      parent.set(path, null)
    }
    if (data.changes) {
      for (const name of ['removed', 'added'] as const) {
        for (const [path, version] of data.changes[name]) {
          if (!watchable(path) || !/\.md$/i.test(path) || !version || typeof version !== 'string'
            || this.removed.has(path) || this.added.has(path)) return false
          this[name].set(path, version)
        }
      }
      for (const path of data.changes.protected) {
        if (!this.removed.has(path)) return false
        this.protectedPaths.add(path)
      }
      for (const [path, sha] of data.changes.folders?.removed ?? []) {
        if (!watchable(path) || typeof sha !== 'string' || (sha && !treeVersion(sha))) return false
        this.removedFolders.set(path, sha)
      }
      for (const path of data.changes.folders?.added ?? []) {
        if (!watchable(path) || this.removedFolders.has(path)) return false
        this.addedFolders.add(path)
      }
    }
    this.revisitConflicts = true
    return true
  }

  private publishPending(completed = 0) {
    const { scope, pathProgress } = useSyncActivity.getState()
    if (scope !== this.scope) return
    const { files } = useSyncActivity.getState()
    let pending = this.removed.size + this.attachments.size
      + Math.max(0, this.removedFolders.size - this.reviewedFolders.size)
    // Conflicts (including snoozed ones) have their own status, not ongoing I/O.
    for (const path of this.retry.keys()) {
      const item = files.get(path)
      if (item?.action === 'check' && item.phase === 'conflict' &&
        (this.attachments.has(path) || (this.removedFolders.has(path) && !this.reviewedFolders.has(path)))) pending--
    }
    if (!pending && !pathProgress) return
    const current = (pathProgress?.current ?? 0) + completed
    const total = current + pending
    if (pathProgress && current === pathProgress.current && total === pathProgress.total) return
    useSyncActivity.setState({ pathProgress: pending ? {
      current, total, estimate: estimateProgress(pathProgress?.estimate ?? null, { current, total }),
    } : null })
  }

  async save(isCurrent: () => boolean) {
    const { scope, files } = useSyncActivity.getState()
    if (scope !== this.scope || !this.listings.has('') || !isCurrent()) return
    // A new parent can be listed a slice before the old one. Let the
    // comparison finish first, but don't starve new notes on a failed scan.
    if (this.newNotes.size && this.incomplete.size) this.deferredSince ||= Date.now()
    if (this.newNotes.size && (!this.incomplete.size || Date.now() - this.deferredSince >= 30_000)) {
      const existing = useSyncActivity.getState().remoteUpdates
      let updates: Map<string, string> | undefined
      for (const [path, hint] of this.newNotes) {
        const item = files.get(path)
        // A second save can arrive while the previous revision is downloading.
        // Its completion clears ordinary hints, so publish this one afterwards.
        if (item?.action === 'pull' && item.phase === 'syncing') continue
        this.newNotes.delete(path)
        if (this.removed.has(path) || existing.get(path) === hint.version) continue
        if (item === hint.transfer || (item?.action === 'pull' && item.phase === 'synced')) {
          updates ??= new Map(existing)
          updates.set(path, hint.version)
        }
      }
      if (updates) useSyncActivity.setState({ remoteUpdates: updates })
    }
    if (!this.newNotes.size) this.deferredSince = 0
    const { remoteUpdates } = useSyncActivity.getState()
    if (!this.dirty && (!this.savedUpdates || this.savedUpdates === remoteUpdates)) return
    const directories: CachedDirectory[] = []
    const pendingNotes = new Map(this.added)
    const snapshot = (path: string, directory?: Directory) => {
      const listing = this.listings.get(path)
      const notes: [string, string][] | undefined = listing ? [] : undefined
      let complete = directory?.due === Infinity
      for (const [name, version] of listing ?? []) {
        if (version === null) continue
        const transfer = files.get(name)
        // An exit between discovery and download must not acknowledge the note.
        // Re-list its parent on restart before publishing any hint.
        if (!version || this.newNotes.has(name) || remoteUpdates.has(name) || (transfer?.action === 'pull' && transfer.phase === 'syncing')) {
          notes?.push([name, ''])
          if (version) pendingNotes.set(name, version)
          complete = false
        } else notes?.push([name, version])
      }
      directories.push({ path, version: directory?.version ?? '', added: !!directory?.added, complete, notes })
    }
    snapshot('')
    for (const [path, directory] of this.directories) snapshot(path, directory)
    try {
      const folders = this.removedFolders.size || this.addedFolders.size
        ? { removed: [...this.removedFolders], added: [...this.addedFolders] } : undefined
      const changes = this.removed.size || pendingNotes.size || folders
        ? { removed: [...this.removed], added: [...pendingNotes], protected: [...this.protectedPaths], folders } : undefined
      if (!await writeInventory(scope, directories, isCurrent, changes)) return
      this.savedUpdates = remoteUpdates
      this.dirty = false
    } catch { /* Keep the in-memory inventory and retry on the next pass. */ }
  }

  nextDirectory(context: Context, accepted: Record<string, string>) {
    for (const [path, directory] of this.directories) {
      if (directory.due > Date.now()) continue
      // A Git tree is immutable. Rebase its already complete listing under
      // the new name without fetching the same subtree again.
      const cached = directory.added && this.reusable.get(directory.version)
      if (cached && useSyncActivity.getState().scope === this.scope) {
        this.observe(path, cached.map(entry => ({ ...entry, path: path + '/' + entry.name })), context, accepted)
        continue
      }
      // Rotate even on error so one unavailable directory cannot starve others.
      this.directories.delete(path)
      this.incomplete.add(path)
      // A foreground transition can interrupt the read before observe().
      // Only a successful listing earns the normal polling interval.
      directory.due = Date.now() + 2_000
      this.directories.set(path, directory)
      return path
    }
  }

  get directoriesDue() {
    const now = Date.now()
    for (const directory of this.directories.values()) if (directory.due <= now) return true
    return false
  }

  get checked() { return this.sawRoot || this.skippedTree }
  get probeRevision() { return this.observedHead }
  get detectedChange() { return this.changed }
  get dataRevision() { return this.dataTree ?? '' }
  get complete() { return this.checked && !this.incomplete.size }
  get requestedDirectory() { return this.visibleDirectory }
  hasListed(path: string) { return this.listed.has(path) }
  hasDirectory(path: string) { return this.directories.has(path) }

  coversNote(path: string) {
    return this.complete && !!(this.listings.get(parentPath(path))?.get(path) || this.listings.get('')?.get(path))
  }

  nextVisibleDirectory() {
    const target = this.visibleDirectory
    if (!target) return
    let path = ''
    for (const segment of target.split('/')) {
      path = path ? path + '/' + segment : segment
      if (!this.directories.has(path)) return
      if (!this.listed.has(path)) return path
    }
  }

  requestDeletionReview() {
    this.requireFreshListing = true
    this.revisitConflicts = true
    this.listedHead = undefined
  }

  async canSkipTree(probe: (previous?: CommitHint) => Promise<CommitHint | null>) {
    if (this.visibleDirectory !== undefined) return false
    if (this.reviewRecovery || this.hasPendingPaths || this.incomplete.size || this.directoriesDue || Date.now() < this.probeAfter) return false
    const result = await probe(this.hint)
    this.hint = result ?? undefined
    const head = result?.sha
    if (!head || !treeVersion(head)) {
      this.probeAfter = Date.now() + 60_000
      return false
    }
    this.observedHead = head
    this.changed = !!this.listedHead && head !== this.listedHead
    // Periodically read the root even if an intermediary serves an old head.
    // Skipping never sets sawRoot or authorizes a path change.
    const age = Date.now() - this.listedAt
    this.skippedTree = head === this.listedHead && age >= 0 && age < 300_000
    return this.skippedTree
  }

  get hasPendingPaths() {
    return this.removed.size > 0 || this.attachments.size > 0 || this.removedFolders.size > 0
  }

  awaitingPull(path: string) {
    return this.newNotes.has(path)
  }

  get continueBatch() {
    return this.advanced && this.hasPendingPaths
  }

  // Process another bounded slice of the same successful discovery. The
  // receiver still fetches fresh versions before changing any local paths.
  resumeBatch() {
    const age = Date.now() - this.listedAt
    if (!this.continueBatch || !this.sawRoot || this.incomplete.size || this.reviewRecovery
      || this.requireFreshListing || this.directoriesDue || age < 0 || age > 10_000) return false
    this.visibleDirectory = undefined
    this.listed.clear()
    this.advanced = false
    return true
  }

  beginPass(directory?: string) {
    this.requireFreshListing = false
    this.visibleDirectory = directory
    if (directory !== undefined) this.revisitConflicts = true
    this.listed.clear()
    this.sawRoot = false
    this.skippedTree = false
    this.observedHead = undefined
    this.changed = false
    this.advanced = false
    this.reusable.clear()
  }

  observeFlatFolders(paths: string[], context: Context, accepted: Record<string, string>) {
    const previous = this.listings.get('')
    const before = this.flatFolders ?? parentFolders(previous?.keys() ?? [])
    // Flat inventories historically kept only Markdown paths. After restart,
    // scoped receipts can identify other parent folders worth rechecking.
    // They never authorize deletion without this target's byte proof.
    if (!this.flatFolders && previous) {
      for (const [key, version] of Object.entries(accepted)) {
        if (!key.startsWith('[') || typeof version !== 'string' || !normalizeRemoteVersion(version)) continue
        let parts: unknown
        try { parts = JSON.parse(key) } catch { continue }
        if (!Array.isArray(parts) || typeof parts[3] !== 'string' || key !== syncMetadataKey(context, parts[3])
          || !watchable(parts[3]) || /\.md$/i.test(parts[3])) continue
        for (let path = parentPath(parts[3]); path && !before.has(path); path = parentPath(path)) before.add(path)
      }
    }
    const after = parentFolders(paths.map(path => path.replaceAll('\\', '/')))
    this.flatFolders = after
    for (const path of before) if (watchable(path) && !after.has(path)) {
      this.dirty = true
      this.removedFolders.set(path, '')
      this.addedFolders.delete(path)
    }
    for (const path of after) if (this.removedFolders.delete(path)) this.dirty = true
    if (previous) for (const path of after) {
      if (watchable(path) && !before.has(path)) {
        this.addedFolders.add(path)
        this.dirty = true
      }
    }
  }

  private missing(path: string, version: string, context: Context, accepted: Record<string, string>) {
    // A pending pull is stored with an empty listing version. The last
    // accepted bytes, not the pending remote revision, are the local base.
    // The path receiver still verifies the scoped proof and backs up the file.
    const receipt = accepted[syncMetadataKey(context, path)]
    const previous = version || (typeof receipt === 'string' && normalizeRemoteVersion(receipt)) || this.added.get(path)
    this.newNotes.delete(path)
    this.added.delete(path)
    if (previous) this.removed.set(path, previous)
  }

  private ready(path: string) {
    const state = useSyncActivity.getState()
    const item = state.files.get(path)
    if (item && state.deferred.has(item)) return false
    return this.visibleDirectory !== undefined || (this.retry.get(path)?.due ?? 0) <= Date.now()
  }

  private postpone(path: string, conflict = false) {
    const attempts = (this.retry.get(path)?.attempts ?? 0) + 1
    const delay = Math.min(300_000, 5_000 * 2 ** Math.min(attempts - 1, 6))
    this.retry.set(path, { attempts, due: Date.now() + delay })
    const item = useSyncActivity.getState().files.get(path)
    if ((conflict || attempts >= 4) && (!item || item.phase === 'synced')) {
      updateTransfer(path, 'check', 'conflict')
    }
  }

  private resolved(path: string) {
    this.retry.delete(path)
    const item = useSyncActivity.getState().files.get(path)
    if (item?.action === 'check' && item.phase === 'conflict') dismissTransfer(item)
  }

  // Old binary downloads can have only a path-bound byte proof, with no
  // entry in syncedFileShas. Inspect just the previously observed folders,
  // never recurse through the workspace or follow local symlinks.
  private async collectAttachments(platform: SyncPlatform, current: () => boolean) {
    if (!this.removedFolders.size) {
      for (const path of this.retry.keys()) this.resolved(path)
      this.attachments.clear()
      this.deletionCandidates.clear()
      this.reviewedFolders.clear()
      return
    }
    const { readDir, lstat } = await import('@tauri-apps/plugin-fs')
    const { getFilePathOptions } = await import('@/lib/workspace')
    const { isSafeWorkspaceFile } = await import('./static-asset-sync-queue')
    const fold = (path: string) => path.normalize('NFC').toLowerCase()
    const git = ['github', 'gitee', 'gitea', 'gitlab'].includes(platform)
    const present = new Set(Array.from(this.flatFolders ?? this.directories.keys(), fold))
    const eligible = (folder: string) => {
      if (!this.removedFolders.has(folder)) return false
      for (let path = folder; path && this.removedFolders.has(path); path = parentPath(path)) {
        const tree = this.removedFolders.get(path)
        // A case-only rename can be handled by an exclusive whole-tree
        // move. Never turn a surviving alias into an attachment deletion.
        if (present.has(fold(path)) && !this.addedFolders.size) return false
        if (git && !tree && !this.addedFolders.size) return false
      }
      return true
    }
    for (const path of this.retry.keys()) {
      if (!this.removedFolders.has(path) && !eligible(parentPath(path))) this.resolved(path)
    }
    for (const path of this.attachments) if (!eligible(parentPath(path))) this.attachments.delete(path)
    for (const path of this.reviewedFolders) if (!this.removedFolders.has(path)) this.reviewedFolders.delete(path)
    let reads = 0
    for (const folder of this.removedFolders.keys()) {
      if (this.reviewedFolders.has(folder) || !this.ready(folder)) continue
      if (!current() || reads >= 12) return
      if (eligible(folder)) {
        reads++
        let checkingExistence = false
        try {
          const options = await getFilePathOptions(folder)
          checkingExistence = true
          const info = await lstat(options.path, { baseDir: options.baseDir })
          checkingExistence = false
          if (info.isDirectory && !info.isSymlink) {
            if (!await isSafeWorkspaceFile(folder, { directory: true })) throw new Error('SYNC_LOCAL_BUSY')
            const entries = await readDir(options.path, { baseDir: options.baseDir })
            if (!current()) return
            for (const entry of entries) {
              if (!entry.isFile || entry.isSymlink || entry.name.includes('/') || /\.md$/i.test(entry.name)) continue
              const path = folder + '/' + entry.name
              if (watchable(path)) this.attachments.add(path)
            }
          }
        } catch (error) {
          if (!current()) return
          // Only a confirmed missing directory is already complete. A read
          // failure must not consume the persisted folder candidate.
          if (!checkingExistence || !isMissingMovePath(error)) {
            this.postpone(folder)
            continue
          }
        }
      }
      this.resolved(folder)
      this.reviewedFolders.add(folder)
    }
  }

  async reconcile(platform: SyncPlatform, current: () => boolean) {
    // Wait for all changed subtrees, even when the walk spans multiple polls.
    if (!this.sawRoot || this.incomplete.size || !current() || platform === 'local' || platform === 'selfHosted') return
    const { recoverReceivedMove, needsMoveRecovery } = await import('./received-move-recovery')
    if (this.reviewRecovery || needsMoveRecovery(this.scope)) {
      this.reviewRecovery = true
      const recovered = await recoverReceivedMove(this.scope, platform, current)
      if (!current() || needsMoveRecovery(this.scope)) return
      if (recovered.length) {
        const state = useSyncActivity.getState()
        if (state.scope !== this.scope) return
        const updates = new Map(state.remoteUpdates)
        for (const { source, target, before, version } of recovered) {
          // Consume only the recovered revision. A subsequent remote edit
          // may already have scheduled another pull at the same path.
          if (normalizeRemoteVersion(this.removed.get(source)) === normalizeRemoteVersion(before)) {
            this.removed.delete(source)
            this.protectedPaths.delete(source)
          }
          this.resolved(source)
          this.attachments.delete(source)
          this.deletionCandidates.delete(source)
          const accepted = normalizeRemoteVersion(version)
          if (normalizeRemoteVersion(this.added.get(target)) === accepted) this.added.delete(target)
          if (normalizeRemoteVersion(this.newNotes.get(target)?.version) === accepted) this.newNotes.delete(target)
          if (normalizeRemoteVersion(updates.get(target)) === accepted) updates.delete(target)
        }
        if (updates.size !== state.remoteUpdates.size && useSyncActivity.getState().remoteUpdates === state.remoteUpdates) {
          useSyncActivity.setState({ remoteUpdates: updates })
        }
        this.dirty = true
      }
      this.reviewRecovery = false
    }
    // S3 publishes copies before retiring the originals. Retain additions
    // across polls (and via the existing inventory across a restart).
    if (platform === 's3') {
      const now = Date.now()
      for (const path of this.addedFolders) {
        if (!this.recentFolders.has(path)) this.recentFolders.set(path, now)
        if (!this.flatFolders?.has(path) || (!this.removedFolders.size && now - this.recentFolders.get(path)! > 30 * 60_000)) {
          this.addedFolders.delete(path)
          this.dirty = true
        }
      }
      for (const path of this.recentFolders.keys()) if (!this.addedFolders.has(path)) this.recentFolders.delete(path)
    }
    const reviewed = this.reviewedFolders.size
    await this.collectAttachments(platform, current)
    if (!current()) return
    this.publishPending()
    this.advanced = this.reviewedFolders.size > reviewed
    if (this.removed.size || this.attachments.size) {
      const { reconcileRemoteNotePaths } = await import('./remote-note-paths')
      const protectedCount = this.protectedPaths.size
      const due = new Set([...this.attachments].filter(path => this.ready(path)))
      // Require a second complete S3 listing before interpreting a vanished
      // prefix as a deletion. An intervening addition may reveal a move.
      if (platform === 's3') {
        for (const path of this.deletionCandidates) if (!this.attachments.has(path)) this.deletionCandidates.delete(path)
        for (const path of due) if (!this.deletionCandidates.has(path)) {
          this.deletionCandidates.add(path)
          this.requireFreshListing = true
          due.delete(path)
          this.advanced = true
        }
      }
      if (!due.size && !this.removed.size) return
      const { settled, postponed, movedTargets, conflicts, retryable } = await reconcileRemoteNotePaths(
        this.scope, platform, this.removed, this.added, this.listings, this.protectedPaths, current,
        this.removedFolders, new Map([...this.addedFolders].map(path => [path, this.directories.get(path)?.version ?? ''])), due,
      )
      if (needsMoveRecovery(this.scope)) this.reviewRecovery = true
      if (useSyncActivity.getState().scope !== this.scope) return
      for (const path of conflicts) this.postpone(path, true)
      for (const path of retryable) this.postpone(path)
      if (movedTargets.length) {
        const state = useSyncActivity.getState()
        const updates = new Map(state.remoteUpdates)
        for (const path of movedTargets) {
          if (updates.get(path) === this.added.get(path)) updates.delete(path)
          this.newNotes.delete(path)
          this.added.delete(path)
        }
        if (state.scope === this.scope && updates.size !== state.remoteUpdates.size) {
          useSyncActivity.setState({ remoteUpdates: updates })
        }
      }
      for (const path of settled) {
        this.resolved(path)
        this.deletionCandidates.delete(path)
        this.removed.delete(path)
        this.attachments.delete(path)
        this.protectedPaths.delete(path)
      }
      // A note held open in the editor must not starve the rest of the batch.
      for (const path of postponed) {
        if (this.attachments.delete(path)) this.attachments.add(path)
        const version = this.removed.get(path)
        if (!version) continue
        this.removed.delete(path)
        this.removed.set(path, version)
      }
      this.advanced ||= settled.length > 0
      this.publishPending(settled.length)
      if (settled.length || protectedCount !== this.protectedPaths.size) this.dirty = true
    }
    if (!this.removed.size && !this.attachments.size && this.reviewedFolders.size === this.removedFolders.size
      && (this.added.size || this.removedFolders.size || this.addedFolders.size)) {
      const retain = platform === 's3' && !this.removedFolders.size
      this.reviewedFolders.clear()
      if (this.added.size || this.removedFolders.size || !retain) this.dirty = true
      this.added.clear()
      this.removedFolders.clear()
      if (!retain) this.addedFolders.clear()
    }
  }

  observe(
    parent: string, entries: Iterable<RemoteDirectoryEntry>, context: Context,
    accepted: Record<string, string>,
  ) {
    const state = useSyncActivity.getState()
    if (state.scope !== this.scope) return
    this.listed.add(parent)
    const previous = this.listings.get(parent)
    const directory = this.directories.get(parent)
    const next = new Map<string, string | null>()
    // Only a successfully read Git root can establish the absence of .data.
    let dataTree = !parent && ['github', 'gitee', 'gitea', 'gitlab'].includes(context.provider) ? 'absent' : ''
    let updates: Map<string, string> | undefined
    const forget = (path: string) => {
      this.newNotes.delete(path)
      if (!state.remoteUpdates.has(path)) return
      updates ??= new Map(state.remoteUpdates)
      updates.delete(path)
    }

    for (const entry of entries) {
      const { path } = entry
      if (!parent && path === '.data') dataTree = entry.type === 'dir' && treeVersion(entry.sha) ? entry.sha : ''
      if (!watchable(path)) continue
      if (this.removed.delete(path)) this.dirty = true
      this.protectedPaths.delete(path)
      const added = previous ? !previous.has(path) : !!directory?.added
      if (entry.type === 'dir') {
        if (this.removedFolders.delete(path)) this.dirty = true
        if (added) this.addedFolders.add(path)
        const version = context.provider !== 'webdav' && treeVersion(entry.sha) ? entry.sha : ''
        const known = this.directories.get(path)
        if (!known || known.version !== version) {
          this.dirty = true
          this.incomplete.add(path)
          this.directories.set(path, { version, due: 0, added: added || !!known?.added })
        }
        next.set(path, null)
        continue
      }
      if (!/\.md$/i.test(path) || entry.special) continue
      const { version, observed } = noteVersion(context.provider, entry)
      const incoming = added || this.added.has(path) || previous?.get(path) === ''
      next.set(path, observed)
      if (previous?.get(path) !== observed) this.dirty = true
      const key = syncMetadataKey(context, path)
      const legacy = context.workspaceKey === '__default__' && context.provider !== 'webdav' && context.allowLegacyMetadata
      const baseline = Object.prototype.hasOwnProperty.call(accepted, key) ? accepted[key] : legacy ? accepted[path] : undefined
      const matched = version && typeof baseline === 'string' && normalizeRemoteVersion(baseline) === version
      if (matched) {
        // A new note can be saved again between discovery and its first pull.
        // Use the accepted revision when checking the pending deletions.
        if (this.added.has(path)) this.added.set(path, observed)
        forget(path)
        continue
      }
      if (incoming) this.added.set(path, observed)
      // Another device may upload the replacement after we first observed
      // an empty repository. Revisit earlier pull conflicts on that change.
      if (added && previous) this.revisitConflicts = true
      // Preserve on-demand retrieval of pre-existing remote-only notes.
      // Previously synced notes can also be detected after an offline restart.
      const unaccepted = !!version && typeof baseline === 'string' && !!normalizeRemoteVersion(baseline)
      if (previous?.get(path) === observed && (!unaccepted || state.remoteUpdates.get(path) === observed)) continue
      if ((!baseline || !version) && !added && !previous?.has(path)) continue
      const transfer = state.files.get(path)
      if (transfer?.action === 'pull' && transfer.phase === 'syncing') {
        this.newNotes.set(path, { version: observed, transfer })
        continue
      }
      if (transfer && transfer.phase !== 'synced') continue
      if (incoming) {
        this.newNotes.set(path, { version: observed, transfer })
        continue
      }
      updates ??= new Map(state.remoteUpdates)
      updates.set(path, observed)
    }

    // Absence is a candidate only. Re-check the remote and local file separately.
    for (const [path, kind] of previous ?? []) {
      if (next.has(path) && (kind === null) === (next.get(path) === null)) continue
      this.dirty = true
      if (kind === null) {
        const subtree = [...this.directories.keys()].filter(child => child === path || child.startsWith(path + '/'))
        for (const child of subtree) {
          const directory = this.directories.get(child)!
          const listing = this.listings.get(child)
          const sha = directory.due === Infinity ? directory.version : ''
          this.removedFolders.set(child, sha)
          this.addedFolders.delete(child)
          if (sha && listing) {
            const entries: RemoteDirectoryEntry[] = []
            for (const [key, version] of listing) {
              const id = version ?? this.directories.get(key)?.version
              if (!id || !treeVersion(id)) break
              entries.push({ type: version === null ? 'dir' : 'file', name: key.slice(child.length + 1), path: key, sha: id })
            }
            if (entries.length === listing.size) this.reusable.set(sha, entries)
          }
          for (const [name, version] of listing ?? []) {
            if (version !== null) this.missing(name, version, context, accepted)
          }
        }
        for (const child of subtree) {
          this.incomplete.delete(child)
          this.directories.delete(child)
          this.listings.delete(child)
        }
        for (const note of state.remoteUpdates.keys()) if (note.startsWith(path + '/')) forget(note)
      } else {
        if (!next.has(path)) this.missing(path, kind, context, accepted)
        forget(path)
      }
    }
    if (!previous || directory?.version) this.dirty = true
    this.listings.set(parent, next)
    // A pending pull can outlive the remote file. Revisit scoped receipts
    // even when an old client already consumed the inventory change.
    // Full subtree discovery and independent confirmation still precede removal.
    if (!parent && this.revisitConflicts) {
      this.revisitConflicts = false
      for (const item of state.files.values()) {
        const path = item.path
        const pendingPull = item.action === 'pull' && (item.phase === 'queued' || item.phase === 'failed')
        const conflict = item.phase === 'conflict' && !item.error && (item.action === 'pull' || item.action === 'push')
        if ((!pendingPull && !conflict) || state.deferred.has(item) || state.mergeHints.has(item)
          || !watchable(path) || !/\.md$/i.test(path) || this.removed.has(path) || next.has(path)) continue
        const version = normalizeRemoteVersion(accepted[syncMetadataKey(context, path)])
        if (!version) continue
        const flat = context.provider === 's3' || context.provider === 'cloudFolder'
        const folder = flat ? '' : parentPath(path)
        if (folder && this.listings.get(folder)?.has(path)) continue
        let missing = folder
        while (missing && !this.directories.has(missing)) {
          // A stale note conflict alone is not evidence about its siblings.
          if (!this.removedFolders.has(missing)) {
            this.removedFolders.set(missing, '')
            this.reviewedFolders.add(missing)
          }
          missing = parentPath(missing)
        }
        this.removed.set(path, version)
        this.dirty = true
      }
    }
    this.publishPending()
    if (previous && previous.size !== next.size) this.changed = true
    if (previous && !this.changed) for (const [name, version] of next) {
      if (previous.get(name) !== version) { this.changed = true; break }
    }
    if (!parent && !this.reviewedReceipts) {
      this.reviewedReceipts = true
      // Old inventories could mark a directory complete before a download
      // finished. Revisit only cached parents with a mismatching receipt.
      for (const [folder, cached] of this.directories) {
        if (cached.due !== Infinity) continue
        for (const [name, version] of this.listings.get(folder) ?? []) {
          if (!version) continue
          const value = accepted[syncMetadataKey(context, name)]
          const receipt = typeof value === 'string' ? normalizeRemoteVersion(value) : null
          if (!receipt || receipt === version) continue
          cached.due = 0
          this.incomplete.add(folder)
          this.dirty = true
          break
        }
      }
    }
    if (!parent) {
      this.sawRoot = true
      this.listedHead = this.observedHead
      this.listedAt = Date.now()
      if (this.dataTree !== undefined && dataTree && dataTree !== this.dataTree) {
        emitter.emit('sync-remote-data-changed')
      }
      this.dataTree = dataTree
    }
    this.incomplete.delete(parent)
    if (directory) {
      directory.added = false
      directory.due = directory.version ? Infinity : Date.now() + 60_000
    }
    if (updates) useSyncActivity.setState({ remoteUpdates: updates })
  }
}
