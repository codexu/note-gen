import { getCurrentFolder } from '@/lib/path'
import { captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import useArticleStore from '@/stores/article'
import { useSidebarStore } from '@/stores/sidebar'

let revealSequence = 0

export async function revealChatNote(path: string, { openInTab = false } = {}) {
  const request = ++revealSequence
  const workspaceIsCurrent = captureWikiWorkspaceGuard()
  const isCurrent = () => request === revealSequence && workspaceIsCurrent()
    && useArticleStore.getState().activeFilePath === path

  if (openInTab) {
    await useArticleStore.getState().setActiveFilePath(path, false, {
      createIfMissing: false,
      tabOpenMode: 'regular',
    })
    if (request !== revealSequence || !workspaceIsCurrent()) return
    if (!isCurrent()) throw new Error('ARTIFACT_TAB_UNAVAILABLE')
    await useSidebarStore.getState().showCenterPanel()
  }

  const { loadFileTree, loadCollapsibleFiles, ensurePathExpanded, setPendingFileRevealPath } = useArticleStore.getState()

  if (!isCurrent()) return
  const segments = path.split('/')
  const inTree = (key: string) => getCurrentFolder(key, useArticleStore.getState().fileTree)
  if (!useArticleStore.getState().fileTreeInitialized || (openInTab && !inTree(segments[0]))) {
    await loadFileTree({ skipRemoteSync: true })
  }

  let folder = ''
  for (let index = 0; index < segments.length - 1; index++) {
    if (!isCurrent()) return
    folder = folder ? `${folder}/${segments[index]}` : segments[index]
    // A script can create a new output underneath a previously cached folder.
    const force = openInTab && !inTree(`${folder}/${segments[index + 1]}`)
    await loadCollapsibleFiles(folder, { skipRemoteSync: true, force })
  }

  if (!isCurrent()) return
  if (openInTab && !inTree(path)) throw new Error('ARTIFACT_NOT_IN_TREE')
  await ensurePathExpanded(path)
  if (!isCurrent()) return
  const sidebar = useSidebarStore.getState()
  if (sidebar.leftSidebarTab !== 'files') await sidebar.setLeftSidebarTab('files')
  if (!isCurrent()) return
  if (!useSidebarStore.getState().leftSidebarVisible) await sidebar.toggleLeftSidebar()
  if (isCurrent()) setPendingFileRevealPath(path)
}
