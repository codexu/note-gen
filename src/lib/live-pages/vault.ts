import { exists, lstat, mkdir, readDir, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { z } from 'zod/v4'
import { splitFrontmatter } from '@/lib/markdown/frontmatter-split'
import useVaultIndexStore, { selectAllTasks } from '@/stores/vault-index'
import { indexTasks } from '@/lib/vault-index/index-note'
import { decodeLivePage, encodeLivePage, MAX_PAGE_LENGTH, validateLivePage } from './program'

const DIRECTORY = '.notegen/live-pages'
const EXTENSION = '.openui'
const MAX_NOTE_BYTES = 512 * 1024
const folderInput = z.strictObject({ folder: z.string().max(512) })
const tasksInput = z.strictObject({ path: z.string().max(512) })
const emptyInput = z.strictObject({})

function visibleVaultPath(path: string) {
  if (/[:\\\p{Cc}]/u.test(path) || path.split('/').some(part => !part || part.startsWith('.'))) {
    throw new Error('Invalid vault-relative path')
  }
  return path
}

function validName(name: string) {
  return name.length > 0 && name.length <= 60 && name.trim() === name && !name.startsWith('.') &&
    !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

function workspaceFiles(root: string) {
  const absolute = (relative: string) => relative ? `${root.replace(/[\\/]$/, '')}/${relative}` : root

  // Every operation uses the same vault root even if a model stream finishes during a vault switch.
  async function directory(relative: string, create = false) {
    let path = ''
    for (const segment of relative.split('/').filter(Boolean)) {
      path = path ? `${path}/${segment}` : segment
      const target = absolute(path)
      if (create && !await exists(target)) await mkdir(target, { recursive: true })
      const info = await lstat(target)
      if (!info.isDirectory || info.isSymlink) throw new Error('Expected a real vault directory')
    }
    return absolute(relative)
  }

  async function textFile(parent: string, name: string, maxBytes: number) {
    const path = `${await directory(parent)}/${name}`
    const info = await lstat(path)
    if (!info.isFile || info.isSymlink || info.size > maxBytes) throw new Error('Unsupported vault file')
    return readTextFile(path)
  }

  return { absolute, directory, textFile }
}

export function createLivePageQueries(root: string) {
  const workspace = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const { directory, textFile } = workspaceFiles(root)
  return {
    async folderNoteCount(args: Record<string, unknown>) {
      const { folder } = folderInput.parse(args)
      const items = await readDir(await directory(folder ? visibleVaultPath(folder) : ''))
      return {
        count: items.filter(item => item.isFile && !item.isSymlink && !item.name.startsWith('.') && /\.md$/i.test(item.name)).length,
      }
    },
    async openNoteTasks(args: Record<string, unknown>) {
      const path = visibleVaultPath(tasksInput.parse(args).path)
      if (!/\.md$/i.test(path)) throw new Error('Expected a Markdown note')
      const segments = path.split('/')
      const name = segments.pop()!
      const { body } = splitFrontmatter(await textFile(segments.join('/'), name, MAX_NOTE_BYTES))
      return {
        items: indexTasks(body).filter(task => !task.done).slice(0, 100).map(task => task.title.slice(0, 300)),
      }
    },
    async openVaultTasks(args: Record<string, unknown>) {
      emptyInput.parse(args)
      const index = useVaultIndexStore.getState()
      if (index.workspace !== workspace || !index.rescan) throw new Error('Vault index unavailable')
      await index.rescan()
      const current = useVaultIndexStore.getState()
      if (current.workspace !== workspace || current.status !== 'ready') throw new Error('Vault index unavailable')
      const tasks = selectAllTasks(current).filter(task => !task.done)
      return { count: tasks.length, items: tasks.slice(0, 100).map(task => task.title.slice(0, 300)) }
    },
  }
}

export function createLivePageVault(root: string) {
  const { absolute, directory, textFile } = workspaceFiles(root)
  return {
    async list() {
      if (!await exists(absolute(DIRECTORY))) return []
      const items = await readDir(await directory(DIRECTORY))
      return items.filter(item => item.isFile && !item.isSymlink && item.name.endsWith(EXTENSION))
        .map(item => item.name.slice(0, -EXTENSION.length)).filter(validName).sort((a, b) => a.localeCompare(b))
    },
    async open(name: string) {
      if (!validName(name)) throw new Error('Invalid live page name')
      return decodeLivePage(await textFile(DIRECTORY, name + EXTENSION, MAX_PAGE_LENGTH * 4 + 256))
    },
    async save(name: string, source: string) {
      if (!validName(name) || validateLivePage(source)) throw new Error('Invalid live page')
      const path = `${await directory(DIRECTORY, true)}/${name}${EXTENSION}`
      await writeTextFile(path, encodeLivePage(source), { createNew: true })
    },
  }
}
