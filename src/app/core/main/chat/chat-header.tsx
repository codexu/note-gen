'use client'

import { MessageSquareDashed, MessageSquarePlus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { TooltipButton } from '@/components/tooltip-button'
import useChatStore from '@/stores/chat'
import { ConversationHistory } from './conversation-history'
import { ScheduleMenu, useVisibleConversation } from './conversation-schedule'

export function ChatHeader() {
  const t = useTranslations('record.chat.input')
  const startNewConversation = useChatStore(state => state.startNewConversation)
  const startTemporaryConversation = useChatStore(state => state.startTemporaryConversation)
  const temporary = useChatStore(state => state.isTemporaryConversation)
  const loading = useChatStore(state => state.loading)
  const current = useVisibleConversation()

  return (
    <header className="flex h-12 w-full shrink-0 items-center justify-between gap-2 border-b px-2">
      <div className="@container flex min-w-0 flex-1 items-center gap-1">
        <ConversationHistory />
        <ScheduleMenu />
      </div>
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
          disabled={temporary ? loading : !current}
        />
      </div>
    </header>
  )
}
