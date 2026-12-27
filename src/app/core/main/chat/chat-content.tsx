'use client'

import { MobileLoading, MobileState } from '@/app/mobile/components/mobile-feedback'
import { useMobileChatSession } from '@/contexts/mobile-chat-session'
import { listTextSizes } from '@/contexts/text-size-context'
import { useMobileSearch } from '@/stores/mobile-search'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import React from 'react'
import useChatStore, { currentArchivedConversation } from '@/stores/chat'
import { onForegroundIdle } from '@/app/mobile/foreground'
import { ArrowDown, BotMessageSquare, ChevronDown, X, Loader2, QuoteIcon } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Chat } from '@/db/chats'
import type { RagSourceDetail } from '@/types/knowledge'
import ChatPreview from './chat-preview'
import './chat.css'
import { NoteOutput } from './message-control/note-output'
import { MarkText } from './message-control/mark-text'
import { ChatClipboard } from './chat-clipboard'
import MessageControl from './message-control'
import { ReadAloudControl } from './message-control/read-aloud-control'
import { CopyControl } from './message-control/copy-control'
import { MessageInfo } from './message-control/message-info'
import { TooltipButton } from '@/components/tooltip-button'
import ChatEmpty from './chat-empty'
import { useTranslations } from 'next-intl'
import ChatThinking from './chat-thinking'
import { Separator } from '@/components/ui/separator'
import { Button } from '@/components/ui/button'
import { McpToolCallCard } from './mcp-tool-call'
import { AgentExecutionStatus } from './agent-execution-status'
import { AgentPanelWithRag } from './agent-panel-with-rag'
import { CreatedConversations } from './created-conversations'
import { groupScheduledMessages, ScheduledMessage } from './scheduled-message'
import { previewEditorImage } from '@/stores/mobile-preview'
import { ChatImages, GeneratedImages } from "./chat-images"
import {
  buildChatImageContext,
  parseChatImageAnalyses,
  serializeChatImageAnalyses,
  type PersistedChatImageAnalysis,
} from '@/lib/chat-image-context'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { useMobileChatScroll, type ReadingPositions } from './use-mobile-chat-scroll'
import { useIsMobileApp, useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { parsePersistedChatAttachments } from '@/lib/chat-attachments'
import { ChatAttachmentSummary } from './chat-file-attachments'
import emitter, { type Events } from '@/lib/emitter'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
} from '@/components/ui/message-scroller'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { parseModelChangeMarker } from './model-selection'
import { MessageServiceActions } from '@/components/plugins/plugin-chat-services'
import { PluginChatMessageActions } from '@/components/plugins/plugin-embedded-views'
import { getAgentArtifactPaths } from '@/lib/agent/artifacts'
import { ChatUiMessages } from '@/components/chat-ui/chat-ui-messages'
import { ChatResponse } from '@/components/chat-ui/chat-response'
import { createWorkspaceNoteLinks } from '@/components/markdown/remark-note-links'
import type { ChatWorkspaceNotes } from '@/components/chat-ui/response-context'
import { getAllMarkdownFiles } from '@/lib/files'
import { getWorkspacePath } from '@/lib/workspace'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { fingerprintWorkspaceIdentity } from '@/lib/chat-ui/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'

interface DisplayedConversationCompaction {
  revision: number
  coveredThroughChatId: number
  sourceTokenCount: number
  summaryTokenCount: number
  summary: string
}

type HistoryTarget = Events['chat-history-focus']

const HISTORY_PAGE_SIZE = 20

// Keep the store complete for AI context and export. A growing reply or a
// new send must not push already mounted messages out of the viewport.
function useChatHistoryWindow(
  chats: Chat[], conversationId: number | null, placeholderSequence: number,
  savedId: string | undefined, focusedId: number | null,
) {
  const reset = useInputsChanged([conversationId, placeholderSequence, chats.length > 0], true)
  const focusChanged = useInputsChanged([focusedId])
  const [historyStart, setHistoryStart] = useState(0)
  const newestPage = Math.max(0, chats.length - HISTORY_PAGE_SIZE)
  let start = reset ? newestPage : Math.min(historyStart, newestPage)
  if (reset || focusChanged) {
    const destination = focusedId ?? (reset && savedId ? Number(savedId) : undefined)
    if (destination !== undefined) {
      const index = chats.findIndex(chat => chat.id === destination)
      if (index >= 0) start = Math.min(start, Math.max(0, index - HISTORY_PAGE_SIZE))
    }
  }
  if (start !== historyStart) setHistoryStart(start)
  const loadEarlier = useCallback(() => setHistoryStart(Math.max(0, start - HISTORY_PAGE_SIZE)), [start])
  const visibleChats = useMemo(() => start ? chats.slice(start) : chats, [chats, start])
  return { visibleChats, loadEarlier: start > 0 ? loadEarlier : undefined }
}

function ChatViewport({ chats, children, positions, positionKey, streaming, target, onHighlight, loadEarlier }: {
  loadEarlier?: () => void
  chats: Chat[]
  children: React.ReactNode
  positions: ReadingPositions
  positionKey: string | null
  streaming: boolean
  target: HistoryTarget | null
  onHighlight: (id: number | null) => void
}) {
  const mobile = useIsMobileApp()
  const session = useMobileChatSession()
  const desktopScale = useSettingStore(state => mobile ? 100 : state.contentTextScale)
  const scale = Number.isFinite(desktopScale) && desktopScale >= 75 && desktopScale <= 150 ? desktopScale : 100
  const bodySize = mobile ? (listTextSizes.get(session?.textSize ?? 'sm') ?? 14) : 16 * scale / 100
  const t = useTranslations('record.chat')
  const hasMessages = chats.length > 0
  const { viewport, resume, jump } = useMobileChatScroll(mobile && hasMessages, positions, positionKey, loadEarlier)
  const { scrollToEnd } = useMessageScroller()
  const { end: canScrollDown } = useMessageScrollerScrollable()
  const previousCount = useRef(chats.length)
  const followFrame = useRef<number | null>(null)

  // A page of collapsed schedule runs may not fill the viewport. In that
  // case there is no upward scroll gesture to request the preceding page.
  useEffect(() => {
    const view = viewport.current
    if (!view || !loadEarlier) return
    const observer = new ResizeObserver(() => {
      if (view.clientHeight && view.scrollHeight <= view.clientHeight + 8) loadEarlier()
    })
    observer.observe(view)
    if (view.firstElementChild) observer.observe(view.firstElementChild)
    return () => observer.disconnect()
  }, [loadEarlier, viewport])

  // Mobile follows the send gesture. A queued follow-up can reach the list
  // much later, after the reader has already scrolled back up.
  useEffect(() => {
    if (!mobile) return
    emitter.on('mobile-chat-follow', resume)
    return () => emitter.off('mobile-chat-follow', resume)
  }, [mobile, resume])

  useLayoutEffect(() => {
    const from = previousCount.current
    previousCount.current = chats.length
    if (!mobile && chats.length > from && chats.slice(from).some(chat => chat.role === 'user' && chat.type === 'chat')) {
      scrollToEnd()
    }
  }, [chats, mobile, scrollToEnd])

  const cancelFollow = useCallback(() => {
    if (followFrame.current === null) return
    cancelAnimationFrame(followFrame.current)
    followFrame.current = null
  }, [])
  useEffect(() => cancelFollow, [cancelFollow])

  // MessageScroller 收到滚动手势就会暂停跟随。在底部继续下滑或仅滚动
  // 内层代码块时，外层没有 scroll 事件来恢复跟随。
  function followIfStationary() {
    if (canScrollDown || followFrame.current !== null) return
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = null
      scrollToEnd()
    })
  }

  return (
    <>
      <MessageScrollerViewport
        id="chats-wrapper"
        style={{ '--chat-body-size': `${bodySize}px` } as React.CSSProperties}
        ref={viewport}
        aria-label={t('messageList')}
        className="overflow-x-hidden p-4"
        preserveScrollOnPrepend
        onScroll={mobile ? undefined : ({ currentTarget: view }) => {
          cancelFollow()
          if (loadEarlier && view.scrollTop <= 320 && view.scrollHeight - view.clientHeight - view.scrollTop > 8) {
            loadEarlier()
          }
        }}
        onWheel={mobile ? undefined : followIfStationary}
        onTouchMove={mobile ? undefined : followIfStationary}
        onKeyDown={event => {
          if (!mobile && ['ArrowDown', 'PageDown', 'End', ' '].includes(event.key) && !event.shiftKey) followIfStationary()
        }}
      >
        {children}
      </MessageScrollerViewport>
      {mobile && hasMessages && (
        <MessageScrollerButton
          aria-label={t('jumpToLatest')}
          size={streaming ? 'default' : 'icon'}
          className="bottom-2 z-10 h-11 rounded-full border bg-background shadow-sm motion-reduce:transition-none"
          onPointerDown={event => event.preventDefault()}
          onClick={event => {
            event.preventDefault()
            mobileHaptic('selection')
            window.getSelection()?.removeAllRanges()
            resume()
          }}
        >
          <ArrowDown />
          {streaming && <span className="text-xs">{t('replyInProgress')}</span>}
        </MessageScrollerButton>
      )}
      {!mobile && <MessageScrollerButton behavior={streaming ? 'auto' : 'smooth'} />}
      <ChatHistoryFocus target={target} onHighlight={onHighlight} jump={mobile ? jump : undefined} />
    </>
  )
}

function ChatHistoryFocus({ target, onHighlight, jump }: {
  jump?: (id: string) => boolean
  target: HistoryTarget | null
  onHighlight: (id: number | null) => void
}) {
  const { scrollToMessage } = useMessageScroller()

  useEffect(() => {
    if (!target) return
    const { conversationId, chatId } = target
    const scrollToMatch = () => useChatStore.getState().currentConversationId === conversationId
      && (jump ? jump(String(chatId)) : scrollToMessage(String(chatId), { align: 'start' }))
    // 在命中的报告拆组、展开并挂载后，再等待滚动容器完成默认定位。
    let frame: number
    let timer: number | undefined
    let attempts = 0
    const focus = () => {
      if (useChatStore.getState().currentConversationId !== conversationId) return
      if (!scrollToMatch() && ++attempts < 5) {
        frame = requestAnimationFrame(focus)
        return
      }
      // 离屏消息使用 content-visibility，进入视口后再按实际高度对齐一次。
      frame = requestAnimationFrame(scrollToMatch)
      onHighlight(chatId)
      timer = window.setTimeout(() => onHighlight(null), 1800)
    }
    frame = requestAnimationFrame(focus)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      onHighlight(null)
    }
  }, [target, onHighlight, scrollToMessage, jump])

  return null
}

const ChatContent = React.memo(function ChatContent() {
  const chats = useChatStore(state => state.chats)
  const init = useChatStore(state => state.init)
  const running = useChatStore(state => state.agentState.isRunning)
  const activeChatId = useChatStore(state => state.agentState.activeChatId)
  const loading = useChatStore(state => state.loading)
  const currentConversationId = useChatStore(state => state.currentConversationId)
  const placeholderSequence = useChatStore(state => state.placeholderSequence)
  const archived = !!useChatStore(currentArchivedConversation)
  const mobile = useIsMobileApp()
  const session = useMobileChatSession()
  const [localPositions] = useState<ReadingPositions>(() => new Map())
  const positions = session?.positions ?? localPositions
  const workspaceKey = useSettingStore(state => state.workspacePath)
  const positionKey = currentConversationId ? JSON.stringify([workspaceKey, currentConversationId]) : null
  const t = useTranslations()
  // A result opened outside Chat can arrive before the event listener mounts.
  const [searchTarget, setSearchTarget] = useState<HistoryTarget | null>(() => {
    const focus = useMobileSearch.getState().destination?.focus
    return focus?.conversationId === currentConversationId ? focus ?? null : null
  })
  const [highlightedChatId, setHighlightedChatId] = useState<number | null>(null)
  const target = searchTarget?.conversationId === currentConversationId ? searchTarget : null
  const focusedChatId = target?.chatId ?? null
  const { visibleChats, loadEarlier } = useChatHistoryWindow(
    chats, currentConversationId, placeholderSequence,
    positionKey ? positions.get(positionKey)?.id : undefined, focusedChatId,
  )
  const rows = useMemo(() => groupScheduledMessages(visibleChats, focusedChatId), [visibleChats, focusedChatId])
  const [compactionRunning, setCompactionRunning] = useState(false)
  const [latestCompaction, setLatestCompaction] = useState<DisplayedConversationCompaction | null>(null)
  const [expandedCompactionRevision, setExpandedCompactionRevision] = useState<number | null>(null)

  const [readStatus, setReadStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [readAttempt, setReadAttempt] = useState(0)
  useEffect(() => {
    let current = true
    void init().then(() => {
      if (current) setReadStatus('ready')
    }).catch(error => {
      if (!current) return
      console.error('Could not restore conversation', error)
      setReadStatus('failed')
    })
    return () => { current = false }
  }, [init, readAttempt])

  useEffect(() => {
    emitter.on('chat-history-focus', setSearchTarget)
    return () => emitter.off('chat-history-focus', setSearchTarget)
  }, [])

  if (useInputsChanged([currentConversationId, placeholderSequence]) && readStatus === 'failed') {
    setReadStatus('ready')
  }

  if (useInputsChanged([currentConversationId])) {
    setSearchTarget(current => current?.conversationId === currentConversationId ? current : null)
    setCompactionRunning(false)
    setLatestCompaction(null)
    setExpandedCompactionRevision(null)
  }

  useEffect(() => {
    let cancelled = false

    if (!currentConversationId) {
      return
    }

    void import('@/db/conversation-compactions')
      .then(({ getLatestConversationCompaction }) =>
        getLatestConversationCompaction(currentConversationId)
      )
      .then(compaction => {
        if (!cancelled) {
          setLatestCompaction(compaction)
        }
      })
      .catch(error => {
        console.error('[ConversationCompaction] Failed to load display state:', error)
      })

    return () => {
      cancelled = true
    }
  }, [currentConversationId])

  useEffect(() => {
    const handleStatus = (event: {
      conversationId: number
      status: 'running' | 'completed' | 'failed'
      revision?: number
      coveredThroughChatId?: number
      sourceTokenCount?: number
      summaryTokenCount?: number
      summary?: string
    }) => {
      if (event.conversationId !== currentConversationId) {
        return
      }

      setCompactionRunning(event.status === 'running')
      if (
        event.status === 'completed'
        && typeof event.revision === 'number'
        && typeof event.coveredThroughChatId === 'number'
        && typeof event.sourceTokenCount === 'number'
        && typeof event.summaryTokenCount === 'number'
        && typeof event.summary === 'string'
      ) {
        setLatestCompaction({
          revision: event.revision,
          coveredThroughChatId: event.coveredThroughChatId,
          sourceTokenCount: event.sourceTokenCount,
          summaryTokenCount: event.summaryTokenCount,
          summary: event.summary,
        })
      }
    }

    emitter.on('conversation-compaction-status', handleStatus)
    return () => {
      emitter.off('conversation-compaction-status', handleStatus)
    }
  }, [currentConversationId])

  const activeCompaction = useMemo(() => {
    if (!latestCompaction) {
      return null
    }

    const lastClear = chats.findLast(chat => chat.type === 'clear')
    return lastClear && latestCompaction.coveredThroughChatId <= lastClear.id
      ? null
      : latestCompaction
  }, [chats, latestCompaction])

  const compactedMessageCount = useMemo(() => {
    if (!activeCompaction) {
      return 0
    }

    const lastClearIndex = chats.findLastIndex(chat => chat.type === 'clear')
    return chats
      .slice(lastClearIndex + 1)
      .filter(chat =>
        (chat.type === 'chat' || chat.type === 'note')
        && chat.id <= activeCompaction.coveredThroughChatId
      )
      .length
  }, [activeCompaction, chats])

  // 判断是否应该显示 loading：loading=true 且最后一个 AI 消息还没有内容
  const shouldShowLoading = useMemo(() => {
    if (!loading) return false
    if (compactionRunning) return false
    if (running) return false

    const lastChat = chats[chats.length - 1]
    // 如果最后一个消息是 system 角色且有内容或思考内容，说明 AI 已经开始输出了
    if (lastChat?.role === 'system' && (lastChat.content || lastChat.thinking)) {
      return false
    }

    return true
  }, [loading, compactionRunning, running, chats])

  const fileTree = useArticleStore(state => state.fileTree)
  const latestNoteReplyId = visibleChats.findLast(chat => chat.role === 'system' && chat.agentHistory
    && (/\.md/i.test(chat.content ?? '') || /\.md/i.test(chat.uiBlocks ?? '')))?.id
  const [workspaceNotes, setWorkspaceNotes] = useState<(ChatWorkspaceNotes & { workspaceKey: string })>()
  useEffect(() => {
    if (latestNoteReplyId === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    const loadNotes = async () => {
      const workspace = await getWorkspacePath()
      if (signal.aborted) return
      const identity = getSkillWorkspaceIdentity(workspace)
      const files = await getAllMarkdownFiles(false, true, { signal, onReadError: () => undefined })
      if (signal.aborted) return
      const fingerprint = await fingerprintWorkspaceIdentity(identity)
      const currentIdentity = getSkillWorkspaceIdentity(await getWorkspacePath())
      if (signal.aborted || currentIdentity !== identity || useSettingStore.getState().workspacePath !== workspaceKey) return
      const links = createWorkspaceNoteLinks(files.map(file => file.relativePath))
      setWorkspaceNotes(previous => {
        if (previous?.workspaceKey === workspaceKey && previous.fingerprint === fingerprint
          && previous.links.notes.length === links.notes.length
          && links.notes.every((path, index) => path === previous.links.notes[index])) return previous
        return { workspaceKey, links, fingerprint, revision: (previous?.revision ?? 0) + 1 }
      })
    }
    const cancel = onForegroundIdle(() => {
      void loadNotes().catch(() => {
        if (!signal.aborted) setWorkspaceNotes(undefined)
      })
    })
    return () => {
      controller.abort()
      cancel()
    }
  }, [workspaceKey, fileTree, latestNoteReplyId])
  const notes = workspaceNotes?.workspaceKey === workspaceKey ? workspaceNotes : undefined

  return (
    <MessageScrollerProvider
      key={currentConversationId ?? `draft-${placeholderSequence}`}
      autoScroll={!mobile}
      defaultScrollPosition={mobile && !chats.length ? 'start' : 'end'}
      scrollMargin={16}
    >
      <MessageScroller className="flex-1">
        <ChatViewport
          chats={chats}
          positions={positions}
          positionKey={positionKey}
          loadEarlier={loadEarlier}
          streaming={loading || running}
          target={target}
          onHighlight={setHighlightedChatId}
        >
          <MessageScrollerContent
            className={cn("items-end gap-3", chats.length === 0 && "h-full")}
            spacerClassName="shrink-0"
          >
            {chats.length ? rows.map(({ chat, record, emptyRuns, latest }) => (
              <React.Fragment key={chat.id}>
                <MessageScrollerItem
                  messageId={String(chat.id)}
                  className={cn(
                    'w-full transition-[background-color,box-shadow] duration-300 motion-reduce:transition-none',
                    highlightedChatId === chat.id && 'rounded-lg bg-primary/5 ring-4 ring-primary/10'
                  )}
                >
                  {record ? (
                    <ScheduledMessage
                      chat={chat}
                      record={record}
                      running={record.status === 'running' && loading && (activeChatId === chat.id || chats.at(-1)?.id === chat.id)}
                      expanded={Boolean(latest)}
                      focused={focusedChatId === chat.id}
                      onDismissFocus={() => setSearchTarget(null)}
                      emptyRuns={emptyRuns}
                    >
                      {emptyRuns?.map(previous => (
                        <Message key={previous.id} chat={previous} workspaceNotes={notes} archived={archived} />
                      ))}
                      <Message chat={chat} workspaceNotes={notes} archived={archived} />
                    </ScheduledMessage>
                  ) : <Message chat={chat} workspaceNotes={notes} archived={archived} />}
                </MessageScrollerItem>
                {activeCompaction?.coveredThroughChatId === chat.id && (
                  <MessageScrollerItem className="w-full">
                    <div className="flex w-full flex-col gap-2 py-1 text-xs text-muted-foreground">
                      <div
                        className="flex w-full items-center gap-3"
                        title={`${activeCompaction.sourceTokenCount} → ${activeCompaction.summaryTokenCount} tokens`}
                      >
                        <Separator className="flex-1" />
                        <button
                          type="button"
                          className="flex items-center gap-1 transition-colors hover:text-foreground"
                          aria-expanded={expandedCompactionRevision === activeCompaction.revision}
                          onClick={() => setExpandedCompactionRevision(current => (
                            current === activeCompaction.revision ? null : activeCompaction.revision
                          ))}
                        >
                          <span>{t('record.chat.condensed.message', { count: compactedMessageCount })}</span>
                          <ChevronDown
                            className={cn(
                              "size-3.5 transition-transform",
                              expandedCompactionRevision === activeCompaction.revision && "rotate-180"
                            )}
                          />
                        </button>
                        <Separator className="flex-1" />
                      </div>
                      {expandedCompactionRevision === activeCompaction.revision && (
                        <div className="mx-auto w-full max-w-2xl rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed text-foreground whitespace-pre-wrap">
                          <div className="mb-2 font-medium">{t('record.chat.condensed.summary')}</div>
                          {activeCompaction.summary}
                        </div>
                      )}
                    </div>
                  </MessageScrollerItem>
                )}
              </React.Fragment>
            )) : (
              <MessageScrollerItem className="flex min-h-full w-full flex-1">
                {readStatus === 'loading' ? (
                  mobile ? <MobileLoading layout="history" /> : <Loader2 className="m-auto size-5 animate-spin text-muted-foreground" />
                ) : mobile && readStatus === 'failed' ? (
                  <div className="w-full">
                    <MobileState kind="error" title={t('mobileFeedback.history')} onAction={() => {
                      setReadStatus('loading')
                      setReadAttempt(value => value + 1)
                    }} />
                  </div>
                ) : <ChatEmpty />}
              </MessageScrollerItem>
            )}

            {compactionRunning && (
              <MessageScrollerItem className="w-full">
                <div className="flex w-full items-center gap-3 py-1 text-xs text-muted-foreground">
                  <Separator className="flex-1" />
                  <span className="flex items-center gap-2">
                    <Loader2 className="size-3.5 animate-spin" />
                    {t('record.chat.condensing')}
                  </span>
                  <Separator className="flex-1" />
                </div>
              </MessageScrollerItem>
            )}

            {shouldShowLoading && (
              <MessageScrollerItem className="w-full">
                <div className="flex w-full min-w-0">
                  <div className="flex flex-1 items-center gap-2 text-sm leading-6 text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" />
                    <span>{t('record.chat.input.agent.thinking')}</span>
                  </div>
                </div>
              </MessageScrollerItem>
            )}
          </MessageScrollerContent>
        </ChatViewport>
      </MessageScroller>
    </MessageScrollerProvider>
  )
})
ChatContent.displayName = 'ChatContent'

const MessageWrapper = React.memo(function MessageWrapper({ chat, children, archived }: { chat: Chat, children: React.ReactNode, archived: boolean }) {
  const deleteChat = useChatStore(state => state.deleteChat)
  const [showActions, setShowActions] = useState(false)
  const mobileApp = useIsMobileApp()
  const isMobile = useIsMobile()
  const t = useTranslations('common')

  const handleDelete = useCallback(() => {
    deleteChat(chat.id)
  }, [chat.id, deleteChat])

  function toggleActions(event: React.MouseEvent) {
    if (!isMobile || event.defaultPrevented || !(event.target instanceof Element)
      || event.target.closest('button, a, input, textarea, select, summary, [role="button"], [contenteditable], pre, [data-message-actions]')
      || window.getSelection()?.isCollapsed === false) return
    if (mobileApp && event.target instanceof HTMLImageElement && event.currentTarget instanceof HTMLElement) {
      previewEditorImage(event.currentTarget, event.target)
      return
    }
    setShowActions(previous => !previous)
  }

  function toggleWithKeyboard(event: React.KeyboardEvent) {
    if (!isMobile || event.target !== event.currentTarget || event.repeat
      || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    setShowActions(previous => !previous)
  }

  // Keep controls outside the inverse bubble and reserve their space on hover.
  if (chat.role === 'user') {
    return (
      <div className="flex w-full min-w-0 justify-end">
        <div
          className="group/user-message flex min-w-0 max-w-[85%] flex-col items-end gap-1"
          onMouseEnter={() => {
            if (!isMobile) setShowActions(true)
          }}
          onMouseLeave={() => {
            if (!isMobile) setShowActions(false)
          }}
        >
          <div className="min-w-0 max-w-full rounded-2xl bg-foreground px-4 py-3 text-sm leading-6 wrap-break-word text-background"
            tabIndex={0}
            data-message-bubble=""
            onClick={toggleActions}
            onKeyDown={toggleWithKeyboard}>
            {children}
          </div>
          <div data-message-actions="user" className={cn('flex min-h-6 max-w-full flex-wrap items-center justify-end gap-0.5 text-muted-foreground transition-opacity motion-reduce:transition-none',
            showActions ? 'opacity-100' : 'pointer-events-none opacity-0',
            !isMobile && 'group-focus-within/user-message:pointer-events-auto group-focus-within/user-message:opacity-100')}
            onClick={event => event.stopPropagation()}>
            <MessageInfo chat={chat} format="time" />
            <CopyControl chat={chat} variant="ghost" />
            {chat.type === 'chat' && <ReadAloudControl chat={chat} />}
            {!archived && <TooltipButton icon={<X />} tooltipText={t('delete')} variant="ghost" size="icon-xs" buttonClassName="[&_svg:not([class*='size-'])]:size-3.5" onClick={handleDelete} />}
            {!isMobile && !archived && <MessageServiceActions chat={chat} />}
            <PluginChatMessageActions conversationId={chat.conversationId} messageId={chat.id} role={chat.role} messageType={chat.type} />
          </div>
        </div>
      </div>
    )
  }

  // AI 消息：左对齐，无边框，无图标
  return (
    <div className="group/assistant-message flex w-full min-w-0"
      data-actions-visible={isMobile && showActions}
      tabIndex={isMobile ? 0 : undefined}
      onKeyDown={toggleWithKeyboard}
      onClick={toggleActions}>
      <div data-message-reply="" className='text-sm leading-6 flex-1 word-break min-w-0 overflow-hidden [&_[data-slot=card]]:ring-inset'>
        {children}
        {!isMobile && !archived && <MessageServiceActions chat={chat} />}
        <PluginChatMessageActions conversationId={chat.conversationId} messageId={chat.id} role={chat.role} messageType={chat.type} />
      </div>
    </div>
  )
})
MessageWrapper.displayName = 'MessageWrapper'

const Message = React.memo(function Message({ chat, workspaceNotes, archived }: { chat: Chat; workspaceNotes?: ChatWorkspaceNotes; archived: boolean }) {
  const t = useTranslations()
  const deleteChat = useChatStore(state => state.deleteChat)
  const saveChat = useChatStore(state => state.saveChat)
  const calls = useChatStore(state => state.mcpToolCalls)
  const loading = useChatStore(state => state.loading && state.chats.at(-1)?.id === chat.id)
  // Only the active reply needs per-token state. Completed rows read their
  // persisted content and should stay memoized as the reply grows.
  const agentState = useChatStore(state => chat.role === 'system' && state.agentState.activeChatId === chat.id
    ? state.agentState : undefined)
  const content = chat.content
  const hasCreatedConversation = agentState?.toolCalls.some(call => call.toolName === 'conversation_create')
    || chat.agentHistory?.includes('conversation_create')
  const isGeneratingMessage = chat.role === 'system' && (loading || !!agentState?.isRunning)
  const liveAgentContent = agentState?.isFinalAnswerMode ? agentState.finalAnswerContent : undefined
  const hasLiveAgentTrace = Boolean(
    agentState?.completedSteps?.length ||
    agentState?.traceEvents?.some(event => event.type !== 'final') ||
    agentState?.pendingConfirmation
  )
  const isLiveAgentVisible = agentState && (agentState.isRunning || agentState.isFinalAnswerMode || hasLiveAgentTrace)
  // Streaming agent text belongs to its model item in the timeline. Only the
  // completed reply (or a structured response preview) belongs below it.
  const isStreamingAgentTimeline = isLiveAgentVisible && agentState?.isRunning
  const artifacts = useMemo(() => getAgentArtifactPaths(
    chat.agentHistory, agentState?.toolCalls,
  ), [chat.agentHistory, agentState?.toolCalls])

  const handleRemoveClearContext = useCallback(() => {
    deleteChat(chat.id)
  }, [chat.id, deleteChat])

  // 解析 RAG 来源
  const ragSources = useMemo(() => {
    if (!chat.ragSources) return []
    try {
      return JSON.parse(chat.ragSources) as string[]
    } catch {
      return []
    }
  }, [chat.ragSources])

  // 解析 RAG 来源详情
  const ragSourceDetails = useMemo(() => {
    if (!chat.ragSourceDetails) return []
    try {
      return JSON.parse(chat.ragSourceDetails) as RagSourceDetail[]
    } catch {
      return []
    }
  }, [chat.ragSourceDetails])

  // 获取该消息关联的 MCP 工具调用
  const mcpToolCalls = useMemo(() => calls.filter(call => call.chatId === chat.id), [chat.id, calls])

  // 解析图片数组
  const images = useMemo(() => {
    if (!chat.images) return []
    try {
      return JSON.parse(chat.images) as string[]
    } catch {
      return []
    }
  }, [chat.images])
  const imageAnalyses = useMemo(
    () => parseChatImageAnalyses(chat.imageAnalyses),
    [chat.imageAnalyses]
  )
  const displayImageAnalyses = useMemo(
    () => images.map((imageUrl, index) => (
      imageAnalyses[index] ?? {
        imageId: `legacy-${chat.id}-${index}`,
        sourceUrl: imageUrl,
        name: `image-${index + 1}`,
        status: 'failed' as const,
        method: 'none' as const,
        errorCode: 'recognition_failed' as const,
        errorMessage: 'This image has not been analyzed yet.',
        updatedAt: chat.createdAt,
      }
    )),
    [chat.createdAt, chat.id, imageAnalyses, images]
  )
  const retryImageAnalysis = useCallback(async (
    analysis: PersistedChatImageAnalysis,
    index: number
  ) => {
    const pendingAnalyses = displayImageAnalyses.map(item => (
      item.imageId === analysis.imageId
        ? { ...item, status: 'pending' as const, errorCode: undefined, errorMessage: undefined }
        : item
    ))
    const pendingMessage = {
      ...chat,
      imageAnalyses: serializeChatImageAnalyses(pendingAnalyses),
    }
    await saveChat(pendingMessage, true)
    const result = await buildChatImageContext(
      [{
        id: analysis.imageId,
        url: images[index] || analysis.sourceUrl,
        name: analysis.name,
      }],
      chat.content?.trim() || t('record.chat.input.addAttachment.attachmentOnlyPrompt')
    )
    const completedAnalyses = displayImageAnalyses.map(item => (
      item.imageId === analysis.imageId
        ? result.analyses[0]
        : item
    ))
    await saveChat({
      ...chat,
      imageAnalyses: serializeChatImageAnalyses(completedAnalyses),
    }, true)
  }, [chat, displayImageAnalyses, images, saveChat, t])

  const attachments = useMemo(
    () => parsePersistedChatAttachments(chat.attachments),
    [chat.attachments]
  )

  // 解析引用数据
  const quoteData = useMemo(() => {
    if (!chat.quoteData) return null
    try {
      return JSON.parse(chat.quoteData) as {
        quote: string
        fullContent: string
        fileName: string
        startLine: number
        endLine: number
        from: number
        to: number
        articlePath: string
      }
    } catch {
      return null
    }
  }, [chat.quoteData])

  switch (chat.type) {
    case 'model_change': {
      const marker = parseModelChangeMarker(chat.content)
      if (!marker) return null
      const compactModelName = marker.toModel.split('/').filter(Boolean).at(-1) || marker.toModel
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <Marker role="status" className="min-w-0 py-1">
              <MarkerIcon><BotMessageSquare /></MarkerIcon>
              <MarkerContent className="flex-1 truncate">
                {t('record.chat.input.modelSelect.changedTo', { model: compactModelName })}
              </MarkerContent>
              {marker.appliesNextTurn && (
                <Badge variant="secondary" className="shrink-0">
                  {t('record.chat.input.modelSelect.nextTurnBadge')}
                </Badge>
              )}
            </Marker>
          </TooltipTrigger>
          <TooltipContent>
            {t('record.chat.input.modelSelect.changed', {
              from: marker.fromModel,
              to: marker.toModel,
            })}
          </TooltipContent>
        </Tooltip>
      )
    }

    case 'clear':
      return <div className="w-full flex justify-center items-center gap-4 px-10">
        <Separator className='flex-1' />
        <div className="flex justify-center items-center gap-2 w-32 group h-8">
          <p className="text-sm text-center text-muted-foreground">{t('record.chat.input.clearContext.tooltip')}</p>
          {!archived && <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 md:hidden md:group-hover:inline-flex"
            aria-label={t('common.delete')}
            onClick={handleRemoveClearContext}
          >
            <X />
          </Button>}
        </div>
        <Separator className='flex-1' />
      </div>

    case 'clipboard':
      return <MessageWrapper chat={chat} archived={archived}>
        <ChatClipboard chat={chat} archived={archived} />
      </MessageWrapper>

    case 'note':
      return <MessageWrapper chat={chat} archived={archived}>
        {
          <div className='w-full overflow-x-hidden'>
            <div className='flex justify-between'>
              <p>{t('record.chat.content.organize')}</p>
            </div>
            <ChatThinking chat={chat} />
            {
              <div className={`${content ? 'note-wrapper border w-full overflow-y-auto overflow-x-hidden my-2 p-4 rounded-lg' : ''}`}>
                <ChatPreview text={content || ''} streaming={loading && chat.role === 'system'} artifacts={artifacts} />
              </div>
            }
            {!isGeneratingMessage && (
              <MessageControl chat={chat} archived={archived}>
                <NoteOutput chat={chat} />
              </MessageControl>
            )}
          </div>
        }
      </MessageWrapper>

    default:
      // 检查 AI 消息是否有实际内容（没有内容时不渲染）
      const hasContent = chat.role === 'system' && (
        !!content ||
        !!chat.thinking ||
        (chat.agentHistory && chat.agentHistory.length > 0) ||
        ragSources.length > 0 ||
        ragSourceDetails.length > 0 ||
        mcpToolCalls.length > 0 ||
        Boolean(chat.uiBlocks && chat.uiBlocks.trim() !== '[]') ||
        isLiveAgentVisible
      )

      // 用户消息或有内容的 AI 消息才渲染
      if (chat.role === 'system' && !hasContent) {
        return null
      }

      const reply = (
        <ChatResponse
          chat={chat}
          text={isStreamingAgentTimeline ? '' : liveAgentContent ?? content ?? ''}
          streaming={isGeneratingMessage && !isStreamingAgentTimeline}
          artifacts={artifacts}
          workspaceNotes={workspaceNotes}
        />
      )
      return <MessageWrapper chat={chat} archived={archived}>
        {chat.role === 'system' ? (
          // AI 消息：所有内容放在一个容器中
          <div className="w-full space-y-2">
            {/* 合并的 RAG 和 Agent 面板 - 只在有 agentHistory 时显示（历史模式） */}
            {/* 实时执行时，RAG 和 Agent 步骤在 AgentExecutionStatusWrapper 中统一显示 */}
            {chat.agentHistory && !isLiveAgentVisible && (
              <AgentPanelWithRag
                chat={chat}
                ragSources={ragSources}
                ragSourceDetails={ragSourceDetails}
                agentHistoryJson={chat.agentHistory}
              />
            )}

            {isLiveAgentVisible && (
              <div className="space-y-2">
                {(agentState?.isRunning || hasLiveAgentTrace) && (
                  <AgentExecutionStatus chat={chat} />
                )}
              </div>
            )}

            {/* MCP 工具调用展示 */}
            {mcpToolCalls.length > 0 && (
              <div className="space-y-4">
                {mcpToolCalls.map(toolCall => (
                  <McpToolCallCard key={toolCall.id} toolCall={toolCall} />
                ))}
              </div>
            )}

            <ChatThinking chat={chat} />
            {(chat.agentHistory?.includes('image_generate') || agentState?.toolCalls.some(call => call.toolName === 'image_generate')) && (
              <GeneratedImages history={chat.agentHistory} calls={agentState?.toolCalls} />
            )}
            {hasCreatedConversation ? (
              <CreatedConversations
                parentId={chat.conversationId}
                agentHistory={chat.agentHistory}
                toolCalls={agentState?.toolCalls}
              >
                {reply}
              </CreatedConversations>
            ) : reply}
            {!chat.agentHistory && !isLiveAgentVisible && <ChatUiMessages chat={chat} />}
            {!isGeneratingMessage && (
              <MessageControl chat={chat} archived={archived}>
                <MarkText chat={chat} />
              </MessageControl>
            )}
          </div>
        ) : (
          // 用户消息
          <div className="flex w-full min-w-0 flex-col gap-3">
            {/* 显示用户消息中的图片 */}
            {images.length > 0 && (
              <ChatImages
                images={images}
                analyses={displayImageAnalyses}
                onRetry={archived ? undefined : retryImageAnalysis}
              />
            )}
            <ChatAttachmentSummary attachments={attachments} />
            {/* 显示用户消息中的引用 */}
            {quoteData && (
              <div className="flex flex-col gap-1 text-[11px]">
                <div className="flex items-center gap-1">
                  <QuoteIcon className="size-3 opacity-75" />
                  <span className="opacity-75">
                    {quoteData.startLine !== -1 && quoteData.endLine !== -1 ? (
                      quoteData.startLine === quoteData.endLine ? (
                        t('record.chat.quote.lineSingle', { fileName: quoteData.fileName, line: quoteData.startLine })
                      ) : (
                        t('record.chat.quote.lineRange', { fileName: quoteData.fileName, startLine: quoteData.startLine, endLine: quoteData.endLine })
                      )
                    ) : (
                      t('record.chat.quote.noLine', { fileName: quoteData.fileName })
                    )}
                  </span>
                </div>
                <div className="line-clamp-2 whitespace-pre-wrap pl-4 opacity-60">
                  {quoteData.fullContent}
                </div>
              </div>
            )}
            {content && (
              <div className="select-text whitespace-pre-wrap">{content}</div>
            )}
          </div>
        )}
      </MessageWrapper>
  }
})
Message.displayName = 'Message'

export default ChatContent
