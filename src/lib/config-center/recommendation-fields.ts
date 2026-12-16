export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function normalizeLocalizedText(value: unknown): Record<string, string> | null {
  if (!isRecord(value) || !isNonEmptyString(value.en)) return null

  const entries = Object.entries(value)
  if (entries.some(([locale, text]) => !locale.trim() || !isNonEmptyString(text))) return null

  return Object.fromEntries(entries.map(([locale, text]) => [locale, String(text).trim()]))
}

export function isSourceUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false

  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

export function getRecommendationText(text: Record<string, string>, locale: string): string {
  return text[locale] || text[locale.split('-')[0]] || text.en || Object.values(text)[0] || ''
}
