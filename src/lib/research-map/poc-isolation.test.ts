// ALMNC-96.4（P04 AC6–AC8＋R6）：研究 PoC 隔離。
// Rust 端的真實 symlink／alias 拒絕由 src-tauri/src/research_poc.rs 的同名 cargo test 驗證。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assertWorkspaceAllowedForBuild, RESEARCH_POC_IDENTIFIER } from './poc-isolation'
import {
  mergeTauriConfig,
  pocTauriBuildArgs,
  RESEARCH_POC_IDENTIFIER as SCRIPT_POC_IDENTIFIER,
  validatePocBundleInfo,
  validatePocConfig,
} from '../../../scripts/research-map-poc.mjs'
import useShortcutStore from '@/stores/shortcut'
import useSettingStore from '@/stores/setting'

const PRODUCTION_IDENTIFIER = 'tw.scottchen.NoteGen'

const tauri = vi.hoisted(() => ({
  getIdentifier: vi.fn<() => Promise<string>>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  register: vi.fn(async () => {}),
  unregister: vi.fn(async () => {}),
  isRegistered: vi.fn(async () => false),
  enableAutostart: vi.fn(async () => {}),
  storeLoad: vi.fn(),
  stored: new Map<string, unknown>(),
}))

vi.mock('@tauri-apps/api/app', () => ({ getIdentifier: tauri.getIdentifier }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: tauri.invoke,
}))
vi.mock('@tauri-apps/plugin-global-shortcut', () => ({
  register: tauri.register,
  unregister: tauri.unregister,
  isRegistered: tauri.isRegistered,
}))
vi.mock('@tauri-apps/plugin-autostart', () => ({
  enable: tauri.enableAutostart,
  disable: vi.fn(),
  isEnabled: vi.fn(async () => false),
}))
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: tauri.storeLoad } }))

const readRepoJson = (file: string) => JSON.parse(readFileSync(path.resolve(__dirname, '../../..', file), 'utf8'))
const readRepoText = (file: string) => readFileSync(path.resolve(__dirname, '../../..', file), 'utf8')

beforeEach(() => {
  vi.clearAllMocks()
  tauri.stored.clear()
  tauri.storeLoad.mockImplementation(async () => ({
    get: async (key: string) => tauri.stored.get(key),
    set: async (key: string, value: unknown) => { tauri.stored.set(key, value) },
    save: async () => {},
  }))
  useShortcutStore.setState({ shortcuts: [], activeShortcuts: [], initialized: false, registrationErrors: {} })
})

describe('poc_bundle_refuses_production_appdata_and_aliases', () => {
  const production = readRepoJson('src-tauri/tauri.conf.json')
  const overlay = readRepoJson('src-tauri/tauri.research-poc.conf.json')

  it('PoC 設定、TS 常數與 Rust 常數是同一個 identifier，且不同於正式版', () => {
    expect(overlay.identifier).toBe(RESEARCH_POC_IDENTIFIER)
    expect(RESEARCH_POC_IDENTIFIER).toBe('tw.scottchen.NoteGen.research-poc')
    expect(production.identifier).toBe(PRODUCTION_IDENTIFIER)
    const rust = readRepoText('src-tauri/src/research_poc.rs')
    expect(rust).toContain(`pub const POC_IDENTIFIER: &str = "${RESEARCH_POC_IDENTIFIER}";`)
    expect(rust).toContain(`pub const PRODUCTION_IDENTIFIER: &str = "${PRODUCTION_IDENTIFIER}";`)
  })

  it('建置前置檢查接受本 repo 的設定', () => {
    expect(validatePocConfig(production, overlay)).toEqual([])
    const merged = mergeTauriConfig(production, overlay)
    expect(merged.productName).toBe('Almanac Research PoC')
    expect(merged.plugins['deep-link'].desktop.schemes).toEqual(['almanac-research-poc'])
    expect(merged.bundle.fileAssociations).toEqual([])
    // 正式設定不被合併動作改到
    expect(production.plugins['deep-link'].desktop.schemes).toEqual(['notegen'])
    expect(production.bundle.fileAssociations).toHaveLength(1)
  })

  it.each([
    ['沿用正式 identifier', { identifier: PRODUCTION_IDENTIFIER }],
    ['沿用正式 productName', { productName: 'Almanac Notes' }],
    ['宣告 notegen scheme', { plugins: { 'deep-link': { desktop: { schemes: ['almanac-research-poc', 'notegen'] } } } }],
    ['沿用正式檔案關聯', { bundle: { fileAssociations: [{ ext: ['md'] }] } }],
  ])('建置前置檢查拒絕：%s', (_name, change) => {
    expect(validatePocConfig(production, mergeTauriConfig(overlay, change))).not.toEqual([])
  })

  it('建置指令只帶 PoC overlay；release 另外只讓 sqlx-macros 不 strip，其他建置設定照正式版', () => {
    const base = ['tauri', 'build', '--config', 'src-tauri/tauri.research-poc.conf.json', '--bundles', 'app']

    // macOS 27.2 上 strip=symbols 會把這個建置期 proc-macro 弄到無法載入（mis-aligned LINKEDIT）。
    expect(pocTauriBuildArgs({ debug: false })).toEqual([...base, '--', '--config', 'profile.release.package.sqlx-macros.strip="none"'])
    expect(pocTauriBuildArgs({ debug: true })).toEqual([...base, '--debug'])
    // 正式版的 Cargo profile 不改
    expect(readRepoText('src-tauri/Cargo.toml')).toContain('strip = "symbols"')
    expect(readRepoText('src-tauri/Cargo.toml')).not.toContain('profile.release.package')
  })

  it('建好的 bundle Info.plist 檢查：拒絕正式 identifier、notegen scheme 與檔案關聯', () => {
    const good = {
      CFBundleIdentifier: RESEARCH_POC_IDENTIFIER,
      CFBundleURLTypes: [{ CFBundleURLSchemes: ['almanac-research-poc'] }],
    }
    expect(validatePocBundleInfo(good)).toEqual([])
    expect(validatePocBundleInfo({ ...good, CFBundleIdentifier: PRODUCTION_IDENTIFIER })).toHaveLength(1)
    expect(validatePocBundleInfo({ ...good, CFBundleURLTypes: [{ CFBundleURLSchemes: ['notegen'] }] })).toHaveLength(1)
    expect(validatePocBundleInfo({ ...good, CFBundleDocumentTypes: [{}] })).toHaveLength(1)
    expect(SCRIPT_POC_IDENTIFIER).toBe(RESEARCH_POC_IDENTIFIER)
  })

  it('PoC 執行中改選工作區時交給 Rust 比對；拒絕就不寫任何設定', async () => {
    tauri.getIdentifier.mockResolvedValue(RESEARCH_POC_IDENTIFIER)
    tauri.invoke.mockRejectedValue('工作區與正式版資料重疊')

    await expect(useSettingStore.getState().setWorkspacePath('/Users/me/ProductionVault'))
      .rejects.toBe('工作區與正式版資料重疊')

    expect(tauri.invoke).toHaveBeenCalledWith('assert_research_poc_workspace', { path: '/Users/me/ProductionVault' })
    expect(tauri.storeLoad).not.toHaveBeenCalled()
    expect(tauri.stored.size).toBe(0)
  })

  it.each([
    ['讀 identifier 失敗', () => tauri.getIdentifier.mockRejectedValue(new Error('ipc unavailable'))],
    ['identifier 是空字串', () => tauri.getIdentifier.mockResolvedValue('')],
  ])('workspace_guard_asks_rust_when_the_build_is_unknown：%s', async (_name, arrange) => {
    arrange()
    tauri.invoke.mockRejectedValue('RESEARCH_POC_ISOLATION: 工作區與正式版資料重疊')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(useSettingStore.getState().setWorkspacePath('/Users/me/ProductionVault'))
      .rejects.toBe('RESEARCH_POC_ISOLATION: 工作區與正式版資料重疊')

    expect(tauri.invoke).toHaveBeenCalledWith('assert_research_poc_workspace', { path: '/Users/me/ProductionVault' })
    expect(tauri.storeLoad).not.toHaveBeenCalled()
    expect(tauri.stored.size).toBe(0)
    error.mockRestore()
  })

  it('讀不到 identifier 時由 Rust 放行才放行（正式版的 Rust 直接回 Ok）', async () => {
    tauri.getIdentifier.mockRejectedValue(new Error('ipc unavailable'))
    tauri.invoke.mockResolvedValue(undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(assertWorkspaceAllowedForBuild('/Users/me/Vault')).resolves.toBeUndefined()

    expect(tauri.invoke).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it('正式版改選工作區不呼叫 PoC 指令', async () => {
    tauri.getIdentifier.mockResolvedValue(PRODUCTION_IDENTIFIER)

    await assertWorkspaceAllowedForBuild('/Users/me/Vault')

    expect(tauri.invoke).not.toHaveBeenCalled()
  })
})

describe('poc_bootstrap_skips_shortcuts_and_autostart_registration', () => {
  it('PoC 啟動不呼叫 register，也不碰其他全域快捷鍵或 autostart API', async () => {
    tauri.getIdentifier.mockResolvedValue(RESEARCH_POC_IDENTIFIER)

    await useShortcutStore.getState().initShortcut()

    expect(tauri.register).not.toHaveBeenCalled()
    expect(tauri.unregister).not.toHaveBeenCalled()
    expect(tauri.isRegistered).not.toHaveBeenCalled()
    expect(tauri.enableAutostart).not.toHaveBeenCalled()
    expect(useShortcutStore.getState().initialized).toBe(true)
    expect(useShortcutStore.getState().activeShortcuts).toEqual([])
    expect(useShortcutStore.getState().shortcuts).toHaveLength(3)
  })

  it('PoC 在設定頁改快捷鍵也不呼叫 register', async () => {
    tauri.getIdentifier.mockResolvedValue(RESEARCH_POC_IDENTIFIER)
    await useShortcutStore.getState().initShortcut()

    await expect(useShortcutStore.getState().setShortcut('openWindow', 'CommandOrControl+Shift+K'))
      .rejects.toMatchObject({ code: 'registrationFailed' })

    expect(tauri.register).not.toHaveBeenCalled()
  })

  it('取得 identifier 之前不呼叫 register；確認是正式版後才照原流程註冊', async () => {
    let resolveIdentifier!: (identifier: string) => void
    tauri.getIdentifier.mockReturnValue(new Promise(resolve => { resolveIdentifier = resolve }))

    const initializing = useShortcutStore.getState().initShortcut()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tauri.getIdentifier).toHaveBeenCalled()
    expect(tauri.register).not.toHaveBeenCalled()
    expect(tauri.isRegistered).not.toHaveBeenCalled()

    resolveIdentifier(PRODUCTION_IDENTIFIER)
    await initializing

    expect(tauri.register).toHaveBeenCalledTimes(3)
    expect(useShortcutStore.getState().activeShortcuts).toHaveLength(3)
  })

  it('讀不到 identifier 時不註冊', async () => {
    tauri.getIdentifier.mockRejectedValue(new Error('ipc unavailable'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await useShortcutStore.getState().initShortcut()

    expect(tauri.register).not.toHaveBeenCalled()
    expect(tauri.isRegistered).not.toHaveBeenCalled()
    error.mockRestore()
  })
})
