import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import { syncStaleError } from './sync-stale-error'

/** A sibling retains relative links and is visible in the file tree. Never
 * truncate a pre-existing file, even if another process wins the name race. */
export async function saveNoteCopy(path: string, content: string, label: string, current: () => boolean) {
  const directory = path.slice(0, path.lastIndexOf('/') + 1)
  const name = path.slice(directory.length).replace(/\.md$/i, '')
  const copy = directory + Array.from(name).slice(0, 48).join('') + ' (' + label + ' ' + crypto.randomUUID().slice(0, 8) + ').md'
  const options = await getFilePathOptions(copy)
  const assertCurrent = () => {
    if (!current()) throw syncStaleError({ stage: 'backup', path, check: 'configuration' })
  }
  assertCurrent()
  await writeTextFile(options.path, content, { baseDir: options.baseDir, createNew: true })
  if (await readTextFile(options.path, { baseDir: options.baseDir }) !== content) {
    throw syncStaleError({ stage: 'backup', path: copy, check: 'content' })
  }
  assertCurrent()
  await useArticleStore.getState().loadFileTree({ skipRemoteSync: true })
  assertCurrent()
  return copy
}
