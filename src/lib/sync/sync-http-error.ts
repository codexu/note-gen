// Passive scheduling only. Never turn a rate limit into a missing file.
const budgets = new Map<string, { limitedUntil: number; conserveUntil: number }>()

export function syncQuotaDelay(provider: string, hardOnly = false) {
  const budget = budgets.get(provider)
  return budget ? Math.max(0, (hardOnly ? budget.limitedUntil : Math.max(budget.limitedUntil, budget.conserveUntil)) - Date.now()) : 0
}

export function noteSyncQuota(response: Response, provider: string) {
  const { headers, status } = response
  const get = (key: string) => headers.get('x-ratelimit-' + key) ?? headers.get('ratelimit-' + key)
  const remaining = Number(get('remaining') ?? NaN)
  const limit = Number(get('limit'))
  const now = Date.now()
  const rawReset = Number(get('reset'))
  const reset = rawReset > 1e12 ? rawReset : rawReset > 1e9 ? rawReset * 1000 : now + rawReset * 1000
  const retry = headers.get('retry-after')?.trim()
  const retryAt = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '')
  const budget = budgets.get(provider) ?? { limitedUntil: 0, conserveUntil: 0 }
  if (status === 429 || remaining === 0 || ((status === 403 || status === 503) && retry)) {
    const until = Math.max(retryAt || 0, remaining === 0 && reset > now ? reset : 0)
    budget.limitedUntil = Math.max(budget.limitedUntil, until > now ? Math.min(now + 86_400_000, until) : now + 60_000)
  } else if (remaining > 0 && (remaining <= 20 || (limit > 0 && remaining / limit <= 0.1))) {
    const interval = remaining <= 20 ? 300_000 : 120_000
    budget.conserveUntil = Math.max(budget.conserveUntil, reset > now ? Math.min(reset, now + interval) : now + interval)
  }
  budgets.set(provider, budget)
}

// Keep the hint across provider boundaries that serialize errors to messages.
export function syncHttpError(response: Response, context: string, detail = '') {
  const { status, headers } = response
  const exhausted = status === 403 && headers.get('x-ratelimit-remaining') === '0'
  const hint = headers.get('retry-after')?.trim()
  let seconds = 0
  if (status === 429 || status === 503 || exhausted || (status === 403 && hint)) {
    if (hint) seconds = /^\d+$/.test(hint) ? Number(hint) : (Date.parse(hint) - Date.now()) / 1000
    if (exhausted && !(seconds > 0)) {
      seconds = Number(headers.get('x-ratelimit-reset')) - Date.now() / 1000
      if (!(seconds > 0)) seconds = 60
    }
  }
  const retry = seconds > 0 ? ` Retry-After: ${Math.min(86_400, Math.ceil(seconds))}` : ''
  return new Error(`${context}: HTTP ${status}${retry}${detail}`)
}
