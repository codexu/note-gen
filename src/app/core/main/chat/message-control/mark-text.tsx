import { TooltipButton } from "@/components/tooltip-button"
import { Chat } from "@/db/chats"
import { insertMark } from "@/db/marks"
import useChatStore from "@/stores/chat"
import useMarkStore from "@/stores/mark"
import useTagStore from "@/stores/tag"
import { CheckCircle, Highlighter } from "lucide-react"

import { useTranslations } from 'next-intl';

export function MarkText({chat}: {chat: Chat}) {

  const { currentTagId, fetchTags, getCurrentTag } = useTagStore()
  const { fetchMarks, marks } = useMarkStore()
  const updateInsert = useChatStore(state => state.updateInsert)
  const chats = useChatStore(state => state.chats)
  const t = useTranslations('record.queue')

  const previous = chats[chats.findIndex(item => item.id === chat.id) - 1]
  const contentToCheck = `
${previous?.content}
${chat.content}
`.replace(/'/g, '')
  const isRecorded = Boolean(previous && chat.content && marks.some(mark =>
    mark.type === 'text' && mark.content === contentToCheck
  ))

  async function handleSuccess() {
    const resetText = contentToCheck
    await insertMark({ tagId: currentTagId, type: 'text', desc: resetText, content: resetText })
    updateInsert(chat.id)
    await fetchMarks()
    await fetchTags()
    getCurrentTag()
  }

  return (
    isRecorded ?
      <TooltipButton icon={<CheckCircle />} tooltipText={t('recorded')} variant="ghost" size="icon-xs" buttonClassName="[&_svg:not([class*='size-'])]:size-3.5" disabled/> :
      <TooltipButton icon={<Highlighter />} tooltipText={t('record')} variant="ghost" size="icon-xs" buttonClassName="[&_svg:not([class*='size-'])]:size-3.5" onClick={handleSuccess}/>
  )
}
