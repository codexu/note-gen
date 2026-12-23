import { isFileTreeEntryVisible, type FileTreeVisibilityOptions } from '@/app/core/main/file/file-tree-model'
import { isWikiRootFolder } from '@/lib/wiki/path'
import type { DirTree, SortDirection, SortType } from '@/stores/article'
import { isMarkdownFile, normalizePath } from './browser-utils'
import type { BrowserEntry } from './types'

type Row = {
  entry: BrowserEntry
  rank: number
  date?: string
  time: number
}

function unchanged(row: Row, node: DirTree, date?: string) {
  const entry = row.entry
  return (entry.type === 'folder') === node.isDirectory && entry.isLocale === node.isLocale
    && entry.isLoading === (node.loading || node.isEditing) && entry.isSymlink === node.isSymlink
    && entry.sha === node.sha && entry.modifiedAt === node.modifiedAt && entry.size === node.size
    && row.date === date
}

// One selector per directory and sort configuration. Store nodes can mutate
// in place, so compare the small row snapshots, never just node references.
export function createDirectorySelector(
  directory: string,
  sort: SortType,
  direction: SortDirection,
  assets: boolean,
  visibility: FileTreeVisibilityOptions,
) {
  const names = new Intl.Collator(undefined, { numeric: true })
  const sign = sort !== 'none' && direction === 'desc' ? -1 : 1
  const compare = (a: Row, b: Row) => {
    if (a.rank !== b.rank) return a.rank - b.rank
    if (a.time !== b.time) return sign * (a.time - b.time)
    const result = names.compare(a.entry.name, b.entry.name)
    if (result || a.entry.name === b.entry.name) return sign * result
    // Numeric collation can consider distinct names such as 1.md and 01.md equal.
    return a.entry.name < b.entry.name ? -sign : sign
  }
  const prefix = directory ? directory + '/' : ''
  let previous = new Map<string, Row>()
  let ordered: Row[] = []
  let entries: BrowserEntry[] = []

  return (children: DirTree[]) => {
    const next = new Map<string, Row>()
    const nodes = new Map<string, DirTree>()
    const changed: Row[] = []
    for (const node of children) {
      if (!node.isDirectory && !assets && !isMarkdownFile(node)) continue
      if (!isFileTreeEntryVisible(node, visibility) || visibility.isPathHidden?.(prefix + node.name)) continue
      const date = sort === 'created' ? node.createdAt : sort === 'modified' ? node.modifiedAt : undefined
      const cached = previous.get(node.name)
      nodes.set(node.name, node)
      if (cached && unchanged(cached, node, date)) {
        next.set(node.name, cached)
        continue
      }
      const row: Row = {
        rank: !node.isDirectory ? 2 : !directory && isWikiRootFolder(node.name) ? 0 : 1,
        date, time: date ? Date.parse(date) || 0 : 0,
        entry: {
          name: node.name, type: node.isDirectory ? 'folder' : 'file',
          relativePath: normalizePath(prefix + node.name),
          isLocale: node.isLocale, sha: node.sha, isLoading: node.loading || node.isEditing,
          isSymlink: node.isSymlink, modifiedAt: node.modifiedAt, size: node.size,
        },
      }
      next.set(node.name, row)
      changed.push(row)
    }

    if (changed.length || next.size !== previous.size) {
      changed.sort(compare)
      const merged: Row[] = []
      let index = 0
      for (const row of ordered) {
        if (next.get(row.entry.name) !== row) continue
        while (index < changed.length && compare(changed[index], row) < 0) merged.push(changed[index++])
        merged.push(row)
      }
      while (index < changed.length) merged.push(changed[index++])
      ordered = merged
      entries = merged.map(row => row.entry)
      previous = next
    }

    // Count only children of folders that actually reach the virtual window.
    const folders = new Map<string, BrowserEntry>()
    function displayEntry(entry: BrowserEntry) {
      if (entry.type === 'file') return entry
      const node = nodes.get(entry.name)
      if (!node?.children?.length || node.childrenLoaded === false) return entry
      const cached = folders.get(entry.name)
      if (cached) return cached
      let fileCount = 0
      let folderCount = 0
      for (const child of node.children) {
        if (!isFileTreeEntryVisible(child, visibility) || visibility.isPathHidden?.(entry.relativePath + '/' + child.name)) continue
        if (child.isFile) fileCount++
        if (child.isDirectory) folderCount++
      }
      const display = fileCount || folderCount ? { ...entry, fileCount, folderCount } : entry
      folders.set(entry.name, display)
      return display
    }
    return { entries, nodes, displayEntry }
  }
}
