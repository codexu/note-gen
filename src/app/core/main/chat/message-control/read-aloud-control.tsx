'use client'

import type { Chat } from '@/db/chats'
import { ReadAloudButton } from '@/components/read-aloud-button'

export function ReadAloudControl({ chat, translatedContent }: { chat: Chat; translatedContent?: string }) {
  const text = translatedContent || chat.content
  if (!text?.trim() || (chat.type === 'clipboard' && chat.image)) return null
  if (!['chat', 'note', 'clipboard'].includes(chat.type)) return null

  return <ReadAloudButton source={`chat:${chat.id}`} getText={() => text} />
}
