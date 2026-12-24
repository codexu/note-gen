import { syncHttpError } from './sync-http-error'
/** null means create-only; a version means replace/delete exactly that version. */
export interface RemoteWriteCondition { version: string | null }

export class UploadCancelled extends Error {}
export type ConfirmOverwrite = () => Promise<boolean>

export function conditionalHeaders(condition?: RemoteWriteCondition): Record<string, string> {
  if (!condition) return {}
  if (condition.version === null) return { 'If-None-Match': '*' }
  const version = condition.version.trim()
  if (!version || /^W\//i.test(version) || version.startsWith('uploaded:') || /[\r\n]/.test(version)) {
    throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
  }
  return { 'If-Match': version.startsWith('"') ? version : `"${version}"` }
}

// Some WebDAV and S3-compatible servers silently ignore conditional headers.
// Reject visible conflicts before every send. Keep the headers on the mutation
// itself so servers supporting atomic checks can also catch a concurrent edit.
export async function verifyRemoteWriteCondition(
  headers: Record<string, string>,
  head: () => Promise<{ etag: string } | null>,
  download: () => Promise<{ etag: string } | null>,
) {
  const metadata = await head().catch(error => {
    if (!(error instanceof Error) || !/HTTP (405|501)$/.test(error.message)) throw error
    return undefined
  })
  const current = metadata === undefined || (headers['If-Match'] && metadata && !metadata.etag)
    ? await download() : metadata
  if (headers['If-None-Match'] === '*') {
    if (current) throw new Error('SYNC_SWITCH_STALE')
    return
  }
  if (!current || current.etag !== headers['If-Match']) throw new Error('SYNC_SWITCH_STALE')
}

export function assertConditionalResponse(response: Response, condition?: RemoteWriteCondition) {
  if (!condition || response.ok) return
  if ([404, 409, 412, 422].includes(response.status)) throw new Error('SYNC_SWITCH_STALE')
  // Never retry a rejected conditional mutation without its condition.
  throw syncHttpError(response, `Conditional remote write failed`)
}

type Mutation = 'create' | 'replace' | 'delete'
type ProbeRequest = (key: string, method: 'PUT' | 'DELETE', headers: Record<string, string>) => Promise<Response>
const capabilityChecks = new Map<string, { until: number; result: Promise<Set<Mutation>> }>()

// A HEAD followed by an unconditional PUT still has a race. Exercise the real
// transport (including proxies) on a private disposable object. Never probe
// with the user's object, or accept a generic failure as proof of enforcement.
async function probeConditions(request: ProbeRequest) {
  const key = '.notegen-condition-' + crypto.randomUUID() + '.tmp'
  const create = { 'If-None-Match': '*' }
  const mismatch = { 'If-Match': '"' + crypto.randomUUID().replaceAll('-', '') + '"' }
  const supported = new Set<Mutation>()
  const created = await request(key, 'PUT', create)
  if (!created.ok) throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
  let removed = false
  try {
    if ((await request(key, 'PUT', create)).status === 412) supported.add('create')
    if ((await request(key, 'PUT', mismatch)).status === 412) supported.add('replace')
    const deletion = await request(key, 'DELETE', mismatch)
    removed = deletion.ok
    if (deletion.status === 412) supported.add('delete')
    return supported
  } finally {
    if (!removed) await request(key, 'DELETE', {}).catch(() => undefined)
  }
}

export async function requireConditionalSupport(
  identity: string, operation: Mutation, request: ProbeRequest,
) {
  const now = Date.now()
  for (const [key, entry] of capabilityChecks) if (entry.until <= now) capabilityChecks.delete(key)
  let entry = capabilityChecks.get(identity)
  if (!entry) {
    entry = { until: now + 60_000, result: probeConditions(request) }
    capabilityChecks.set(identity, entry)
  }
  const supported = await entry.result.catch(error => {
    if (capabilityChecks.get(identity) === entry) capabilityChecks.delete(identity)
    throw error
  })
  if (!supported.has(operation)) throw new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')
}
