import { exists, lstat, readDir } from '@tauri-apps/plugin-fs'
import { createTranslator } from 'next-intl'
import { create } from 'zustand'
import { LANGUAGE_STORAGE_KEY, loadMessagesWithFallback, normalizeLocale } from '@/i18n/config'
import { getCurrentFolder } from '@/lib/path'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { isFileDeletionPending } from '@/stores/file-deletion'
import { validateFileTreeName } from './file-tree-action-policy'

export async function fileMessages() {
  const locale = normalizeLocale(localStorage.getItem(LANGUAGE_STORAGE_KEY))
  return createTranslator({ locale, messages: await loadMessagesWithFallback(locale), namespace: 'article.file.operations' })
}

type Decision = 'cancel' | 'skip' | 'keep'
interface DialogState {
  conflicts?: { paths: string[]; resolve: (decision: Decision) => void }
  move?: string[]
  updated?: string[]
  busy: boolean
}
export const useFileDialogs = create<DialogState>(() => ({ busy: false }))

export function closeConflicts(decision: Decision) {
  const { conflicts } = useFileDialogs.getState()
  useFileDialogs.setState({ conflicts: undefined })
  conflicts?.resolve(decision)
}

export function workspaceGuard() {
  const { workspacePath, primaryBackupMethod } = useSettingStore.getState()
  const key = useArticleStore.getState().fileTreeWorkspaceKey
  return () => {
    const settings = useSettingStore.getState()
    if (settings.workspacePath !== workspacePath || settings.primaryBackupMethod !== primaryBackupMethod
      || useArticleStore.getState().fileTreeWorkspaceKey !== key) throw new Error('Workspace changed')
  }
}

export async function pathExists(path: string) {
  const options = await getFilePathOptions(path)
  return exists(options.path, { baseDir: options.baseDir })
}

export function validRelativePath(path: string) {
  return !/^[a-z]:/i.test(path) && path.split('/').every(segment => !validateFileTreeName(segment))
}

export async function checkDirectory(directory: string) {
  if (directory && (!validRelativePath(directory) || isFileDeletionPending(directory))) throw new Error(directory)
  const parts = directory ? directory.split('/') : []
  for (let i = 1; i <= parts.length; i++) {
    const options = await getFilePathOptions(parts.slice(0, i).join('/'))
    const info = await lstat(options.path, { baseDir: options.baseDir })
    if (info.isSymlink || !info.isDirectory || (i === parts.length && info.readonly)) throw new Error(directory)
  }
}

export async function planDestinations<T extends { name: string; isDirectory: boolean }>(items: T[], directory: string) {
  const assertCurrent = workspaceGuard()
  await checkDirectory(directory)
  const target = await getFilePathOptions(directory)
  const entries = await readDir(target.path, { baseDir: target.baseDir })
  const tree = useArticleStore.getState().fileTree
  const known = directory ? getCurrentFolder(directory, tree)?.children ?? [] : tree
  const key = (name: string) => name.normalize('NFC').toLowerCase()
  const occupied = new Set([...entries, ...known].map(entry => key(entry.name)))
  const prefix = directory ? directory + '/' : ''
  const plans = items.map(item => {
    if (validateFileTreeName(item.name)) throw new Error(item.name)
    const conflict = occupied.has(key(item.name))
    occupied.add(key(item.name))
    return { item, targetPath: prefix + item.name, conflict }
  })
  const conflicts = plans.filter(plan => plan.conflict)
  assertCurrent()
  if (!conflicts.length) return plans
  if (useFileDialogs.getState().conflicts) return []
  const choice = await new Promise<Decision>(resolve => {
    useFileDialogs.setState({ conflicts: { paths: conflicts.map(plan => plan.targetPath), resolve } })
  })
  assertCurrent()
  if (choice === 'cancel') return []
  if (choice === 'skip') return plans.filter(plan => !plan.conflict)
  for (const plan of conflicts) {
    const { name, isDirectory } = plan.item
    const dot = isDirectory ? -1 : name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const extension = dot > 0 ? name.slice(dot) : ''
    let number = 1
    let next: string
    do { next = stem + ' (' + number++ + ')' + extension } while (occupied.has(key(next)))
    occupied.add(key(next))
    plan.targetPath = prefix + next
  }
  return plans
}
