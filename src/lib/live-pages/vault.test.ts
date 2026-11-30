import { mkdtemp, mkdir, readFile, readdir, lstat, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLivePageVault } from './vault'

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
    const source = 'root = Page([NumberCard("筆記", 1)])'
    await writeFile(join(root, 'today.md'), '- [ ] 寄信\n- [x] 歸檔\n```md\n- [ ] 範例\n```')
    expect(await vault.tools.folderNoteCount({ folder: '' })).toEqual({ count: 1 })
    expect(await vault.tools.openNoteTasks({ path: 'today.md' })).toEqual({ items: ['寄信'] })
    expect(await vault.list()).toEqual([])
    await vault.save('每日摘要', source)
    expect(await vault.list()).toEqual(['每日摘要'])
    expect(await readFile(join(root, '.notegen/live-pages/每日摘要.openui'), 'utf8')).toContain(source)
    await expect(vault.save('每日摘要', source)).rejects.toThrow()

    await writeFile(join(root, 'today.md'), '- [x] 寄信\n- [ ] 閱讀')
    await writeFile(join(root, 'next.md'), '# 新筆記')
    const reopened = createLivePageVault(root)
    expect(await reopened.open('每日摘要')).toBe(source)
    expect(await reopened.tools.folderNoteCount({ folder: '' })).toEqual({ count: 2 })
    expect(await reopened.tools.openNoteTasks({ path: 'today.md' })).toEqual({ items: ['閱讀'] })
  })

  it('拒絕越界、隱藏路徑與符號連結', async () => {
    const vault = createLivePageVault(root)
    await symlink(tmpdir(), join(root, 'outside'))
    await expect(vault.tools.folderNoteCount({ folder: 'outside' })).rejects.toThrow()
    await expect(vault.tools.openNoteTasks({ path: '../secret.md' })).rejects.toThrow()
    await expect(vault.tools.openNoteTasks({ path: '.hidden/secret.md' })).rejects.toThrow()
    await expect(vault.save('../other', 'root = Page([])')).rejects.toThrow()
    await expect(vault.save('broken', 'root = Unknown()')).rejects.toThrow()
  })
})
