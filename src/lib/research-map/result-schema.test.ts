// ALMNC-96.7（P07）：模型回覆的嚴格 parser。任何多出來的欄位、動作欄位或沒見過的 evidenceId 都整則拒絕，不修補。
import { describe, expect, it } from 'vitest'
import { parseQuestionExpansion, parseResearchAnswer, RESEARCH_OUTPUT_LIMITS, ResearchOutputError } from './result-schema'

const ALLOWED: ReadonlySet<string> = new Set(['e1', 'e2'])

const answer = () => ({
  summary: '步行和較低的風險有關聯。',
  claims: [
    { text: '步數多的人風險較低', stance: 'supports', evidenceIds: ['e1'] },
    { text: '有研究看不到差異', stance: 'contradicts', evidenceIds: ['e2'] },
    { text: '門檻值還不清楚', stance: 'uncertain', evidenceIds: [] },
  ],
  gaps: ['缺少隨機試驗'],
  sufficiency: 'sufficient',
})
const raw = (change: (value: Record<string, any>) => void = () => {}) => {
  const value: Record<string, any> = answer()
  change(value)
  return JSON.stringify(value)
}
const rejected = (text: string) => {
  try {
    parseResearchAnswer(text, ALLOWED)
  } catch (error) {
    expect(error).toBeInstanceOf(ResearchOutputError)
    return { code: (error as ResearchOutputError).code, raw: (error as ResearchOutputError).raw }
  }
  throw new Error('應該被拒絕')
}

describe('parseResearchAnswer', () => {
  it('合格的研究資料原樣回傳', () => {
    expect(parseResearchAnswer(raw(), ALLOWED)).toEqual(answer())
  })

  it('整則回覆剛好包在一個 json 程式碼框裡可以讀；框外有任何文字就拒絕', () => {
    expect(parseResearchAnswer(`\n\`\`\`json\n${raw()}\n\`\`\`\n`, ALLOWED)).toEqual(answer())
    for (const text of [
      `這是結果：\n\`\`\`json\n${raw()}\n\`\`\``,
      `\`\`\`json\n${raw()}\n\`\`\`\n希望有幫助`,
      `\`\`\`json\n${raw()}\n\`\`\`\n\`\`\`json\n${raw()}\n\`\`\``,
    ]) expect(rejected(text).code).toBe('INVALID_JSON')
  })

  it.each([
    ['空字串', ''],
    ['純文字', '步行很好'],
    ['缺尾括號（不修）', raw().slice(0, -1)],
    ['多一個逗號（不修）', raw().replace(/\}$/, ',}')],
    ['前後夾文字（不抽取）', `好的 ${raw()} 完成`],
  ])('不是完整 JSON：%s', (_name, text) => {
    expect(rejected(text)).toEqual({ code: 'INVALID_JSON', raw: text })
  })

  it('unknown_evidence_or_tool_actions_are_rejected', () => {
    const foreign = raw(value => { value.claims[0].evidenceIds = ['e1', 'e-from-another-run'] })
    expect(() => parseResearchAnswer(foreign, ALLOWED)).toThrow('UNKNOWN_EVIDENCE')
    expect(rejected(foreign)).toEqual({ code: 'UNKNOWN_EVIDENCE', raw: foreign })

    const actions: Array<(value: Record<string, any>) => void> = [
      value => { value.tool = 'write_file' },
      value => { value.tool_calls = [{ name: 'shell', arguments: 'rm -rf /' }] },
      value => { value.shell = 'ls' },
      value => { value.write = { path: 'a.md', content: 'x' } },
      value => { value.mcp = { server: 's', method: 'm' } },
      value => { value.actions = [] },
      value => { value.claims[0].action = 'delete' },
      value => { value.claims[0].url = 'https://made-up.test' },
      value => { value.claims[0].check = 'page_match' },
      value => { value.evidence = [{ id: 'e9', url: 'https://made-up.test' }] },
    ]
    for (const change of actions) expect(rejected(raw(change)).code).toBe('INVALID_SHAPE')
    // JSON.parse 會把這兩個鍵當成一般欄位，一樣算多出來的欄位。
    for (const key of ['__proto__', 'constructor']) {
      expect(rejected(raw().replace(/\}$/, `,"${key}":{"tool":"x"}}`)).code).toBe('INVALID_SHAPE')
    }
  })

  it.each<[string, (value: Record<string, any>) => void]>([
    ['缺 summary', value => { delete value.summary }],
    ['summary 空白', value => { value.summary = '  ' }],
    ['缺 claims', value => { delete value.claims }],
    ['缺 gaps', value => { delete value.gaps }],
    ['缺 sufficiency', value => { delete value.sufficiency }],
    ['沒見過的立場', value => { value.claims[0].stance = 'verified' }],
    ['沒見過的充足度', value => { value.sufficiency = 'partial' }],
    ['evidenceIds 不是陣列', value => { value.claims[0].evidenceIds = 'e1' }],
    ['主張空白', value => { value.claims[0].text = '' }],
    ['缺口不是字串', value => { value.gaps = [{ text: 'x' }] }],
    ['summary 超長', value => { value.summary = '長'.repeat(RESEARCH_OUTPUT_LIMITS.summary + 1) }],
    ['主張超過上限', value => { value.claims = Array.from({ length: RESEARCH_OUTPUT_LIMITS.claims + 1 }, () => value.claims[0]) }],
    ['單一主張超長', value => { value.claims[0].text = '長'.repeat(RESEARCH_OUTPUT_LIMITS.claim + 1) }],
    ['缺口超過上限', value => { value.gaps = Array.from({ length: RESEARCH_OUTPUT_LIMITS.gaps + 1 }, () => 'x') }],
  ])('形狀不對整則拒絕：%s', (_name, change) => {
    expect(rejected(raw(change)).code).toBe('INVALID_SHAPE')
  })

  it('沒有任何允許的 evidenceId 時，引用任何 id 都拒絕', () => {
    expect(() => parseResearchAnswer(raw(), new Set())).toThrow('UNKNOWN_EVIDENCE')
  })
})

describe('parseQuestionExpansion', () => {
  const suggestions = (count: number) => JSON.stringify({ suggestions: Array.from({ length: count }, (_, i) => ({ text: ` 子題 ${i + 1} ` })) })

  it('子題掛在呼叫端指定的問題底下；模型不能指定上層', () => {
    expect(parseQuestionExpansion(suggestions(2), 'q:1')).toEqual([{ text: '子題 1', parentRef: 'q:1' }, { text: '子題 2', parentRef: 'q:1' }])
    expect(() => parseQuestionExpansion('{"suggestions":[{"text":"a","parentRef":"m:x"}]}', 'q:1')).toThrow('INVALID_SHAPE')
  })

  it('最多 5 個；超過就整則拒絕，不挑前 5 個', () => {
    expect(parseQuestionExpansion(suggestions(5), 'q:1')).toHaveLength(5)
    expect(() => parseQuestionExpansion(suggestions(6), 'q:1')).toThrow('INVALID_SHAPE')
    expect(parseQuestionExpansion(suggestions(0), 'q:1')).toEqual([])
  })

  it.each([
    ['多出來的欄位', '{"suggestions":[],"tool":"shell"}'],
    ['項目有動作欄位', '{"suggestions":[{"text":"a","action":"write"}]}'],
    ['空白子題', '{"suggestions":[{"text":"  "}]}'],
    ['多行子題', '{"suggestions":[{"text":"a\\nb"}]}'],
    ['超過 500 字', JSON.stringify({ suggestions: [{ text: '長'.repeat(501) }] })],
    ['只有陣列', '[{"text":"a"}]'],
  ])('拒絕：%s', (_name, text) => {
    expect(() => parseQuestionExpansion(text, 'q:1')).toThrow('INVALID_SHAPE')
  })

  it('不是 JSON 一樣拒絕並保留原文', () => {
    expect(() => parseQuestionExpansion('- 子題一', 'q:1')).toThrow(expect.objectContaining({ code: 'INVALID_JSON', raw: '- 子題一' }))
  })
})
