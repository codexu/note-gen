'use client'
import { ResponsiveSelect } from '@/components/responsive-select'
import { listTextSizeOptions } from '@/contexts/text-size-context'
import { useTranslations } from 'next-intl'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { Bookmark } from 'lucide-react'
import useSettingStore from '@/stores/setting'

export function RecordTextSizeSettings() {
  const t = useTranslations('settings.general.interface')
  const size = useSettingStore(state => state.recordTextSize)
  const setSize = useSettingStore(state => state.setRecordTextSize)

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><Bookmark /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('recordTextSize.title')}</ItemTitle>
        <ItemDescription>{t('recordTextSize.desc')}</ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full sm:ml-auto sm:basis-auto">
        <ResponsiveSelect
          title={t('recordTextSize.title')}
          value={size}
          onValueChange={setSize}
          options={listTextSizeOptions}
          className="w-full sm:w-[160px]"
        />
      </ItemActions>
    </Item>
  )
}
