import { createCanvasTab } from '@/app/core/main/canvas/canvas-tab'
import { createRecordTab, getRecordTabPath } from '@/app/core/main/mark/mark-record-tab'
import { getMarkById, type Mark } from '@/db/marks'
import useArticleStore, { beginDeferredFileActivation, isDeferredFileActivationCurrent, type OpenTabInfo } from '@/stores/article'
import useMarkStore from '@/stores/mark'
import useCanvasStore from '@/stores/canvas'
import { useSidebarStore } from '@/stores/sidebar'
import { prepareActiveEditorDeactivationDurably } from './editor-deactivation'
import { captureWikiWorkspaceGuard } from './wiki/context'
import useChatStore from '@/stores/chat'
import emitter from './emitter'
import { resolveSearchFile, validConversation } from './search-actions'
import type { SearchResult } from './search-utils'

export async function openSearchResult(
  item: SearchResult,
  mobile: boolean,
  signal: AbortSignal,
  recordLabel: (type: Mark['type']) => string,
  mode: 'preview' | 'regular' = 'preview',
  autoSync = true,
) {
  const intent = beginDeferredFileActivation()
  const sameWorkspace = captureWikiWorkspaceGuard()
  const current = () => !signal.aborted && sameWorkspace() && isDeferredFileActivationCurrent(intent)
  if (item.type === 'conversation' && item.conversationId) {
    const chat = useChatStore.getState()
    if (chat.loading && chat.currentConversationId === null) return 'blocked'
    const canSwitch = () => {
      const state = useChatStore.getState()
      return current() && state.currentConversationId === chat.currentConversationId
        && state.isTemporaryConversation === chat.isTemporaryConversation
        && state.placeholderSequence === chat.placeholderSequence
        && (!chat.isTemporaryConversation || chat.chats.length === state.chats.length)
        && state.conversations.some(row => row.syncId === item.conversationSyncId && row.archivedAt == null)
    }
    if (!await validConversation(item)) return 'missing'
    if (!canSwitch()) return
    if (chat.currentConversationId !== item.conversationId) {
      await chat.switchConversation(item.conversationId, canSwitch)
    }
    if (!current() || useChatStore.getState().currentConversationId !== item.conversationId) return
    if (!mobile) emitter.emit('reveal-chat-panel')
    if (item.chatId && !item.latestMessage) emitter.emit('chat-history-focus', { conversationId: item.conversationId, chatId: item.chatId })
    return '/mobile/chat'
  }
  const article = useArticleStore.getState()
  const canvas = useCanvasStore.getState()
  article.setPendingSearchKeyword('')
  canvas.setPendingFocus(null)

  if (!mobile) {
    await useSidebarStore.getState().showCenterPanel()
    if (!current()) return
  }

  async function activateTab(tab: OpenTabInfo) {
    const added = article.addTab(tab)
    const state = useArticleStore.getState()
    const accepted = state.openTabs.some(candidate => candidate.id === state.activeTabId && candidate.path === tab.path)
    if (!accepted) {
      await added
      return false
    }
    // Canvas activation already clears the file. Record tabs still need it here.
    if (tab.kind === 'record') {
      await Promise.all([added, article.setActiveFilePath('', true, { deactivationAlreadyPrepared: true })])
    } else {
      await added
    }
    const latest = useArticleStore.getState()
    return !signal.aborted && sameWorkspace() && latest.activeTabId === state.activeTabId && !latest.activeFilePath
  }

  if (item.type === 'record' && item.markId) {
    const mark = await getMarkById(item.markId)
    if (!current()) return
    if (!mark || mark.deleted) return 'missing'
    if (!mobile) {
      if (!await activateTab(createRecordTab(mark, recordLabel(mark.type)))) return 'blocked'
      useMarkStore.getState().setActiveMarkId(mark.id)
    }
    if (item.locate) article.setPendingSearchKeyword(item.locate, getRecordTabPath(mark.id))
    return mobile ? `/mobile/record/detail?id=${mark.id}` : '/core/main'
  }

  if (item.type === 'canvas' && item.canvasId) {
    const project = await canvas.loadProject(item.canvasId)
    if (!current()) return
    if (!project || project.deletedAt) return 'missing'
    if (!mobile) {
      if (!await activateTab(createCanvasTab(project))) return 'blocked'
      canvas.setActiveCanvasId(project.id)
    }
    if (item.nodeIds?.length) canvas.setPendingFocus({ canvasId: project.id, nodeIds: item.nodeIds })
    return mobile ? `/mobile/canvas/editor?id=${encodeURIComponent(project.id)}` : '/core/main'
  }

  const path = item.path
  if (!path) return 'missing'
  const available = await resolveSearchFile(item)
  if (!current()) return
  if (!available) return item.remote ? 'download' : 'missing'
  if (item.remote) article.markFileLocal(path)
  // Reopening the active note would clear its live text and start a disk read.
  const live = useArticleStore.getState()
  if (live.activeFilePath === path && (mobile || live.openTabs.some(tab =>
    tab.id === live.activeTabId && tab.path === path
  ))) {
    const tab = live.openTabs.find(tab => tab.id === live.activeTabId)
    if (mode === 'regular' && tab?.preview) await live.setTabDisposition(tab.id, 'regular')
    if (item.locate) live.setPendingSearchKeyword(item.locate, path)
    return mobile ? '/mobile/writing' : '/core/main'
  }
  if (!article.fileTreeInitialized) {
    await article.loadFileTree({ skipRemoteSync: true })
    if (!current()) return
  }
  await article.ensurePathExpanded(path)
  if (!current()) return
  if (mobile && live.activeFilePath) {
    if (!await prepareActiveEditorDeactivationDurably(live.activeFilePath)) return 'blocked'
    if (!current() || useArticleStore.getState().activeFilePath !== live.activeFilePath) return
  }
  // Activation itself advances the store's intent counter. Publish the keyword
  // only after the target path has been accepted, before waiting for persistence.
  const activation = article.setActiveFilePath(path, autoSync, {
    createIfMissing: false, tabOpenMode: mobile ? undefined : mode,
    deactivationAlreadyPrepared: mobile && Boolean(live.activeFilePath),
  })
  if (useArticleStore.getState().activeFilePath === path && item.locate) {
    article.setPendingSearchKeyword(item.locate, path)
  }
  await activation
  if (signal.aborted || !sameWorkspace()) return
  if (useArticleStore.getState().activeFilePath !== path) return 'blocked'
  return mobile ? '/mobile/writing' : '/core/main'
}
