import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateLivePage } from './generate'
import { validateLivePage } from './program'

const { getAISettings, create } = vi.hoisted(() => ({
  getAISettings: vi.fn(),
  create: vi.fn(),
}))
vi.mock('@/lib/ai/utils', () => ({
  getAISettings,
  createOpenAIClient: async () => ({ chat: { completions: { create } } }),
  withFastAiRequestOptions: (params: unknown) => params,
}))

describe('Live Page generation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getAISettings.mockResolvedValue({ model: 'test-model', baseURL: 'http://localhost:8080/v1' })
  })

  it.each([
    'root = Page([NumberCard("筆記", 7)])',
    'root = Page([TodoList("待辦", ["閱讀"])])',
    'root = Page([QuestionCard("時段", ["早", "中", "晚"])])',
  ])('沿用主要模型逐段串流、回傳用量且輸出可解析 %s', async source => {
    create.mockImplementation(async function* () {
      yield { choices: [{ delta: { content: source.slice(0, 20) } }] }
      yield { choices: [{ delta: { content: source.slice(20) } }] }
      yield { choices: [], usage: { prompt_tokens: 300, completion_tokens: 24 } }
    })
    const onUpdate = vi.fn()
    const result = await generateLivePage('給我一張卡', onUpdate, new AbortController().signal)
    expect(onUpdate.mock.calls).toEqual([[source.slice(0, 20)], [source]])
    expect(result).toEqual({ source, usage: { input: 300, output: 24 } })
    expect(validateLivePage(source)).toBeNull()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      model: 'test-model', stream: true,
      messages: [
        { role: 'system', content: expect.stringContaining('openNoteTasks') },
        { role: 'user', content: '給我一張卡' },
      ],
    }), expect.anything())
  })

  it('未設定模型時保留手動模式，沒有網路呼叫', async () => {
    getAISettings.mockResolvedValue(undefined)
    expect(await generateLivePage('一張卡', vi.fn(), new AbortController().signal)).toBeNull()
    expect(create).not.toHaveBeenCalled()
  })
})
