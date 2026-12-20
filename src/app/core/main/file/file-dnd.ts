import { exists } from "@tauri-apps/plugin-fs"
import { invoke } from '@tauri-apps/api/core'
import { getCurrentEditorWorkspaceRoot } from '@/lib/editor-deactivation'

import { getFilePathOptions } from "@/lib/workspace"
import { moveSelfHostedWorkspacePath } from '@/lib/self-hosted-sync/files'
import { withWorkspacePathMove, withWorkspacePathMoves } from '@/lib/sync/workspace-path-moves'
import { getSyncPushQueue } from '@/lib/sync/sync-push-queue'
import { rewriteWorkspaceMarkdownMediaPaths, type LinkRewriteOptions, type PendingMediaPathUpdate, type WorkspacePathMove } from '@/lib/markdown-media-path'
import useArticleStore from '@/stores/article'

export const FILE_MANAGER_DRAG_MIME = "application/x-notegen-file-path"
let activeFileManagerDragPaths: string[] = []

export type MoveFileManagerEntryResult =
  | {
      moved: true
      sourcePath: string
      targetPath: string
      targetName: string
    }
  | {
      moved: false
      reason: "same-path" | "invalid-target"
      sourcePath: string
      targetPath: string
      targetName: string
    }

function normalizeDirectoryPath(path: string) {
  return path.replace(/^\/+|\/+$/g, "")
}

function getPathName(path: string) {
  return path.split("/").filter(Boolean).pop() || path
}

export function buildMoveTargetPath(sourcePath: string, targetDirectoryPath: string) {
  const normalizedTargetDirectory = normalizeDirectoryPath(targetDirectoryPath)
  const targetName = getPathName(sourcePath)
  const targetPath = normalizedTargetDirectory
    ? `${normalizedTargetDirectory}/${targetName}`
    : targetName

  return {
    targetName,
    targetPath,
  }
}

export function isInvalidFolderMoveTarget(sourcePath: string, targetDirectoryPath: string) {
  const normalizedTargetDirectory = normalizeDirectoryPath(targetDirectoryPath)

  if (!normalizedTargetDirectory) {
    return false
  }

  return normalizedTargetDirectory === sourcePath || normalizedTargetDirectory.startsWith(`${sourcePath}/`)
}

export function setFileManagerDragData(dataTransfer: DataTransfer, paths: string | string[]) {
  const normalizedPaths = Array.isArray(paths) ? paths : [paths]
  activeFileManagerDragPaths = [...normalizedPaths]
  dataTransfer.effectAllowed = "move"
  dataTransfer.setData(FILE_MANAGER_DRAG_MIME, JSON.stringify(normalizedPaths))
  dataTransfer.setData("text/plain", normalizedPaths.join("\n"))
}

export function getFileManagerDragPaths(dataTransfer: DataTransfer) {
  const payload = dataTransfer.getData(FILE_MANAGER_DRAG_MIME)
  if (payload) {
    try {
      const paths = JSON.parse(payload)
      if (Array.isArray(paths) && paths.every(path => typeof path === 'string')) {
        return paths as string[]
      }
    } catch {
      return [payload]
    }
  }

  const fallback = dataTransfer.getData("text/plain") || dataTransfer.getData("text")
  if (fallback) {
    return fallback.split("\n").filter(Boolean)
  }

  // WebKit hides DataTransfer payloads during dragenter/dragover even though
  // their MIME types remain available. Keep a snapshot for target feedback.
  return hasFileManagerDragData(dataTransfer)
    ? [...activeFileManagerDragPaths]
    : []
}

export function clearFileManagerDragData() {
  activeFileManagerDragPaths = []
}

export function getFileManagerDragPath(dataTransfer: DataTransfer) {
  return getFileManagerDragPaths(dataTransfer)[0] ?? ''
}

export function hasFileManagerDragData(dataTransfer: DataTransfer) {
  return Array.from(dataTransfer.types).includes(FILE_MANAGER_DRAG_MIME)
}

export function hasExternalFilesDragData(dataTransfer: DataTransfer) {
  return Array.from(dataTransfer.types).includes("Files")
}

export async function moveFileManagerEntry(sourcePath: string, targetDirectoryPath: string, journalMove = true): Promise<MoveFileManagerEntryResult> {
  return moveFileManagerPath(sourcePath, buildMoveTargetPath(sourcePath, targetDirectoryPath).targetPath, journalMove)
}

async function moveFileManagerPath(sourcePath: string, targetPath: string, journalMove = true, assertCurrent?: () => void, didMove?: () => void): Promise<MoveFileManagerEntryResult> {
  const targetName = getPathName(targetPath)
  const targetDirectoryPath = targetPath.split('/').slice(0, -1).join('/')

  if (targetPath === sourcePath) {
    return {
      moved: false,
      reason: "same-path",
      sourcePath,
      targetPath,
      targetName,
    }
  }

  if (isInvalidFolderMoveTarget(sourcePath, targetDirectoryPath)) {
    return {
      moved: false,
      reason: "invalid-target",
      sourcePath,
      targetPath,
      targetName,
    }
  }

  const workspaceRoot = await getCurrentEditorWorkspaceRoot()
  const move = async () => {
    assertCurrent?.()
    if (!await moveSelfHostedWorkspacePath(sourcePath, targetPath)) {
      assertCurrent?.()
      try {
        await invoke('move_local_workspace_entry', { workspaceRoot, sourcePath, targetPath })
      } catch (error) {
        if (error === 'target_occupied') throw new TargetOccupiedError(targetPath)
        throw error
      }
    }
    didMove?.()
    assertCurrent?.()
    await useArticleStore.getState().syncOpenTabsForPathChange(sourcePath, targetPath, false)

    const { renameVectorDocumentsByPrefix } = await import('@/db/vector')
    await renameVectorDocumentsByPrefix(sourcePath, targetPath)
  }
  if (journalMove) await withWorkspacePathMove(sourcePath, targetPath, move)
  else await move()

  return {
    moved: true,
    sourcePath,
    targetPath,
    targetName,
  }
}

/** Clipboard cuts can also change a basename. Complete the whole local batch
 * before any provider is allowed to rename remote objects. */
export class TargetOccupiedError extends Error {}
export class MoveRollbackError extends Error {}

export async function moveFileManagerPaths(plans: WorkspacePathMove[], options: LinkRewriteOptions & {
  beforeMove?: () => Promise<void>
  committed?: (updates: PendingMediaPathUpdate[]) => Promise<void>
} = {}): Promise<void> {
  const moves = plans.filter(plan => plan.sourcePath !== plan.targetPath)
  if (!moves.length) return
  const targets = new Set<string>()
  for (const plan of moves) {
    if (targets.has(plan.targetPath) || moves.some(other => other !== plan
      && (plan.sourcePath.startsWith(other.sourcePath + '/') || other.sourcePath.startsWith(plan.sourcePath + '/')))) {
      throw new TargetOccupiedError(plan.targetPath)
    }
    targets.add(plan.targetPath)
    const dest = await getFilePathOptions(plan.targetPath)
    if (await exists(dest.path, { baseDir: dest.baseDir })) throw new TargetOccupiedError(plan.targetPath)
  }
  await withWorkspacePathMoves(moves.map(plan => ({ source: plan.sourcePath, target: plan.targetPath })), async () => {
    await options.beforeMove?.()
    const moved: WorkspacePathMove[] = []
    let updates: PendingMediaPathUpdate[]
    try {
      for (const plan of moves) {
        options.assertCurrent?.()
        // Record the disk change before tab/index updates, which can fail separately.
        const result = await moveFileManagerPath(plan.sourcePath, plan.targetPath, false,
          options.assertCurrent, () => moved.push(plan))
        if (!result.moved) throw new Error(plan.targetPath)
      }
      updates = await rewriteWorkspaceMarkdownMediaPaths(moves, options)
      await options.committed?.(updates)
    } catch (error) {
      let failed = false
      for (const plan of moved.reverse()) {
        try {
          options.assertCurrent?.()
          const result = await moveFileManagerPath(plan.targetPath, plan.sourcePath, false, options.assertCurrent)
          if (!result.moved) failed = true
        } catch { failed = true }
      }
      if (failed) throw new MoveRollbackError()
      throw error
    }
    // MOVE preserves the remote bytes. Queue link edits separately; uploads
    // wait for the move journal and check the accepted remote version.
    for (const update of updates) getSyncPushQueue().addTask(update.path)
  }, moves.length === 1)
}

export function getPathAfterMove(path: string, sourcePath: string, targetPath: string) {
  if (path === sourcePath) {
    return targetPath
  }

  if (path.startsWith(`${sourcePath}/`)) {
    return `${targetPath}${path.slice(sourcePath.length)}`
  }

  return path
}
