'use client'
import { ResponsiveSelect } from '@/components/responsive-select'
import { listTextSizeOptions } from '@/contexts/text-size-context'
import { useTranslations } from 'next-intl'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { Folder } from 'lucide-react'
import useSettingStore from '@/stores/setting'

export function FileManagerTextSizeSettings() {
  const t = useTranslations('settings.general.interface')
  const size = useSettingStore(state => state.fileManagerTextSize)
  const setSize = useSettingStore(state => state.setFileManagerTextSize)

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><Folder /></ItemMedia>
      <ItemContent>
        <ItemTitle>{t('fileManagerTextSize.title')}</ItemTitle>
        <ItemDescription>{t('fileManagerTextSize.desc')}</ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full sm:ml-auto sm:basis-auto">
        <ResponsiveSelect
          title={t('fileManagerTextSize.title')}
          value={size}
          onValueChange={setSize}
          options={listTextSizeOptions}
          className="w-full sm:w-[160px]"
        />
      </ItemActions>
    </Item>
  )
}
