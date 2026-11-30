'use client'
import { useTranslations } from 'next-intl'
import { SettingSection } from '../../components/setting-base'
import { ThemeSettings } from './theme'
import { LanguageSettings } from './language'
import { FontFamilySettings } from './font-family'
import { ScaleSettings } from './scale'
import { ContentTextScaleSettings } from './content-text-scale'
import { FileManagerTextSizeSettings } from './file-manager-text-size'
import { RecordTextSizeSettings } from './record-text-size'
import { CustomThemeSettings } from './custom-theme'
import { CustomCssSettings } from './custom-css'
import { UiModeSettings } from '@/components/fork/ui-mode'
import { useUiV3 } from '@/lib/fork-ui'
import { DocSwitcherStyleSettings } from './doc-switcher-style'
import { BookSpineSettings } from './book-spine-settings'

export function InterfaceSettings({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.general.interface')
  const v3 = useUiV3()

  return (
    <>
      <SettingSection title={t('appearance.title')} desc={t('appearance.desc')}>
        <div className="flex flex-col gap-3">
          <UiModeSettings />
          {v3 && !mobile && <DocSwitcherStyleSettings />}
          {v3 && !mobile && <BookSpineSettings />}
          <ThemeSettings />
          <LanguageSettings mobile={mobile} />
          <FontFamilySettings />
          <CustomThemeSettings />
          <CustomCssSettings />
        </div>
      </SettingSection>
      <SettingSection title={t('reading.title')} desc={t('reading.desc')}>
        <div className="flex flex-col gap-3">
          {!mobile && <ScaleSettings />}
          <ContentTextScaleSettings />
          {!mobile && <FileManagerTextSizeSettings />}
          {!mobile && <RecordTextSizeSettings />}
        </div>
      </SettingSection>
    </>
  )
}
