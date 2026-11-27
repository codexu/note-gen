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
