"use client"
import { useMobileChatSession } from '@/contexts/mobile-chat-session'
import { registerPluginChatComposer } from '@/lib/plugins/chat-bridge'
import { PluginError } from '@notegen/plugin-api'
import { PluginContextPicker, PluginReferences, type PluginReference } from '@/components/plugins/plugin-chat-services'
import { currentService, type PluginService } from '@/lib/plugins/services'
import { PluginEmbeddedViews } from '@/components/plugins/plugin-embedded-views'
import * as React from "react"
import { useShallow } from 'zustand/react/shallow'
import { flushSync } from "react-dom"
import { useEffect, useRef, useState, useCallback } from "react"
import useSettingStore, { useSettingsHydrationStore } from "@/stores/setting"
import { Textarea } from "@/components/ui/textarea"
import { Button } from '@/components/ui/button'
import { useInitialSetupStore } from '@/stores/initial-setup'
import { useDesktopOnboardingStore } from '@/stores/desktop-onboarding'
import { mobileHaptic } from '@/lib/mobile-haptics'
import useChatStore, { currentArchivedConversation, mobileComposerKey } from "@/stores/chat"
import useArticleStore from "@/stores/article"
import useCanvasStore from "@/stores/canvas"
import { getCanvasProject } from "@/db/canvases"
import { useTranslations } from 'next-intl'
import { useLocalStorage } from 'react-use';
import { getDefaultArticleAbsolutePath, getFilePathOptions, getWorkspacePath } from "@/lib/workspace"
import { ChatVoiceInput } from './chat-voice-input'
import { ChatSend, type ChatSendHandle } from "./chat-send"
import { isLinkedFolder, LinkedResource, MarkdownFile, LinkedFolder } from "@/lib/files"
import emitter, { type Events } from "@/lib/emitter"
import { ChatToolsDrawer } from "@/app/mobile/chat/components/chat-tools-drawer"
import { useIsMobile } from '@/hooks/use-mobile'
import { ImageAttachments, ImageAttachment } from "./image-attachments"
import { Archive, ImageIcon, KeyboardOff, Play } from "lucide-react"
import { ConversationActions } from "./conversation-actions"
import { isMobileDevice } from '@/lib/check'
import type { PendingQuote } from "@/stores/chat"
import { AgentPermissionModeSelect } from "./agent-permission-mode"
import { AgentPendingMessageList } from "./agent-pending-message-list"
import { ContextUsageIndicator } from "./context-usage-indicator"
import { readFile, readTextFile, writeFile, BaseDirectory, exists, mkdir, stat } from "@tauri-apps/plugin-fs"
import { ActivityShineBorder } from "@/components/ui/shine-border"
import { toast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { buildTypingFrames } from './prompt-typing'
import { collectGroupedChatModels, findGroupedChatModel } from './model-selection'
import { ChatToolsPopover } from './chat-tools-popover'
import { AttachmentAddMenu } from './attachment-add-menu'
import { PendingFileAttachments } from './chat-file-attachments'
import {
  createFileAttachment,
  createFolderAttachment,
  type RuntimeChatAttachment,
} from '@/lib/chat-attachments'
import {
  ChatComposerMenu,
  type ChatComposerMenuHandle,
  type ComposerMenuMode,
} from './chat-composer-menu'
import {
  ChatContextStrip,
  getBrowserContextKey,
  getCanvasSelectionContextKey,
  getLinkedResourceContextKey,
  getMentionedContextKey,
  getQuoteContextKey,
  getSkillContextKey,
  type MentionedContext,
  type MentionedRecord,
} from './chat-context-strip'
import { buildBrowserPageContext } from './agent-session-context'
import { getMarkListItemContent } from '@/app/core/main/mark/mark-list-item-content'
import { getRecordIdFromTabPath, getRecordTabPath } from '@/app/core/main/mark/mark-record-tab'
import { getCanvasIdFromTabPath, getCanvasTabPath } from '@/app/core/main/canvas/canvas-tab'
import { getMarkById, type Mark } from '@/db/marks'
import type { CanvasProject, CanvasSelectionContext } from '@/types/canvas'
import type { SkillMetadata } from '@/lib/skills/types'

const MAX_IMAGE_ATTACHMENTS = 6
const MAX_IMAGE_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024
const IMAGE_ATTACHMENT_DIR = 'conversation-assets'
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'])
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
}

function getFileName(path: string) {
  return path.split(/[\\/]/).pop() || path
}

function getExtension(fileName: string) {
  return fileName.split('.').pop()?.toLowerCase() || ''
}

function isSupportedImageName(fileName: string) {
  return IMAGE_EXTENSIONS.has(getExtension(fileName))
}

function isSupportedImageType(type: string) {
  return Object.prototype.hasOwnProperty.call(MIME_EXTENSION_MAP, type)
}

function getImageExtension(fileName: string, type: string) {
  const extension = getExtension(fileName)
  if (IMAGE_EXTENSIONS.has(extension)) {
    return extension
  }

  return MIME_EXTENSION_MAP[type] || 'png'
}

function formatFileSize(bytes: number) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`
  }

  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
}

function createImageAttachmentId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

const CHAT_PLACEHOLDERS = ['default', 'chat', 'write', 'create', 'task', 'help', 'shortcuts'] as const

interface MobileDraft {
  text: string
  images: ImageAttachment[]
  files: RuntimeChatAttachment[]
  skills: SkillMetadata[]
  mentions: (MentionedContext & { searchDraft?: string })[]
  locks: string[]
  quote: PendingQuote | null
  canvas: CanvasSelectionContext | null
}

export type MobileDrafts = Map<string, MobileDraft>

export function MobileChatInput() {
  const workspace = useSettingStore(state => state.workspacePath)
  return <WorkspaceComposer key={workspace} />
}

function WorkspaceComposer() {
  const session = useMobileChatSession()
  const [fallback] = useState<MobileDrafts>(() => new Map())
  const drafts = session?.drafts ?? fallback
  const key = useChatStore(mobileComposerKey)
  return <ChatInput key={key} drafts={drafts} />
}

export const ChatInput = React.memo(function ChatInput({ drafts }: { drafts?: MobileDrafts }) {
  const mobileApp = !!drafts
  const [draft] = useState(() => {
    const chat = useChatStore.getState()
    return chat.isTemporaryConversation ? undefined : drafts?.get(mobileComposerKey(chat))
  })
  const [text, setTextValue] = useState(draft?.text ?? "")
  const [onboardingDraft, setOnboardingDraft] = useState<{ attemptId: string; prompt: string } | null>(null)
  const onboardingDraftRef = useRef(onboardingDraft)
  const prefilledOnboardingAttempt = useRef<string | null>(null)
  const [retryOnboardingAttempt, setRetryOnboardingAttempt] = useState<string | null>(null)
  const setText = useCallback((value: string) => {
    if (onboardingDraftRef.current) {
      onboardingDraftRef.current = null
      setOnboardingDraft(null)
    }
    setTextValue(value)
  }, [])
  const pluginDraftRef = useRef(text)
  pluginDraftRef.current = text
  useEffect(() => registerPluginChatComposer(options => {
    const current = pluginDraftRef.current
    if (options.mode === 'replace' && current && !options.overwrite) throw new PluginError('Conflict', 'The chat draft is not empty')
    const next = options.mode === 'replace' ? options.text : current + options.text
    if (next.length > 20_000) throw new PluginError('QuotaExceeded', 'Chat draft exceeds its length limit')
    pluginDraftRef.current = next
    setText(next)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }), [setText])

  const { primaryModel, aiModelList, autoLinkOpenContent, workspacePath } = useSettingStore()
  const archivedConversation = useChatStore(currentArchivedConversation)
  const savedTaskId = useChatStore(state => {
    if (state.loading || !state.currentConversationId || state.chats.length !== 1) return
    const [message] = state.chats
    if (message.type !== 'chat' || message.agentHistory || !message.content?.trim()) return
    // The conversation tool saves the conversation and its initial message
    // together. Don't offer to run arbitrary old replies or imported UI blocks.
    const conversation = state.conversations.find(item => item.id === message.conversationId)
    if (conversation?.createdAt === message.createdAt && !message.uiBlocks && !message.attachments && !message.images) {
      return message.id
    }
  })
  const settingsReady = useSettingsHydrationStore(state => state.status === 'ready')
  const hasChatModel = React.useMemo(() => Boolean(findGroupedChatModel(collectGroupedChatModels(aiModelList), primaryModel)), [aiModelList, primaryModel])
  const {
    loading, setLinkedResource: setChatLinkedResource, setLinkedResourcePreview, linkedResourcePreview,
    canvasPromptDraft, setCanvasPromptDraft, pendingQuote, setPendingQuote, clearPendingQuote,
    editorSelectionQuote, clearEditorSelectionQuote, isTemporaryConversation, currentConversationId,
    placeholderSequence, mobileActiveContexts,
  } = useChatStore(useShallow(state => ({
    loading: state.loading,
    setLinkedResource: state.setLinkedResource,
    setLinkedResourcePreview: state.setLinkedResourcePreview,
    linkedResourcePreview: state.linkedResourcePreview,
    canvasPromptDraft: state.canvasPromptDraft,
    setCanvasPromptDraft: state.setCanvasPromptDraft,
    pendingQuote: state.pendingQuote,
    setPendingQuote: state.setPendingQuote,
    clearPendingQuote: state.clearPendingQuote,
    editorSelectionQuote: state.editorSelectionQuote,
    clearEditorSelectionQuote: state.clearEditorSelectionQuote,
    isTemporaryConversation: state.isTemporaryConversation,
    currentConversationId: state.currentConversationId,
    placeholderSequence: state.placeholderSequence,
    mobileActiveContexts: state.mobileActiveContexts,
  })))
  const agentState = useChatStore(useShallow(state => ({
    isRunning: state.agentState.isRunning,
    currentThought: state.agentState.currentThought,
    completedSteps: state.agentState.completedSteps,
    toolCalls: state.agentState.toolCalls,
    pendingConfirmation: state.agentState.pendingConfirmation,
  })))
  const showModelSetup = settingsReady && !hasChatModel && !loading
  const {
    activeFilePath,
    activeTabId,
    currentArticle,
    openTabs,
  } = useArticleStore(useShallow(state => ({
    activeFilePath: state.activeFilePath,
    activeTabId: state.activeTabId,
    currentArticle: state.currentArticle,
    openTabs: state.openTabs,
  })))
  const isMobile = useIsMobile()
  const [lockedKeys, setLockedKeys] = useState<string[]>(draft?.locks ?? [])
  const [autoLinkRevision, setAutoLinkRevision] = useState(0)
  const lockedKeysRef = useRef(lockedKeys)
  lockedKeysRef.current = lockedKeys
  const [lockedBrowserPages, setLockedBrowserPages] = useState<{
    id: string
    url: string
    name: string
    context: string
  }[]>([])
  const activeBrowserTab = autoLinkOpenContent && !isMobile
    ? openTabs.find(tab => tab.id === activeTabId && tab.kind === 'browser' && tab.url)
    : undefined
  const browserPageKey = activeBrowserTab ? `${activeBrowserTab.id}:${activeBrowserTab.url}` : ''
  const activeBrowserContextKey = activeBrowserTab
    ? getBrowserContextKey(activeBrowserTab.id, activeBrowserTab.url!)
    : ''
  const [dismissedBrowserPageKey, setDismissedBrowserPageKey] = useState('')
  const currentBrowserTab = browserPageKey && browserPageKey !== dismissedBrowserPageKey
    && !lockedBrowserPages.some(page => getBrowserContextKey(page.id, page.url) === activeBrowserContextKey)
    ? activeBrowserTab
    : undefined
  const visibleBrowserPages = isMobile ? [] : [
    ...lockedBrowserPages.map(page => ({ tabId: page.id, title: page.name, url: page.url })),
    ...(currentBrowserTab ? [{ tabId: currentBrowserTab.id, title: currentBrowserTab.name, url: currentBrowserTab.url! }] : []),
  ]
  const activeDesktopTabPath = !isMobile
    ? openTabs.find(tab => tab.id === activeTabId)?.path || activeFilePath
    : ''
  const activeContextPaths = React.useMemo(() => {
    if (!autoLinkOpenContent) return []
    if (!isMobile) {
      return activeDesktopTabPath
        && !activeDesktopTabPath.startsWith('blank://')
        && !activeDesktopTabPath.startsWith('browser://')
        && !activeDesktopTabPath.startsWith('plugin://')
        ? [activeDesktopTabPath] : []
    }

    return [
      mobileActiveContexts.articlePath,
      mobileActiveContexts.markId === null ? null : getRecordTabPath(mobileActiveContexts.markId),
      mobileActiveContexts.canvasId ? getCanvasTabPath(mobileActiveContexts.canvasId) : null,
    ].filter((path): path is string => Boolean(path))
  }, [activeDesktopTabPath, autoLinkOpenContent, isMobile, mobileActiveContexts])
  const contextualActiveFilePath = autoLinkOpenContent && (!isMobile || mobileActiveContexts.articlePath)
    ? activeFilePath
    : ''
  const contextualCurrentArticle = contextualActiveFilePath ? currentArticle : ''
  const storedCanvasSelectionContext = useCanvasStore(state => state.selectionContext)
  const [lockedCanvasContext, setLockedCanvasContext] = useState<CanvasSelectionContext | null>(draft?.canvas ?? null)
  const canvasSelectionContext = lockedCanvasContext || (autoLinkOpenContent && (!isMobile || mobileActiveContexts.canvasId)
    ? storedCanvasSelectionContext
    : null)
  const setCanvasSelectionContext = useCanvasStore(state => state.setSelectionContext)
  const [isComposing, setIsComposing] = useState(false)
  const [voiceActive, setVoiceActive] = useState(false)
  const [voicePreview, setVoicePreview] = useState<{ base: string; value: string } | null>(null)
  const t = useTranslations()
  const tGuide = useTranslations('article.emptyState.onboarding.agentPrompt')
  const onboardingAttempt = useDesktopOnboardingStore(state =>
    state.attempt?.step === 'ai-polish' ? state.attempt : null,
  )
  const placeholderKey = CHAT_PLACEHOLDERS[placeholderSequence % CHAT_PLACEHOLDERS.length]
  const defaultPlaceholder = t(`record.chat.input.placeholder.${placeholderKey}`)
  const pendingPlaceholder = t('record.chat.input.placeholder.pending')
  const approvalPlaceholder = t('record.chat.input.placeholder.approval')
  const [inputHistory, setInputHistory] = useLocalStorage<string[]>('chat-input-history', [])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [tempInput, setTempInput] = useState('')
  const [linkedResource, setLinkedResource] = useState<LinkedResource | null>(null)
  const autoLinkedResourceRef = useRef<LinkedResource | null>(null)
  const linkedResourceRef = useRef(linkedResource)
  linkedResourceRef.current = linkedResource
  const dismissedNotePathRef = useRef<string | null>(null)
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>(draft?.images ?? [])
  const [fileAttachments, setFileAttachments] = useState<RuntimeChatAttachment[]>(draft?.files ?? [])
  const [pendingFolderAttachments, setPendingFolderAttachments] = useState(0)
  const [contextUsageLinkedContent, setContextUsageLinkedContent] = useState('')
  const [isImageDragOver, setIsImageDragOver] = useState(false)
  const [composerMenu, setComposerMenu] = useState<{
    mode: ComposerMenuMode
    start: number
    query: string
  } | null>(null)
  const [selectedSkills, setSelectedSkills] = useState<SkillMetadata[]>(draft?.skills ?? [])
  const [activeTabContexts, setActiveTabContexts] = useState<MentionedContext[]>([])
  const [mentionedContexts, setMentionedContexts] = useState<(MentionedContext & { searchDraft?: string })[]>(draft?.mentions ?? [])
  const [pluginRefs, setPluginRefs] = useState<PluginReference[]>([])
  const [pluginSearch, setPluginSearch] = useState<{ provider: PluginService; cursor: number } | null>(null)
  const refScope = JSON.stringify([workspacePath, currentConversationId, isTemporaryConversation])
  useEffect(() => {
    setPluginSearch(null)
    setPluginRefs([])
  }, [refScope])
  const searchDraft = JSON.stringify([workspacePath, currentConversationId, isTemporaryConversation, placeholderSequence])
  useEffect(() => {
    // A result explicitly added to one draft shouldn't follow a conversation switch.
    const expired = mentionedContexts.filter(context => context.searchDraft && context.searchDraft !== searchDraft)
    if (!expired.length) return
    const keys = new Set(expired.map(getMentionedContextKey))
    setMentionedContexts(current => current.filter(context => !expired.includes(context)))
    setLockedKeys(current => current.filter(key => !keys.has(key)))
  }, [searchDraft, mentionedContexts])
  const chatSendRef = useRef<ChatSendHandle | null>(null)
  const composerMenuRef = useRef<ChatComposerMenuHandle>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const isMobileDevice_ = isMobileDevice()
  const imageDragDepthRef = useRef(0)
  const canvasPromptTypingTimers = useRef<number[]>([])
  const maxImageSizeLabel = formatFileSize(MAX_IMAGE_ATTACHMENT_SIZE_BYTES)
  const [lockedQuote, setLockedQuote] = useState<PendingQuote | null>(draft?.quote ?? null)
  // The composer key remains stable when the first send assigns a database ID.
  const draftKey = useChatStore(mobileComposerKey)
  React.useLayoutEffect(() => {
    if (!drafts || isTemporaryConversation) return
    if (text || attachedImages.length || fileAttachments.length || selectedSkills.length
      || mentionedContexts.length || lockedKeys.length || lockedQuote || lockedCanvasContext) {
      drafts.set(draftKey, {
        text, images: attachedImages, files: fileAttachments, skills: selectedSkills,
        mentions: mentionedContexts, locks: lockedKeys, quote: lockedQuote, canvas: lockedCanvasContext,
      })
    } else {
      drafts.delete(draftKey)
    }
  }, [drafts, draftKey, isTemporaryConversation, text, attachedImages, fileAttachments,
    selectedSkills, mentionedContexts, lockedKeys, lockedQuote, lockedCanvasContext])

  const activeQuote = lockedQuote || pendingQuote || (autoLinkOpenContent ? editorSelectionQuote : null)
  const visibleActiveTabContexts = React.useMemo(
    () => activeTabContexts.filter(context => {
      if (context.kind === 'record' || context.kind === 'conversation') {
        return activeQuote?.articlePath !== context.record.articlePath
      }
      if (context.kind === 'canvas') {
        return canvasSelectionContext?.canvasId !== context.canvas.canvasId
      }
      return true
    }),
    [activeQuote?.articlePath, activeTabContexts, canvasSelectionContext?.canvasId]
  )
  const visibleMentionedContexts = React.useMemo(
    () => mentionedContexts.filter(context => {
      if (
        visibleActiveTabContexts.some(activeContext => (
          getMentionedContextKey(activeContext) === getMentionedContextKey(context)
        ))
      ) {
        return false
      }
      if (context.kind === 'file') {
        return !(
          linkedResource
          && !isLinkedFolder(linkedResource)
          && (
            linkedResource.path === context.file.path
            || linkedResource.relativePath === context.file.relativePath
          )
        )
      }
      if (context.kind === 'record' || context.kind === 'conversation') {
        return activeQuote?.articlePath !== context.record.articlePath
      }
      return canvasSelectionContext?.canvasId !== context.canvas.canvasId
    }),
    [
      activeQuote?.articlePath,
      canvasSelectionContext?.canvasId,
      linkedResource,
      mentionedContexts,
      visibleActiveTabContexts,
    ]
  )
  const associatedComposerItemKeys = React.useMemo(() => {
    const keys = new Set<string>()
    if (linkedResource) {
      const kind = isLinkedFolder(linkedResource) ? 'folder' : 'file'
      keys.add(`${kind}:${linkedResource.path}`)
      keys.add(`${kind}:${linkedResource.relativePath}`)
    }
    for (const context of [...visibleActiveTabContexts, ...visibleMentionedContexts]) {
      if (context.kind === 'file') {
        keys.add(`file:${context.file.path}`)
        keys.add(`file:${context.file.relativePath}`)
      } else if (context.kind === 'record' || context.kind === 'conversation') {
        keys.add(context.record.articlePath)
      } else {
        keys.add(`canvas:${context.canvas.canvasId}`)
      }
    }
    if (activeQuote) {
      keys.add(activeQuote.articlePath.startsWith('record:')
        ? activeQuote.articlePath : `file:${activeQuote.articlePath}`)
    }
    if (canvasSelectionContext) keys.add(`canvas:${canvasSelectionContext.canvasId}`)
    for (const skill of selectedSkills) keys.add(`skill:${skill.id}`)
    for (const attachment of fileAttachments) keys.add(`${attachment.kind}:${attachment.path}`)
    return keys
  }, [activeQuote, canvasSelectionContext, fileAttachments, linkedResource, selectedSkills, visibleActiveTabContexts, visibleMentionedContexts])

  const contextUsageLinkedResourceIsActiveFile = Boolean(
    linkedResource
    && !isLinkedFolder(linkedResource)
    && contextualActiveFilePath
    && (
      linkedResource.relativePath === contextualActiveFilePath
      || linkedResource.path === contextualActiveFilePath
      || linkedResource.name === contextualActiveFilePath.split('/').pop()
    )
  )
  const contextUsageAgentRuntime = React.useMemo(() => {
    if (!agentState.isRunning) {
      return ''
    }

    try {
      return JSON.stringify({
        currentThought: agentState.currentThought,
        completedSteps: agentState.completedSteps,
        toolCalls: agentState.toolCalls,
      })
    } catch {
      return ''
    }
  }, [
    agentState.completedSteps,
    agentState.currentThought,
    agentState.isRunning,
    agentState.toolCalls,
  ])
  const contextUsageAdditionalContext = React.useMemo(() => [
    contextualCurrentArticle,
    contextUsageLinkedResourceIsActiveFile ? '' : linkedResourcePreview,
    contextUsageLinkedContent,
    linkedResource && !contextUsageLinkedResourceIsActiveFile
      ? `${linkedResource.name}\n${linkedResource.relativePath}`
      : '',
    activeQuote?.fullContent,
    ...(isMobile ? [] : lockedBrowserPages.map(page => page.context)),
    contextUsageAgentRuntime,
    canvasSelectionContext ? JSON.stringify(canvasSelectionContext) : '',
    ...visibleActiveTabContexts.map(context => {
      if (context.kind === 'record' || context.kind === 'conversation') return context.record.fullContent
      if (context.kind === 'canvas') return JSON.stringify(context.canvas)
      return `${context.file.name}\n${context.file.relativePath}`
    }),
    ...visibleMentionedContexts.map(context => {
      if (context.kind === 'file') {
        return `${context.file.name}\n${context.file.relativePath}`
      }
      if (context.kind === 'record' || context.kind === 'conversation') {
        return context.record.fullContent
      }
      return JSON.stringify(context.canvas)
    }),
    ...fileAttachments.map(attachment => attachment.preview || ''),
  ].filter(Boolean).join('\n\n'), [
    activeQuote?.fullContent,
    contextualCurrentArticle,
    contextUsageAgentRuntime,
    canvasSelectionContext,
    fileAttachments,
    isMobile,
    contextUsageLinkedContent,
    linkedResource,
    contextUsageLinkedResourceIsActiveFile,
    linkedResourcePreview,
    lockedBrowserPages,
    visibleMentionedContexts,
    visibleActiveTabContexts,
  ])

  useEffect(() => {
    let cancelled = false

    const loadLinkedContent = async () => {
      if (!linkedResource || isLinkedFolder(linkedResource)) {
        setContextUsageLinkedContent('')
        return
      }

      if (contextUsageLinkedResourceIsActiveFile) {
        setContextUsageLinkedContent('')
        return
      }

      try {
        const workspace = await getWorkspacePath()
        const content = workspace.isCustom
          ? await readTextFile(linkedResource.path)
          : await getFilePathOptions(linkedResource.path).then(({ path, baseDir }) =>
              readTextFile(path, { baseDir })
            )
        if (!cancelled) {
          setContextUsageLinkedContent(content)
        }
      } catch {
        if (!cancelled) {
          setContextUsageLinkedContent('')
        }
      }
    }

    void loadLinkedContent()
    return () => {
      cancelled = true
    }
  }, [contextUsageLinkedResourceIsActiveFile, linkedResource])

  const composerValue = voiceActive && voicePreview?.base === text ? voicePreview.value : text
  const resizeComposer = useCallback(() => {
    const textarea = textareaRef.current
    if (!textarea) return

    // Preserve the visible lines while measuring a draft edited in the middle.
    const scrollTop = textarea.scrollTop
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 240)}px`
    if (scrollTop) textarea.scrollTop = scrollTop
  }, [])

  React.useLayoutEffect(() => {
    resizeComposer()
  }, [composerValue, resizeComposer])

  useEffect(() => {
    const textarea = textareaRef.current
    if (!isMobile || !textarea) return
    // Rotation and split view change line wrapping even for an unchanged draft.
    let width = textarea.clientWidth
    const observer = new ResizeObserver(() => {
      if (width === textarea.clientWidth) return
      width = textarea.clientWidth
      resizeComposer()
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [isMobile, resizeComposer])

  function handleComposerTextChange(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const nextText = event.target.value
    const cursor = event.target.selectionStart ?? nextText.length
    const trigger = nextText[cursor - 1]
    const previousCharacter = nextText[cursor - 2]
    const isTriggerBoundary = cursor === 1 || /\s/.test(previousCharacter || '')

    if ((trigger === '/' || trigger === '@') && isTriggerBoundary) {
      setText(nextText)
      setComposerMenu({
        mode: trigger === '/' ? 'command' : 'resource',
        start: cursor - 1,
        query: '',
      })
      return
    }

    if (composerMenu) {
      const menuTrigger = composerMenu.mode === 'resource' ? '@' : '/'
      const triggerStillExists = nextText[composerMenu.start] === menuTrigger
      if (!triggerStillExists || cursor <= composerMenu.start) {
        setComposerMenu(null)
      } else {
        setComposerMenu({
          ...composerMenu,
          query: nextText.slice(composerMenu.start + 1, cursor),
        })
      }
    }

    setText(nextText)
  }

  function openComposerMenu(mode: 'resource' | 'skill') {
    const textarea = textareaRef.current
    const start = textarea?.selectionEnd ?? text.length
    const prefix = start > 0 && !/\s/.test(text[start - 1]) ? ' ' : ''
    const trigger = mode === 'resource' ? '@' : '/'
    const nextText = `${text.slice(0, start)}${prefix}${trigger}${text.slice(start)}`
    const triggerStart = start + prefix.length
    setText(nextText)
    setComposerMenu({ mode, start: triggerStart, query: '' })
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(triggerStart + 1, triggerStart + 1)
    })
  }

  function closeComposerMenu() {
    setComposerMenu(null)
    window.requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function consumeComposerMenuToken(replacement = '') {
    if (!composerMenu) return

    const tokenEnd = composerMenu.start + composerMenu.query.length + 1
    const nextText = `${text.slice(0, composerMenu.start)}${replacement}${text.slice(tokenEnd)}`
    const nextCursor = composerMenu.start + replacement.length
    setText(nextText)
    setComposerMenu(null)
    return nextCursor
  }

  function replaceComposerMenuToken(replacement = '') {
    const nextCursor = consumeComposerMenuToken(replacement)
    if (nextCursor === undefined) return
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor)
    })
  }

  function openPluginSearch(provider: PluginService) {
    if (!currentService(provider)) return
    const cursor = consumeComposerMenuToken()
    if (cursor !== undefined) setPluginSearch({ provider, cursor })
  }

  function createRecordQuote(mark: Mark): MentionedRecord {
    const display = getMarkListItemContent(mark)
    const fullContent = [mark.content, mark.desc, mark.url]
      .map(value => value?.trim())
      .filter(Boolean)
      .join('\n\n')
    const fileName = display.title || t('record.chat.input.composerMenu.resources.untitledRecord')

    return {
      quote: display.preview || fullContent,
      fullContent,
      fileName,
      startLine: -1,
      endLine: -1,
      from: -1,
      to: -1,
      articlePath: `record:${mark.id}`,
      markType: mark.type,
    }
  }

  function createCanvasContext(project: CanvasProject): CanvasSelectionContext {
    return {
      canvasId: project.id,
      canvasTitle: project.title,
      scope: 'canvas',
      nodes: project.document.nodes.map(node => ({
        id: node.id,
        type: node.type,
        label: String(node.data.label || node.data.description || node.type),
        description: node.data.description,
        filePath: node.data.filePath,
        recordId: node.data.recordId,
        url: node.data.url,
        checked: node.data.checked,
        chart: node.data.chart,
      })),
      edges: project.document.edges.map(edge => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label,
      })),
    }
  }

  function addMention(context: MentionedContext, draft?: string) {
    const key = getMentionedContextKey(context)
    const next = draft ? { ...context, searchDraft: draft } : context
    setMentionedContexts(current => {
      const index = current.findIndex(item => getMentionedContextKey(item) === key)
      if (index === -1) return [...current, next]
      // Two keywords can point at different excerpts of the same message.
      if (context.kind !== 'conversation') return current
      return current.map((item, i) => i === index ? next : item)
    })
  }

  useEffect(() => {
    const attach = ({ source, accept }: Events['search-add-context']) => {
      const chat = useChatStore.getState()
      if (currentArchivedConversation(chat) || chat.currentConversationId !== currentConversationId
        || chat.isTemporaryConversation !== isTemporaryConversation || chat.placeholderSequence !== placeholderSequence
        || useSettingStore.getState().workspacePath !== workspacePath) return
      if (source.kind === 'file') {
        if (!associatedComposerItemKeys.has(`file:${source.file.relativePath}`) || activeQuote?.articlePath === source.file.relativePath) {
          addMention(source, searchDraft)
        }
      } else if (source.kind === 'record') {
        const record = createRecordQuote(source.mark)
        if (!associatedComposerItemKeys.has(record.articlePath)) addMention({ kind: 'record', record }, searchDraft)
      } else if (source.kind === 'canvas') {
        if (!associatedComposerItemKeys.has(`canvas:${source.project.id}`)) {
          addMention({ kind: 'canvas', canvas: createCanvasContext(source.project) }, searchDraft)
        }
      } else {
        addMention({ kind: 'conversation', record: {
          articlePath: source.key, fileName: source.title, quote: source.excerpt, fullContent: source.excerpt,
          startLine: -1, endLine: -1, from: -1, to: -1,
        } }, searchDraft)
      }
      accept()
      window.requestAnimationFrame(() => textareaRef.current?.focus())
    }
    emitter.on('search-add-context', attach)
    return () => emitter.off('search-add-context', attach)
  }, [associatedComposerItemKeys, activeQuote?.articlePath, searchDraft, currentConversationId,
    isTemporaryConversation, placeholderSequence, workspacePath, t])

  // 添加输入到历史记录
  function addToHistory(input: string) {
    if (!input.trim() || isTemporaryConversation) return
    
    const newHistory = [input, ...(inputHistory || []).filter(item => item !== input)]
    // 限制历史记录数量为50条
    const limitedHistory = newHistory.slice(0, 50)
    setInputHistory(limitedHistory)
  }

  // 处理历史记录导航
  function navigateHistory(direction: 'up' | 'down', currentText: string) {
    if (!inputHistory || inputHistory.length === 0) return

    let newIndex: number
    if (direction === 'up') {
      // 保存当前输入内容（第一次向上时）
      if (historyIndex === -1) {
        setTempInput(currentText)
      }
      newIndex = historyIndex + 1
      if (newIndex >= inputHistory.length) {
        newIndex = inputHistory.length - 1
      }
    } else {
      newIndex = historyIndex - 1
      if (newIndex < -1) {
        newIndex = -1
      }
    }

    setHistoryIndex(newIndex)

    if (newIndex === -1) {
      // 恢复到原本输入的内容
      setText(tempInput)
    } else {
      setText(inputHistory[newIndex])
    }
  }

  // 移除关联文件
  function removeLinkedFile() {
    if (linkedResource) {
      const resourceKey = getLinkedResourceContextKey(linkedResource)
      const fileKey = isLinkedFolder(linkedResource) ? null : `file:${linkedResource.path}`
      setLockedKeys(current => current.filter(key => key !== resourceKey && key !== fileKey))
    }
    if (linkedResource && !isLinkedFolder(linkedResource)) {
      setMentionedContexts(current => current.filter(context => (
        context.kind !== 'file'
        || (context.file.path !== linkedResource.path && context.file.relativePath !== linkedResource.relativePath)
      )))
    }
    if (!isMobile) dismissedNotePathRef.current = linkedResource?.relativePath ?? null
    const linkedResourceIsMobileArticle = Boolean(
      isMobile
      && linkedResource
      && mobileActiveContexts.articlePath
      && (
        linkedResource.relativePath === mobileActiveContexts.articlePath
        || linkedResource.path === mobileActiveContexts.articlePath
      )
    )
    if (linkedResourceIsMobileArticle) {
      useChatStore.getState().setMobileActiveContexts({ articlePath: null })
    }
    setLinkedResource(null)
    setChatLinkedResource(null)
    setLinkedResourcePreview(null)
  }

  function toggleContextLock(key: string) {
    if (lockedKeys.includes(key)) {
      setLockedKeys(current => current.filter(item => item !== key))
      if (key.startsWith('resource:') || activeTabContexts.some(context => getMentionedContextKey(context) === key)) {
        setAutoLinkRevision(revision => revision + 1)
      }
      setLockedBrowserPages(current => current.filter(page => getBrowserContextKey(page.id, page.url) !== key))
      if (lockedQuote && key === getQuoteContextKey(lockedQuote)) setLockedQuote(null)
      if (lockedCanvasContext && key === getCanvasSelectionContextKey(lockedCanvasContext)) setLockedCanvasContext(null)
      return
    }

    if (currentBrowserTab && key === getBrowserContextKey(currentBrowserTab.id, currentBrowserTab.url!)) {
      const { id, name } = currentBrowserTab
      const url = currentBrowserTab.url!
      setLockedBrowserPages(current => [...current, {
        id, url, name,
        context: `## 当前浏览器网页\n网址：${url}\n网页快照尚未完成，请告知用户稍后重试。\n`,
      }])
      void buildBrowserPageContext(id, url).then(context => {
        setLockedBrowserPages(current => current.map(page => page.id === id && page.url === url
          ? { ...page, context }
          : page))
      })
    }
    if (activeQuote && key === getQuoteContextKey(activeQuote)) setLockedQuote(activeQuote)
    if (canvasSelectionContext && key === getCanvasSelectionContextKey(canvasSelectionContext)) {
      setLockedCanvasContext(canvasSelectionContext)
    }
    setLockedKeys(current => current.includes(key) ? current : [...current, key])
  }

  function removeActiveTabContext(key: string) {
    setLockedKeys(current => current.filter(item => item !== key))
    const removedContext = activeTabContexts.find(context => (
      getMentionedContextKey(context) === key
    ))

    setActiveTabContexts(current => (
      current.filter(context => getMentionedContextKey(context) !== key)
    ))
    setMentionedContexts(current => current.filter(context => getMentionedContextKey(context) !== key))

    if (!isMobile || !removedContext) return
    if (removedContext.kind === 'record') {
      useChatStore.getState().setMobileActiveContexts({ markId: null })
    } else if (removedContext.kind === 'canvas') {
      useChatStore.getState().setMobileActiveContexts({ canvasId: null })
    }
  }

  function removeBrowserPage(key: string) {
    setLockedKeys(current => current.filter(item => item !== key))
    setLockedBrowserPages(current => current.filter(page => getBrowserContextKey(page.id, page.url) !== key))
    if (key === activeBrowserContextKey) {
      setDismissedBrowserPageKey(browserPageKey)
    }
  }

  function removeSkill(skillId: string) {
    setLockedKeys(current => current.filter(key => key !== getSkillContextKey(skillId)))
    setSelectedSkills(current => current.filter(skill => skill.id !== skillId))
  }

  function removeMentionedContext(key: string) {
    setLockedKeys(current => current.filter(item => item !== key))
    setMentionedContexts(current => current.filter(context => getMentionedContextKey(context) !== key))
  }

  function removeCanvasContext() {
    if (canvasSelectionContext) {
      const key = getCanvasSelectionContextKey(canvasSelectionContext)
      setLockedKeys(current => current.filter(item => item !== key))
    }
    setLockedCanvasContext(null)
    const removedCanvasId = canvasSelectionContext?.canvasId
    if (
      isMobile
      && removedCanvasId
      && mobileActiveContexts.canvasId === removedCanvasId
    ) {
      useChatStore.getState().setMobileActiveContexts({ canvasId: null })
      setActiveTabContexts(current => current.filter(context => (
        context.kind !== 'canvas' || context.canvas.canvasId !== removedCanvasId
      )))
    }
    setCanvasSelectionContext(null)
  }

  function removeImage(id: string) {
    setAttachedImages(prev => prev.filter(img => img.id !== id))
  }

  function removeFileAttachment(id: string) {
    setFileAttachments(prev => prev.filter(attachment => attachment.id !== id))
  }

  function appendFileAttachments(attachments: RuntimeChatAttachment[]) {
    setFileAttachments(prev => {
      const existingPaths = new Set(prev.map(attachment => attachment.path.replace(/\\/g, '/').toLowerCase()))
      const next = [...prev]
      for (const attachment of attachments) {
        const normalizedPath = attachment.path.replace(/\\/g, '/').toLowerCase()
        if (existingPaths.has(normalizedPath)) continue
        existingPaths.add(normalizedPath)
        next.push(attachment)
      }
      return next
    })
  }

  function removeQuote() {
    if (activeQuote) {
      const key = getQuoteContextKey(activeQuote)
      setLockedKeys(current => current.filter(item => item !== key))
    }
    setLockedQuote(null)
    clearPendingQuote()
    clearEditorSelectionQuote()
  }

  // 按界面展示顺序，从最靠近输入框的最后一项开始逐个移除。
  function removeLastComposerContext(): boolean {
    const lastFile = fileAttachments.at(-1)
    if (lastFile) {
      removeFileAttachment(lastFile.id)
      return true
    }
    const lastImage = attachedImages.at(-1)
    if (lastImage) {
      removeImage(lastImage.id)
      return true
    }
    const lastSkill = selectedSkills.at(-1)
    if (lastSkill) {
      removeSkill(lastSkill.id)
      return true
    }
    const lastMentionedContext = visibleMentionedContexts.at(-1)
    if (lastMentionedContext) {
      removeMentionedContext(getMentionedContextKey(lastMentionedContext))
      return true
    }
    if (canvasSelectionContext) {
      removeCanvasContext()
      return true
    }
    if (activeQuote) {
      removeQuote()
      return true
    }
    const lastBrowserPage = visibleBrowserPages.at(-1)
    if (lastBrowserPage) {
      removeBrowserPage(getBrowserContextKey(lastBrowserPage.tabId, lastBrowserPage.url))
      return true
    }
    const lastActiveContext = visibleActiveTabContexts.at(-1)
    if (lastActiveContext) {
      removeActiveTabContext(getMentionedContextKey(lastActiveContext))
      return true
    }
    if (linkedResource) {
      removeLinkedFile()
      return true
    }
    return false
  }

  function showImageSuccessToast(count: number, key: 'selectSuccess' | 'pasteSuccess' | 'dropSuccess') {
    toast({
      description: t(`record.chat.input.imageAttachment.${key}`, { count })
    })
  }

  function showImageFailureToast(description: string) {
    toast({
      variant: "destructive",
      description
    })
  }

  function showSkippedImageToasts(skipped: {
    unsupported: string[]
    oversized: string[]
    failed: number
  }) {
    if (skipped.unsupported.length === 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.unsupported', {
        name: skipped.unsupported[0],
      }))
    } else if (skipped.unsupported.length > 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.unsupportedMultiple', {
        count: skipped.unsupported.length,
      }))
    }

    if (skipped.oversized.length === 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.oversized', {
        name: skipped.oversized[0],
        size: maxImageSizeLabel,
      }))
    } else if (skipped.oversized.length > 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.oversizedMultiple', {
        count: skipped.oversized.length,
        size: maxImageSizeLabel,
      }))
    }

    if (skipped.failed === 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.saveFailed'))
    } else if (skipped.failed > 1) {
      showImageFailureToast(t('record.chat.input.imageAttachment.saveFailedMultiple', {
        count: skipped.failed,
      }))
    }
  }

  function appendImageAttachments(images: ImageAttachment[], successKey: 'selectSuccess' | 'pasteSuccess' | 'dropSuccess') {
    if (images.length === 0) {
      return 0
    }

    const remainingCount = MAX_IMAGE_ATTACHMENTS - attachedImages.length
    if (remainingCount <= 0) {
      showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
        count: MAX_IMAGE_ATTACHMENTS,
      }))
      return 0
    }

    const acceptedImages = images.slice(0, remainingCount)
    if (images.length > remainingCount) {
      showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
        count: MAX_IMAGE_ATTACHMENTS,
      }))
    }

    setAttachedImages(prev => [...prev, ...acceptedImages])
    showImageSuccessToast(acceptedImages.length, successKey)
    return acceptedImages.length
  }

  async function ensureImageAttachmentDir() {
    const dirExists = await exists(IMAGE_ATTACHMENT_DIR, { baseDir: BaseDirectory.AppData })
    if (!dirExists) {
      await mkdir(IMAGE_ATTACHMENT_DIR, { baseDir: BaseDirectory.AppData })
    }
  }

  async function createAttachmentFromBlob(blob: Blob, name: string, source: 'file' | 'paste') {
    const extension = getImageExtension(name, blob.type)
    const arrayBuffer = await blob.arrayBuffer()
    const uint8Array = new Uint8Array(arrayBuffer)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', uint8Array))
    const hash = Array.from(digest).map(byte => byte.toString(16).padStart(2, '0')).join('')
    const fileName = `${hash}.${extension}`
    const filePath = `${IMAGE_ATTACHMENT_DIR}/${fileName}`

    await ensureImageAttachmentDir()
    if (!await exists(filePath, { baseDir: BaseDirectory.AppData })) {
      await writeFile(filePath, uint8Array, { baseDir: BaseDirectory.AppData })
    }

    return {
      id: createImageAttachmentId(source),
      url: filePath,
      name: fileName,
      source
    } satisfies ImageAttachment
  }

  async function buildAttachmentsFromBrowserFiles(files: File[], source: 'file' | 'paste', maxCount: number) {
    const newImages: ImageAttachment[] = []
    const skipped = {
      unsupported: [] as string[],
      oversized: [] as string[],
      failed: 0,
    }

    for (const file of files) {
      if (newImages.length >= maxCount) {
        break
      }

      const fileName = file.name || `${source}-image`
      if (!isSupportedImageType(file.type) && !isSupportedImageName(fileName)) {
        skipped.unsupported.push(fileName)
        continue
      }

      if (file.size > MAX_IMAGE_ATTACHMENT_SIZE_BYTES) {
        skipped.oversized.push(fileName)
        continue
      }

      try {
        newImages.push(await createAttachmentFromBlob(file, fileName, source))
      } catch (error) {
        console.error('Failed to save image attachment:', error)
        skipped.failed += 1
      }
    }

    showSkippedImageToasts(skipped)
    return newImages
  }

  async function buildAttachmentsFromLocalPaths(paths: string[], maxCount: number) {
    const newImages: ImageAttachment[] = []
    const skipped = {
      unsupported: [] as string[],
      oversized: [] as string[],
      failed: 0,
    }

    for (const path of paths) {
      if (newImages.length >= maxCount) {
        break
      }

      const fileName = getFileName(path)
      if (!isSupportedImageName(fileName)) {
        skipped.unsupported.push(fileName)
        continue
      }

      try {
        const fileStat = await stat(path)
        if (typeof fileStat.size === 'number' && fileStat.size > MAX_IMAGE_ATTACHMENT_SIZE_BYTES) {
          skipped.oversized.push(fileName)
          continue
        }

        const bytes = await readFile(path)
        const extension = getExtension(fileName)
        const mimeType = extension === 'jpg' || extension === 'jpeg'
          ? 'image/jpeg'
          : `image/${extension}`
        newImages.push(await createAttachmentFromBlob(
          new Blob([bytes], { type: mimeType }),
          fileName,
          'file',
        ))
      } catch (error) {
        console.error('Failed to read selected image:', error)
        skipped.failed += 1
      }
    }

    showSkippedImageToasts(skipped)
    return newImages
  }

  async function handleSelectLocalImages() {
    try {
      if (attachedImages.length >= MAX_IMAGE_ATTACHMENTS) {
        showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
          count: MAX_IMAGE_ATTACHMENTS,
        }))
        return
      }

      // 移动端使用 HTML5 file input
      if (isMobileDevice_) {
        imageInputRef.current?.click()
        return
      }

      // PC端使用 Tauri dialog
      const { open } = await import('@tauri-apps/plugin-dialog')
      const selected = await open({
        multiple: true,
        filters: [{
          name: 'Images',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']
        }]
      })

      if (selected && Array.isArray(selected)) {
        const remainingCount = MAX_IMAGE_ATTACHMENTS - attachedImages.length
        if (selected.length > remainingCount) {
          showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
            count: MAX_IMAGE_ATTACHMENTS,
          }))
        }

        const newImages = await buildAttachmentsFromLocalPaths(selected, remainingCount)
        appendImageAttachments(newImages, 'selectSuccess')
      }
    } catch (error) {
      console.error('Failed to select files:', error)
      showImageFailureToast(t('record.chat.input.imageAttachment.selectFailed'))
    }
  }

  async function handleSelectLocalFiles() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const selected = await open({ multiple: true, directory: false })
      if (!selected) return
      const paths = Array.isArray(selected) ? selected : [selected]
      const results = await Promise.allSettled(paths.map(createFileAttachment))
      appendFileAttachments(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
      const failed = results.filter(result => result.status === 'rejected').length
      if (failed > 0) {
        showImageFailureToast(t('record.chat.input.addAttachment.readFailed', { count: failed }))
      }
    } catch (error) {
      console.error('Failed to select file attachments:', error)
      showImageFailureToast(t('record.chat.input.addAttachment.selectFailed'))
    }
  }

  async function handleSelectLocalFolders() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const selected = await open({ multiple: true, directory: true })
      if (!selected) return
      const paths = Array.isArray(selected) ? selected : [selected]
      const results = await Promise.allSettled(paths.map(createFolderAttachment))
      appendFileAttachments(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
      const failed = results.filter(result => result.status === 'rejected').length
      if (failed > 0) {
        showImageFailureToast(t('record.chat.input.addAttachment.readFailed', { count: failed }))
      }
    } catch (error) {
      console.error('Failed to select folder attachments:', error)
      showImageFailureToast(t('record.chat.input.addAttachment.selectFailed'))
    }
  }

  async function handleMentionFolder(relativePath: string) {
    setPendingFolderAttachments(count => count + 1)
    replaceComposerMenuToken()
    try {
      const workspace = await getWorkspacePath()
      const path = workspace.isCustom
        ? (await getFilePathOptions(relativePath)).path
        : await getDefaultArticleAbsolutePath(relativePath)
      appendFileAttachments([await createFolderAttachment(path)])
    } catch (error) {
      console.error('Failed to reference note folder:', error)
      showImageFailureToast(t('record.chat.input.addAttachment.readFailed', { count: 1 }))
    } finally {
      setPendingFolderAttachments(count => count - 1)
    }
  }

  // 移动端图片选择，交给系统决定从相册还是相机获取
  async function handleSelectFromGallery() {
    if (attachedImages.length >= MAX_IMAGE_ATTACHMENTS) {
      showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
        count: MAX_IMAGE_ATTACHMENTS,
      }))
      return
    }

    if (isMobileDevice_) {
      if (imageInputRef.current) {
        imageInputRef.current.removeAttribute('capture')
        imageInputRef.current.click()
      }
    }
  }

  // 处理移动端文件选择
  async function handleImageInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    try {
      const files = event.target.files
      if (!files || files.length === 0) return

      const selectedFiles = Array.from(files)
      const remainingCount = MAX_IMAGE_ATTACHMENTS - attachedImages.length
      const imageCandidateCount = selectedFiles.filter(file => isSupportedImageType(file.type) || isSupportedImageName(file.name)).length
      if (imageCandidateCount > remainingCount) {
        showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
          count: MAX_IMAGE_ATTACHMENTS,
        }))
      }

      const newImages = await buildAttachmentsFromBrowserFiles(selectedFiles, 'file', remainingCount)
      appendImageAttachments(newImages, 'selectSuccess')
      
      // 重置 input
      event.target.value = ''
    } catch (error) {
      console.error('Error in handleImageInputChange:', error)
      showImageFailureToast(t('record.chat.input.imageAttachment.selectFailed'))
    }
  }

  async function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items
    if (!items) return

    const imageItems = Array.from(items).filter(item => item.type.startsWith('image/'))
    if (imageItems.length === 0) return

    e.preventDefault()

    const files = imageItems
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file))

    const remainingCount = MAX_IMAGE_ATTACHMENTS - attachedImages.length
    const imageCandidateCount = files.filter(file => isSupportedImageType(file.type) || isSupportedImageName(file.name)).length
    if (imageCandidateCount > remainingCount) {
      showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
        count: MAX_IMAGE_ATTACHMENTS,
      }))
    }

    const newImages = await buildAttachmentsFromBrowserFiles(files, 'paste', remainingCount)
    appendImageAttachments(newImages, 'pasteSuccess')
  }

  function hasImageTransfer(dataTransfer: DataTransfer) {
    const items = Array.from(dataTransfer.items || [])
    if (items.some(item => item.kind === 'file' && isSupportedImageType(item.type))) {
      return true
    }

    return Array.from(dataTransfer.files || []).some(file => isSupportedImageType(file.type) || isSupportedImageName(file.name))
  }

  function hasFileTransfer(dataTransfer: DataTransfer) {
    const items = Array.from(dataTransfer.items || [])
    return items.some(item => item.kind === 'file') || Array.from(dataTransfer.files || []).length > 0
  }

  function handleImageDragEnter(e: React.DragEvent<HTMLDivElement>) {
    if (!primaryModel || !hasFileTransfer(e.dataTransfer)) {
      return
    }

    e.preventDefault()
    if (!hasImageTransfer(e.dataTransfer)) {
      return
    }

    imageDragDepthRef.current += 1
    setIsImageDragOver(true)
  }

  function handleImageDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (!primaryModel || !hasFileTransfer(e.dataTransfer)) {
      return
    }

    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (hasImageTransfer(e.dataTransfer)) {
      setIsImageDragOver(true)
    }
  }

  function handleImageDragLeave(e: React.DragEvent<HTMLDivElement>) {
    if (!isImageDragOver && !hasImageTransfer(e.dataTransfer)) {
      return
    }

    imageDragDepthRef.current = Math.max(0, imageDragDepthRef.current - 1)
    if (imageDragDepthRef.current === 0) {
      setIsImageDragOver(false)
    }
  }

  async function handleImageDrop(e: React.DragEvent<HTMLDivElement>) {
    if (!hasFileTransfer(e.dataTransfer)) {
      imageDragDepthRef.current = 0
      setIsImageDragOver(false)
      return
    }

    e.preventDefault()
    imageDragDepthRef.current = 0
    setIsImageDragOver(false)

    if (!primaryModel) {
      return
    }

    const files = Array.from(e.dataTransfer.files || [])
    const remainingCount = MAX_IMAGE_ATTACHMENTS - attachedImages.length
    const imageCandidateCount = files.filter(file => isSupportedImageType(file.type) || isSupportedImageName(file.name)).length
    if (imageCandidateCount > remainingCount) {
      showImageFailureToast(t('record.chat.input.imageAttachment.maxCount', {
        count: MAX_IMAGE_ATTACHMENTS,
      }))
    }

    const newImages = await buildAttachmentsFromBrowserFiles(files, 'file', remainingCount)
    appendImageAttachments(newImages, 'dropSuccess')
  }

  // 处理发送后的清理工作
  function handleSent() {
    setPluginRefs([])
    if (mobileApp) {
      mobileHaptic('selection')
      emitter.emit('mobile-chat-follow')
    }
    addToHistory(text)
    setText('')
    setComposerMenu(null)
    setHistoryIndex(-1)
    setAttachedImages([])
    setFileAttachments([])
    setSelectedSkills(current => current.filter(skill => lockedKeys.includes(getSkillContextKey(skill.id))))
    setMentionedContexts(current => current.filter(context => lockedKeys.includes(getMentionedContextKey(context))))
    if (!lockedQuote) clearPendingQuote()
    if (isMobileDevice_ && !lockedQuote) {
      clearEditorSelectionQuote()
    }
  }

  useEffect(() => {
    emitter.on('revertChat', (event: unknown) => {
      setText(event as string)
    })
    emitter.on('fileSelected', (event: unknown) => {
      setLockedKeys(current => current.filter(key => !key.startsWith('resource:')))
      autoLinkedResourceRef.current = null
      setLinkedResourcePreview(null)
      setLinkedResource(event as MarkdownFile)
      setChatLinkedResource(event as MarkdownFile)
    })
    emitter.on('folderSelected', (event: unknown) => {
      setLockedKeys(current => current.filter(key => !key.startsWith('resource:')))
      autoLinkedResourceRef.current = null
      setLinkedResourcePreview(null)
      setLinkedResource(event as LinkedFolder)
      setChatLinkedResource(event as LinkedFolder)
    })
    emitter.on('insert-quote', (event: unknown) => {
      const data = event as PendingQuote
      setPendingQuote(data)
      // 延迟聚焦到输入框
      setTimeout(() => {
        textareaRef.current?.focus()
      }, 50)
    })
    emitter.on('quick-prompt-insert', (prompt: string) => {
      setText(prompt)
      textareaRef.current?.focus()
    })
    emitter.on('quick-prompt-send', (prompt: string) => {
      chatSendRef.current?.sendPrompt(prompt)
    })
    return () => {
      canvasPromptTypingTimers.current.forEach((timerId) => window.clearTimeout(timerId))
      canvasPromptTypingTimers.current = []
      emitter.off('revertChat')
      emitter.off('fileSelected')
      emitter.off('folderSelected')
      emitter.off('insert-quote')
      emitter.off('quick-prompt-insert')
      emitter.off('quick-prompt-send')
    }
  }, [setPendingQuote, setText])

  useEffect(() => {
    if (!canvasPromptDraft) {
      return
    }
    if (mobileApp) {
      setText(canvasPromptDraft)
      setCanvasPromptDraft(null)
      return
    }

    canvasPromptTypingTimers.current.forEach((timerId) => window.clearTimeout(timerId))
    canvasPromptTypingTimers.current = []
    setText('')
    setTimeout(() => {
      textareaRef.current?.focus()
    }, 50)

    const frames = buildTypingFrames(canvasPromptDraft, 2)
    frames.forEach((frame, index) => {
      const timerId = window.setTimeout(() => {
        setText(frame)
        if (index === frames.length - 1) {
          canvasPromptTypingTimers.current = []
          setCanvasPromptDraft(null)
        }
      }, 160 + index * 42)
      canvasPromptTypingTimers.current.push(timerId)
    })
  }, [canvasPromptDraft, mobileApp, setCanvasPromptDraft, setText])

  // 生成文件的行号预览（用于 AI 对话）
  async function generateFilePreview(filePath: string, isCustom: boolean, preferEditorContent: boolean = false): Promise<string> {
    try {
      if (preferEditorContent) {
        const editorContent = await new Promise<{
          markdown: string
          totalLines?: number
          numberedLines?: string
          version: number
        } | null>((resolve) => {
          emitter.emit('editor-get-content', {
            resolve: (data: { markdown: string; totalLines?: number; numberedLines?: string; version: number }) => {
              resolve(data)
            },
          })

          window.setTimeout(() => resolve(null), 300)
        })

        if (editorContent?.numberedLines) {
          const numberedLines = editorContent.numberedLines.split('\n')
          const previewLines = numberedLines.slice(0, 100)
          const totalLines = editorContent.totalLines || numberedLines.length
          const truncatedNote = totalLines > 100 ? `\n... (共 ${totalLines} 行，后 ${totalLines - 100} 行省略)` : ''

          return `已关联当前编辑器文件：${filePath.split('/').pop() || filePath}
你可以直接基于下面的行号和版本使用 editor_replace_lines。

编辑器版本：v${editorContent.version}
行号预览：
\`\`\`
${previewLines.join('\n')}
\`\`\`${truncatedNote}

优先使用：
- 修改某个区块/列表：editor_replace_lines({startLine: 4, endLine: 5, replaceContent: "新内容", version: ${editorContent.version}})
- 仅在有精确选区位置时才使用 from/to
`
        }
      }

      // 检查文件是否存在
      const fileExists = isCustom
        ? await exists(filePath)
        : await exists(filePath, { baseDir: BaseDirectory.AppData })

      if (!fileExists) {
        return `文件 ${filePath.split('/').pop() || filePath} 不存在或已被删除`
      }

      let content: string
      if (isCustom) {
        content = await readTextFile(filePath)
      } else {
        content = await readTextFile(filePath, { baseDir: BaseDirectory.AppData })
      }

      const lines = content.split('\n')
      const previewLines = lines.slice(0, 100).map((line, index) => {
        const lineNum = index + 1
        const preview = line.length > 60 ? line.slice(0, 60) + '...' : line
        return `${String(lineNum).padStart(4)} | ${preview}`
      })

      const totalLines = lines.length
      const truncatedNote = totalLines > 100 ? `\n... (共 ${totalLines} 行，后 ${totalLines - 100} 行省略)` : ''

      return `已关联文件：${filePath.split('/').pop() || filePath}
如需修改这个非当前编辑器文件，请基于完整内容生成更新后的 Markdown，并使用 note_update_file 写入。

行号预览：
\`\`\`
${previewLines.join('\n')}
\`\`\`${truncatedNote}

使用示例：
- 更新文件：note_update_file({filePath: "${filePath}", content: "完整更新后的 Markdown"})
`
    } catch (error) {
      console.error('生成文件预览失败:', error)
      return `已关联文件：${filePath.split('/').pop() || filePath}
（无法读取文件内容）`
    }
  }

  // 桌面端切到网页等非笔记标签时保留已关联笔记；切到另一篇笔记时再更新。
  // 移动端三类上下文仍按当前选择同步。
  useEffect(() => {
    let cancelled = false

    async function linkCurrentResources() {
      const nextActiveContexts: MentionedContext[] = []
      let nextLinkedResource: LinkedResource | null = null
      let nextLinkedResourcePreview: string | null = null
      let noteContextPath: string | null = null

      for (const contextPath of activeContextPaths) {
        const recordId = getRecordIdFromTabPath(contextPath)
        if (recordId !== null) {
          const mark = await getMarkById(recordId)
          if (mark && mark.deleted === 0) {
            nextActiveContexts.push({ kind: 'record', record: createRecordQuote(mark) })
          }
          continue
        }

        const canvasId = getCanvasIdFromTabPath(contextPath)
        if (canvasId !== null) {
          const canvasStore = useCanvasStore.getState()
          const summary = canvasStore.projects.find(item => item.id === canvasId)
          const project = summary?.document ? summary : await getCanvasProject(canvasId, { includeHistory: false })
          const document = useCanvasStore.getState().documents[canvasId] ?? project?.document
          if (project && !project.deletedAt && document) {
            nextActiveContexts.push({
              kind: 'canvas',
              canvas: createCanvasContext({
                ...project,
                document,
              }),
            })
          }
          continue
        }

        noteContextPath = contextPath
        const workspace = await getWorkspacePath()
        const name = contextPath.split('/').pop() || contextPath
        const fullPath = workspace.isCustom
          ? `${workspace.path}/${contextPath}`
          : contextPath

        if (contextPath.match(/\.(md|txt|markdown|py|js|ts|jsx|tsx|css|scss|less|html|xml|json|yaml|yml|sh|bash|java|c|cpp|h|go|rs|sql|rb|php|vue|svelte|astro|toml|ini|conf|cfg|gitignore|env|example|template)$/i)) {
          nextLinkedResource = {
            name,
            path: fullPath,
            relativePath: contextPath,
          }
          nextLinkedResourcePreview = await generateFilePreview(fullPath, workspace.isCustom, true)
          continue
        }

        if (!contextPath.includes('.')) {
          const { collectMarkdownFiles } = await import('@/lib/files')
          const files = await collectMarkdownFiles(contextPath)
          const { vectorIndexedFiles } = useArticleStore.getState()
          const indexedCount = files.filter(file => vectorIndexedFiles.has(file.path)).length
          if (indexedCount > 0) {
            nextLinkedResource = {
              name,
              path: fullPath,
              relativePath: contextPath,
              fileCount: files.length,
              indexedCount,
            }
          }
        }
      }

      if (cancelled) return
      const locked = new Set(lockedKeysRef.current)
      const currentResource = linkedResourceRef.current
      const preserveResource = currentResource && (
        currentResource !== autoLinkedResourceRef.current || locked.has(getLinkedResourceContextKey(currentResource))
      )
      if (
        preserveResource
        && nextLinkedResource
        && !isLinkedFolder(nextLinkedResource)
        && nextLinkedResource.path !== currentResource?.path
      ) {
        nextActiveContexts.push({ kind: 'file', file: nextLinkedResource })
      }
      setActiveTabContexts(current => {
        const retained = current.filter(context => locked.has(getMentionedContextKey(context)))
        const retainedKeys = new Set(retained.map(getMentionedContextKey))
        return [...retained, ...nextActiveContexts.filter(context => !retainedKeys.has(getMentionedContextKey(context)))]
      })
      if (!autoLinkOpenContent) dismissedNotePathRef.current = null
      if (preserveResource) return
      if (autoLinkOpenContent && !isMobile) {
        if (!noteContextPath || noteContextPath === dismissedNotePathRef.current) return
        dismissedNotePathRef.current = null
      }
      autoLinkedResourceRef.current = nextLinkedResource
      setLinkedResource(nextLinkedResource)
      setChatLinkedResource(nextLinkedResource)
      setLinkedResourcePreview(nextLinkedResourcePreview)
    }

    void linkCurrentResources()
    return () => {
      cancelled = true
    }
  }, [activeContextPaths, autoLinkOpenContent, autoLinkRevision, isMobile, setChatLinkedResource, setLinkedResourcePreview])

  const onboardingPrompt = onboardingAttempt ? tGuide('intro', { path: onboardingAttempt.notePath }) : ''
  const isOnboardingNoteActive = Boolean(onboardingAttempt && activeFilePath === onboardingAttempt.notePath)
  const hasOnboardingContextConflict = Boolean(
    canvasPromptDraft || pendingFolderAttachments || attachedImages.length || fileAttachments.length
    || activeQuote || canvasSelectionContext || selectedSkills.length || visibleMentionedContexts.length
    || visibleBrowserPages.length
    || (linkedResource && (isLinkedFolder(linkedResource) || linkedResource.relativePath !== onboardingAttempt?.notePath))
    || visibleActiveTabContexts.some(context => context.kind !== 'file' || context.file.relativePath !== onboardingAttempt?.notePath),
  )

  useEffect(() => {
    if (onboardingDraft && (onboardingDraft.attemptId !== onboardingAttempt?.id
      || !isOnboardingNoteActive || hasOnboardingContextConflict)) {
      if (onboardingDraftRef.current === onboardingDraft) {
        prefilledOnboardingAttempt.current = null
        setText('')
      }
      return
    }
    if (isMobileDevice_ || !onboardingAttempt || !isOnboardingNoteActive || !hasChatModel || loading
      || text.length > 0 || hasOnboardingContextConflict || isComposing) return
    const attemptId = onboardingAttempt.id
    if (prefilledOnboardingAttempt.current === attemptId && retryOnboardingAttempt !== attemptId) return

    prefilledOnboardingAttempt.current = attemptId
    setRetryOnboardingAttempt(null)
    const draft = { attemptId, prompt: onboardingPrompt }
    onboardingDraftRef.current = draft
    setOnboardingDraft(draft)
    setTextValue(draft.prompt)
  }, [hasChatModel, hasOnboardingContextConflict, isComposing, isMobileDevice_, isOnboardingNoteActive,
    loading, onboardingAttempt, onboardingDraft, onboardingPrompt, retryOnboardingAttempt, setText, text])

  const guidedSend = onboardingAttempt && onboardingDraft?.attemptId === onboardingAttempt.id
    && isOnboardingNoteActive && !hasOnboardingContextConflict && text === onboardingDraft.prompt
    ? {
        attempt: onboardingAttempt,
        onSent: () => {
          if (onboardingDraftRef.current !== onboardingDraft) return
          addToHistory(onboardingDraft.prompt)
          setText('')
        },
        onFailure: (reason: 'unavailable' | 'retry') => {
          if (useDesktopOnboardingStore.getState().attempt?.id !== onboardingAttempt.id) return
          if (reason === 'retry') setRetryOnboardingAttempt(onboardingAttempt.id)
          toast({ description: tGuide(reason) })
        },
      }
    : onboardingDraft ? null : undefined

  if (archivedConversation) {
    return (
      <footer className="w-full shrink-0 border-t bg-muted/30 px-3 py-2">
        {loading && <AgentPendingMessageList />}
        <div className="flex flex-wrap items-center gap-2">
          <Archive className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">{t('record.chat.history.archiveNotice')}</span>
          {loading && <ChatSend inputValue="" dockStyle={isMobile} />}
          <ConversationActions key={archivedConversation.syncId} conversation={archivedConversation} />
        </div>
      </footer>
    )
  }

  return (
    <footer
      className={cn(
        "relative flex w-full flex-col items-center justify-between",
        isMobile ? "min-h-0 px-2 pb-1 pt-0" : "p-1"
      )}
    >
      {savedTaskId && primaryModel && !voiceActive && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mb-2 self-start pointer-coarse:h-11"
          onClick={() => chatSendRef.current?.runSavedTask(savedTaskId)}
        >
          <Play />
          {t('record.chat.history.runSavedTask')}
        </Button>
      )}
      {showModelSetup && (
        <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 pb-1">
          <p className="text-xs text-muted-foreground">{t('initialSetup.model.chatHint')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void useInitialSetupStore.getState().openStep('model')}>
            {t('initialSetup.model.chatAction')}
          </Button>
        </div>
      )}
      {/* 移动端图片选择 */}
      {isMobileDevice_ && (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleImageInputChange}
          className="hidden"
        />
      )}
      <div
        className={cn(
          "group relative z-10 flex w-full flex-col overflow-hidden border",
          isMobile
            ? "mobile-dock-surface gap-1 rounded-[1.35rem] p-1.5 transition-[background-color,border-color,transform] duration-200"
            : "gap-1 rounded-xl bg-background p-1 transition-colors",
          !isMobile && !isImageDragOver && "dark:border-input dark:bg-third",
          voiceActive && "rounded-[1.35rem] border-border/70 p-2 shadow-sm",
          isImageDragOver && (
            isMobile
              ? "border-primary/50 bg-[hsl(var(--component-active-bg))]"
              : "border-primary bg-primary/5"
          )
        )}
        onDragEnter={handleImageDragEnter}
        onDragOver={handleImageDragOver}
        onDragLeave={handleImageDragLeave}
        onDrop={handleImageDrop}
      >
        {loading && <ActivityShineBorder />}
        {isImageDragOver && (
          <div
            className={cn(
              "pointer-events-none absolute inset-0 z-20 flex items-center justify-center",
              isMobile ? "bg-background/60 backdrop-blur-xl" : "bg-background/80 backdrop-blur-[1px]"
            )}
          >
            <div
              className={cn(
                "flex items-center gap-2 border px-3 py-2 text-sm text-foreground",
                isMobile ? "mobile-dock-surface rounded-2xl" : "rounded-md bg-background shadow-sm"
              )}
            >
              <ImageIcon className="size-4 text-primary" />
              <span>{t('record.chat.input.imageAttachment.dropHint')}</span>
            </div>
          </div>
        )}
        <div className={isMobile ? "chat-composer-context space-y-1 empty:hidden" : "contents"}>
          <PluginEmbeddedViews location="chat-input" compact />
          {!mobileApp && !isMobile && pluginRefs.length > 0 && (
            <PluginReferences selected={pluginRefs} change={setPluginRefs} />
          )}
          <AgentPendingMessageList />
          <ChatContextStrip
            linkedResource={linkedResource}
            activeTabContexts={visibleActiveTabContexts}
            browserPages={visibleBrowserPages}
            quoteData={activeQuote}
            canvasContext={canvasSelectionContext}
            selectedSkills={selectedSkills}
            mentionedContexts={visibleMentionedContexts}
            lockedKeys={lockedKeys}
            onToggleLock={toggleContextLock}
            onRemoveLinkedResource={removeLinkedFile}
            onRemoveActiveTabContext={removeActiveTabContext}
            onRemoveBrowserPage={removeBrowserPage}
            onRemoveQuote={removeQuote}
            onRemoveCanvas={removeCanvasContext}
            onRemoveSkill={removeSkill}
            onRemoveMentionedContext={removeMentionedContext}
          />
          <ImageAttachments images={attachedImages} onRemove={removeImage} />
          <PendingFileAttachments attachments={fileAttachments} onRemove={removeFileAttachment} />
        </div>
        <div className={mobileApp ? "flex min-h-0 items-end" : isMobile ? "contents" : "relative w-full flex items-start"}>
          <Textarea
            id="onboarding-chat-composer"
            ref={textareaRef}
            className={cn(
              "relative resize-none overflow-y-auto border-none p-2 shadow-none focus-visible:ring-0",
              isMobile
                ? "flex-initial min-h-[40px] max-h-[220px] rounded-none bg-transparent text-sm placeholder:text-sm disabled:bg-transparent dark:bg-transparent dark:disabled:bg-transparent"
                : "flex-1 min-h-[36px] max-h-[240px] text-xs placeholder:text-sm md:placeholder:text-sm md:text-sm dark:bg-transparent dark:text-third-foreground"
            )}
            rows={1}
            enterKeyHint={mobileApp ? 'enter' : undefined}
            aria-label={t('record.chat.composerLabel')}
            disabled={!primaryModel}
            readOnly={voiceActive}
            value={composerValue}
            onChange={handleComposerTextChange}
            placeholder={agentState.pendingConfirmation
              ? approvalPlaceholder
              : loading ? pendingPlaceholder : defaultPlaceholder}
            onKeyDown={(e) => {
              if (voiceActive || isComposing || e.nativeEvent.isComposing || e.keyCode === 229) return
              const textarea = e.target as HTMLTextAreaElement
              const cursorPosition = textarea.selectionStart
              const isAtStart = cursorPosition === 0
              const isAtEnd = cursorPosition === text.length

              if (
                e.key === 'Backspace'
                && isAtStart
                && textarea.selectionEnd === 0
                && !isComposing
                && !e.nativeEvent.isComposing
                && e.keyCode !== 229
                && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
              ) {
                // 长按只移除一项，避免连续清空引用或附件。
                if (e.repeat) return
                if (removeLastComposerContext()) {
                  e.preventDefault()
                  e.stopPropagation()
                  return
                }
              }

              if (composerMenu && !isComposing) {
                if (e.key === "ArrowDown") {
                  e.preventDefault()
                  composerMenuRef.current?.moveSelection(1)
                  return
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault()
                  composerMenuRef.current?.moveSelection(-1)
                  return
                }
                if (e.key === "Enter") {
                  e.preventDefault()
                  composerMenuRef.current?.selectCurrent()
                  return
                }
                if (e.key === "Escape") {
                  e.preventDefault()
                  closeComposerMenu()
                  return
                }
              }

              if (mobileApp && e.key === 'Enter') {
                if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
                  e.preventDefault()
                  if (!e.repeat) chatSendRef.current?.sendChat()
                }
                return
              }

              if (e.key === "Enter" && !isComposing && !e.shiftKey && e.keyCode === 13) {
                e.preventDefault()
                chatSendRef.current?.sendChat()
              }
              // Mobile keyboards use arrow keys to move within multiline drafts.
              if (isMobile) return
              if (e.key === "ArrowUp" && !isComposing) {
                if (isAtStart) {
                  e.preventDefault()
                  navigateHistory('up', text)
                } else if (isAtEnd) {
                  e.preventDefault()
                  // 移动光标到开头
                  textarea.setSelectionRange(0, 0)
                }
              }
              if (e.key === "ArrowDown" && !isComposing) {
                if (isAtStart) {
                  e.preventDefault()
                  navigateHistory('down', text)
                } else if (isAtEnd) {
                  e.preventDefault()
                  // 移动光标到开头
                  textarea.setSelectionRange(0, 0)
                }
              }
            }}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => {
              if (mobileApp) setIsComposing(false)
              else window.setTimeout(() => setIsComposing(false), 0)
            }}
            onBlur={() => {
              if (mobileApp) setIsComposing(false)
              window.requestAnimationFrame(() => {
                if (document.activeElement !== textareaRef.current) {
                  setComposerMenu(null)
                }
              })
            }}
            onPaste={handlePaste}
          />
          {mobileApp && !voiceActive && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="chat-dismiss-keyboard rounded-full text-muted-foreground"
              aria-label={t('record.chat.hideKeyboard')}
              onPointerDown={event => event.preventDefault()}
              onClick={() => textareaRef.current?.blur()}
            >
              <KeyboardOff />
            </Button>
          )}
        </div>
        
        <div data-chat-toolbar="" className="relative flex w-full shrink-0 items-center justify-between gap-2 pr-1">
          <div inert={voiceActive} className={cn("flex min-w-0 flex-1 items-center gap-1", voiceActive && "invisible")}>
            <AttachmentAddMenu
              mobile={isMobile}
              disabled={!primaryModel}
              onSelectImages={isMobile ? handleSelectFromGallery : handleSelectLocalImages}
              onSelectFiles={handleSelectLocalFiles}
              onSelectFolders={handleSelectLocalFolders}
              onSelectResources={() => openComposerMenu('resource')}
              onSelectSkills={() => openComposerMenu('skill')}
            />
            {!isMobile ? (
              <ChatToolsPopover />
            ) : (
              <div className="flex overflow-x-auto scrollbar-hide md:overflow-visible gap-1">
                <ChatToolsDrawer />
              </div>
            )}
            <AgentPermissionModeSelect />
          </div>
          <div inert={voiceActive} className={cn("flex shrink-0 items-center justify-end gap-2", voiceActive && "invisible")}>
            <ContextUsageIndicator
              currentUserInput={text}
              additionalContext={contextUsageAdditionalContext}
              imageCount={attachedImages.length}
            />
          </div>
          <ChatVoiceInput
            key={`${currentConversationId}-${isTemporaryConversation}`}
            disabled={!primaryModel || isComposing}
            sendDisabled={pendingFolderAttachments > 0 || guidedSend !== undefined}
            onActiveChange={setVoiceActive}
            draft={text}
            onPreview={setVoicePreview}
            textarea={textareaRef}
            onChange={(value, send) => {
              const chat = useChatStore.getState()
              if (chat.currentConversationId !== currentConversationId || chat.isTemporaryConversation !== isTemporaryConversation) return
              const updateDraft = () => {
                setComposerMenu(null)
                setText(value)
              }
              if (!send || useSettingStore.getState().primaryModel !== primaryModel) return updateDraft()
              // ChatSend snapshots its current props, including attachments and draft history.
              flushSync(updateDraft)
              chatSendRef.current?.sendChat()
            }}
          />
          <div inert={voiceActive} className={cn("flex shrink-0 items-center", voiceActive && "invisible")}>
            <ChatSend
              inputValue={text}
              pluginRefs={pluginRefs}
              guidedSend={guidedSend}
              preparingAttachments={pendingFolderAttachments > 0}
              composing={mobileApp && isComposing}
              onSent={handleSent}
              linkedResource={linkedResource}
              attachedImages={attachedImages}
              fileAttachments={fileAttachments}
              quoteData={activeQuote}
              canvasSelectionContext={canvasSelectionContext}
              selectedSkillIds={selectedSkills.map(skill => skill.id)}
              mentionedFiles={[
                ...visibleActiveTabContexts,
                ...visibleMentionedContexts,
              ].flatMap(context =>
                context.kind === 'file' ? [context.file] : []
              )}
              mentionedRecords={[
                ...visibleActiveTabContexts,
                ...visibleMentionedContexts,
              ].flatMap(context =>
                context.kind === 'record' || context.kind === 'conversation' ? [context.record] : []
              )}
              mentionedCanvases={[
                ...visibleActiveTabContexts,
                ...visibleMentionedContexts,
              ].flatMap(context =>
                context.kind === 'canvas' ? [context.canvas] : []
              )}
              browserTabId={currentBrowserTab?.id ?? null}
              browserPageContextOverrides={isMobile ? [] : lockedBrowserPages.map(page => page.context)}
              browserExpectedUrl={currentBrowserTab?.url ?? null}
              dockStyle={isMobile}
              ref={chatSendRef}
            />
          </div>
        </div>

      </div>
      {!mobileApp && !isMobile && pluginSearch && (
        <PluginContextPicker
          provider={pluginSearch.provider}
          selected={pluginRefs}
          change={setPluginRefs}
          onClose={() => setPluginSearch(null)}
          restoreFocus={() => {
            textareaRef.current?.focus()
            textareaRef.current?.setSelectionRange(pluginSearch.cursor, pluginSearch.cursor)
          }}
        />
      )}
      <ChatComposerMenu
        ref={composerMenuRef}
        mode={composerMenu?.mode ?? null}
        query={composerMenu?.query ?? ''}
        excludedItemKeys={associatedComposerItemKeys}
        onClose={() => setComposerMenu(null)}
        onCommandSelect={prompt => replaceComposerMenuToken(prompt)}
        onProviderSelect={mobileApp || isMobile ? undefined : openPluginSearch}
        onFolderSelect={relativePath => { void handleMentionFolder(relativePath) }}
        onFileSelect={file => {
          const duplicatesLinkedFile = Boolean(
            linkedResource
            && !isLinkedFolder(linkedResource)
            && linkedResource.path === file.path
          )
          if (!duplicatesLinkedFile) {
            addMention({ kind: 'file', file })
          }
          replaceComposerMenuToken()
        }}
        onRecordSelect={mark => {
          const record = createRecordQuote(mark)
          if (activeQuote?.articlePath !== record.articlePath) {
            addMention({ kind: 'record', record })
          }
          replaceComposerMenuToken()
        }}
        onCanvasSelect={project => {
          const canvas = createCanvasContext(project)
          if (canvasSelectionContext?.canvasId !== canvas.canvasId) {
            addMention({ kind: 'canvas', canvas })
          }
          replaceComposerMenuToken()
        }}
        onSkillSelect={skill => {
          setSelectedSkills(current =>
            current.some(selected => selected.id === skill.id)
              ? current
              : [...current, skill]
          )
          replaceComposerMenuToken()
        }}
      />
    </footer>
  )
})
ChatInput.displayName = 'ChatInput'
