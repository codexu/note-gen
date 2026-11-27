// ALMNC-96.7（P07 AC2）：askCollectModel 的 signal 一路傳到 HTTP 請求；沒帶 signal 的舊呼叫行為不變。
// 走真的編輯器模型設定與真的 Tauri OpenAI client；只有 invoke（HTTP 邊界）與 Store 是假的。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { askCollectModel } from './ai'

const env = vi.hoisted(() => ({ invoke: vi.fn(), store: new Map<string, unknown>() }))
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'macos' }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: env.invoke,
}))
vi.mock('@tauri-apps/plugin-store', () => {
  const store = {
    get: async (key: string) => env.store.get(key), set: async (key: string, value: unknown) => { env.store.set(key, value) },
    save: async () => {},
  }
  return { Store: { load: async () => store } }
})

// 沒有 App Store storefront 之類的其他原生指令。
const other = (command: string) => command === 'cancel_ai_request' ? true : null
const completion = (content: string) => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })
const requests = () => env.invoke.mock.calls.filter(([command]) => command === 'ai_json_request').map(([, args]) => args.request)

beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  env.invoke.mockReset().mockImplementation(async (command: string) => command === 'ai_json_request' ? completion('回覆') : other(command))
  env.store.clear()
  env.store.set('editorModel', 'editor-model')
  env.store.set('aiModelList', [{ key: 'p', title: '供應者', baseURL: 'https://model.test/v1', apiKey: 'k', models: [{ id: 'editor-model', model: 'writer-1', modelType: 'chat' }] }])
})

describe('askCollectModel', () => {
  it('legacy_collect_calls_without_signal_still_work', async () => {
    await expect(askCollectModel('純文字')).resolves.toBe('回覆')
    await expect(askCollectModel('帶圖', 'data:image/png;base64,AA==')).resolves.toBe('回覆')
    await expect(askCollectModel('背景', undefined, { silent: true })).resolves.toBe('回覆')

    expect(requests().map(request => request.requestId)).toEqual([undefined, undefined, undefined])
    expect(requests()[0]).toMatchObject({
      path: '/chat/completions', method: 'POST', config: { baseUrl: 'https://model.test/v1' },
      body: { model: 'writer-1', temperature: 0.2, messages: [{ role: 'user', content: '純文字' }] },
    })
    expect(requests()[1].body.messages[0].content).toEqual([
      { type: 'text', text: '帶圖' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
    ])
    expect(env.invoke.mock.calls.map(([command]) => command)).not.toContain('cancel_ai_request')
  })

  it('帶 signal 時請求有 requestId，abort 取消的就是那一個請求', async () => {
    let release!: (error: unknown) => void
    env.invoke.mockImplementation(async (command: string) => command === 'ai_json_request'
      ? new Promise((_resolve, reject) => { release = reject })
      : other(command))
    const controller = new AbortController()
    const pending = askCollectModel('問題', undefined, { silent: true, signal: controller.signal })
    const failed = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(requests()).toHaveLength(1))
    const { requestId } = requests()[0]
    expect(requestId).toEqual(expect.any(String))

    controller.abort()
    expect(env.invoke).toHaveBeenCalledWith('cancel_ai_request', { requestId })
    release(new Error('Request was aborted.'))
    await failed
  })

  it('已經取消的 signal 不發出任何請求', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(askCollectModel('問題', undefined, { silent: true, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests()).toEqual([])
  })
})
