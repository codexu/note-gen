import { invoke } from '@tauri-apps/api/core'
import { exists } from '@tauri-apps/plugin-fs'
import {
  editorPathsCouldReferToSameFile, getCurrentEditorWorkspaceRoot, getEditorPathMutationRevision,
  lockEditorPathsForMutation, markEditorPathMutation, runEditorPathWriteTransaction,
} from '@/lib/editor-deactivation'
import { rewriteReceivedLinks } from '@/lib/markdown-media-path'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore, { isArticleDiskReloadBlocked } from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { useSyncActivity, validSyncPath } from '@/stores/sync-activity'
import { getFileSyncProof, getFileSyncProofKey } from './file-sync-proof'
import type { WorkspaceRemotePlatform } from './guarded-workspace-upload'
import { readMergeDraft } from './merge-draft'
import { mergeInProgress } from './note-merge-journal'
import { keepNoteSnapshot } from './note-recovery'
import { normalizeRemoteVersion } from './remote-content-cache'
import { getRemoteFileMetadata } from './remote-library'
import { isSafeWorkspaceFile } from './static-asset-sync-queue'
import { getSyncManager } from './sync-manager'
import { getPendingWorkspacePathMoves, runWorkspacePathPullWrite } from './workspace-path-moves'

// The originating device publishes rewrites as normal note edits. Keep only
// short-lived, verified moves for notes it may not have had on disk.
type Move = { source: string; target: string; hash: string; at: number }
let activeScope = ''
const bySource = new Map<string, Move>()
const byTarget = new Map<string, Move>()
const lifetime = 30 * 60_000

function expireMoves() {
  const cutoff = Date.now() - lifetime
  for (const [source, move] of bySource) {
    if (move.at > cutoff) break
    bySource.delete(source)
    if (byTarget.get(move.target) === move) byTarget.delete(move.target)
  }
}

export function rememberReceivedMove(scope: string, source: string, target: string, hash: string) {
  if (scope !== activeScope) {
    bySource.clear()
    byTarget.clear()
    activeScope = scope
  }
  expireMoves()
  const old = bySource.get(source)
  if (old) byTarget.delete(old.target)
  bySource.delete(source)
  const previous = byTarget.get(target)
  if (previous) bySource.delete(previous.source)
  const move = { source, target, hash, at: Date.now() }
  bySource.set(source, move)
  byTarget.set(target, move)
}

// Called only for a note already read and verified by idle maintenance.
// A pull from the originating device takes priority over a local repair.
export async function repairReceivedLinks(
  scope: string, platform: WorkspaceRemotePlatform, path: string, key: string,
  version: string, hash: string, bytes: Uint8Array, text: string, stable: () => boolean,
) {
  expireMoves()
  if (scope !== activeScope || !bySource.size || (!text.includes('[') && !text.includes('<'))) return false
  const recent = (move?: Move) => move && Date.now() - move.at < lifetime
    && byTarget.get(move.target) === move && bySource.get(move.source) === move ? move : undefined
  const note = recent(byTarget.get(path))
  const previous = note?.hash === hash ? note.source : path
  const root = await getCurrentEditorWorkspaceRoot()
  const current = () => {
    const state = useSyncActivity.getState()
    const article = useArticleStore.getState()
    const busy = (name?: string | null) => !!name && editorPathsCouldReferToSameFile(name, path, root)
    return stable() && scope === activeScope && !state.remoteUpdates.has(path) && !state.pathProgress
      && !state.storageError && !state.loading && !mergeInProgress(key) && !readMergeDraft(key)
      && !busy(article.activeFilePath) && !article.openTabs.some(tab => busy(tab.path))
      && !Object.keys(article.pendingFileTreeRenames).length
      && useSettingStore.getState().autoPullOnOpen && useSettingStore.getState().autoSync !== 'disabled'
  }
  if (!current() || isArticleDiskReloadBlocked(path, root)) return false
  const { content, links } = await rewriteReceivedLinks(text, previous, path, before =>
    recent(bySource.get(before))?.target ?? before)
  if (content === text || !current()) return false
  const revisions = new Map<string, number>()
  for (const [before, target] of links) {
    if (!current() || !validSyncPath(before) || !validSyncPath(target)) return false
    revisions.set(target, getEditorPathMutationRevision(target, root))
    if (!await isSafeWorkspaceFile(target)) return false
    if (before !== target) {
      const move = recent(bySource.get(before))
      if (!move || move.target !== target) return false
      revisions.set(before, getEditorPathMutationRevision(before, root))
      const old = await getFilePathOptions(before)
      if (await exists(old.path, { baseDir: old.baseDir })) return false
      const destination = await getFileSyncProofKey(target, platform)
      if (!destination || (await getFileSyncProof(destination))?.hash !== move.hash) return false
    }
  }
  const unchanged = () => current() && [...revisions].every(([name, revision]) =>
    getEditorPathMutationRevision(name, root) === revision)
  if (!unchanged() || !await getSyncManager().automaticPullEnabled()
    || await getFileSyncProofKey(path, platform) !== key) return false
  const remote = await getRemoteFileMetadata(path, 'workspace', platform)
  if (!remote || normalizeRemoteVersion(remote.version) !== normalizeRemoteVersion(version)
    || !await keepNoteSnapshot(path, key, bytes, 'local', unchanged, false, true)) return false
  const written = await runWorkspacePathPullWrite(async () => {
    if ((await getPendingWorkspacePathMoves()).length || !unchanged() || isArticleDiskReloadBlocked(path, root)) return false
    return runEditorPathWriteTransaction(path, async ({ hasQueuedSave }) => {
      const proof = await getFileSyncProof(key)
      if (proof?.hash !== hash || proof.version !== version || await getFileSyncProofKey(path, platform) !== key
        || !unchanged() || hasQueuedSave()) return false
      // The transaction itself counts as an in-flight save. Check its
      // queue above, then prevent opening the note until the atomic write.
      const unlock = lockEditorPathsForMutation([path], root)
      if (!unlock) return false
      try {
        await invoke('replace_local_note_links', { workspaceRoot: root, relativePath: path, expected: text, content })
        markEditorPathMutation(path, root)
        return true
      } finally { unlock() }
    }, root)
  })
  if (written) {
    const { getSyncPushQueue } = await import('./sync-push-queue')
    if (scope === useSyncActivity.getState().scope && key === await getFileSyncProofKey(path, platform)) {
      getSyncPushQueue().addTask(path)
    }
  }
  return written
}
