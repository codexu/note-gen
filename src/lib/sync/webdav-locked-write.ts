import { UploadBody } from './upload-body'
import { readMoveDigest } from './move-content'
import { fetch, type Proxy } from '@tauri-apps/plugin-http'

type DavRequest = (url: string, method: string, headers?: Record<string, string>, body?: Uint8Array<ArrayBuffer>) => Promise<Response>

const lockInfo = new TextEncoder().encode(
  '<?xml version="1.0" encoding="utf-8"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope>'
  + '<D:locktype><D:write/></D:locktype><D:owner>NoteGen</D:owner></D:lockinfo>',
)
const checked = new Map<string, Promise<void>>()
const unsupported = () => new Error('SYNC_SWITCH_CONDITIONAL_UNSUPPORTED')

export async function underLock(
  url: string, request: DavRequest, write: (token: string) => Promise<Response>, depth: '0' | 'infinity' = '0',
) {
  const lock = await request(url, 'LOCK', {
    Depth: depth, Timeout: 'Second-120', 'Content-Type': 'application/xml; charset=utf-8',
  }, lockInfo)
  const token = lock.headers.get('Lock-Token')
  if (lock.status === 423) throw new Error('SYNC_SWITCH_STALE')
  if (!lock.ok || !token || !/^<[^<>\s]+>$/.test(token)) throw unsupported()
  try {
    if (lock.status === 201) {
      // LOCK created a null resource because the original disappeared.
      const resource = await request(url, 'GET')
      if (resource.ok && (await resource.arrayBuffer()).byteLength === 0) {
        await request(url, 'DELETE', { If: '(' + token + ')' })
      }
      throw new Error('SYNC_SWITCH_STALE')
    }
    if (lock.status !== 200) throw unsupported()
    if (depth === 'infinity') {
      const doc = new DOMParser().parseFromString(await lock.text(), 'application/xml')
      const active = Array.from(doc.getElementsByTagNameNS('DAV:', 'activelock'))
      const recursive = active.some(entry =>
        entry.getElementsByTagNameNS('DAV:', 'exclusive').length
        && entry.getElementsByTagNameNS('DAV:', 'write').length
        && entry.getElementsByTagNameNS('DAV:', 'depth')[0]?.textContent?.trim() === 'infinity'
        && entry.getElementsByTagNameNS('DAV:', 'locktoken')[0]?.textContent?.trim() === token.slice(1, -1))
      if (!recursive) throw unsupported()
    }
    return await write(token)
  } finally {
    await request(url, 'UNLOCK', { 'Lock-Token': token }).catch(() => undefined)
  }
}

function sibling(url: string) {
  return new URL('.notegen-stage-' + crypto.randomUUID() + '.tmp', url).href
}

// Some DAV implementations ignore HTTP preconditions but implement exclusive
// write locks. Confirm that competing PUT, DELETE and MOVE really are denied.
async function verifyLocks(url: string, request: DavRequest) {
  const source = sibling(url)
  const target = sibling(url)
  const body = new Uint8Array([1])
  const blocked = (response: Response) => [412, 423].includes(response.status)
  const move = { Destination: target, Overwrite: 'T' }
  try {
    if (!(await request(source, 'PUT', {}, body)).ok || !(await request(target, 'PUT', {}, body)).ok
      || (await request(source, 'MOVE', { ...move, Overwrite: 'F' })).status !== 412) throw unsupported()
    await underLock(target, request, async token => {
      if (!blocked(await request(target, 'PUT', {}, body)) || !blocked(await request(target, 'DELETE'))
        || !blocked(await request(source, 'MOVE', move))) throw unsupported()
      const result = await request(source, 'MOVE', { ...move, If: '<' + target + '> (' + token + ')' })
      if (!result.ok) throw unsupported()
      return result
    })
  } finally {
    for (const path of [source, target]) await request(path, 'DELETE').catch(() => undefined)
  }
}

export async function lockedWebDAVMutation(
  url: string, authorization: string, proxy: Proxy | undefined,
  verify: () => Promise<void>, create: boolean, bytes?: Uint8Array<ArrayBuffer> | UploadBody, contentType?: string,
) {
  const request: DavRequest = (path, method, headers, body) => fetch(path, {
    method, proxy, maxRedirections: 0, connectTimeout: 15_000,
    headers: { ...headers, Authorization: authorization }, body,
  })
  const parent = new URL('.', url).href
  let check = checked.get(parent)
  if (!check) {
    check = verifyLocks(url, request)
    checked.set(parent, check)
    const expire = () => { if (checked.get(parent) === check) checked.delete(parent) }
    void check.then(() => setTimeout(expire, 60_000), expire)
  }
  await check
  if (!bytes) return underLock(url, request, async token => {
    await verify()
    return request(url, 'DELETE', { If: '(' + token + ')' })
  })

  // An interrupted upload can only damage our private staging resource.
  const temp = sibling(url)
  try {
    const type = contentType || 'application/octet-stream'
    const put = bytes instanceof UploadBody
      ? await bytes.send(temp, new Headers({ Authorization: authorization, 'If-None-Match': '*', 'Content-Type': type }), proxy)
      : await request(temp, 'PUT', { 'Content-Type': type }, bytes)
    if (!put.ok) throw new Error('WebDAV staging failed HTTP ' + put.status)
    const read = await request(temp, 'GET')
    if (!read.ok) throw new Error('WebDAV staging verification failed')
    const verifyBody = async (response: Response) => {
      if (bytes instanceof UploadBody) {
        if ((await readMoveDigest(response)).hash !== bytes.hash) throw new Error('SYNC_SWITCH_STALE')
      } else {
        const stored = new Uint8Array(await response.arrayBuffer())
        if (stored.length !== bytes.length || !stored.every((b, i) => b === bytes[i])) throw new Error('SYNC_SWITCH_STALE')
      }
    }
    await verifyBody(read)
    const install = async (token?: string) => {
      await verify()
      const response = await request(temp, 'MOVE', {
        Destination: url, Overwrite: token ? 'T' : 'F',
        ...(token ? { If: '<' + url + '> (' + token + ')' } : {}),
      })
      if (!response.ok) return response
      // A MOVE response may describe the source. Bind the receipt to a GET of
      // the installed bytes while the exclusive lock is still held.
      const installed = await request(url, 'GET')
      if (!installed.ok) throw new Error('WebDAV destination verification failed')
      await verifyBody(installed)
      return new Response(null, { status: 204, headers: { ETag: installed.headers.get('ETag') || '' } })
    }
    return create ? await install() : await underLock(url, request, install)
  } finally {
    await request(temp, 'DELETE').catch(() => undefined)
  }
}
