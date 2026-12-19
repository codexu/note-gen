/** null means create-only; a version means replace/delete exactly that version. */
export interface RemoteWriteCondition { version: string | null }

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
  throw new Error(`Conditional remote write failed: HTTP ${response.status}`)
}
