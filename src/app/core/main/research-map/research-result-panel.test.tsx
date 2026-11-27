// ALMNC-96.7（P07）：研究結果面板。純呈現：支持／反對／未知與引用、各種沒有結果的狀態、部分證據與本機診斷。
import { describe, expect, it, vi } from 'vitest'
import { renderV3, screen, within } from '@/test/render-v3'
import type { ResearchDiagnostic, ResearchEvidence, ResearchRun, ResearchStatus } from '@/lib/research-map/types'
import { ResearchResultPanel } from './research-result-panel'

const evidence = (id: string, check: ResearchEvidence['check'], title: string, quote: string): ResearchEvidence =>
  ({ id, runId: 'r1', versionHash: 'v', title, quote, checkedAt: 1, check })
const EVIDENCE = [
  evidence('e-note', 'selected_note', '步行筆記', '每天走八千步'),
  { ...evidence('e-page', 'page_match', '步行研究', '步數越多風險越低'), url: 'https://walk.test/a' },
  { ...evidence('e-meta', 'metadata_only', '被擋的頁面', '只有摘要'), url: 'https://blocked.test/b' },
  { ...evidence('e-bad', 'unverified', '對不上的頁面', '找不到的引文'), url: 'https://other.test/c' },
]

const run = (status: ResearchStatus, over: Partial<ResearchRun> = {}): ResearchRun => ({
  id: 'r1', revision: 1, status, evidenceIds: [], createdAt: 1, updatedAt: 1,
  input: {
    runId: 'r1', requestId: 'q', workspaceId: 'w', scope: { vaultIdentity: 'v' }, nodeId: 'q:1', inputRevision: 0, inputHash: 'h',
    mode: 'selected', intent: 'research', question: '步行有幫助嗎？', materials: [], frozenText: '',
  },
  ...over,
})

const ready = run('ready', {
  answer: {
    summary: '大致有幫助。', sufficiency: 'sufficient', gaps: ['缺少長期追蹤'],
    claims: [
      { text: '步數和風險相關', stance: 'supports', evidenceIds: ['e-note', 'e-page', 'e-page'] },
      { text: '有一份資料看不到差異', stance: 'contradicts', evidenceIds: ['e-meta', 'e-bad'] },
      { text: '門檻不明', stance: 'uncertain', evidenceIds: [] },
    ],
  },
})

const noDiagnostic = async () => null
const panel = (value: ResearchRun, props: Partial<Parameters<typeof ResearchResultPanel>[0]> = {}) =>
  renderV3(<ResearchResultPanel run={value} evidence={EVIDENCE} outdated={false} loadDiagnostic={noDiagnostic} {...props} />)
const region = () => screen.getByRole('region', { name: '研究結果' })
const group = (name: string) => within(region()).getByRole('region', { name })

describe('ResearchResultPanel', () => {
  it('支持、反對、未知分開列出，每則主張列出引用證據與核對等級', () => {
    panel(ready)
    expect(region()).toHaveTextContent('研究完成')
    expect(region()).toHaveTextContent('大致有幫助。')

    const supports = group('支持')
    expect(supports).toHaveTextContent('步數和風險相關')
    const cited = within(within(supports).getByRole('list', { name: '引用證據' })).getAllByRole('listitem')
    // 同一則引用兩次只列一次。
    expect(cited).toHaveLength(2)
    expect(cited[0]).toHaveTextContent('步行筆記')
    expect(cited[0]).toHaveTextContent('每天走八千步')
    expect(cited[0]).toHaveTextContent('你選的筆記內容')
    expect(cited[1]).toHaveTextContent('步數越多風險越低')
    expect(cited[1]).toHaveTextContent('引文出現在擷取到的頁面（不代表主張成立）')
    expect(cited[1]).toHaveTextContent('https://walk.test/a')

    const contradicts = group('反對')
    expect(contradicts).toHaveTextContent('只有搜尋摘要，沒有取得頁面內容')
    expect(contradicts).toHaveTextContent('引文和擷取到的頁面對不上')

    expect(group('未知')).toHaveTextContent('門檻不明')
    expect(group('未知')).toHaveTextContent('沒有引用任何證據')
    expect(group('仍缺什麼')).toHaveTextContent('缺少長期追蹤')
    // page_match 也不能寫成查證過。
    expect(region()).not.toHaveTextContent(/已查證|查證通過/)
  })

  it('沒有某一類主張時照樣顯示分組並說明', () => {
    panel(run('ready', { answer: { summary: 's', claims: [], gaps: [], sufficiency: 'sufficient' } }), { evidence: [] })
    for (const name of ['支持', '反對', '未知']) expect(group(name)).toHaveTextContent('沒有這一類的主張')
    expect(region()).toHaveTextContent('這次沒有任何證據')
  })

  it('insufficient_and_unavailable_render_different_messages', () => {
    const messages = new Map<string, string>()
    const states: Array<[string, ResearchRun]> = [
      ['insufficient', run('insufficient', { answer: { summary: '看不出來', claims: [], gaps: ['沒有研究'], sufficiency: 'insufficient' } })],
      ['unavailable', run('unavailable', { stopReason: 'no-usable-sources' })],
      ['model-error', run('failed', { stopReason: 'model-error' })],
      ['invalid-output', run('failed', { stopReason: 'invalid-output' })],
      ['cancelled', run('cancelled', { stopReason: 'cancelled' })],
      ['stale', run('stale', { stopReason: 'stale-input' })],
      ['interrupted', run('interrupted')],
    ]
    for (const [name, value] of states) {
      const view = panel(value, { evidence: [] })
      messages.set(name, within(region()).getByRole('status').textContent!)
      view.unmount()
    }
    expect(new Set(messages.values()).size).toBe(states.length)
    expect(messages.get('insufficient')).toContain('資料不足')
    expect(messages.get('unavailable')).toContain('不可用')
    expect(messages.get('unavailable')).not.toContain('資料不足')
    expect(messages.get('unavailable')).not.toContain('模型錯誤')
    expect(messages.get('model-error')).toContain('模型錯誤')
    expect(messages.get('invalid-output')).toContain('模型錯誤')
    expect(messages.get('invalid-output')).toContain('沒有自動修復或重跑')
    expect(messages.get('cancelled')).toContain('已取消')
    expect(messages.get('stale')).toContain('已過期')
  })

  it.each([
    ['unavailable', 'no-search-capability', '主模型不能網搜'],
    ['unavailable', 'search-failed', '搜尋服務沒有回應'],
    ['unavailable', 'no-results', '沒有找到任何可用結果'],
    ['unavailable', 'model-unavailable', '沒有設定編輯器模型'],
    ['failed', 'timeout', '120 秒'],
    ['failed', 'input-too-large', '沒有呼叫模型'],
    ['failed', 'start:budget-exhausted', '次數已用完'],
    ['failed', 'start:start-failed', '研究沒有開始'],
    ['failed', 'run-error', '研究失敗'],
    ['unavailable', 'something-new', '來源不可用'],
  ] as const)('%s／%s 有自己的說明', (status, stopReason, text) => {
    panel(run(status, { stopReason }), { evidence: [] })
    expect(within(region()).getByRole('status')).toHaveTextContent(text)
  })

  it('沒有結果時仍列出收集到的部分證據與沒拿到內容的來源，不寫成查證過', () => {
    panel(run('failed', { stopReason: 'model-error', sourceFailures: [{ url: 'https://down.test/x', stage: 'capture', code: 'network' }] }))
    const collected = group('收集到的部分證據')
    expect(within(collected).getAllByRole('listitem')).toHaveLength(EVIDENCE.length)
    expect(region()).toHaveTextContent('有 1 個來源沒有取得內容')
    expect(within(region()).getByRole('list', { name: '沒取得內容的來源' })).toHaveTextContent('https://down.test/x')
    expect(within(region()).queryByRole('region', { name: '支持' })).not.toBeInTheDocument()
    expect(region()).not.toHaveTextContent(/已查證|查證通過/)
  })

  it('部分來源失敗但有結果：兩者都看得到', () => {
    panel({ ...ready, sourceFailures: [{ url: 'https://down.test/x', stage: 'capture', code: 'network' }] })
    expect(region()).toHaveTextContent('有 1 個來源沒有取得內容')
    expect(group('支持')).toBeInTheDocument()
    expect(region()).not.toHaveTextContent(/已查證|查證通過/)
  })

  it('實際用的回答模型與搜尋供應者寫在結果上；沒記到就不寫角色模型之類的資訊', () => {
    const view = panel({ ...ready, provenance: { answerModel: { provider: '供應者甲', model: 'writer-1' }, searchProvider: 'tavily' } })
    expect(region()).toHaveTextContent('回答模型：供應者甲／writer-1')
    expect(region()).toHaveTextContent('實際回應的搜尋供應者：tavily')
    view.unmount()
    panel(ready)
    expect(region()).not.toHaveTextContent('回答模型')
    expect(region()).not.toHaveTextContent('角色')
  })

  it('研究之後問題或材料改過：標明這份結果針對舊版本', () => {
    panel(ready, { outdated: true })
    expect(region()).toHaveTextContent('針對的是舊版本')
  })

  it('模型回覆裡的 HTML 與遠端圖片只當文字', () => {
    const hostile = '<img src="https://track.test/p.png"><script>alert(1)</script> ![x](https://track.test/q.png) [連結](javascript:alert(1))'
    panel(run('ready', { answer: { summary: hostile, claims: [{ text: hostile, stance: 'supports', evidenceIds: ['e-x'] }], gaps: [], sufficiency: 'sufficient' } }), {
      evidence: [evidence('e-x', 'page_match', hostile, hostile)],
    })
    expect(region()).toHaveTextContent('<script>alert(1)</script>')
    expect(within(region()).queryByRole('img')).not.toBeInTheDocument()
    expect(within(region()).queryByRole('link')).not.toBeInTheDocument()
  })

  it('不合格的回覆：按下去才讀本機診斷，並標明不是研究結果', async () => {
    const diagnostic: ResearchDiagnostic = { id: 'r1', kind: 'answer', code: 'INVALID_SHAPE', raw: '{"tool":"shell"}', createdAt: 1 }
    const loadDiagnostic = vi.fn(async () => diagnostic)
    const { user } = panel(run('failed', { stopReason: 'invalid-output' }), { evidence: [], loadDiagnostic })
    expect(region()).not.toHaveTextContent('shell')
    expect(loadDiagnostic).not.toHaveBeenCalled()
    await user.click(within(region()).getByRole('button', { name: '查看模型原始輸出（本機診斷）' }))
    expect(await within(region()).findByRole('region', { name: '模型原始輸出（本機診斷，不是研究結果）' })).toHaveTextContent('{"tool":"shell"}')
    expect(region()).toHaveTextContent('不會匯出')
  })

  it('讀不到診斷時說明；其他狀態沒有診斷按鈕', async () => {
    const { user, unmount } = panel(run('failed', { stopReason: 'invalid-output' }), { evidence: [] })
    await user.click(screen.getByRole('button', { name: '查看模型原始輸出（本機診斷）' }))
    expect(await screen.findByText('沒有保存原始輸出。')).toBeInTheDocument()
    unmount()
    panel(run('failed', { stopReason: 'model-error' }))
    expect(screen.queryByRole('button', { name: '查看模型原始輸出（本機診斷）' })).not.toBeInTheDocument()
  })
})
