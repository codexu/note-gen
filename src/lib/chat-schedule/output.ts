import { join } from '@tauri-apps/api/path'
import { lstat, mkdir, readDir, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { getDefaultArticleAbsolutePath, getWorkspacePath } from '@/lib/workspace'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { SKILLS_DIR_NAME } from '@/lib/skills/types'
import { WIKI_ROOT_FOLDER } from '@/types/wiki'
import { getCurrentFolder, joinRelativePath } from '@/lib/path'
import { sanitizeFileName } from '@/lib/sync/filename-utils'
import { lockEditorPathsForMutation, markEditorPathMutation } from '@/lib/editor-deactivation'
import emitter from '@/lib/emitter'
import type { ScheduleDraft } from './plan'

const MAX_TEMPLATE_CHARS = 16_000
const reservedRoots = new Set([SKILLS_DIR_NAME, WIKI_ROOT_FOLDER.toLowerCase(), 'node_modules'])
const invalidCharacters = /[<>:"/\\|?*\u0000-\u001f\u007f]/
const reservedDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
const tokens = /\{(YYYY|MM|DD|date|HH|mm|title)\}/g
const encoder = new TextEncoder()

export function safeSchedulePath(path: string) {
  const parts = path.split('/')
  return !reservedRoots.has(parts[0].toLowerCase()) && parts.every(part =>
    part && part.trim() === part && !part.startsWith('.') && !part.endsWith('.')
    && !invalidCharacters.test(part) && !reservedDevice.test(part))
}

// Leave room for a collision suffix, including on filesystems with a 255-byte limit.
function fitTitle(title: string, bytes: number) {
  let result = ''
  for (const char of title) {
    bytes -= encoder.encode(char).length
    if (bytes < 0) break
    result += char
  }
  return result.trimEnd()
}

export function previewSchedulePath(plan: ScheduleDraft, title: string, now = Date.now()): string | undefined {
  const { folder } = plan
  if (typeof folder !== 'string' || (folder && !safeSchedulePath(folder))) return
  const date = new Date(now)
  if (!Number.isFinite(date.getTime())) return
  const pad = (n: number) => String(n).padStart(2, '0')
  const YYYY = String(date.getFullYear()).padStart(4, '0')
  const MM = pad(date.getMonth() + 1)
  const DD = pad(date.getDate())
  const values: Record<string, string> = {
    YYYY, MM, DD, date: `${YYYY}-${MM}-${DD}`, HH: pad(date.getHours()), mm: pad(date.getMinutes()),
  }
  const pattern = (plan.fileName?.trim() || '{date} {title}.md').replace(/\.md$/i, '')
  if (!pattern || invalidCharacters.test(pattern) || /[{}]/.test(pattern.replace(tokens, ''))) return
  const format = (name: string) => pattern.replace(tokens, (_, key: string) => key === 'title' ? name : values[key])
  const budget = 240 - encoder.encode(format('')).length
  const occurrences = pattern.split('{title}').length - 1
  if (budget < 0 || (occurrences && budget < occurrences * 4)) return
  const clean = sanitizeFileName(title.replace(/[/\\]/g, '-').replace(/\.md$/i, ''))
  const safeTitle = reservedDevice.test(clean) ? '_' + clean : clean
  const stem = format(fitTitle(safeTitle, Math.floor(budget / (occurrences || 1))))
  if (!safeSchedulePath(stem + '.md')) return
  return joinRelativePath(folder, stem + '.md')
}

async function currentRoot(workspace: string) {
  const current = await getWorkspacePath()
  if (getSkillWorkspaceIdentity(current) !== workspace) throw new Error('WORKSPACE_CHANGED')
  return current.isCustom ? current.path : getDefaultArticleAbsolutePath('')
}

// Resolve against a captured root, never against a different workspace after an await.
async function checkedFolder(root: string, folder: string, createMissing?: (path: string, relative: string) => Promise<void>) {
  if (folder && !safeSchedulePath(folder)) throw new Error('INVALID_SCHEDULE_FOLDER')
  let path = root
  let relative = ''
  for (const part of ['', ...(folder ? folder.split('/') : [])]) {
    if (part) {
      path = await join(path, part)
      relative = joinRelativePath(relative, part)
    }
    let info = await lstat(path).catch(error => {
      // Tauri includes the path before the OS error. Only a missing child
      // qualifies for creation, never a broken workspace or denied access.
      const reason = String(error).split(' with error: ').pop() ?? ''
      if (part && /no such file or directory|(?:file|path) not found|\bENOENT\b|os error (?:2|3)\b/i.test(reason)) return null
      throw new Error('INVALID_SCHEDULE_FOLDER')
    })
    if (!info) {
      if (!createMissing) throw new Error('MISSING_SCHEDULE_FOLDER')
      await createMissing(path, relative)
      info = await lstat(path).catch(() => null)
    }
    if (!info?.isDirectory || info.isSymlink) throw new Error('INVALID_SCHEDULE_FOLDER')
  }
  return path
}

// Only the editor calls this after confirmation. The scheduler, template
// reader and Agent tool can validate a path but never create a directory.
export async function createScheduleFolder(folder: string, workspace: string) {
  const root = await currentRoot(workspace)
  const { isFileDeletionPending } = await import('@/stores/file-deletion')
  const created: string[] = []
  await checkedFolder(root, folder, async (path, relative) => {
    await currentRoot(workspace)
    if (isFileDeletionPending(relative)) throw new Error('INVALID_SCHEDULE_FOLDER')
    try {
      // Check each new level with lstat before descending into it.
      await mkdir(path)
    } catch (error) {
      if (!/already exists|file exists|os error (17|80|183)\b/i.test(String(error))) {
        throw new Error('SCHEDULE_FOLDER_CREATE_FAILED')
      }
    }
    created.push(relative)
  })

  if (!created.length) return
  const { default: useArticleStore } = await import('@/stores/article')
  await currentRoot(workspace)
  const article = useArticleStore.getState()
  try {
    if (!created.every(path => article.insertLocalEntry(path, true))) {
      await article.loadFileTree({ skipRemoteSync: true })
    }
  } catch (error) {
    console.warn('Unable to refresh the schedule folder', error)
  }
}

async function readScheduleTemplate(plan: ScheduleDraft, workspace: string): Promise<string> {
  const relative = plan.templatePath
  if (!relative) return ''
  if (!safeSchedulePath(relative) || !/\.md$/i.test(relative)) throw new Error('INVALID_SCHEDULE_TEMPLATE')
  const parts = relative.split('/')
  const name = parts.pop()!
  const root = await currentRoot(workspace)
  const path = await join(await checkedFolder(root, parts.join('/')), name)
  const info = await lstat(path).catch(() => undefined)
  if (!info?.isFile || info.isSymlink || info.size > MAX_TEMPLATE_CHARS * 4 + 3) {
    throw new Error('INVALID_SCHEDULE_TEMPLATE')
  }
  const content = await readTextFile(path)
  await currentRoot(workspace)
  if (!content.trim() || Array.from(content).length > MAX_TEMPLATE_CHARS) throw new Error('INVALID_SCHEDULE_TEMPLATE')
  return content
}

export async function validateScheduleOutput(plan: ScheduleDraft, workspace: string): Promise<string> {
  const root = await currentRoot(workspace)
  if (plan.folder === undefined) return ''
  if (!previewSchedulePath(plan, 'Note')) throw new Error('INVALID_SCHEDULE_PATH')
  let template = ''
  if (plan.templatePath) {
    try {
      template = await readScheduleTemplate(plan, workspace)
    } catch (error) {
      if (error instanceof Error && error.message === 'WORKSPACE_CHANGED') throw error
      throw new Error('INVALID_SCHEDULE_TEMPLATE')
    }
  }
  await checkedFolder(root, plan.folder)
  return template
}

export async function writeScheduleNote(
  plan: ScheduleDraft, title: string, markdown: string, workspace: string, now = Date.now(),
): Promise<string> {
  const preferred = previewSchedulePath(plan, title, now)
  if (!preferred || plan.folder === undefined) throw new Error('INVALID_SCHEDULE_PATH')
  if (!markdown.trim()) throw new Error('EMPTY_SCHEDULE_NOTE')
  const root = await currentRoot(workspace)
  const folder = plan.folder
  const directory = await checkedFolder(root, folder)
  const names = new Set((await readDir(directory)).map(entry => entry.name))
  const stem = preferred.slice(preferred.lastIndexOf('/') + 1, -3)
  const { default: useArticleStore } = await import('@/stores/article')
  const { isFileDeletionPending } = await import('@/stores/file-deletion')
  const tree = useArticleStore.getState().fileTree
  // Include remote-only files shown in the tree, even when they are absent on disk.
  for (const item of (folder ? getCurrentFolder(folder, tree)?.children : tree) ?? []) names.add(item.name)

  for (let index = 1; index <= names.size + 16; index++) {
    const name = index === 1 ? stem + '.md' : `${stem} (${index}).md`
    if (names.has(name)) continue
    const path = joinRelativePath(folder, name)
    const unlock = lockEditorPathsForMutation([path], root)
    if (!unlock) continue
    try {
      const created = await useArticleStore.getState().runPathWriteTransaction(path, async ({ hasQueuedSave }) => {
        const target = await join(await checkedFolder(root, folder), name)
        await currentRoot(workspace)
        if (isFileDeletionPending(path)) throw new Error('INVALID_SCHEDULE_FOLDER')
        if (hasQueuedSave()) return false
        try {
          await writeTextFile(target, markdown, { createNew: true })
        } catch (error) {
          // Another job can reserve the same name after the directory listing.
          if (/already exists|file exists|os error (17|80|183)\b/i.test(String(error))) return false
          throw error
        }
        markEditorPathMutation(path, root)
        return true
      }, root)
      if (!created) continue
    } finally {
      unlock()
    }

    // The write committed. A tree refresh failure must not cause a duplicate on retry.
    try {
      if (getSkillWorkspaceIdentity(await getWorkspacePath()) === workspace) {
        const article = useArticleStore.getState()
        emitter.emit('article-saved', { path, content: markdown, pluginChangeType: 'created' })
        article.scheduleVectorCalculation(path, markdown)
        if (!article.reconcileLocalFile(path, true)) await article.loadFileTree({ skipRemoteSync: true })
      }
    } catch (error) {
      console.warn('Unable to refresh the scheduled note', error)
    }
    return path
  }
  throw new Error('SCHEDULE_NAME_CONFLICT')
}
