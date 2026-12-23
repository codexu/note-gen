'use client'
import { useTranslations } from 'next-intl'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { Type } from 'lucide-react'
import { Slider } from "@/components/ui/slider"
import useSettingStore from '@/stores/setting'

export function ContentTextScaleSettings({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.general.interface')
  const title = t(mobile ? 'editorTextScale.title' : 'contentTextScale.title')
  const contentTextScale = useSettingStore(state => state.contentTextScale)
  const setContentTextScale = useSettingStore(state => state.setContentTextScale)

  const handleScaleChange = (value: number[]) => {
    setContentTextScale(value[0])
  }

  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><Type /></ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{t(mobile ? 'editorTextScale.desc' : 'contentTextScale.desc')}</ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full sm:ml-auto sm:basis-auto">
        <div className="flex w-full flex-col gap-3 sm:w-[180px]">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">75%</span>
            <span className="text-xs font-medium">{contentTextScale}%</span>
            <span className="text-xs text-muted-foreground">150%</span>
          </div>
          <Slider
            thumbProps={{ 'aria-label': title, 'aria-valuetext': String(contentTextScale) + '%' }}
            value={[contentTextScale]}
            onValueChange={handleScaleChange}
            min={75}
            max={150}
            step={1}
            className="w-full"
          />
        </div>
      </ItemActions>
    </Item>
  )
}
