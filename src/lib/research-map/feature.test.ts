// ALMNC-96.3（P03）：研究圖可用性與實驗旗標。
import { describe, expect, it } from 'vitest'
import { shouldExcludeFromSync } from '@/config/sync-exclusions'
import { isResearchMapAvailable, type ResearchMapEnvironment } from './feature'

const ready: ResearchMapEnvironment = { uiMode: 'v3', isTauri: true, isMobile: false, flag: true }

describe('isResearchMapAvailable', () => {
  it('只有 V3＋桌面 Tauri＋旗標開啟時可用', () => {
    expect(isResearchMapAvailable(ready)).toBe(true)
  })

  it.each([
    ['classic', { uiMode: 'classic' as const }],
    ['純瀏覽器', { isTauri: false }],
    ['行動裝置', { isMobile: true }],
    ['旗標關閉', { flag: false }],
  ])('%s 不可用', (_name, change) => {
    expect(isResearchMapAvailable({ ...ready, ...change })).toBe(false)
  })

  it.each([undefined, null, 'true', 'false', 1, {}])('旗標只認 true：%j 視為關閉', flag => {
    expect(isResearchMapAvailable({ ...ready, flag })).toBe(false)
  })
})

describe('almanacResearchMapV1 同步排除', () => {
  it('不論是否排除敏感設定，旗標都不跟著同步', () => {
    expect(shouldExcludeFromSync('almanacResearchMapV1')).toBe(true)
    expect(shouldExcludeFromSync('almanacResearchMapV1', { excludeSensitiveConfig: false })).toBe(true)
  })
})
