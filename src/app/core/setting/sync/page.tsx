'use client'

import { Cloud } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { SettingType } from '../components/setting-base'
import { SyncSettings } from './sync-settings'

export default function SyncPage() {
  const t = useTranslations('settings.sync')
  return (
    <SettingType id="sync" icon={<Cloud />} title={t('title')}>
      <SyncSettings />
    </SettingType>
  )
}
