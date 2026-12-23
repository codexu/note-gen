'use client'
import { useRef } from 'react'
import { useRouter } from 'next/navigation'
import { SwipeBack, type SwipeBackHandle } from '@/components/ui/swipe-back'
import { resultIdentity, restoreMobileSearch, useMobileSearch, useSearchBackPreview } from '@/stores/mobile-search'
import useChatStore from '@/stores/chat'
import ChatContent from '@/app/core/main/chat/chat-content'
import { ClipboardListener } from '@/app/core/main/chat/clipboard-listener'
import { MobileChatInput } from '@/app/core/main/chat/chat-input'
import { MobileChatHeader } from './components/mobile-chat-header'

export default function Chat() {
  const router = useRouter()
  const swipe = useRef<SwipeBackHandle>(null)
  const id = useChatStore(state => state.currentConversationId)
  const identity = resultIdentity('conversation', id)
  const preview = useSearchBackPreview(identity)
  const fromSearch = useMobileSearch(state => state.destination?.identity === identity)

  return (
    <SwipeBack ref={swipe} inPlace backdrop={preview} enabled={fromSearch} backIdentity={identity}
      onBack={() => { restoreMobileSearch(identity, router) }}>
      <div id="mobile-chat" className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <MobileChatHeader onBackToSearch={fromSearch ? () => swipe.current?.back() : undefined} />
        <ChatContent />
        <ClipboardListener />
        <div className="mobile-chat-input-wrapper relative z-30 flex min-h-0 flex-col px-1 pb-1">
          <MobileChatInput />
        </div>
      </div>
    </SwipeBack>
  )
}
