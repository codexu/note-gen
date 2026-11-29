// ALMNC-96.10（P10 AC1／AC3）：原生 UAT 用的研究 PoC 準備與還原。只對研究 PoC 的 AppData 動手，
// 所有寫入先過 research-map-fixture 的守門。模型一律指向本機假端點，不使用任何真實金鑰。
//
//   VN=node_modules/.pnpm/node_modules/.bin/vite-node（vitest 帶的，沒有放在 node_modules/.bin）
//   $VN -c vitest.config.ts tests/research-map-uat.ts prepare <mockPort>
//   $VN -c vitest.config.ts tests/research-map-uat.ts restore
import fs from 'node:fs'
import path from 'node:path'
import {
  assertResearchFixtureRoot, createResearchVaultFixture, realFixtureEnvironment, researchFixtureTarget, writeResearchFixtureFile,
} from './research-map-fixture'

export const UAT_MOCK_KEY = 'p10-mock-not-a-real-key'
export const UAT_MODEL = 'p10-chat'

/** 設定裡會指向某個模型的欄位；UAT 期間全部指向假模型或清空。 */
const MODEL_ID_KEYS = ['primaryModel', 'editorModel', 'markDescModel', 'placeholderModel', 'completionModel', 'commitModel',
  'sttModel', 'embeddingModel', 'rerankingModel', 'imageMethodModel', 'audioModel', 'currentAi']
const CHAT_MODEL_KEYS = new Set(['primaryModel', 'editorModel'])

/** UAT 期間的設定：保留 PoC 其他設定，換掉模型、搜尋、同步與工作區。 */
export function uatStore(original: Record<string, unknown>, options: { port: number, vaults: [string, string] }): Record<string, unknown> {
  const store: Record<string, unknown> = { ...original }
  store.aiModelList = [{
    key: 'p10-mock', title: 'P10 本機假模型', baseURL: `http://127.0.0.1:${options.port}/v1`, apiKey: UAT_MOCK_KEY,
    models: [{ id: UAT_MODEL, model: UAT_MODEL, modelType: 'chat', temperature: 0, topP: 1, enableStream: false, contextWindow: 32_000 }],
  }]
  for (const key of MODEL_ID_KEYS) store[key] = CHAT_MODEL_KEYS.has(key) ? UAT_MODEL : ''
  for (const key of ['webSearch.enabled', 'webSearch.nativeEnabled', 'webSearch.thirdPartyEnabled', 'webSearch.basicEnabled']) store[key] = false
  Object.assign(store, {
    'webSearch.provider': 'auto', 'webSearch.apiKeys': {}, 'webSearch.apiKey': '',
    workspacePath: options.vaults[0], workspaceHistory: [...options.vaults],
    autoSync: 'disabled', githubAutoSync: 'disabled', giteeAutoSync: 'disabled', gitlabAutoSync: 'disabled', giteaAutoSync: 'disabled',
    autoPullOnOpen: false, autoRecordSyncEnabled: false, autoConversationSyncEnabled: false, autoSettingsSyncEnabled: false,
    autoUpdate: false, autoVectorEnabled: false, currentPage: '/core/main', collectItems: [], openTabs: [], activeFilePath: '', activeTabId: '',
    almanacResearchMapV1: false,
  })
  delete store['editorWorkspaceLayout:main']
  return store
}

function pocPaths() {
  const env = realFixtureEnvironment()
  const appData = path.join(env.appSupport, 'tw.scottchen.NoteGen.research-poc')
  return { appData, root: path.join(appData, 'uat-p10'), store: path.join(appData, 'store.json') }
}

function prepare(port: number) {
  const { appData, root, store } = pocPaths()
  assertResearchFixtureRoot(appData)
  const backup = path.join(root, 'backup', 'store.json.orig')
  if (fs.existsSync(backup)) throw new Error(`已經準備過（${backup} 還在）；先 restore`)
  const original = fs.readFileSync(store, 'utf8')
  writeResearchFixtureFile(appData, path.relative(appData, backup), original)
  const database = researchFixtureTarget(appData, 'uat-p10/backup/note.db.orig')
  fs.copyFileSync(path.join(appData, 'note.db'), database)
  const vaultA = path.join(root, 'vault-a')
  const vaultB = path.join(root, 'vault-b')
  for (const vault of [vaultA, vaultB]) fs.rmSync(researchFixtureTarget(appData, path.relative(appData, vault)), { recursive: true, force: true })
  const fixture = createResearchVaultFixture(vaultA)
  writeResearchFixtureFile(vaultB, '30 筆記/另一個庫的筆記.md', '---\nid: N-20261101-110000-OTHR\n---\n# 另一個庫的筆記\n\n切庫測試用，不是真實資料。\n')
  writeResearchFixtureFile(appData, 'store.json', JSON.stringify(uatStore(JSON.parse(original) as Record<string, unknown>, { port, vaults: [vaultA, vaultB] }), null, 2))
  console.log(JSON.stringify({ backup, vaultA, vaultB, mocPath: fixture.mocPath, notes: fixture.notes.map(note => note.path) }, null, 2))
}

function restore() {
  const { appData, root, store } = pocPaths()
  assertResearchFixtureRoot(appData)
  const backup = path.join(root, 'backup', 'store.json.orig')
  const original = fs.readFileSync(backup, 'utf8')
  fs.writeFileSync(researchFixtureTarget(appData, 'store.json'), original, 'utf8')
  if (fs.readFileSync(store, 'utf8') !== original) throw new Error('還原後內容不同')
  fs.renameSync(backup, `${backup}.restored`)
  console.log('PoC store.json 已還原成 UAT 之前的內容')
}

// vite-node 直接執行時才動手；被測試 import 時不做事。
const [, , command, portText] = process.argv
if (command === 'prepare') prepare(Number(portText))
else if (command === 'restore') restore()
