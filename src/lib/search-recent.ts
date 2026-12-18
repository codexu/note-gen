import { Store } from '@tauri-apps/plugin-store'
import type { EditorWorkspaceLayout } from '@/app/core/main/editor/editor-group-layout'
import { getWorkspacePath, isAbsoluteFsPath } from './workspace'
import { isLocalLibraryFile } from './sync/remote-library'
import { fileResult } from './search-utils'

export async function searchWorkspaceKey() {
  const workspace = await getWorkspacePath()
  return workspace.isCustom ? workspace.path.trim().replaceAll('\\', '/').replace(/\/+$/, '') : '__default__'
}

// Mobile has no editor tab history. Keep at most five paths per workspace in memory.
const mobilePaths = new Map<string, string[]>()

export function rememberMobileNote(workspace: string, path: string) {
  const previous = mobilePaths.get(workspace) ?? []
  mobilePaths.set(workspace, [path, ...previous.filter(item => item !== path)].slice(0, 5))
}

export async function recentNotes(mobile: boolean) {
  const workspace = await searchWorkspaceKey()
  let paths = mobilePaths.get(workspace) ?? []
  if (!mobile) {
    const store = await Store.load('store.json')
    const layout = await store.get<EditorWorkspaceLayout>('editorWorkspaceLayout:main')
    if (layout?.workspaceKey !== workspace || !Array.isArray(layout.navigationHistory)) return []
    paths = layout.navigationHistory.slice(0, layout.navigationIndex + 1).reverse()
      .filter(entry => !entry.isFolder && entry.kind === 'file').map(entry => entry.path)
  }
  const candidates = [...new Set(paths)].filter(path => path && !isAbsoluteFsPath(path)
    && !path.includes('://') && !path.split(/[\\/]/).includes('..')).slice(0, 5)
  const present = await Promise.all(candidates.map(path => isLocalLibraryFile(path).catch(() => false)))
  return candidates.filter((_, index) => present[index]).map(path => fileResult(path))
}
