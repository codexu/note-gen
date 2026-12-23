import { lstat, readDir, readTextFile } from '@tauri-apps/plugin-fs'
import { toast, UNDO_TOAST_DURATION } from '@/hooks/use-toast'
import { prepareActiveEditorPathMutationDurably } from '@/lib/editor-deactivation'
import { LinkRollbackError, type LinkRewriteOptions, type PendingMediaPathUpdate, type WorkspacePathMove } from '@/lib/markdown-media-path'
import { getCurrentFolder } from '@/lib/path'
import { getWorkspacePathMoveContext } from '@/lib/sync/workspace-path-moves'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import { isFileDeletionPending } from '@/stores/file-deletion'
import { useSelfHostedConflictStore } from '@/stores/self-hosted-conflicts'
import { useSyncActivity } from '@/stores/sync-activity'
import { isInvalidFolderMoveTarget, moveFileManagerPaths, MoveRollbackError, TargetOccupiedError } from './file-dnd'
import { checkDirectory, fileMessages, pathExists, planDestinations, useFileDialogs, validRelativePath, workspaceGuard } from './file-targets'

export const linkPreference = 'fileManager.updateLocalLinks'
interface UndoRecord {
  moves: WorkspacePathMove[]
  updates: PendingMediaPathUpdate[]
  snapshot: string
  context: string | null
  assertCurrent: () => void
}

let lastMove: UndoRecord | undefined
export function forgetLastMove() { lastMove = undefined }

function blocked(paths: string[]) {
  const conflicts = [
    ...useSelfHostedConflictStore.getState().conflicts.map(item => item.relativePath),
    ...Array.from(useSyncActivity.getState().files.values()).filter(item => item.phase === 'conflict').map(item => item.path),
  ]
  return paths.some(path => isFileDeletionPending(path) || conflicts.some(other =>
    other === path || other.startsWith(path + '/') || path.startsWith(other + '/')))
}

// Include descendants so a newly created child cannot be silently moved by Undo.
async function snapshot(paths: string[], assertCurrent: () => void) {
  const pending = [...new Set(paths)]
  const root = await getFilePathOptions('')
  const prefix = root.path.replace(/[\\/]+$/, '') + '/'
  const rows: string[] = []
  for (let i = 0; i < pending.length;) {
    assertCurrent()
    const batch = pending.slice(i, i + 8)
    i += batch.length
    await Promise.all(batch.map(async path => {
      const info = await lstat(prefix + path, { baseDir: root.baseDir })
      if (info.isSymlink || !info.mtime) throw new Error(path)
      rows.push(JSON.stringify([path, info.isDirectory, info.size, info.mtime.getTime(), info.ino]))
      if (info.isDirectory) {
        const children = await readDir(prefix + path, { baseDir: root.baseDir })
        for (const child of children) pending.push(path + '/' + child.name)
      }
    }))
  }
  assertCurrent()
  return JSON.stringify(rows.sort())
}

async function verifyHistory(record: UndoRecord) {
  record.assertCurrent()
  const paths = record.moves.map(move => move.targetPath)
  if (record !== lastMove || record.context !== await getWorkspacePathMoveContext()
    || record.snapshot !== await snapshot(paths, record.assertCurrent)) return false
  for (const update of record.updates) {
    const file = await getFilePathOptions(update.path)
    if (await readTextFile(file.path, { baseDir: file.baseDir }) !== update.content) return false
  }
  return true
}

async function execute(moves: WorkspacePathMove[], rename: boolean, undo?: UndoRecord) {
  if (!moves.length) return false
  const assertCurrent = workspaceGuard()
  const t = await fileMessages()
  const sources = moves.map(move => move.sourcePath)
  const targets = moves.map(move => move.targetPath)
  const affected = [...sources, ...targets, ...(undo?.updates.map(update => update.path) ?? [])]
  const state = useArticleStore.getState()
  const context = await getWorkspacePathMoveContext()
  const operations: Array<WorkspacePathMove & { id: string }> = []
  assertCurrent()
  if (useFileDialogs.getState().busy) throw new Error(t('busy'))
  useFileDialogs.setState({ busy: true })
  let recorded: UndoRecord | undefined
  let changed: string[] = []
  try {
    for (const { sourcePath, targetPath } of moves) {
      if (!validRelativePath(sourcePath) || !validRelativePath(targetPath)) throw new Error(t('invalid'))
      if (getCurrentFolder(targetPath, state.fileTree) || await pathExists(targetPath)) throw new TargetOccupiedError(targetPath)
    }
    const parents = new Set(targets.map(path => path.split('/').slice(0, -1).join('/')))
    for (const parent of parents) {
      await checkDirectory(parent)
      if (!parent || rename) continue
      const segments = parent.split('/')
      for (let i = 1; i <= segments.length; i++) {
        assertCurrent()
        const path = segments.slice(0, i).join('/')
        if (!getCurrentFolder(path, useArticleStore.getState().fileTree)) {
          if (i === 1) await state.loadFileTree({ skipRemoteSync: true })
          else await state.loadCollapsibleFiles(segments.slice(0, i - 1).join('/'), { force: true, skipRemoteSync: true })
        }
        await state.loadCollapsibleFiles(path, { skipRemoteSync: true })
      }
    }
    if (blocked(affected)) throw new Error(t('blocked'))
    if (!await prepareActiveEditorPathMutationDurably(useArticleStore.getState().activeFilePath, affected)) throw new Error(t('busy'))
    assertCurrent()
    for (const plan of moves) {
      const node = getCurrentFolder(plan.sourcePath, useArticleStore.getState().fileTree)
      if (!node && undo) continue
      if (!node?.isLocale || node.loading || node.isSymlink || (!rename && node.isEditing)) throw new Error(t('invalid'))
      if (getCurrentFolder(plan.targetPath, useArticleStore.getState().fileTree)) throw new TargetOccupiedError(plan.targetPath)
      const id = state.beginFileTreeRename(plan.sourcePath, plan.targetPath)
      if (!id) throw new Error(t('busy'))
      operations.push({ ...plan, id })
    }
    const options: LinkRewriteOptions & {
      beforeMove: () => Promise<void>
      committed: (updates: PendingMediaPathUpdate[]) => Promise<void>
    } = {
      includeLinks: localStorage.getItem(linkPreference) !== 'off',
      restore: undo?.updates,
      checkUpdate: path => {
        if (blocked([path])) throw new Error(t('blocked'))
      },
      assertCurrent,
      beforeMove: async () => {
        assertCurrent()
        if (context !== await getWorkspacePathMoveContext() || blocked(affected)) throw new Error(t('blocked'))
        if (undo && !await verifyHistory(undo)) throw new Error(t('changed'))
        assertCurrent()
        forgetLastMove()
      },
      committed: async updates => {
        changed = updates.map(update => update.path)
        // Disk paths and links have already committed. A stale tree must be
        // reloaded without reversing only half of that operation.
        try {
          state.completeFileTreeRenames(operations)
        } catch {
          toast({ title: t('refresh'), mobile: true })
          void state.loadFileTree({ skipRemoteSync: true })
        }
        if (undo) return
        try {
          recorded = { moves, updates, context, assertCurrent, snapshot: await snapshot(targets, assertCurrent) }
          lastMove = recorded
        } catch { /* A successful move can be non-reversible on this filesystem. */ }
      },
    }
    await moveFileManagerPaths(moves, options)
    assertCurrent()
    if (rename && document.activeElement === document.body) {
      document.getElementById('article-sidebar')?.focus({ preventScroll: true })
    }
    const history = recorded
    toast({
      mobile: true,
      title: t(undo ? 'undone' : rename ? 'renamed' : 'moved', { count: moves.length }),
      description: [changed.length ? t('links', { count: changed.length }) : '',
        options.skipped ? t('skippedLinks', { count: options.skipped }) : '',
        !undo && !history ? t('noUndo') : ''].filter(Boolean).join(' · '),
      action: history ? { label: t('undo'), onClick: () => void undoLastMove(history) } : undefined,
      cancel: changed.length ? { label: t('details'), onClick: () => useFileDialogs.setState({ updated: changed }) } : undefined,
      duration: history ? UNDO_TOAST_DURATION : undefined,
    })
  } catch (error) {
    if (error instanceof MoveRollbackError || error instanceof LinkRollbackError) {
      forgetLastMove()
      void state.loadFileTree({ skipRemoteSync: true })
      throw new Error(t('partial'))
    }
    if (error instanceof TargetOccupiedError) throw new Error(t('occupied', { path: error.message }))
    throw error
  } finally {
    for (const op of operations) state.finishFileTreeRename(op.sourcePath, op.targetPath, op.id)
    useFileDialogs.setState({ busy: false })
  }
  if (!rename || undo) {
    try {
      if (operations.length < moves.length) await state.loadFileTree({ skipRemoteSync: true })
      for (const path of new Set(targets.map(path => path.split('/').slice(0, -1).join('/')))) {
        if (!path) continue
        assertCurrent()
        await state.ensurePathExpanded(targets.find(target => target.startsWith(path + '/'))!)
        await state.loadCollapsibleFiles(path, { force: true, skipRemoteSync: true })
      }
      assertCurrent()
      state.setSelectedFilePaths(targets)
    } catch { toast({ title: t('refresh'), mobile: true }) }
  }
  return true
}

export function renameEntry(sourcePath: string, targetPath: string) {
  return execute([{ sourcePath, targetPath }], true)
}

export async function moveEntries(paths: string[], directory: string) {
  const assertCurrent = workspaceGuard()
  const t = await fileMessages()
  try {
    assertCurrent()
    const tree = useArticleStore.getState().fileTree
    const entries = [...new Set(paths)].map(path => {
      const node = getCurrentFolder(path, tree)
      if (!node?.isLocale || node.isSymlink || node.loading || node.isEditing || !validRelativePath(path)
        || isInvalidFolderMoveTarget(path, directory)) throw new Error(t('invalid'))
      return { path, name: node.name, isDirectory: node.isDirectory }
    }).filter(entry => entry.path.split('/').slice(0, -1).join('/') !== directory)
    if (!entries.length) return false
    const plans = await planDestinations(entries, directory)
    assertCurrent()
    if (!plans.length) return false
    return await execute(plans.map(({ item, targetPath }) => ({ sourcePath: item.path, targetPath })), false)
  } catch (error) {
    toast({ title: t('failed'), description: error instanceof Error ? error.message : String(error), variant: 'destructive' })
    return false
  }
}

export async function undoLastMove(record = lastMove) {
  const t = await fileMessages()
  try {
    if (!record || lastMove !== record) throw new Error(t('changed'))
    record.assertCurrent()
    const reversed = record.moves.map(({ sourcePath, targetPath }) => ({ sourcePath: targetPath, targetPath: sourcePath }))
    await execute(reversed, false, record)
  } catch (error) {
    toast({ title: t('undoFailed'), description: error instanceof Error ? error.message : String(error), variant: 'destructive' })
  }
}
