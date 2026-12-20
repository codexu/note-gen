import { writeFile } from '@tauri-apps/plugin-fs'
import { toast } from '@/hooks/use-toast'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import { fileMessages, planDestinations, workspaceGuard } from './file-targets'

export async function importDroppedFiles(files: File[], directory: string) {
  const assertCurrent = workspaceGuard()
  const t = await fileMessages()
  const items = files.filter(file => /\.(md|markdown|jpg|jpeg|png|gif|bmp|webp|svg)$/i.test(file.name))
    .map(file => ({ file, name: file.name, isDirectory: false }))
  let completed = 0
  try {
    assertCurrent()
    if (!items.length) throw new Error(t('unsupported'))
    const plans = await planDestinations(items, directory)
    if (!plans.length) return
    for (const { item, targetPath } of plans) {
      const data = new Uint8Array(await item.file.arrayBuffer())
      const options = await getFilePathOptions(targetPath)
      assertCurrent()
      await writeFile(options.path, data, { baseDir: options.baseDir, createNew: true })
      completed++
    }
    toast({ title: t('imported', { count: completed }) })
  } catch (error) {
    toast({ title: t('importFailed', { count: completed }), description: String(error), variant: 'destructive' })
  } finally {
    if (completed) {
      try {
        assertCurrent()
        const state = useArticleStore.getState()
        if (directory) {
          await state.setCollapsibleList(directory, true)
          await state.loadCollapsibleFiles(directory, { force: true, skipRemoteSync: true })
        } else await state.loadFileTree({ skipRemoteSync: true })
      } catch { toast({ title: t('refresh') }) }
    }
  }
}
