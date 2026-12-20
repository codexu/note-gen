import type { DirTree } from "@/stores/article"
import { computedParentPath, getCurrentFolder } from "@/lib/path"

export interface FileSelectionEntry {
  item: DirTree
  path: string
  name: string
  isDirectory: boolean
  isFile: boolean
  isLocale: boolean
  sha?: string
}

export function toFileSelectionEntry(item: DirTree): FileSelectionEntry {
  return {
    item,
    path: computedParentPath(item),
    name: item.name,
    isDirectory: item.isDirectory,
    isFile: item.isFile,
    isLocale: item.isLocale,
    sha: item.sha,
  }
}

export interface SelectionBox {
  left: number
  top: number
  width: number
  height: number
}

export function flattenFileTree(tree: DirTree[]): FileSelectionEntry[] {
  const entries: FileSelectionEntry[] = []

  function walk(items: DirTree[]) {
    for (const item of items) {
      entries.push(toFileSelectionEntry(item))

      if (item.children) {
        walk(item.children)
      }
    }
  }

  walk(tree)
  return entries
}

export function indexFileSelection(tree: DirTree[]) {
  return new Map(flattenFileTree(tree).map(entry => [entry.path, entry]))
}

export function getFileSelectionEntries(tree: DirTree[], paths: string[]) {
  if (!paths.length) return []
  const entryMap = indexFileSelection(tree)
  return paths.map(path => entryMap.get(path)).filter((entry): entry is FileSelectionEntry => Boolean(entry))
}

export function getSiblingSelectionPaths(tree: DirTree[], anchorPath: string) {
  if (!anchorPath) return []

  const parentPath = anchorPath.split('/').slice(0, -1).join('/')
  const siblings = parentPath ? getCurrentFolder(parentPath, tree)?.children ?? [] : tree
  return siblings.filter(entry => entry.name).map(entry => computedParentPath(entry))
}

export function isDescendantPath(path: string, parentPath: string) {
  return path.startsWith(`${parentPath}/`)
}

export function getTopLevelSelectionEntries(entries: FileSelectionEntry[]) {
  const folders = new Set(entries.filter(entry => entry.isDirectory).map(entry => entry.path))
  if (!folders.size) return entries
  return entries.filter(entry => {
    let index = entry.path.indexOf('/')
    while (index !== -1) {
      if (folders.has(entry.path.slice(0, index))) return false
      index = entry.path.indexOf('/', index + 1)
    }
    return true
  })
}

export function getDeletionEntries(entries: FileSelectionEntry[]) {
  const uniqueEntries = new Map(entries
    .filter(entry => entry.name !== '' && entry.path !== ''
      && !entry.path.split('/').some(segment => segment === '.' || segment === '..' || segment === ''))
    .map(entry => [entry.path, entry]))
  return getTopLevelSelectionEntries([...uniqueEntries.values()])
}

function hasRemoteData(entry: FileSelectionEntry) {
  if (entry.sha || !entry.isLocale) return true

  let remoteDataFound = false
  function walk(item: DirTree) {
    if (remoteDataFound) return
    remoteDataFound = Boolean(item.sha) || !item.isLocale
    item.children?.forEach(walk)
  }

  walk(entry.item)
  return remoteDataFound
}

export function getLocalDeletionEntries(entries: FileSelectionEntry[]) {
  return getTopLevelSelectionEntries(entries)
    .filter(entry => entry.isLocale && entry.name !== '')
}

export function getRemoteDeletionEntries(entries: FileSelectionEntry[]) {
  return getTopLevelSelectionEntries(entries)
    .filter(entry => entry.name !== '' && hasRemoteData(entry))
}

export function isInteractiveSelectionTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(
    target.closest('button, input, textarea, select, [role="menuitem"], [data-file-manager-drag-handle], [data-file-manager-toggle]')
  )
}

export function toClipboardItems(entries: FileSelectionEntry[]) {
  return getTopLevelSelectionEntries(entries).map(entry => ({
    path: entry.path,
    name: entry.name,
    isDirectory: entry.isDirectory,
    sha: entry.sha,
    isLocale: entry.isLocale,
  }))
}
