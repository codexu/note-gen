"use client"

import { createContext, useContext } from 'react'
import type { AgentArtifactPaths } from '@/lib/agent/artifacts'
import type { ChatResponseSource } from '@/lib/chat-ui/response-host'
import { EMPTY_ARTIFACT_LINKS } from '@/components/markdown/artifact-link'
import type { WorkspaceNoteLinks } from '@/components/markdown/remark-note-links'

export interface ChatWorkspaceNotes {
  links: WorkspaceNoteLinks
  fingerprint: string
  revision: number
}

/** Navigation is scoped to the chats actually created by this reply. */
export const CreatedConversationLinksContext = createContext<{
  titles: string[]
  open: (index: number) => void
  disabled: boolean
} | null>(null)

export interface ChatResponseContextValue {
  artifacts: AgentArtifactPaths
  sources: ChatResponseSource[]
  workspaceFingerprint?: string
  workspaceNotes?: ChatWorkspaceNotes
  isPreview?: boolean
}

export const ChatResponseContext = createContext<ChatResponseContextValue>({ artifacts: EMPTY_ARTIFACT_LINKS, sources: [] })
export const useChatResponseContext = () => useContext(ChatResponseContext)
