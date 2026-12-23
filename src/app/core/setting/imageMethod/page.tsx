'use client';
import { useIsMobileApp } from '@/hooks/use-mobile'
import { Eye, ImageIcon } from "lucide-react"
import { useTranslations } from 'next-intl';
import { SettingType } from '../components/setting-base';
import { OcrSetting } from "./ocr";
import { VlmSetting } from "./vlm";
import useSettingStore from "@/stores/setting";
import { Switch } from "@/components/ui/switch";
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item';

export default function ImageMethod() {
  const mobile = useIsMobileApp()
  const t = useTranslations('settings.imageMethod');
  const { enableImageRecognition, setEnableImageRecognition } = useSettingStore()
  
  return (
    <SettingType id="imageMethod" icon={<ImageIcon />} title={t('title')} desc={t('desc')}>
      <div className={mobile ? 'mobile-setting-rows flex flex-col' : 'space-y-4'}>
        <Item variant="outline">
          <ItemMedia variant="icon"><Eye className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('enable.title')}</ItemTitle>
            <ItemDescription>{t('enable.desc')}</ItemDescription>
          </ItemContent>
          <ItemActions className="mobile-setting-inline-action">
            <Switch
              aria-label={t('enable.title')}
              checked={enableImageRecognition}
              onCheckedChange={setEnableImageRecognition}
            />
          </ItemActions>
        </Item>
        <OcrSetting />
        <VlmSetting />
      </div>
    </SettingType>
  )
}
