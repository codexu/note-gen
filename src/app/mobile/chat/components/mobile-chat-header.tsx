'use client'

import { useState } from 'react'
import { MobileBackButton } from '@/components/mobile-back-button'
import { MessageSquareDashed, MessageSquarePlus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import useChatStore from '@/stores/chat'
import { Button } from '@/components/ui/button'
import { MobileMeSheet } from '@/app/mobile/components/mobile-me-sheet'
import { LeaveTemporaryConversationDialog } from '@/app/core/main/chat/conversation-actions'
import { ConversationHistory } from '@/app/core/main/chat/conversation-history'
import { ScheduleMenu, useVisibleConversation } from '@/app/core/main/chat/conversation-schedule'

export function MobileChatHeader({ onBackToSearch }: { onBackToSearch?: () => void }) {
  const t = useTranslations()
  const [confirmLeave, setConfirmLeave] = useState(false)
  const startNewConversation = useChatStore(state => state.startNewConversation)
  const startTemporaryConversation = useChatStore(state => state.startTemporaryConversation)
  const temporary = useChatStore(state => state.isTemporaryConversation)
  const loading = useChatStore(state => state.loading)
  const current = useVisibleConversation()

  return (
    <>
      <header className="mobile-page-header flex w-full items-center gap-2 border-b bg-background px-2">
        {onBackToSearch ? <MobileBackButton label={t('search.mobile.back')} onClick={onBackToSearch} /> : <MobileMeSheet />}
        <div className="@container flex min-w-0 flex-1 items-center gap-1">
          <ConversationHistory />
          <ScheduleMenu compact />
        </div>
        <div className="flex shrink-0 items-center">
          <Button
            variant={temporary ? 'secondary' : 'ghost'}
            size="icon"
            aria-label={t('record.chat.input.temporaryChat')}
            onClick={startTemporaryConversation}
            disabled={loading || temporary}
          >
            <MessageSquareDashed />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('record.chat.input.newChat')}
            onClick={() => temporary ? setConfirmLeave(true) : void startNewConversation()}
            disabled={temporary ? loading : !current}
          >
            <MessageSquarePlus />
          </Button>
        </div>
      </header>
      {confirmLeave && (
        <LeaveTemporaryConversationDialog
          onClose={() => setConfirmLeave(false)}
          onConfirm={() => void startNewConversation()}
        />
      )}
    </>
  )
}
