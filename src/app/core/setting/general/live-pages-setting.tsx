'use client'

import { FlaskConical } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { useLivePagesSupported } from '@/lib/live-pages/availability'
import useSettingStore from '@/stores/setting'

export function LivePagesSetting() {
  const t = useTranslations('livePages')
  const supported = useLivePagesSupported()
  const enabled = useSettingStore(state => state.almanacLivePagesV1)
  const setEnabled = useSettingStore(state => state.setAlmanacLivePagesV1)
  if (!supported) return null

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><FlaskConical /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('title')}</ItemTitle>
        <ItemDescription className="line-clamp-none">{t('setting')}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch checked={enabled === true} onCheckedChange={setEnabled} aria-label={t('title')} />
      </ItemActions>
    </Item>
  )
}
