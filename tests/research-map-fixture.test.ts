// ALMNC-96.10（P10 AC1）：研究 fixture 的守門。任何寫入前拒絕真 HOME、正式 App 的資料根與 vault、以及它們的 symlink／hard link 別名。
// 對真實路徑的斷言只讀不寫；其餘全部在暫存目錄裡搭一個假的 HOME。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseMoc } from '../src/lib/moc/parse'
import { parseV3Note } from '../src/lib/v3-model/note'
import {
  assertResearchFixtureRoot, createResearchVaultFixture, realFixtureEnvironment, writeResearchFixtureFile,
  type ResearchFixtureEnvironment,
} from './research-map-fixture'

const PRODUCTION = 'tw.scottchen.NoteGen'
const POC = 'tw.scottchen.NoteGen.research-poc'

let sandbox: string
let env: ResearchFixtureEnvironment

const at = (...parts: string[]) => path.join(sandbox, ...parts)
const dir = (...parts: string[]) => { const full = at(...parts); fs.mkdirSync(full, { recursive: true }); return full }
const link = (target: string, name: string) => { const full = at(name); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.symlinkSync(target, full); return full }
/** 目錄裡每個檔案與 symlink 的清單和內容；用來確認被拒絕的操作什麼都沒寫。 */
function snapshot(root: string): string {
  const lines: string[] = []
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name)
      const name = path.relative(root, full)
      if (entry.isSymbolicLink()) lines.push(`${name} -> ${fs.readlinkSync(full)}`)
      else if (entry.isDirectory()) { lines.push(`${name}/`); walk(full) }
      else lines.push(`${name} ${fs.readFileSync(full, 'utf8')}`)
    }
  }
  walk(root)
  return lines.join('\n')
}

beforeEach(() => {
  sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'research-fixture-guard-')))
  const home = dir('home')
  const appSupport = dir('home/Library/Application Support')
  dir('home/Documents/Vault/notes')
  dir('home/Documents/OldVault')
  dir('home/Library/Application Support', PRODUCTION, 'article')
  fs.writeFileSync(at('home/Library/Application Support', PRODUCTION, 'note.db'), 'production')
  fs.writeFileSync(at('home/Library/Application Support', PRODUCTION, 'store.json'), JSON.stringify({
    workspacePath: at('home/Documents/Vault'), workspaceHistory: [at('home/Documents/OldVault')],
  }))
  env = { home, appSupport, tempRoots: [dir('tmp')] }
})

afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

describe('fixture_refuses_real_or_aliased_data_roots', () => {
  it('真正的 HOME、它的上層、它的 alias 與正式版 AppData 一律拒絕（只讀，不寫任何東西）', () => {
    const home = os.userInfo().homedir
    const realHomeAlias = link(home, 'tmp/real-home-alias')
    const production = path.join(home, 'Library', 'Application Support', PRODUCTION)
    expect(() => assertResearchFixtureRoot(realHomeAlias)).toThrow('REAL_DATA_ROOT')
    for (const root of [home, path.dirname(home), '/', path.join(home, 'Documents'), production,
      link(production, 'tmp/production-alias'), path.join(realHomeAlias, 'Documents', 'not-created-yet')]) {
      expect(() => assertResearchFixtureRoot(root), root).toThrow('REAL_DATA_ROOT')
    }
    expect(realFixtureEnvironment().home).toBe(home)
  })

  it('改 HOME 環境變數騙不過：用的是系統帳號的 home', () => {
    const before = process.env.HOME
    process.env.HOME = at('tmp')
    try {
      expect(realFixtureEnvironment().home).toBe(os.userInfo().homedir)
    } finally {
      process.env.HOME = before
    }
  })

  it('正式版 AppData、正式 vault（含歷史紀錄、子資料夾、上層、alias、尚未存在的路徑）全部拒絕', () => {
    const production = at('home/Library/Application Support', PRODUCTION)
    const vault = at('home/Documents/Vault')
    const alias = link(vault, 'tmp/vault-alias')
    const hop = link(alias, 'tmp/hop')
    const dangling = link(path.join(production, 'not-created-yet'), 'tmp/dangling')
    for (const root of [env.home, sandbox, production, path.join(production, 'article'), vault, path.join(vault, 'notes'),
      at('home/Documents/OldVault'), at('home/Documents'), alias, path.join(alias, 'new-folder'), hop, dangling]) {
      expect(() => assertResearchFixtureRoot(root, env), root).toThrow('REAL_DATA_ROOT')
    }
    if (process.platform === 'darwin') {
      expect(() => assertResearchFixtureRoot(at('home/Documents/VAULT'), env)).toThrow('REAL_DATA_ROOT')
    }
  })

  it('正式版開過的 vault 在 HOME 外面也一樣拒絕', () => {
    const outside = dir('tmp/real-vault-outside-home')
    fs.writeFileSync(at('home/Library/Application Support', PRODUCTION, 'store.json'), JSON.stringify({ workspacePath: outside }))
    for (const root of [outside, path.join(outside, 'sub'), link(outside, 'tmp/outside-alias')]) {
      expect(() => assertResearchFixtureRoot(root, env), root).toThrow('REAL_DATA_ROOT')
    }
  })

  it('只放行暫存區和研究 PoC 自己的 AppData；其他位置拒絕', () => {
    const poc = path.join(env.appSupport, POC)
    for (const root of [at('tmp/fresh'), at('tmp/not/yet/created'), poc, path.join(poc, 'article')]) {
      expect(() => assertResearchFixtureRoot(root, env), root).not.toThrow()
    }
    expect(() => assertResearchFixtureRoot(dir('elsewhere'), env)).toThrow('FIXTURE_ROOT_NOT_ISOLATED')
    expect(() => assertResearchFixtureRoot('/usr/local/almanac-fixture', env)).toThrow('FIXTURE_ROOT_NOT_ISOLATED')
    for (const root of ['', 'relative/path']) expect(() => assertResearchFixtureRoot(root, env), root).toThrow('FIXTURE_ROOT_NOT_ISOLATED')
    // 暫存區設成 HOME 或 HOME 的上層（TMPDIR 被改過）時整個不算數，不能因此放行真資料。
    for (const tempRoot of [env.home, sandbox, at('home/Documents')]) {
      expect(() => assertResearchFixtureRoot(at('home/Documents/Other'), { ...env, tempRoots: [tempRoot] }), tempRoot).toThrow('REAL_DATA_ROOT')
    }
    expect(() => assertResearchFixtureRoot(at('elsewhere'), { ...env, tempRoots: [sandbox] })).toThrow('FIXTURE_ROOT_NOT_ISOLATED')
  })

  it('PoC AppData 本身是正式資料的 alias 時拒絕', () => {
    const poc = path.join(env.appSupport, POC)
    fs.symlinkSync(at('home/Library/Application Support', PRODUCTION), poc)
    expect(() => assertResearchFixtureRoot(poc, env)).toThrow('REAL_DATA_ROOT')
  })

  it('放行的目錄裡藏著指向真資料的 symlink 或 hard link 時拒絕', () => {
    const linked = dir('tmp/has-link')
    link(at('home/Documents/Vault'), 'tmp/has-link/nested/article')
    expect(() => assertResearchFixtureRoot(linked, env)).toThrow('REAL_DATA_ROOT')
    const hard = dir('tmp/has-hardlink')
    fs.linkSync(at('home/Library/Application Support', PRODUCTION, 'note.db'), path.join(hard, 'note.db'))
    expect(() => assertResearchFixtureRoot(hard, env)).toThrow('REAL_DATA_ROOT')
  })

  it('讀不懂正式版設定就不能確認隔離：一律拒絕', () => {
    fs.writeFileSync(at('home/Library/Application Support', PRODUCTION, 'store.json'), '{ broken')
    expect(() => assertResearchFixtureRoot(at('tmp/fresh'), env)).toThrow('REAL_DATA_ROOT')
  })

  it('對 alias 建 fixture 時在任何寫入之前就停下', () => {
    const before = snapshot(env.home)
    for (const root of [link(at('home/Documents/Vault'), 'tmp/vault-alias'), env.home]) {
      expect(() => createResearchVaultFixture(root, env), root).toThrow('REAL_DATA_ROOT')
    }
    expect(snapshot(env.home)).toBe(before)
  })

  it('單一檔案的寫入不能逃出 fixture 目錄：..、絕對路徑、經過 symlink、hard link', () => {
    const root = dir('tmp/root')
    const outside = dir('tmp/outside')
    fs.writeFileSync(path.join(outside, 'keep.md'), 'keep')
    fs.symlinkSync(outside, path.join(root, 'alias-dir'))
    const before = snapshot(outside)
    for (const target of ['../outside/new.md', path.join(outside, 'new.md'), 'alias-dir/new.md']) {
      expect(() => writeResearchFixtureFile(root, target, 'x', env), target).toThrow(/REAL_DATA_ROOT|FIXTURE_ROOT_NOT_ISOLATED/)
    }
    fs.rmSync(path.join(root, 'alias-dir'))
    fs.linkSync(path.join(outside, 'keep.md'), path.join(root, 'hard.md'))
    expect(() => writeResearchFixtureFile(root, 'hard.md', 'x', env)).toThrow('FIXTURE_ROOT_NOT_ISOLATED')
    expect(snapshot(outside)).toBe(before)
    writeResearchFixtureFile(root, 'a/b.md', 'ok', env)
    expect(fs.readFileSync(path.join(root, 'a/b.md'), 'utf8')).toBe('ok')
  })

  it('合法目錄建出的測試 vault 由公開解析器讀得出領域、章節與收錄', () => {
    const root = at('tmp/vault')
    const fixture = createResearchVaultFixture(root, env)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
    const moc = parseMoc(read(fixture.mocPath), fixture.mocPath)
    expect(moc).toMatchObject({ isMoc: true, id: fixture.mocId })
    expect(moc.chapters.map(chapter => chapter.id)).toEqual(fixture.chapters.map(chapter => chapter.id))
    expect(moc.chapters.flatMap(chapter => chapter.entries.map(entry => entry.target)))
      .toEqual(fixture.notes.filter(note => note.chapterId).map(note => note.title))
    for (const note of fixture.notes) expect(parseV3Note(read(note.path)).fields.id).toBe(note.id)
    expect(Object.keys(fixture.files).sort()).toEqual([fixture.mocPath, ...fixture.notes.map(note => note.path)].sort())
  })
})
