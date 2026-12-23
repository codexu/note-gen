import { invoke } from '@tauri-apps/api/core'
import { appDataDir, join } from '@tauri-apps/api/path'
import { open } from '@tauri-apps/plugin-dialog'
import { copyFile, mkdir, open as openFile, remove, writeTextFile } from '@tauri-apps/plugin-fs'
import { platform } from '@tauri-apps/plugin-os'
import { v4 as uuid, v5 as uuidv5 } from 'uuid'
import { checkDirectory, pathExists, validRelativePath, workspaceGuard } from '@/app/core/main/file/file-targets'
import { insertAndroidMarkdownMark, insertMark } from '@/db/marks'
import { getDocumentFileName, parseLocalDocument } from '@/lib/document-parser'
import emitter from '@/lib/emitter'
import { getCurrentFolder } from '@/lib/path'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { enqueueImport, type ImportBatch, type IncomingItem, type Selection, useMobileTransfer } from '@/stores/mobile-transfer'

export async function pickMobileFiles(directory?: string) {
  if (useMobileTransfer.getState().picking) return
  useMobileTransfer.setState({ picking: true })
  const workspace = useSettingStore.getState().workspacePath
  try {
    const selection = platform() === 'android'
      ? await invoke<Selection>('pick_android_record_file')
      : { files: (await open({ multiple: true, directory: false, fileAccessMode: 'copy' }) ?? []).map(path => ({ path })), skipped: 0 }
    enqueueImport(selection, false, directory === undefined ? undefined : { directory, workspace })
  } finally {
    useMobileTransfer.setState({ picking: false })
  }
}

export function itemName(item: IncomingItem) {
  return item.name || (item.path && getDocumentFileName(item.path)) || item.text?.trim().split('\n', 1)[0].slice(0, 80) || 'NoteGen'
}

export function canImportNote(item: IncomingItem) {
  return !!item.text || /\.(md|markdown|txt)$/i.test(itemName(item))
}

// Providers can report an unknown size. Limit the stream itself, including
// pipes from Android cloud storage apps.
async function readChunks(path: string, limit: number, consume: (bytes: Uint8Array) => Promise<void> | void) {
  const input = await openFile(path, { read: true })
  try {
    const buffer = new Uint8Array(256 * 1024)
    let size = 0
    while (true) {
      const count = await input.read(buffer)
      if (!count) break
      size += count
      if (size > limit) throw new Error('limit')
      await consume(buffer.subarray(0, count))
    }
    return size
  } finally {
    await input.close()
  }
}

async function readText(path: string) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const parts: string[] = []
  try {
    await readChunks(path, 16 * 1024 * 1024, chunk => {
      parts.push(decoder.decode(chunk, { stream: true }))
    })
    parts.push(decoder.decode())
    return parts.join('')
  } catch (error) {
    if (error instanceof Error && error.message === 'limit') throw error
    throw new Error('badText')
  }
}

async function importImage(path: string, desc: string, tagId: number, extension: string) {
  const directory = await join(await appDataDir(), 'image')
  await mkdir(directory, { recursive: true })
  const url = `${uuid()}.${extension}`
  const destination = await join(directory, url)
  const output = await openFile(destination, { write: true, createNew: true })
  try {
    try {
      const size = await readChunks(path, 64 * 1024 * 1024, async chunk => {
        let offset = 0
        while (offset < chunk.length) {
          const count = await output.write(chunk.subarray(offset))
          if (!count) throw new Error('Write failed')
          offset += count
        }
      })
      if (!size) throw new Error('Empty image')
    } finally {
      await output.close()
    }
  } catch (error) {
    await remove(destination).catch(() => {})
    throw error
  }
  const result = await insertMark({ tagId, type: 'image', desc, content: '', url })
  return { markId: Number(result.lastInsertId), duplicate: false, attachment: false, keep: false }
}

export async function prepareShare(item: IncomingItem) {
  if (!item.id || item.text !== undefined) return item
  const { path } = await invoke<{ path: string }>('process_ios_share', { id: item.id, keep: null })
  return { ...item, path }
}

export async function finishShare(item: IncomingItem, keep: boolean) {
  if (item.id) await invoke('process_ios_share', { id: item.id, keep })
}

export function noteTitle(item: IncomingItem) {
  let title = itemName(item)
  if (item.text && /^https?:\/\/\S+$/i.test(item.text.trim())) {
    try { title = new URL(item.text.trim()).hostname } catch { title = 'NoteGen' }
  }
  return sanitizeTitle(title)
}

function sanitizeTitle(title: string) {
  const safe = title.trim().replace(/\.(md|markdown|txt)$/i, '').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
  return Array.from(safe.replace(/^\.+/, '')).slice(0, 52).join('').trim() || 'NoteGen'
}

export async function importNote(
  item: IncomingItem, batch: ImportBatch, assertCurrent: ReturnType<typeof workspaceGuard>, title?: string,
) {
  if (batch.workspace !== undefined && batch.workspace !== useSettingStore.getState().workspacePath) throw new Error('Workspace changed')
  const directory = batch.directory || ''
  const content = item.text ?? await readText(item.path || '')
  const stem = title?.trim() ? sanitizeTitle(title) : noteTitle(item)
  assertCurrent()
  await checkDirectory(directory)
  const tree = useArticleStore.getState().fileTree
  const children = directory ? getCurrentFolder(directory, tree)?.children || [] : tree
  const occupied = new Set(children.map(node => node.name.normalize('NFC').toLowerCase()))
  for (let n = 1; n <= 1000; n++) {
    const name = n === 1 ? `${stem}.md` : `${stem} (${n}).md`
    const path = directory ? `${directory}/${name}` : name
    if (!validRelativePath(path)) throw new Error('Invalid file name')
    if (occupied.has(name.normalize('NFC').toLowerCase()) || await pathExists(path)) continue
    const options = await getFilePathOptions(path)
    assertCurrent()
    await writeTextFile(options.path, content, { baseDir: options.baseDir, createNew: true })
    try {
      assertCurrent()
      useArticleStore.getState().insertLocalEntry(path, false)
      emitter.emit('article-saved', { path, content })
    } catch (error) {
      // The note is already on disk. A refresh failure must not trigger a second write.
      console.error('Could not refresh imported note', error)
    }
    return name
  }
  throw new Error('Too many conflicting names')
}

async function retainFile(path: string, desc: string, staged: boolean) {
  if (platform() === 'android') {
    return (await invoke<{ path: string }>('retain_android_file', { path })).path
  }
  if (staged) return path
  // The document picker returns temporary copies on iOS.
  const dir = await join(await appDataDir(), 'shared-documents', uuid())
  await mkdir(dir, { recursive: true })
  const target = await join(dir, desc.replace(/[/\\]/g, '_').replace(/^\.+/, '_'))
  await copyFile(path, target)
  return target
}

export async function importRecord(item: IncomingItem, tagId: number, external: boolean) {
  if (item.text) {
    const url = item.text.trim()
    const link = /^https?:\/\/[^\s]+$/i.test(url)
    const result = await insertMark({
      tagId, type: link ? 'link' : 'text', desc: link ? url : item.text,
      content: item.text, url: link ? url : '',
    })
    return { markId: Number(result.lastInsertId), duplicate: false, attachment: false, keep: false }
  }
  if (!item.path) throw new Error('Missing file')
  const desc = itemName(item)
  const image = /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.exec(desc)
  if (image) return importImage(item.path, desc, tagId, image[1].toLowerCase())
  let content = ''
  let attachment = false
  if (canImportNote(item)) {
    content = await readText(item.path)
  } else {
    try {
      content = (await parseLocalDocument(item.path, desc)).markdown
    } catch {
      attachment = true
    }
  }
  const path = item.path
  const mark = { tagId, type: 'file' as const, desc, content }
  if (external && platform() === 'android' && /\.(md|markdown)$/i.test(desc)) {
    const sourceId = uuidv5(JSON.stringify(['android-markdown', item.path, content]), uuidv5.URL)
    const result = await insertAndroidMarkdownMark({ ...mark, sourceId }, () => retainFile(path, desc, false))
    return { markId: result.mark.id, duplicate: result.duplicate, attachment, keep: false }
  }
  const url = await retainFile(path, desc, !!item.id)
  const result = await insertMark({ ...mark, url })
  return { markId: Number(result.lastInsertId), duplicate: false, attachment, keep: true }
}
