'use client'

import { Focus, TextCursorInput } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import useSettingStore from '@/stores/setting'

const modes = [
  { key: 'typewriterMode', Icon: TextCursorInput },
  { key: 'writingFocusMode', Icon: Focus },
] as const

export default function WritingModes() {
  const t = useTranslations('settings.editor')
  const settings = useSettingStore()
  return modes.map(({ key, Icon }) => (
    <Item key={key} variant="outline">
      <ItemMedia variant="icon"><Icon /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t(`${key}.title`)}</ItemTitle>
        <ItemDescription>{t(`${key}.desc`)}</ItemDescription>
      </ItemContent>
      <ItemActions className="mobile-setting-inline-action">
        <Switch checked={settings[key]} aria-label={t(`${key}.title`)}
          onCheckedChange={enabled => void settings.setWritingMode(key, enabled)
            .catch(() => toast.error(t('stats.saveError')))} />
      </ItemActions>
    </Item>
  ))
}
