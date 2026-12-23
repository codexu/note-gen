import { mkdir, readDir, readFile, readTextFile, writeFile, writeTextFile } from '@tauri-apps/plugin-fs'

import { toast } from '@/hooks/use-toast'
import { planDestinations, workspaceGuard } from '../file-targets'
import {
  rewriteMarkdownMediaPaths,
  type WorkspacePathMove,
} from '@/lib/markdown-media-path'
import { getFilePathOptions } from '@/lib/workspace'
import type { ClipboardItem } from '@/stores/clipboard'
import { moveEntries } from '../file-moves'

import { getPasteTargetDirectory } from './paste-target'

type ClipboardOperation = 'copy' | 'cut' | 'none'

interface PasteIntoFolderOptions {
  clipboardItem: ClipboardItem | null
  clipboardItems: ClipboardItem[]
  clipboardOperation: ClipboardOperation
  folderPath: string
  emptyToastTitle: string
  pastedToastTitle: string
  pasteFailedToastTitle: string
  loadFileTree: () => void | Promise<void>
  setClipboardItem: (item: ClipboardItem | null, operation: ClipboardOperation) => void
  cleanTabsByDeletedFile?: (path: string) => void | Promise<void>
  cleanTabsByDeletedFolder?: (path: string) => void | Promise<void>
}

async function copyWorkspaceFile(
  sourcePath: string,
  targetPath: string,
  pathMoves: WorkspacePathMove[],
  assertCurrent: () => void,
): Promise<void> {
  const sourceOptions = await getFilePathOptions(sourcePath)
  const targetOptions = await getFilePathOptions(targetPath)

  const create = { baseDir: targetOptions.baseDir, createNew: true }
  if (!/\.(?:md|markdown)$/i.test(sourcePath)) {
    const data = await readFile(sourceOptions.path, { baseDir: sourceOptions.baseDir })
    assertCurrent()
    await writeFile(targetOptions.path, data, create)
    return
  }
  const content = await readTextFile(sourceOptions.path, { baseDir: sourceOptions.baseDir })
  const rewritten = rewriteMarkdownMediaPaths(content, sourcePath, targetPath, pathMoves)
  assertCurrent()
  await writeTextFile(targetOptions.path, rewritten, create)
}

async function copyWorkspaceDirectory(
  sourcePath: string,
  targetPath: string,
  rootTargetName: string,
  isPasteIntoSelf: boolean,
  pathMoves: WorkspacePathMove[],
  assertCurrent: () => void,
): Promise<void> {
  const sourceOptions = await getFilePathOptions(sourcePath)
  const entries = sourceOptions.baseDir
    ? await readDir(sourceOptions.path, { baseDir: sourceOptions.baseDir })
    : await readDir(sourceOptions.path)

  for (const entry of entries) {
    assertCurrent()
    if (entry.isSymlink) continue
    if (isPasteIntoSelf && sourcePath === pathMoves[0]?.sourcePath && entry.name === rootTargetName) {
      continue
    }

    const sourceEntryPath = `${sourcePath}/${entry.name}`
    const targetEntryPath = `${targetPath}/${entry.name}`
    if (entry.isDirectory) {
      const targetOptions = await getFilePathOptions(targetEntryPath)
      assertCurrent()
      if (targetOptions.baseDir) {
        await mkdir(targetOptions.path, { baseDir: targetOptions.baseDir })
      } else {
        await mkdir(targetOptions.path)
      }
      await copyWorkspaceDirectory(
        sourceEntryPath,
        targetEntryPath,
        rootTargetName,
        isPasteIntoSelf,
        pathMoves,
        assertCurrent,
      )
    } else if (entry.isFile) {
      await copyWorkspaceFile(sourceEntryPath, targetEntryPath, pathMoves, assertCurrent)
    }
  }
}

export async function pasteIntoFolder({
  clipboardItem,
  clipboardItems,
  clipboardOperation,
  folderPath,
  emptyToastTitle,
  pastedToastTitle,
  pasteFailedToastTitle,
  loadFileTree,
  setClipboardItem,
}: PasteIntoFolderOptions): Promise<boolean> {
  const itemsToPaste = clipboardItems.length > 0
    ? clipboardItems
    : clipboardItem ? [clipboardItem] : []

  if (itemsToPaste.length === 0) {
    toast({ title: emptyToastTitle, variant: 'destructive' })
    return false
  }

  const assertCurrent = workspaceGuard()
  try {
    const targetDir = getPasteTargetDirectory(folderPath)
    if (clipboardOperation === 'cut') {
      const moved = await moveEntries(itemsToPaste.map(item => item.path), targetDir)
      if (moved) setClipboardItem(null, 'none')
      return moved
    }
    const plans = await planDestinations(itemsToPaste, targetDir)
    if (!plans.length) return false
    for (const { item, targetPath } of plans) {
      assertCurrent()
      if (item.isDirectory && targetDir.startsWith(item.path + '/')) {
        toast({ title: pasteFailedToastTitle, variant: 'destructive' })
        return false
      }
      const targetName = targetPath.split('/').pop()!
      const pathMove = { sourcePath: item.path, targetPath }

      if (item.isDirectory) {
        const targetOptions = await getFilePathOptions(targetPath)
        assertCurrent()
        if (targetOptions.baseDir) {
          await mkdir(targetOptions.path, { baseDir: targetOptions.baseDir })
        } else {
          await mkdir(targetOptions.path)
        }
        await copyWorkspaceDirectory(
          item.path,
          targetPath,
          targetName,
          targetDir === item.path,
          [pathMove],
          assertCurrent,
        )
      } else {
        await copyWorkspaceFile(item.path, targetPath, [pathMove], assertCurrent)
      }
    }

    assertCurrent()
    await loadFileTree()
    toast({ title: pastedToastTitle, mobile: true })
    return true
  } catch (error) {
    console.error('Paste operation failed:', error)
    toast({ title: pasteFailedToastTitle, variant: 'destructive' })
    return false
  }
}
