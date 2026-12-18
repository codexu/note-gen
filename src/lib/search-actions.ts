import { getChatById } from '@/db/chats'
import { getConversation } from '@/db/conversations'
import { getMarkById } from '@/db/marks'
import useArticleStore from '@/stores/article'
import useCanvasStore from '@/stores/canvas'
import useChatStore from '@/stores/chat'
import emitter, { type Events } from './emitter'
import { getPathName } from './path'
import { getActivePluginEditor } from './plugins/editor-bridge'
import type { SearchResult } from './search-utils'
import { ensureLocalLibraryFile, isLocalLibraryFile } from './sync/remote-library'
import { captureWikiWorkspaceGuard } from './wiki/context'
import { getFilePathOptions, isAbsoluteFsPath } from './workspace'

export async function validConversation(item: SearchResult) {
  if (!item.conversationId) return false
  const conversation = await getConversation(item.conversationId)
  if (!conversation || conversation.archivedAt != null || conversation.syncId !== item.conversationSyncId) return false
  if (!item.chatId) return true
  const message = await getChatById(item.chatId)
  return Boolean(message && message.conversationId === conversation.id && (message.type === 'chat' || message.type === 'note'))
}

export async function resolveSearchFile(item: SearchResult) {
  const path = item.path
  if (!path || path.includes('://') || isAbsoluteFsPath(path) || path.split(/[\\/]/).includes('..')) return false
  return item.remote ? ensureLocalLibraryFile(path) : isLocalLibraryFile(path)
}

export async function attachSearchResult(item: SearchResult, mobile: boolean, signal: AbortSignal) {
  const sameWorkspace = captureWikiWorkspaceGuard()
  const chat = useChatStore.getState()
  let source: Events['search-add-context']['source']
  if (item.path && item.type === 'article') {
    if (!await resolveSearchFile(item)) return false
    const file = await getFilePathOptions(item.path)
    source = { kind: 'file', file: {
      name: getPathName(item.path), relativePath: item.path, path: file.baseDir === undefined ? file.path : item.path,
    } }
  } else if (item.markId) {
    const mark = await getMarkById(item.markId)
    if (!mark || mark.deleted) return false
    source = { kind: 'record', mark }
  } else if (item.canvasId) {
    const project = await useCanvasStore.getState().loadProject(item.canvasId)
    if (!project || project.deletedAt) return false
    const document = useCanvasStore.getState().documents[project.id] ?? project.document
    source = { kind: 'canvas', project: { ...project, document } }
  } else if (item.conversationId && item.snippet && await validConversation(item)) {
    source = { kind: 'conversation', key: `${item.key}:${item.chatId ?? 'title'}`, title: item.title, excerpt: item.snippet }
  } else return false

  const current = useChatStore.getState()
  if (signal.aborted || !sameWorkspace() || current.currentConversationId !== chat.currentConversationId
    || current.isTemporaryConversation !== chat.isTemporaryConversation || current.placeholderSequence !== chat.placeholderSequence) return false
  if (item.remote && item.path) useArticleStore.getState().markFileLocal(item.path)
  if (!mobile) emitter.emit('reveal-chat-panel')
  let accepted = false
  emitter.emit('search-add-context', { source, accept: () => { accepted = true } })
  return accepted
}

// A mobile search starts in Chat. Allow the same note's cached editor to become
// active after navigation, without ever falling back to writing the file on disk.
export async function insertSearchSnippet(path: string, text: string, mobile: boolean, signal: AbortSignal) {
  const sameWorkspace = captureWikiWorkspaceGuard()
  const deadline = Date.now() + (mobile ? 3000 : 1000)
  const writing = () => window.location.pathname.replace(/\/$/, '') === '/mobile/writing'
  let arrived = false
  const cancelled = () => signal.aborted || (mobile && arrived && !writing()) || !sameWorkspace() || useArticleStore.getState().activeFilePath !== path
    || Date.now() >= deadline
  if (!path || !text || cancelled()) return false
  let editor = mobile ? null : await getActivePluginEditor()
  while (mobile && !editor && !cancelled()) {
    await new Promise(resolve => window.setTimeout(resolve, 50))
    if (!writing()) {
      if (window.location.pathname.replace(/\/$/, '') !== '/mobile/chat') return false
      continue
    }
    arrived = true
    editor = await getActivePluginEditor()
  }
  if (!editor || editor.composing || editor.path !== path.normalize('NFC').replaceAll('\\', '/') || cancelled()) return false
  const expectedVersion = editor.revision
  return new Promise<boolean>(resolve => {
    const timer = window.setTimeout(() => resolve(false), deadline - Date.now())
    emitter.emit('editor-insert', {
      filePath: path, content: text, expectedVersion, isCancelled: cancelled, requireEditable: true,
      resolve: result => {
        window.clearTimeout(timer)
        resolve(result.success)
      },
    })
  })
}
