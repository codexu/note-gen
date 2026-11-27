#!/usr/bin/env node
// Fork（almanac ALMNC-96.4）：在本 checkout 內建置研究 PoC 的 macOS app bundle。
// 只建置與檢查產物：不安裝到 /Applications、不啟動、不讀寫任何 AppData。
//
//   node scripts/research-map-poc.mjs [--debug] [--check]
//     --debug  建 debug 版（編譯快很多）
//     --check  只檢查合併後的設定，不建置
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 與 research_poc.rs、poc-isolation.ts 一致（poc-isolation.test.ts 交叉比對）。 */
export const RESEARCH_POC_IDENTIFIER = 'tw.scottchen.NoteGen.research-poc'
export const RESEARCH_POC_PRODUCT_NAME = 'Almanac Research PoC'
const OVERLAY = 'src-tauri/tauri.research-poc.conf.json'
const PRODUCTION_SCHEME = 'notegen'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Tauri `--config` 用的 JSON Merge Patch（RFC 7396）：物件遞迴合併、陣列整個取代、null 刪除。
 * @returns {any}
 */
export function mergeTauriConfig(base, patch) {
  if (!isObject(patch)) return structuredClone(patch)
  const merged = isObject(base) ? structuredClone(base) : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key]
    else merged[key] = mergeTauriConfig(merged[key], value)
  }
  return merged
}

/** @returns {string[]} 合併後的設定違反隔離要求的原因；空陣列代表可以建置。 */
export function validatePocConfig(production, overlay) {
  const merged = mergeTauriConfig(production, overlay)
  const errors = []
  if (merged.identifier !== RESEARCH_POC_IDENTIFIER || merged.identifier === production.identifier) {
    errors.push(`identifier 必須是 ${RESEARCH_POC_IDENTIFIER}，目前是 ${merged.identifier}`)
  }
  if (merged.productName !== RESEARCH_POC_PRODUCT_NAME || merged.productName === production.productName) {
    errors.push(`productName 必須是 ${RESEARCH_POC_PRODUCT_NAME}，目前是 ${merged.productName}`)
  }
  if ((merged.plugins?.['deep-link']?.desktop?.schemes ?? []).includes(PRODUCTION_SCHEME)) {
    errors.push(`PoC 不可宣告 ${PRODUCTION_SCHEME} deep-link scheme`)
  }
  if (merged.bundle?.fileAssociations?.length) errors.push('PoC 不可宣告檔案關聯')
  return errors
}

/** @returns {string[]} 建好的 bundle `Info.plist` 違反隔離要求的原因。 */
export function validatePocBundleInfo(info) {
  const errors = []
  if (info.CFBundleIdentifier !== RESEARCH_POC_IDENTIFIER) {
    errors.push(`CFBundleIdentifier 是 ${info.CFBundleIdentifier}`)
  }
  const schemes = (info.CFBundleURLTypes ?? []).flatMap(type => type.CFBundleURLSchemes ?? [])
  if (schemes.includes(PRODUCTION_SCHEME)) errors.push(`bundle 宣告了 ${PRODUCTION_SCHEME} scheme`)
  if (info.CFBundleDocumentTypes?.length) errors.push('bundle 宣告了檔案關聯')
  return errors
}

/** @returns {string[]} 傳給 `pnpm` 的 Tauri 建置參數。 */
export function pocTauriBuildArgs({ debug }) {
  const args = ['tauri', 'build', '--config', OVERLAY, '--bundles', 'app']
  if (debug) return [...args, '--debug']
  // macOS 27.2＋Rust 1.88：release 的 strip=symbols 會把 sqlx-macros 這個建置期 proc-macro 弄到無法載入
  // （dyld：mis-aligned LINKEDIT string pool），建置因此失敗。只對它關掉 strip；它不進 App，App 的設定照正式版。
  return [...args, '--', '--config', 'profile.release.package.sqlx-macros.strip="none"']
}

function fail(title, errors) {
  console.error(`${title}\n${errors.map(error => `  - ${error}`).join('\n')}`)
  process.exit(1)
}

function main() {
  const args = process.argv.slice(2)
  const unknown = args.filter(arg => arg !== '--debug' && arg !== '--check')
  if (unknown.length) fail('不認得的參數：', unknown)

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const readJson = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'))
  const configErrors = validatePocConfig(readJson('src-tauri/tauri.conf.json'), readJson(OVERLAY))
  if (configErrors.length) fail('PoC 設定未通過隔離檢查：', configErrors)
  console.log('PoC 設定通過隔離檢查')
  if (args.includes('--check')) return
  if (process.platform !== 'darwin') fail('目前只支援 macOS：', [process.platform])

  const debug = args.includes('--debug')
  const targetDir = path.join(root, 'src-tauri', 'target')
  execFileSync('pnpm', pocTauriBuildArgs({ debug }), { cwd: root, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: targetDir } })

  const bundle = path.join(targetDir, debug ? 'debug' : 'release', 'bundle', 'macos', `${RESEARCH_POC_PRODUCT_NAME}.app`)
  const plist = path.join(bundle, 'Contents', 'Info.plist')
  if (!existsSync(plist)) fail('找不到建好的 bundle：', [bundle])
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }))
  const bundleErrors = validatePocBundleInfo(info)
  if (bundleErrors.length) fail('bundle 未通過隔離檢查：', bundleErrors)
  console.log(`PoC bundle 通過隔離檢查：${bundle}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
