import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { appCacheDir, appDataDir, join } from '@tauri-apps/api/path'
import { copyFile, mkdir, open, remove, stat, writeFile } from '@tauri-apps/plugin-fs'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { v4 as uuid } from 'uuid'
import { convertImage } from '@/lib/utils'
import { getDocumentFileName } from '@/lib/document-parser'
import { imageFile, type PreviewItem } from '@/stores/mobile-preview'

const LIMIT = 128 * 1024 * 1024
const textLimit = 512 * 1024
const external = /^(?:https?|data|blob|asset|tauri|file):/i

export function filename(item: PreviewItem) {
  const src = item.path || item.src || ''
  const name = item.name || (/^(data|blob):/i.test(src) ? '' : getDocumentFileName(src))
  return name || 'NoteGen'
}

export async function imageURL(item: PreviewItem) {
  if (item.path) return convertFileSrc(item.path)
  return convertImage(item.src || '')
}

export async function textExcerpt(path: string) {
  const input = await open(path, { read: true })
  try {
    const buffer = new Uint8Array(textLimit + 1)
    let offset = 0
    while (offset < buffer.length) {
      const count = await input.read(buffer.subarray(offset))
      if (!count) break
      offset += count
    }
    const truncated = offset > textLimit
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, Math.min(textLimit, offset)), { stream: truncated })
    return { text, truncated }
  } finally {
    await input.close()
  }
}

async function copyStream(path: string, destination: string, signal: AbortSignal) {
  const input = await open(path, { read: true })
  try {
    const output = await open(destination, { write: true, createNew: true })
    try {
      const buffer = new Uint8Array(256 * 1024)
      let size = 0
      while (!signal.aborted) {
        const count = await input.read(buffer)
        if (!count) break
        size += count
        if (size > LIMIT) throw new Error('limit')
        let offset = 0
        while (offset < count) {
          const written = await output.write(buffer.subarray(offset, count))
          if (!written) throw new Error('write')
          offset += written
        }
      }
      if (!size || signal.aborted) throw new Error('cancel')
    } finally {
      await output.close()
    }
  } finally {
    await input.close()
  }
}

export interface StagedFile {
  id: string
  name: string
  path: string
  dispose: () => Promise<void>
}

function safeName(name: string) {
  const safe = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/^\.+/, '') || 'NoteGen'
  const suffix = safe.match(/\.[a-z0-9]{1,12}$/i)?.[0] || ''
  return Array.from(safe.slice(0, safe.length - suffix.length)).slice(0, 54).join('') + suffix
}

async function imageBlob(src: string, signal: AbortSignal) {
  const remote = /^https?:/i.test(src) && !/^https?:\/\/(?:asset|tauri)\.localhost\//i.test(src)
  const response = await (remote ? nativeFetch : fetch)(src, { signal })
  if (!response.ok) throw new Error('read')
  if (Number(response.headers.get('content-length')) > LIMIT) throw new Error('limit')
  const blob = await response.blob()
  if (!blob.size || blob.size > LIMIT) throw new Error('limit')
  return blob
}

// One disposable copy per active file. Never pass arbitrary source paths to
// the share bridge, or read an entire content:// document into JS memory.
export async function stage(item: PreviewItem, signal: AbortSignal): Promise<StagedFile> {
  const id = uuid()
  const directory = await join(await appCacheDir(), 'preview', id)
  const dispose = () => remove(directory, { recursive: true }).catch(() => {})
  await mkdir(directory, { recursive: true })
  try {
    let name = safeName(filename(item))
    let path = item.path
    if (!path && item.src && !external.test(item.src)) {
      path = await join(await appDataDir(), item.src.replace(/^\/+/, ''))
    }
    if (path) {
      const target = await join(directory, name)
      if (path.startsWith('content://')) await copyStream(path, target, signal)
      else {
        if ((await stat(path)).size > LIMIT) throw new Error('limit')
        await copyFile(path, target)
      }
    } else {
      const blob = await imageBlob(item.src || '', signal)
      const type = blob.type.split(';')[0].split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg')
      if (!imageFile.test(name)) name = safeName(name + '.' + (type && imageFile.test('.' + type) ? type : 'png'))
      await writeFile(await join(directory, name), new Uint8Array(await blob.arrayBuffer()))
    }
    if (signal.aborted) throw new Error('cancel')
    return { id, name, path: await join(directory, name), dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

export type FileAction = 'share' | 'open' | 'save' | 'photos'

export function sendFile(file: StagedFile, action: FileAction) {
  return invoke<{ status: 'cancelled' | 'presented' | 'saved' | 'shared' | 'photos' | 'denied' }>(
    'mobile_attachment', { id: file.id, name: file.name, action },
  )
}

export function renderPage(file: StagedFile, page: number) {
  return invoke<{ path: string; count: number }>('mobile_attachment', {
    id: file.id, name: file.name, action: 'page', page,
  })
}
