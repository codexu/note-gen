'use client'

// Fork（almanac ALMNC-96.3）：研究圖實驗開關。只有支援研究圖的環境（V3＋桌面）才顯示。
import { FlaskConical } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { useResearchMapSupported } from '@/lib/research-map/availability'
import useSettingStore from '@/stores/setting'

export function ResearchMapSetting() {
  const t = useTranslations('researchMap.settings')
  const supported = useResearchMapSupported()
  const enabled = useSettingStore(state => state.almanacResearchMapV1)
  const setEnabled = useSettingStore(state => state.setAlmanacResearchMapV1)
  if (!supported) return null
  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><FlaskConical /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('title')}</ItemTitle>
        <ItemDescription className="line-clamp-none">{t('description')}</ItemDescription>
      </ItemContent>
      <ItemActions className="ml-auto">
        <Switch checked={enabled === true} onCheckedChange={setEnabled} aria-label={t('title')} />
      </ItemActions>
    </Item>
  )
}
