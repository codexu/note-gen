'use client'
import { useTranslations } from 'next-intl'
import { SettingSection } from '../../components/setting-base'
import { ThemeSettings } from './theme'
import { LanguageSettings } from './language'
import { FontFamilySettings } from './font-family'
import { ScaleSettings } from './scale'
import { ChatTextSizeSettings } from './chat-text-size'
import { ContentTextScaleSettings } from './content-text-scale'
import { FileManagerTextSizeSettings } from './file-manager-text-size'
import { RecordTextSizeSettings } from './record-text-size'
import { CustomThemeSettings } from './custom-theme'
import { CustomCssSettings } from './custom-css'

export function InterfaceSettings({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.general.interface')

  return (
    <>
      <SettingSection title={t('appearance.title')} desc={mobile ? undefined : t('appearance.desc')}>
        <div className={mobile ? 'mobile-setting-rows mobile-setting-choices flex flex-col' : 'flex flex-col gap-3'}>
          <ThemeSettings mobile={mobile} />
          <LanguageSettings mobile={mobile} />
          <FontFamilySettings />
          <CustomThemeSettings />
          <CustomCssSettings />
        </div>
      </SettingSection>
      <SettingSection title={t('reading.title')} desc={mobile ? undefined : t('reading.desc')}>
        <div className={mobile ? 'mobile-setting-rows flex flex-col' : 'flex flex-col gap-3'}>
          {!mobile && <ScaleSettings />}
          <ContentTextScaleSettings mobile={mobile} />
          {mobile && <ChatTextSizeSettings />}
          <FileManagerTextSizeSettings />
          <RecordTextSizeSettings />
        </div>
      </SettingSection>
    </>
  )
}
