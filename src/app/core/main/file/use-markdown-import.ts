'use client'

import { useCallback, useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { exists, mkdir, readDir, readFile, writeFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { appDataDir, basename, join } from '@tauri-apps/api/path'
import { invoke } from '@tauri-apps/api/core'
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import { planDestinations, workspaceGuard } from './file-targets'
import { getWorkspacePath } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import { getDocumentFileName, parseLocalDocument } from '@/lib/document-parser'
import { beginKnowledgeArticleImport } from '@/lib/knowledge-article-import'
import { editorPathIsSameOrDescendant } from '@/lib/editor-deactivation'

export const DOCUMENT_TO_MARKDOWN_EXTENSIONS = [
  'doc', 'docx', 'docm',
  'ppt', 'pps', 'pot', 'pptx', 'pptm', 'ppsx', 'ppsm',
  'xls', 'xlsx', 'xlsm', 'xlsb',
  'odt', 'ods', 'odp',
  'rtf', 'epub', 'csv', 'pdf',
]

function markdownNameFromDocumentName(fileName: string) {
  const extensionIndex = fileName.lastIndexOf('.')
  const baseName = extensionIndex > 0 ? fileName.slice(0, extensionIndex) : fileName
  return `${baseName || 'document'}.md`
}

async function getAvailableMarkdownPath(targetDir: string, fileName: string) {
  const markdownName = markdownNameFromDocumentName(fileName)
  const baseName = markdownName.slice(0, -3)
  let candidate = await join(targetDir, markdownName)
  let suffix = 1

  while (await exists(candidate)) {
    candidate = await join(targetDir, `${baseName} (${suffix}).md`)
    suffix += 1
  }

  return candidate
}

// Keep relative links intact without merging an imported tree into existing notes.
async function getImportFolder(workspace: string, source: string) {
  const name = (await basename(source)).replace(/\.zip$/i, '').replace(/^\.+/, '') || 'Import'
  let folder = await join(workspace, name)
  let suffix = 1
  while (await exists(folder)) {
    folder = await join(workspace, `${name} (${suffix++})`)
  }
  return folder
}

async function importIntoWorkspace<T>(write: (targetDir: string) => Promise<T>) {
  const finish = beginKnowledgeArticleImport()
  try {
    const workspace = await getWorkspacePath()
    const targetDir = workspace.isCustom ? workspace.path : await join(await appDataDir(), 'article')
    return await write(targetDir)
  } finally {
    finish()
  }
}

async function copyMarkdownFilesRecursively(
  sourceDir: string,
  targetDir: string,
  relativePath = ''
): Promise<number> {
  let copiedCount = 0
  const entries = await readDir(sourceDir)

  for (const entry of entries) {
    if (entry.isSymlink || entry.name.startsWith('.')) {
      continue
    }

    const sourcePath = await join(sourceDir, entry.name)
    const nextRelativePath = relativePath ? `${relativePath}/${entry.name}` : entry.name
    const targetPath = await join(targetDir, nextRelativePath)

    if (entry.isDirectory) {
      copiedCount += await copyMarkdownFilesRecursively(sourcePath, targetDir, nextRelativePath)
      continue
    }

    if (!entry.isFile) {
      continue
    }

    const isMarkdown = /\.(md|markdown)$/i.test(entry.name)
    const isImage = /\.(jpg|jpeg|png|gif|bmp|webp|svg)$/i.test(entry.name)
    if (!isMarkdown && !isImage) {
      continue
    }

    const targetDirectory = relativePath ? await join(targetDir, relativePath) : targetDir
    if (!await exists(targetDirectory)) {
      await mkdir(targetDirectory, { recursive: true })
    }

    await writeFile(targetPath, await readFile(sourcePath), { createNew: true })
    copiedCount++
  }

  return copiedCount
}

export function useMarkdownImport({ separateFolders = false } = {}) {
  const [isImporting, setIsImporting] = useState(false)
  const loadFileTree = useArticleStore(state => state.loadFileTree)
  const t = useTranslations('article.file.toolbar')

  const importMarkdown = useCallback(async (mode: 'folder' | 'files' = 'folder') => {
    if (isImporting) {
      return
    }

    setIsImporting(true)
    try {
      const selectedPath = mode === 'files'
        ? await openDialog({
            multiple: true,
            filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
            title: t('importMarkdown'),
          })
        : await openDialog({ directory: true, title: t('importMarkdown') })

      if (!selectedPath || !selectedPath.length) return

      const assertCurrent = workspaceGuard()
      const copiedCount = await importIntoWorkspace(async targetDir => {
        if (!Array.isArray(selectedPath) && (/^(?:[a-z]:)?[\\/]+$/i.test(selectedPath)
          || editorPathIsSameOrDescendant(targetDir, selectedPath))) throw new Error(t('importWorkspaceParent'))
        await mkdir(targetDir, { recursive: true })
        const sources = Array.isArray(selectedPath)
          ? await Promise.all(selectedPath.map(async source => ({ source, name: await basename(source), isDirectory: false })))
          : separateFolders
            ? [{ source: selectedPath, name: await basename(selectedPath), isDirectory: true }]
            : await Promise.all((await readDir(selectedPath))
              .filter(entry => !entry.isSymlink && !entry.name.startsWith('.') && (entry.isDirectory
                || (entry.isFile && /\.(md|markdown|jpg|jpeg|png|gif|bmp|webp|svg)$/i.test(entry.name))))
              .map(async entry => ({ source: await join(selectedPath, entry.name), name: entry.name, isDirectory: entry.isDirectory })))
        assertCurrent()
        const plans = await planDestinations(sources, '')
        if (!plans.length) return null
        let copied = 0
        for (const { item, targetPath } of plans) {
          const target = await join(targetDir, targetPath)
          assertCurrent()
          if (item.isDirectory) {
            await mkdir(target)
            copied += await copyMarkdownFilesRecursively(item.source, target)
          } else {
            await writeFile(target, await readFile(item.source), { createNew: true })
            copied++
          }
        }
        return copied
      })
      if (copiedCount === null) return
      await loadFileTree()
      toast({
        title: t('importSuccess'),
        description: t('importSuccessDesc', { count: copiedCount }),
      })
    } catch (error) {
      console.error('Import markdown error:', error)
      toast({
        title: t('importError'),
        description: String(error),
        variant: 'destructive',
      })
    } finally {
      setIsImporting(false)
    }
  }, [isImporting, loadFileTree, separateFolders, t])

  const importNotionZip = useCallback(async () => {
    if (isImporting) {
      return
    }

    setIsImporting(true)
    try {
      const selectedPath = await openDialog({
        multiple: false,
        filters: [{ name: 'Notion Export', extensions: ['zip'] }],
        title: t('importNotion'),
      })

      if (!selectedPath || Array.isArray(selectedPath)) {
        return
      }

      const copiedCount = await importIntoWorkspace(async targetDir => invoke<number>('import_notion_zip', {
        zipPath: selectedPath,
        targetDir: separateFolders ? await getImportFolder(targetDir, selectedPath) : targetDir,
      }))

      await loadFileTree()
      toast({
        title: t('importSuccess'),
        description: t('importSuccessDesc', { count: copiedCount }),
      })
    } catch (error) {
      console.error('Import notion zip error:', error)
      toast({
        title: t('importError'),
        description: String(error),
        variant: 'destructive',
      })
    } finally {
      setIsImporting(false)
    }
  }, [isImporting, loadFileTree, separateFolders, t])

  const convertDocumentsToMarkdown = useCallback(async () => {
    if (isImporting) {
      return
    }

    setIsImporting(true)
    try {
      const selected = await openDialog({
        multiple: true,
        directory: false,
        filters: [{
          name: t('convertFileType'),
          extensions: DOCUMENT_TO_MARKDOWN_EXTENSIONS,
        }],
        title: t('convertDialogTitle'),
      })

      if (!selected) {
        return
      }

      const selectedPaths = Array.isArray(selected) ? selected : [selected]
      let convertedCount = 0
      const failures: string[] = []

      await importIntoWorkspace(async targetDir => {
        for (const sourcePath of selectedPaths) {
          const fileName = getDocumentFileName(sourcePath)
          try {
            const parsed = await parseLocalDocument(sourcePath, fileName)
            const targetPath = await getAvailableMarkdownPath(targetDir, fileName)
            await writeTextFile(targetPath, parsed.markdown, { createNew: true })
            convertedCount += 1
          } catch (error) {
            console.error(`Convert document to Markdown failed: ${fileName}`, error)
            failures.push(fileName)
          }
        }
      })

      if (convertedCount > 0) {
        await loadFileTree()
        toast({
          title: t('convertSuccess'),
          description: failures.length > 0
            ? t('convertPartialDesc', { success: convertedCount, failed: failures.length })
            : t('convertSuccessDesc', { count: convertedCount }),
        })
      } else if (failures.length > 0) {
        toast({
          title: t('convertError'),
          description: failures.join(', '),
          variant: 'destructive',
        })
      }
    } catch (error) {
      console.error('Convert documents to Markdown error:', error)
      toast({
        title: t('convertError'),
        description: String(error),
        variant: 'destructive',
      })
    } finally {
      setIsImporting(false)
    }
  }, [isImporting, loadFileTree, t])

  return { isImporting, importMarkdown, importNotionZip, convertDocumentsToMarkdown }
}
