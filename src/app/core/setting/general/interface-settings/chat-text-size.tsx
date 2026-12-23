'use client'
import { ResponsiveSelect } from '@/components/responsive-select'
import { listTextSizeOptions } from '@/contexts/text-size-context'
import { useTranslations } from 'next-intl'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { MessageSquareText } from 'lucide-react'
import { useMobileChatSession } from '@/contexts/mobile-chat-session'

export function ChatTextSizeSettings() {
  const t = useTranslations('settings.general.interface')
  const session = useMobileChatSession()
  if (!session) return null

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><MessageSquareText /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('chatTextSize.title')}</ItemTitle>
        <ItemDescription>{t('chatTextSize.desc')}</ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full sm:ml-auto sm:basis-auto">
        <ResponsiveSelect
          title={t('chatTextSize.title')}
          value={session.textSize}
          onValueChange={session.setTextSize}
          options={listTextSizeOptions}
          className="w-full sm:w-[160px]"
        />
      </ItemActions>
    </Item>
  )
}
