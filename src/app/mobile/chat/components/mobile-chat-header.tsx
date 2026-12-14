'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { MessageSquareDashed, MessageSquarePlus, Search } from 'lucide-react'
import { useTranslations } from 'next-intl'
import useChatStore from '@/stores/chat'
import { Button } from '@/components/ui/button'
import { MobileMeSheet } from '@/app/mobile/components/mobile-me-sheet'
import { ConversationHistory } from '@/app/core/main/chat/conversation-history'
import { ScheduleMenu, useVisibleConversation } from '@/app/core/main/chat/conversation-schedule'

const SearchDialog = dynamic(
  () => import('@/components/search-dialog').then(module => module.SearchDialog),
  { ssr: false },
)

export function MobileChatHeader() {
  const t = useTranslations()
  const [searchOpen, setSearchOpen] = useState(false)
  const startNewConversation = useChatStore(state => state.startNewConversation)
  const startTemporaryConversation = useChatStore(state => state.startTemporaryConversation)
  const temporary = useChatStore(state => state.isTemporaryConversation)
  const loading = useChatStore(state => state.loading)
  const current = useVisibleConversation()

  return (
    <>
      <header className="mobile-page-header flex w-full items-center gap-2 border-b bg-background px-2">
        <MobileMeSheet />
        <div className="@container flex min-w-0 flex-1 items-center gap-1">
          <span className="min-w-0 truncate text-sm font-medium">
            {temporary ? t('record.chat.input.temporaryChat') : current?.title}
          </span>
          <ScheduleMenu compact />
        </div>
        <div className="flex shrink-0 items-center">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('search.placeholder')}
            onClick={() => setSearchOpen(true)}
          >
            <Search />
          </Button>
          <ConversationHistory variant="icon" />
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
            onClick={() => void startNewConversation()}
            disabled={temporary ? loading : !current}
          >
            <MessageSquarePlus />
          </Button>
        </div>
      </header>
      {searchOpen ? <SearchDialog open mobile onOpenChange={setSearchOpen} /> : null}
    </>
  )
}
