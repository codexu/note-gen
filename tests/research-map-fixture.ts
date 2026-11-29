// ALMNC-96.10（P10 AC1）：研究圖 E2E 與原生 UAT 共用的 fixture。任何寫入之前先過守門：
// 真 HOME、正式 App 的資料根與開過的 vault、以及指向它們的 symlink／hard link 一律拒絕；
// 只放行系統暫存區與研究 PoC 自己的 AppData。判定不了（例如讀不懂正式版設定）也拒絕。守門本身只讀不寫。
// 測試資料只用 App 公開的模組產生與核對（身分、frontmatter、MOC 收錄、MOC 解析）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addMocEntry } from '../src/lib/moc/edit'
import { parseMoc } from '../src/lib/moc/parse'
import { createV3Note, parseV3Note } from '../src/lib/v3-model/note'

/** 與 src-tauri/src/research_poc.rs 一致。 */
const POC_IDENTIFIER = 'tw.scottchen.NoteGen.research-poc'
/** 正式版與其他會放使用者資料的版本。 */
const PROTECTED_IDENTIFIERS = ['tw.scottchen.NoteGen', 'tw.scottchen.NoteGen.dev', 'tw.scottchen.NoteGen.accept', 'com.codexu.NoteGen']
/** 即使不是 symlink，也可能用 hard link 指到正式資料的檔案。 */
const IDENTITY_CHECKED_FILES = ['note.db', 'note.db-wal', 'note.db-shm', 'store.json']
const MAX_LINK_DEPTH = 64

export interface ResearchFixtureEnvironment {
  home: string
  /** Tauri appDataDir 的上層（macOS：~/Library/Application Support）。 */
  appSupport: string
  tempRoots: string[]
}

/** home 讀系統帳號資料，不看 HOME 環境變數：改環境變數不能讓真資料變成「假的」。 */
export function realFixtureEnvironment(): ResearchFixtureEnvironment {
  const home = os.userInfo().homedir
  const appSupport = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : process.platform === 'win32' ? path.join(home, 'AppData', 'Roaming') : path.join(home, '.local', 'share')
  return { home, appSupport, tempRoots: [os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])] }
}

class ResearchFixtureRefused extends Error {
  constructor(code: 'REAL_DATA_ROOT' | 'FIXTURE_ROOT_NOT_ISOLATED', detail: string) {
    super(`${code}: ${detail}`)
    this.name = 'ResearchFixtureRefused'
  }
}
const realData = (detail: string) => new ResearchFixtureRefused('REAL_DATA_ROOT', detail)
const notIsolated = (detail: string) => new ResearchFixtureRefused('FIXTURE_ROOT_NOT_ISOLATED', detail)

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code

/** 路徑實際指向的位置。還不存在時解析最近的既有上層再接回剩下的部分；dangling symlink 跟到目標。 */
function resolveReal(target: string, depth = 0): string {
  if (depth > MAX_LINK_DEPTH) throw realData(`symlink 層數過多：${target}`)
  try {
    return fs.realpathSync.native(target)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw realData(`無法解析 ${target}（${errorCode(error)}）`)
  }
  const parent = path.dirname(target)
  let linked: string | null = null
  try {
    if (fs.lstatSync(target).isSymbolicLink()) linked = fs.readlinkSync(target)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw realData(`無法檢查 ${target}（${errorCode(error)}）`)
  }
  if (linked !== null) return resolveReal(path.resolve(parent, linked), depth + 1)
  if (parent === target) return target
  return path.join(resolveReal(parent, depth + 1), path.basename(target))
}

/** macOS／Windows 預設不分大小寫，寧可多拒絕。 */
const comparable = (value: string) => process.platform === 'linux' ? value : value.toLowerCase()

const identity = (target: string): string | null => {
  try {
    const stats = fs.statSync(target)
    return `${stats.dev}:${stats.ino}`
  } catch {
    return null
  }
}

/** inner 就是 outer 或在它底下（兩者都要先解析過）。字面比對之外再比檔案系統身分（firmlink、正規化差異）。 */
function contains(outer: string, inner: string): boolean {
  const relative = path.relative(comparable(outer), comparable(inner))
  if (relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) return true
  const outerId = identity(outer)
  if (!outerId) return false
  for (let current = inner; ; current = path.dirname(current)) {
    if (identity(current) === outerId) return true
    if (path.dirname(current) === current) return false
  }
}

/** 正式版 store.json 記的目前與開過的 vault。檔案不存在代表沒有；讀不懂就拒絕。 */
function storedWorkspaces(appData: string): string[] {
  const store = path.join(appData, 'store.json')
  let value: { workspacePath?: unknown, workspaceHistory?: unknown }
  try {
    value = JSON.parse(fs.readFileSync(store, 'utf8')) as typeof value
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    throw realData(`讀不到 ${store}，不能確認測試目錄和正式 vault 分開`)
  }
  const history = Array.isArray(value?.workspaceHistory) ? value.workspaceHistory : []
  return [value?.workspacePath, ...history]
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    .map(entry => path.resolve(appData, entry))
}

function guardAreas(env: ResearchFixtureEnvironment) {
  const home = resolveReal(env.home)
  const protectedRoots = PROTECTED_IDENTIFIERS.flatMap(name => {
    const appData = path.join(env.appSupport, name)
    return [appData, ...storedWorkspaces(appData)]
  }).map(root => resolveReal(root))
  // PoC 的 AppData 用字面位置比對：它自己若是指向別處的 alias，就不能算放行區。
  const pocArea = path.join(resolveReal(env.appSupport), POC_IDENTIFIER)
  // 暫存區如果就是 HOME、在 HOME 裡或包住 HOME（TMPDIR 被改過），整個不算數。
  const tempAreas = env.tempRoots.map(root => resolveReal(root)).filter(root => !contains(root, home) && !contains(home, root))
  return { home, protectedRoots, pocArea, tempAreas }
}

/** 已經解析過的實際位置能不能當測試資料用。 */
function assertAllowedLocation(resolved: string, shown: string, env: ResearchFixtureEnvironment): void {
  const { home, protectedRoots, pocArea, tempAreas } = guardAreas(env)
  if (contains(resolved, home)) throw realData(`${shown} 是 HOME 或它的上層`)
  const hit = protectedRoots.find(root => contains(root, resolved) || contains(resolved, root))
  if (hit) throw realData(`${shown} 實際指向 ${resolved}，與正式資料 ${hit} 重疊`)
  if (contains(pocArea, resolved)) return
  if (contains(home, resolved)) throw realData(`${shown} 實際指向 HOME 裡的 ${resolved}`)
  if (tempAreas.some(root => contains(root, resolved))) return
  throw notIsolated(`${shown} 不在系統暫存區，也不是研究 PoC 的 AppData`)
}

/** 目錄裡的 symlink 不能指向真資料；常見的資料檔不能是正式版同一個檔案的 hard link。不跟進 symlink 走訪。 */
function assertContentsIsolated(resolvedRoot: string, env: ResearchFixtureEnvironment): void {
  const { protectedRoots } = guardAreas(env)
  const productionFiles = new Set(PROTECTED_IDENTIFIERS.flatMap(name =>
    IDENTITY_CHECKED_FILES.map(file => identity(path.join(env.appSupport, name, file)))).filter(Boolean))
  const pending = [resolvedRoot]
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue
      throw realData(`無法檢查 ${directory}（${errorCode(error)}）`)
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        const target = resolveReal(full)
        if (protectedRoots.some(root => contains(root, target) || contains(target, root))) throw realData(`${full} 指向正式資料 ${target}`)
      } else if (entry.isDirectory()) {
        pending.push(full)
      } else if (IDENTITY_CHECKED_FILES.includes(entry.name) && productionFiles.has(identity(full))) {
        throw realData(`${full} 和正式版是同一個檔案`)
      }
    }
  }
}

/** 只看位置、不走訪內容：給「要在這裡建立新測試目錄」的上層（例如系統暫存區）用。 */
export function assertResearchFixtureLocation(root: string, env: ResearchFixtureEnvironment = realFixtureEnvironment()): string {
  if (!root || !path.isAbsolute(root)) throw notIsolated(`需要絕對路徑：${JSON.stringify(root)}`)
  const resolved = resolveReal(path.resolve(root))
  assertAllowedLocation(resolved, root, env)
  return resolved
}

/** 通過才回傳實際位置；拒絕時什麼都沒有寫。 */
export function assertResearchFixtureRoot(root: string, env: ResearchFixtureEnvironment = realFixtureEnvironment()): string {
  const resolved = assertResearchFixtureLocation(root, env)
  assertContentsIsolated(resolved, env)
  return resolved
}

/** 回傳可以安全寫入的實際路徑：一定還在 fixture 目錄裡，不經過指向外面的 symlink，也不覆寫有別名的檔案。 */
export function researchFixtureTarget(
  root: string, relativePath: string, env: ResearchFixtureEnvironment = realFixtureEnvironment(),
): string {
  const resolvedRoot = resolveReal(path.resolve(root))
  assertAllowedLocation(resolvedRoot, root, env)
  const target = resolveReal(path.resolve(resolvedRoot, relativePath))
  assertAllowedLocation(target, relativePath, env)
  if (target === resolvedRoot || !contains(resolvedRoot, target)) throw notIsolated(`${relativePath} 實際指向 fixture 目錄外面的 ${target}`)
  try {
    const stats = fs.statSync(target)
    if (stats.isFile() && stats.nlink > 1) throw notIsolated(`${relativePath} 是有其他別名的檔案（hard link）`)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  return target
}

export function writeResearchFixtureFile(
  root: string, relativePath: string, content: string, env: ResearchFixtureEnvironment = realFixtureEnvironment(),
): void {
  const target = researchFixtureTarget(root, relativePath, env)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
}

export interface ResearchVaultFixture {
  mocId: string
  mocPath: string
  chapters: Array<{ id: string, title: string }>
  notes: Array<{ id: string, title: string, path: string, chapterId: string | null }>
  files: Record<string, string>
}

const MOC_ID = 'M-20261101-100000-AAAA'
const CHAPTERS = [{ id: 'C-20261101-100000-AAAA', title: '運動' }, { id: 'C-20261101-100000-BBBB', title: '睡眠' }]
const NOTES = [
  { id: 'N-20261101-100000-ABCD', title: '步行筆記', chapter: 0, relation: '每日步行', body: '每天走三十分鐘，配速以能交談為準。' },
  { id: 'N-20261101-100000-EFGH', title: '睡眠筆記', chapter: 1, relation: '固定作息', body: '固定起床時間比固定就寢時間重要。' },
  { id: 'N-20261101-100000-JKLM', title: '飲食隨記', chapter: null, relation: '', body: '還沒收進任何章節的隨記。' },
] as const

/** 一個小的測試 vault（一個領域、兩個章節、三則筆記）。全部是假資料。 */
export function buildResearchVaultFiles(): ResearchVaultFixture {
  const mocPath = '20 領域/健康.md'
  const notes = NOTES.map(note => ({
    id: note.id, title: note.title, path: `30 筆記/${note.title}.md`, chapterId: note.chapter === null ? null : CHAPTERS[note.chapter].id,
  }))
  const files: Record<string, string> = Object.fromEntries(NOTES.map((note, index) => [notes[index].path,
    createV3Note({ id: note.id, title: note.title, type: 'knowledge' }, `# ${note.title}\n\n${note.body}\n\n（研究圖測試資料，不是真實筆記。）\n`)]))
  const skeleton = `---\nid: ${MOC_ID}\nkind: domain\ntitle: 健康\n---\n# 健康\n\n## ③ 章節\n\n${CHAPTERS.map(chapter => `### ${chapter.title}\n<!-- ${chapter.id} -->\n`).join('\n')}`
  files[mocPath] = NOTES.reduce<string>((moc, note) => note.chapter === null ? moc
    : addMocEntry(moc, { target: note.title, relation: note.relation, chapter: { id: CHAPTERS[note.chapter].id } }, mocPath).content, skeleton)

  // 產出要能被 App 自己的解析器讀回來；讀不回來的 fixture 只會讓之後的失敗看起來像 App 壞了。
  const moc = parseMoc(files[mocPath], mocPath)
  const listed = moc.chapters.flatMap(chapter => chapter.entries.map(entry => entry.target))
  if (!moc.isMoc || moc.id !== MOC_ID || listed.length !== notes.filter(note => note.chapterId).length
    || notes.some(note => parseV3Note(files[note.path]).fields.id !== note.id)) {
    throw new Error('RESEARCH_FIXTURE_INVALID')
  }
  return { mocId: MOC_ID, mocPath, chapters: [...CHAPTERS], notes, files }
}

/** 把測試 vault 寫進 root。守門先檢查整個目錄和每個目標，全部通過才寫第一個檔案。 */
export function createResearchVaultFixture(
  root: string, env: ResearchFixtureEnvironment = realFixtureEnvironment(),
): ResearchVaultFixture {
  assertResearchFixtureRoot(root, env)
  const fixture = buildResearchVaultFiles()
  for (const file of Object.keys(fixture.files)) researchFixtureTarget(root, file, env)
  for (const [file, content] of Object.entries(fixture.files)) writeResearchFixtureFile(root, file, content, env)
  return fixture
}
