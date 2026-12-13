'use client'

import { MessageSquareDashed, MessageSquarePlus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { TooltipButton } from '@/components/tooltip-button'
import useChatStore from '@/stores/chat'
import { ConversationHistory } from './conversation-history'

export function ChatHeader() {
  const t = useTranslations('record.chat.input')
  const startNewConversation = useChatStore(state => state.startNewConversation)
  const startTemporaryConversation = useChatStore(state => state.startTemporaryConversation)
  const temporary = useChatStore(state => state.isTemporaryConversation)
  const loading = useChatStore(state => state.loading)
  const hasMessages = useChatStore(state => state.conversations.some(
    item => item.id === state.currentConversationId && item.messageCount > 0
  ))

  return (
    <header className="flex h-12 w-full shrink-0 items-center justify-between gap-2 border-b px-2">
      <ConversationHistory />
      <div className="flex shrink-0 items-center gap-1">
        <TooltipButton
          icon={<MessageSquareDashed />}
          tooltipText={t('temporaryChat')}
          side="bottom"
          onClick={startTemporaryConversation}
          disabled={loading || temporary}
          variant={temporary ? 'secondary' : 'ghost'}
        />
        <TooltipButton
          icon={<MessageSquarePlus />}
          tooltipText={t('newChat')}
          side="bottom"
          onClick={() => void startNewConversation()}
          disabled={temporary ? loading : !hasMessages}
        />
      </div>
    </header>
  )
}
