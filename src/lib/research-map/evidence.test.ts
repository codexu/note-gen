// ALMNC-96.5（P05）：證據的網址身分、引文分級與建立。純函式。
import { describe, expect, it } from 'vitest'
import { hashText } from '@/lib/ops/version'
import {
  buildNoteEvidence, buildWebEvidence, canonicalEvidenceUrl, EVIDENCE_LIMITS, firstCharacters, verifyResearchQuote,
  type CapturedContent,
} from './evidence'

const URL_A = 'https://example.test/a'
const SNIPPET = '摘要：研究顯示每天步行三十分鐘與較低風險相關。'
const BODY = '正文開頭。研究者追蹤了兩千人，\n發現步行與風險之間只有相關，沒有因果證據。'

const content = (over: Partial<CapturedContent> = {}): CapturedContent => ({ url: URL_A, title: '搜尋結果標題', snippet: SNIPPET, ...over })
const page = (status: NonNullable<CapturedContent['page']>['status'], text = BODY) => ({ status, title: '頁面標題', text })
const allowed = (...items: CapturedContent[]) => new Map(items.map(item => [item.url, item]))

describe('canonicalEvidenceUrl', () => {
  it('去掉 fragment、正規化 host 與預設 port，保留 query 與順序', () => {
    expect(canonicalEvidenceUrl('HTTPS://Example.TEST:443/Path?b=2&a=1&utm_source=x#section'))
      .toBe('https://example.test/Path?b=2&a=1&utm_source=x')
    expect(canonicalEvidenceUrl('http://example.test.:80/a')).toBe('http://example.test/a')
    expect(canonicalEvidenceUrl('https://example.test:8443/a#')).toBe('https://example.test:8443/a')
    expect(canonicalEvidenceUrl('  https://example.test  ')).toBe('https://example.test/')
  })
  it.each([
    'ftp://example.test/a', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,x',
    'https://user@example.test/a', 'https://user:secret@example.test/a', 'example.test/a', '',
  ])('拒絕 %j', value => {
    expect(canonicalEvidenceUrl(value)).toBeNull()
  })
})

describe('verifyResearchQuote', () => {
  it('quote_from_search_snippet_is_not_page_match', () => {
    const snippetCandidate = { url: URL_A, quote: '每天步行三十分鐘與較低風險相關' }
    const metadataOnlyPage = content({ page: page('metadata-only', '') })
    expect(verifyResearchQuote(snippetCandidate, metadataOnlyPage).level).toBe('metadata_only')
    // 沒擷取、被擋、失敗：摘要字串吻合也不升級；就算被擋頁面的內文裡有同一句也一樣。
    expect(verifyResearchQuote(snippetCandidate, content()).level).toBe('metadata_only')
    for (const status of ['blocked', 'failed', 'metadata-only'] as const) {
      expect(verifyResearchQuote(snippetCandidate, content({ page: page(status, SNIPPET) })).level).toBe('metadata_only')
    }
    // 擷取成功但正文是空的，等於沒拿到正文。
    expect(verifyResearchQuote(snippetCandidate, content({ page: page('success', '  \n ') })).level).toBe('metadata_only')
    // 正文拿到了、但這句只在摘要裡：對不上。
    expect(verifyResearchQuote(snippetCandidate, content({ page: page('success') })).level).toBe('unverified')

    // 證據層級也一樣：只靠摘要建出來的證據不是 page_match，版本雜湊是摘要的。
    expect(buildWebEvidence('run', { url: URL_A, quote: SNIPPET }, allowed(metadataOnlyPage), 5)).toMatchObject(
      { check: 'metadata_only', quote: SNIPPET, versionHash: hashText(SNIPPET), title: '搜尋結果標題' })
  })

  it('正文裡找得到的引文是 page_match（partial 也是），比對只忽略空白差異', () => {
    for (const status of ['success', 'partial'] as const) {
      expect(verifyResearchQuote({ url: URL_A, quote: '研究者追蹤了兩千人， 發現步行' }, content({ page: page(status) })).level).toBe('page_match')
    }
    expect(verifyResearchQuote({ url: `${URL_A}#part`, quote: '沒有因果證據' }, content({ page: page('success') })).level).toBe('page_match')
    // 改一個字就不吻合。
    expect(verifyResearchQuote({ url: URL_A, quote: '有因果證據。研究' }, content({ page: page('success') })).level).toBe('unverified')
  })

  it('引文吻合只回報「吻合」，不產生立場或充分性', () => {
    // 正文明說沒有因果證據，節錄「因果證據」仍然吻合：吻合不代表主張成立。
    const check = verifyResearchQuote({ url: URL_A, quote: '因果證據' }, content({ page: page('success') }))
    expect(check).toEqual({ level: 'page_match' })
    const evidence = buildWebEvidence('run', { url: URL_A, quote: '因果證據' }, allowed(content({ page: page('success') })), 5)!
    expect(Object.keys(evidence).sort()).toEqual(['check', 'checkedAt', 'id', 'quote', 'runId', 'title', 'url', 'versionHash'])
  })

  it('空引文與不是這一頁的網址一律拒絕', () => {
    expect(verifyResearchQuote({ url: URL_A, quote: ' \n\t' }, content({ page: page('success') }))).toEqual({ level: 'rejected', reason: 'empty-quote' })
    expect(verifyResearchQuote({ url: 'https://example.test/other', quote: '正文開頭' }, content({ page: page('success') })))
      .toEqual({ level: 'rejected', reason: 'unknown-url' })
  })
})

describe('buildWebEvidence', () => {
  const registry = allowed(content({ page: page('success') }))

  it('model_supplied_unknown_url_cannot_become_evidence', () => {
    for (const url of [
      'https://evil.test/a', 'https://example.test/a?x=1', 'https://example.test/A', 'http://example.test/a',
      'https://example.test.evil.test/a', 'https://user@example.test/a', 'javascript:alert(1)', 'not a url', '',
    ]) {
      // 引文抄得一字不差也沒用：網址不在本次允許集合就不建。
      expect(buildWebEvidence('run', { url, quote: '正文開頭' }, registry, 5), url).toBeNull()
    }
    expect(buildWebEvidence('run', { url: URL_A, quote: '正文開頭' }, new Map(), 5)).toBeNull()
    // 只差 fragment／大小寫 host／預設 port 的是同一個身分。
    expect(buildWebEvidence('run', { url: 'HTTPS://EXAMPLE.test:443/a#x', quote: '正文開頭' }, registry, 5))
      .toMatchObject({ url: URL_A, check: 'page_match' })
  })

  it('id＝hash(runId, 正規化網址, 版本)；版本是擷取正文的雜湊', () => {
    const evidence = buildWebEvidence('run', { url: URL_A, quote: '正文開頭' }, registry, 5)!
    expect(evidence).toEqual({
      id: hashText(JSON.stringify(['run', URL_A, hashText(BODY)])), runId: 'run', url: URL_A, versionHash: hashText(BODY),
      title: '頁面標題', quote: '正文開頭', checkedAt: 5, check: 'page_match',
    })
    const changed = allowed(content({ page: page('success', `${BODY}更新`) }))
    const next = buildWebEvidence('run', { url: URL_A, quote: '正文開頭' }, changed, 9)!
    expect(next.versionHash).not.toBe(evidence.versionHash)
    expect(next.id).not.toBe(evidence.id)
    expect(buildWebEvidence('other-run', { url: URL_A, quote: '正文開頭' }, registry, 5)!.id).not.toBe(evidence.id)
  })

  it('沒拿到正文又沒有摘要就不建證據', () => {
    const bare = allowed(content({ snippet: undefined, page: page('blocked', '') }))
    expect(buildWebEvidence('run', { url: URL_A, quote: '任何文字' }, bare, 5)).toBeNull()
  })

  it('頁面沒有標題時用搜尋結果的標題', () => {
    const untitled = allowed(content({ page: { status: 'success', title: '', text: BODY } }))
    expect(buildWebEvidence('run', { url: URL_A, quote: '正文開頭' }, untitled, 5)!.title).toBe('搜尋結果標題')
  })
})

describe('buildNoteEvidence', () => {
  const material = { ref: 'n:N-20261127-000000-CCCC', kind: 'note' as const, versionHash: 'v-note', excerpt: `筆記名稱\n\n${'長'.repeat(6_000)}` }

  it('明確選取的筆記是 selected_note：引文就是凍結要傳送的內文，不截短', () => {
    expect(buildNoteEvidence('run', material, 7)).toEqual({
      id: hashText(JSON.stringify(['run', material.ref, 'v-note'])), runId: 'run', noteId: 'N-20261127-000000-CCCC',
      versionHash: 'v-note', title: '筆記名稱', quote: material.excerpt, checkedAt: 7, check: 'selected_note',
    })
  })

  it.each([
    ['source 材料', { ...material, kind: 'source' as const }],
    ['沒有節錄', { ...material, excerpt: undefined }],
    ['空節錄', { ...material, excerpt: '' }],
    ['ref 不是筆記', { ...material, ref: 'S-20261127-000000-EEEE' }],
    ['ref 沒有編號', { ...material, ref: 'n:' }],
    ['沒有版本', { ...material, versionHash: '' }],
  ])('%s 不建證據', (_label, bad) => {
    expect(buildNoteEvidence('run', bad, 7)).toBeNull()
  })
})

describe('firstCharacters', () => {
  it('以字元計，不切開代理對', () => {
    expect(firstCharacters('😀😀😀', 2)).toBe('😀😀')
    expect(firstCharacters('abc', 5)).toBe('abc')
    expect(EVIDENCE_LIMITS).toEqual({ pageExcerptCharacters: 4_000, snippetCharacters: 1_200 })
  })
})
