'use client'

import { NextIntlClientProvider } from 'next-intl'
import type { ReactNode } from 'react'
import { resolveLocaleMessages } from '@/i18n/config'
import zh from '../../../messages/zh.json'
import en from '../../../messages/en.json'
import commonZh from '../../../messages/common/zh.json'
import commonEn from '../../../messages/common/en.json'

// Fast Refresh preserves React state. Read the live dictionaries at render
// time so new keys are available as soon as an updated component uses them.
export default function DevIntlProvider({ locale, children }: { locale: string; children: ReactNode }) {
  const messages = resolveLocaleMessages(locale, { ...zh, common: commonZh }, { ...en, common: commonEn })
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  )
}
