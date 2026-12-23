import { invoke, Resource } from '@tauri-apps/api/core'
import type { DirEntry } from '@tauri-apps/plugin-fs'

type Workspace = { isCustom: boolean; path: string }

// Each iterator owns one webview resource. return() also closes the handle
// when navigation or a new search interrupts a pending read.
export async function* directoryPages(workspace: Workspace, directory: string) {
  const root = workspace.isCustom ? workspace.path : null
  let handle: Resource | undefined
  try {
    do {
      const [entries, cursor] = await invoke<[DirEntry[], number | null]>('read_mobile_directory', {
        root, directory, cursor: handle?.rid ?? null,
      })
      if (cursor !== null) handle ??= new Resource(cursor)
      if (cursor === null && handle) {
        await handle.close()
        handle = undefined
      }
      yield { entries, more: cursor !== null }
    } while (handle)
  } finally {
    await handle?.close()
  }
}

// Match the native directory iterator's maximum batch size.
export const MOBILE_DIRECTORY_BATCH = 80
type Times = { createdAt?: number | null; modifiedAt?: number | null; size: number }

export function readWorkspaceMetadata(workspace: Workspace, paths: string[]) {
  return invoke<(Times | null)[]>('read_mobile_metadata', {
    root: workspace.isCustom ? workspace.path : null,
    paths,
  })
}

export async function readMobileMetadata(workspace: Workspace, paths: string[]) {
  const rows = await readWorkspaceMetadata(workspace, paths)
  return rows.map(row => row && ({
    createdAt: row.createdAt == null ? undefined : new Date(row.createdAt).toISOString(),
    modifiedAt: row.modifiedAt == null ? undefined : new Date(row.modifiedAt).toISOString(),
    size: row.size,
  }))
}
