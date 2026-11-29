import { captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import useArticleStore from '@/stores/article'
import { useSidebarStore } from '@/stores/sidebar'

export async function revealChatNote(path: string) {
  const workspaceIsCurrent = captureWikiWorkspaceGuard()
  const isCurrent = () => workspaceIsCurrent() && useArticleStore.getState().activeFilePath === path
  const { loadFileTree, loadCollapsibleFiles, ensurePathExpanded, setPendingFileRevealPath } = useArticleStore.getState()

  if (!isCurrent()) return
  if (!useArticleStore.getState().fileTreeInitialized) await loadFileTree({ skipRemoteSync: true })

  let folder = ''
  for (const segment of path.split('/').slice(0, -1)) {
    if (!isCurrent()) return
    folder = folder ? `${folder}/${segment}` : segment
    await loadCollapsibleFiles(folder, { skipRemoteSync: true })
  }

  if (!isCurrent()) return
  await ensurePathExpanded(path)
  if (!isCurrent()) return
  const sidebar = useSidebarStore.getState()
  if (sidebar.leftSidebarTab !== 'files') await sidebar.setLeftSidebarTab('files')
  if (!isCurrent()) return
  if (!useSidebarStore.getState().leftSidebarVisible) await sidebar.toggleLeftSidebar()
  if (isCurrent()) setPendingFileRevealPath(path)
}
