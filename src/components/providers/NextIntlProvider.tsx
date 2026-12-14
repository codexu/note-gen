'use client';

import { NextIntlClientProvider } from 'next-intl';
import type { AbstractIntlMessages } from 'next-intl';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import {
  PLUGIN_LANGUAGES_CHANGED,
  LANGUAGE_STORAGE_KEY,
  loadMessagesWithFallback,
  normalizeLocale,
  type SupportedLocale,
} from '@/i18n/config';

const DevIntlProvider = process.env.NODE_ENV === 'development'
  ? dynamic(() => import('./dev-intl-provider'), { ssr: false })
  : null

export function NextIntlProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguage] = useState<{ locale: SupportedLocale; messages?: AbstractIntlMessages } | null>(null)

  useEffect(() => {
    let request = 0
    const refresh = () => {
      const current = ++request
      const savedLocale = normalizeLocale(localStorage.getItem(LANGUAGE_STORAGE_KEY))
      if (DevIntlProvider) {
        setLanguage({ locale: savedLocale })
        return
      }
      void loadMessagesWithFallback(savedLocale).then(loaded => {
        if (current !== request) return
        setLanguage({ locale: savedLocale, messages: loaded })
      }).catch(error => console.error('Failed to load language', error))
    }
    refresh()
    window.addEventListener(PLUGIN_LANGUAGES_CHANGED, refresh)
    window.addEventListener('storage', refresh)
    return () => { request++; window.removeEventListener(PLUGIN_LANGUAGES_CHANGED, refresh); window.removeEventListener('storage', refresh) }
  }, []);

  if (!language) return null
  if (DevIntlProvider) return <DevIntlProvider locale={language.locale}>{children}</DevIntlProvider>

  return (
    <NextIntlClientProvider locale={language.locale} messages={language.messages}>
      {children}
    </NextIntlClientProvider>
  );
}
