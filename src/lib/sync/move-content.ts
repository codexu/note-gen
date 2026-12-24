import { invoke } from '@tauri-apps/api/core'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import { isInterruptedResponseBody } from './remote-mutation-recovery'

export function isMissingMovePath(error: unknown) {
  return /(?:\(os error [23]\)|\bENOENT\b|no such file or directory|path not found)/i.test(String(error))
}

/** Stream local bytes once, optionally verifying a legacy Git object at the same time. */
export async function workspaceMoveHash(workspaceRoot: string, relativePath: string, expectedBlob: string | null = null) {
  try {
    return await invoke<string>('verified_git_move_hash', { workspaceRoot, relativePath, expectedBlob })
  } catch (error) {
    if (/git_move_blob_mismatch|remote_path_move_local_activity/.test(String(error))) return null
    throw error
  }
}

/** Keep only the digest when a provider requires a GET to verify a move. */
export async function readMoveDigest(response: Response, progress?: () => void, sink?: (chunk: Uint8Array) => Promise<void>) {
  if (response.status !== 200 || !response.body || response.headers.has('Content-Range')) {
    throw new Error('SYNC_SWITCH_STALE')
  }
  const digest = sha256.create()
  const reader = response.body.getReader()
  let byteLength = 0
  try {
    while (true) {
      // A connection can drop after a successful HTTP status. Only classify
      // errors from the response stream, never cancellation or a disk write.
      const { done, value } = await reader.read().catch((error: unknown) => {
        if (isInterruptedResponseBody(error)) {
          throw new Error('Network connection lost while reading attachment', { cause: error })
        }
        throw error
      })
      if (done) break
      if (!value.byteLength) continue
      digest.update(value)
      await sink?.(value)
      byteLength += value.byteLength
      progress?.()
    }
    const length = response.headers.get('Content-Length')
    const encoding = response.headers.get('Content-Encoding')
    if ((!encoding || encoding === 'identity') && length !== null && Number(length) !== byteLength) {
      if (/^\d+$/.test(length) && byteLength < Number(length)) {
        throw new Error('Network connection lost before attachment completed')
      }
      throw new Error('SYNC_SWITCH_STALE')
    }
    return { hash: bytesToHex(digest.digest()), byteLength }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
    digest.destroy()
  }
}
