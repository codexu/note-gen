import { confirm } from '@tauri-apps/plugin-dialog'
import { createTranslator } from 'next-intl'
import { LANGUAGE_STORAGE_KEY, loadMessagesWithFallback, normalizeLocale } from '@/i18n/config'
import { supportsNoteGenModels } from '@/app/model-config'

// Keep consent on this device. Never persist URL credentials, paths or query strings.
const prefix = 'notegen.ai-consent.v1:'
const changeEvent = 'notegen:ai-consent'
let dialogs = Promise.resolve()

export function providerOrigin(baseUrl: string) {
  try {
    const url = new URL(baseUrl)
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : ''
  } catch {
    return ''
  }
}

export function consentStatus(origin: string) {
  if (!origin || typeof window === 'undefined') return 'ask'
  const value = localStorage.getItem(prefix + origin)
  return value === 'allow' || value === 'deny' ? value : 'ask'
}

export function subscribeConsent(listener: () => void) {
  window.addEventListener(changeEvent, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(changeEvent, listener)
    window.removeEventListener('storage', listener)
  }
}

function setConsent(origin: string, value: 'allow' | 'deny' | 'ask') {
  if (value === 'ask') localStorage.removeItem(prefix + origin)
  else localStorage.setItem(prefix + origin, value)
  window.dispatchEvent(new Event(changeEvent))
}

export function resetConsent(origin: string) {
  if (origin) setConsent(origin, 'ask')
}

export async function requireProviderConsent(baseUrl: string, signal?: AbortSignal) {
  if (supportsNoteGenModels()) return
  const origin = providerOrigin(baseUrl)
  if (signal?.aborted) throw new DOMException('Request was aborted.', 'AbortError')
  if (consentStatus(origin) === 'allow') return

  // Serialize first use, including simultaneous indexing and chat requests.
  const request = dialogs.then(async () => {
    if (signal?.aborted) throw new DOMException('Request was aborted.', 'AbortError')
    if (consentStatus(origin) === 'allow') return
    const locale = normalizeLocale(localStorage.getItem(LANGUAGE_STORAGE_KEY))
    const t = createTranslator({ locale, messages: await loadMessagesWithFallback(locale), namespace: 'settings.ai.consent' })
    if (!origin) throw new Error(t('invalid'))
    if (consentStatus(origin) === 'ask') {
      const allowed = await confirm(t('message', { origin }), {
        title: t('title'), okLabel: t('allow'), cancelLabel: t('deny'),
      })
      setConsent(origin, allowed ? 'allow' : 'deny')
    }
    if (consentStatus(origin) !== 'allow') throw new Error(t('blocked', { origin }))
  })
  dialogs = request.catch(() => {})
  await request
  if (signal?.aborted) throw new DOMException('Request was aborted.', 'AbortError')
}
