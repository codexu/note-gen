import {getRequestConfig} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  loadMessagesWithFallback,
} from './config';

export const locales = SUPPORTED_LOCALES;
export const defaultLocale = DEFAULT_LOCALE;

// Static exports have no [locale] segment. The client loads the saved language.
export default getRequestConfig(async ({locale = DEFAULT_LOCALE}) => {
  if (!isSupportedLocale(locale)) notFound();

  return {
    locale,
    messages: await loadMessagesWithFallback(locale)
  };
});
