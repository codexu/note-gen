// ALMNC-96.3（P03）：研究圖三語系的鍵必須一致。
import { describe, expect, it } from 'vitest'
import en from '../../../messages/en.json'
import zh from '../../../messages/zh.json'
import zhTW from '../../../messages/zh-TW.json'

function keys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix]
  return Object.entries(value).flatMap(([key, child]) => keys(child, prefix ? `${prefix}.${key}` : key)).sort()
}

describe('researchMap 訊息', () => {
  it.each([['en', en], ['zh', zh]])('%s 和 zh-TW 的鍵一致', (_locale, messages) => {
    expect(keys(messages.researchMap)).toEqual(keys(zhTW.researchMap))
  })
})

// ALMNC-96.10（P10 AC4）：VAM 動到的命名空間三語系鍵與插值變數一致。
type Messages = Record<string, unknown>
const leaves = (value: unknown, prefix = ''): Array<[string, string]> => typeof value !== 'object' || value === null
  ? [[prefix, String(value)]]
  : Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key))
const at = (messages: Messages, path: string) => path.split('.').reduce<unknown>((node, key) => (node as Messages)[key], messages)
/** ICU 變數名稱（`{count, plural, …}` 只取 count）。 */
const variables = (text: string) => [...new Set([...text.matchAll(/\{\s*([A-Za-z_][\w]*)\s*[,}]/g)].map(match => match[1]))].sort()

describe('classic_and_three_locales_keep_existing_behavior', () => {
  const locales = { en: en as Messages, zh: zh as Messages, 'zh-TW': zhTW as Messages }

  it.each(['researchMap', 'home.needs', 'settings.general', 'settings.webClipper'])('%s：三語系的鍵、插值變數一致，沒有空字串', namespace => {
    const reference = new Map(leaves(at(locales['zh-TW'], namespace)))
    expect(reference.size).toBeGreaterThan(0)
    for (const [locale, messages] of Object.entries(locales)) {
      const entries = new Map(leaves(at(messages, namespace)))
      expect([...entries.keys()].sort(), locale).toEqual([...reference.keys()].sort())
      for (const [key, text] of entries) {
        expect(text.trim(), `${locale} ${key}`).not.toBe('')
        expect(variables(text), `${locale} ${namespace}.${key}`).toEqual(variables(reference.get(key)!))
      }
    }
  })

  // VAM 之前（f613a363）en／zh 就缺 settings.memories.tabs 下的鍵；整份檔案不能多出別的缺口。
  it.each(['en', 'zh'] as const)('%s 整份訊息檔相對 zh-TW 只有既有的 settings.memories.tabs 缺口', locale => {
    const own = new Set(leaves(locales[locale]).map(([key]) => key))
    const reference = leaves(locales['zh-TW']).map(([key]) => key)
    expect(reference.filter(key => !own.has(key) && !key.startsWith('settings.memories.tabs.'))).toEqual([])
    const known = new Set(reference)
    expect([...own].filter(key => !known.has(key))).toEqual([])
  })
})
