import { mkdtemp, mkdir, readFile, readdir, lstat, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import useVaultIndexStore from '@/stores/vault-index'
import { indexNote } from '@/lib/vault-index/index-note'
import { createLivePageQueries, createLivePageVault } from './vault'

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: async (path: string) => lstat(path).then(() => true, () => false),
  lstat: async (path: string) => {
    const stat = await lstat(path)
    return { isDirectory: stat.isDirectory(), isFile: stat.isFile(), isSymlink: stat.isSymbolicLink(), size: stat.size }
  },
  mkdir,
  readDir: (path: string) => readdir(path, { withFileTypes: true }).then(entries => entries.map(entry => ({
    name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory(), isSymlink: entry.isSymbolicLink(),
  }))),
  readTextFile: (path: string) => readFile(path, 'utf8'),
  writeTextFile: (path: string, content: string, options: { createNew?: boolean }) =>
    writeFile(path, content, { flag: options.createNew ? 'wx' : 'w' }),
}))

describe('Live Page vault', () => {
  let root: string

  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'live-pages-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('存下頁面程式，重開後讀取最新檔案與未完成待辦', async () => {
    const vault = createLivePageVault(root)
    const queries = createLivePageQueries(root)
    const source = 'root = Page([NumberCard("筆記", 1)])'
    await writeFile(join(root, 'today.md'), '- [ ] 寄信\n- [x] 歸檔\n```md\n- [ ] 範例\n```')
    expect(await queries.folderNoteCount({ folder: '' })).toEqual({ count: 1 })
    expect(await queries.openNoteTasks({ path: 'today.md' })).toEqual({ items: ['寄信'] })
    expect(await vault.list()).toEqual([])
    await vault.save('每日摘要', source)
    expect(await vault.list()).toEqual(['每日摘要'])
    expect(await readFile(join(root, '.notegen/live-pages/每日摘要.openui'), 'utf8')).toContain(source)
    await expect(vault.save('每日摘要', source)).rejects.toThrow()

    await writeFile(join(root, 'today.md'), '- [x] 寄信\n- [ ] 閱讀')
    await writeFile(join(root, 'next.md'), '# 新筆記')
    const reopened = createLivePageVault(root)
    expect(await reopened.open('每日摘要')).toBe(source)
    expect(await createLivePageQueries(root).folderNoteCount({ folder: '' })).toEqual({ count: 2 })
    expect(await createLivePageQueries(root).openNoteTasks({ path: 'today.md' })).toEqual({ items: ['閱讀'] })
  })

  it('全庫查詢重掃同一筆記庫的索引，回傳未完成數量與清單', async () => {
    const index = useVaultIndexStore.getState()
    index.reset(root)
    const rescan = vi.fn(async () => {
      index.replaceAll(new Map([
        ['a.md', indexNote('a.md', '- [ ] 寄信', 1)],
        ['nested/b.md', indexNote('nested/b.md', '- [x] 歸檔\n- [ ] 閱讀', 1)],
      ]))
      index.setStatus('ready')
    })
    index.setRescan(rescan)
    try {
      const queries = createLivePageQueries(root)
      expect(await queries.openVaultTasks({})).toEqual({ count: 2, items: ['寄信', '閱讀'] })
      expect(rescan).toHaveBeenCalledOnce()
      await expect(createLivePageQueries(join(root, 'other')).openVaultTasks({})).rejects.toThrow()
      expect(rescan).toHaveBeenCalledOnce()
    } finally {
      index.reset('')
      index.setRescan(null)
    }
  })

  it('拒絕越界、隱藏路徑與符號連結', async () => {
    const vault = createLivePageVault(root)
    const queries = createLivePageQueries(root)
    await symlink(tmpdir(), join(root, 'outside'))
    await expect(queries.folderNoteCount({ folder: 'outside' })).rejects.toThrow()
    await expect(queries.openNoteTasks({ path: '../secret.md' })).rejects.toThrow()
    await expect(queries.openNoteTasks({ path: '.hidden/secret.md' })).rejects.toThrow()
    await expect(vault.save('../other', 'root = Page([])')).rejects.toThrow()
    await expect(vault.save('broken', 'root = Unknown()')).rejects.toThrow()
  })
})
