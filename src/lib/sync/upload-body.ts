import { invoke } from '@tauri-apps/api/core'
import type { Proxy } from '@tauri-apps/plugin-http'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'

// The HTTP plugin buffers request bodies. Freeze oversized writes in an
// anonymous native file so retries can send the exact same bytes.
export class UploadBody {
  private digest = sha256.create()
  private sealed?: string
  private installed = false
  private lengthWritten = 0

  private constructor(private readonly rid: number) {}

  static async open(size = 0) {
    return new UploadBody(await invoke<number>('begin_sync_upload', { size }))
  }

  get byteLength() { return this.lengthWritten }
  get length() { return this.byteLength }
  get hash() { return this.sealed ??= bytesToHex(this.digest.digest()) }

  async append(bytes: Uint8Array) {
    if (this.sealed) throw new Error('SYNC_SWITCH_STALE')
    for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
      const chunk = bytes.slice(offset, offset + 256 * 1024)
      await invoke('append_sync_upload', chunk, { headers: {
        'upload-id': String(this.rid), 'upload-offset': String(this.byteLength),
      } })
      this.digest.update(chunk)
      this.lengthWritten += chunk.length
    }
  }

  async send(url: string, headers: Headers, proxy?: Proxy, post = false) {
    if (proxy && (proxy.http || proxy.https || typeof proxy.all !== 'string')) throw new Error('Unsupported sync proxy')
    const [status, responseHeaders] = await invoke<[number, Record<string, string>]>('send_sync_upload', {
      rid: this.rid, size: this.byteLength, hash: this.hash, url, proxy: proxy?.all ?? null,
      post, headers: Object.fromEntries(headers.entries()),
    })
    return new Response(null, { status, headers: responseHeaders })
  }

  async install(workspaceRoot: string, relativePath: string) {
    await invoke('install_sync_download', { rid: this.rid, workspaceRoot, relativePath, hash: this.hash })
    this.installed = true
  }

  async close() {
    this.digest.destroy()
    if (this.installed) return
    await invoke('close_sync_upload', { rid: this.rid }).catch(() => undefined)
  }
}
