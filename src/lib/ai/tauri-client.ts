import { Channel, invoke } from '@tauri-apps/api/core'
import { fetch as httpFetch } from '@tauri-apps/plugin-http'
import type OpenAI from 'openai'
import type { ModelsPage } from 'openai/resources/models'
import { Store } from '@tauri-apps/plugin-store'
import type { AiConfig, ReasoningEffort } from '@/app/core/setting/config'
import { createSponsoredUsageRecorder, reserveSponsoredRequest } from './sponsored-model-limits'
import { getMiniMaxRoute, isAlwaysThinkingMiniMaxModel, MINIMAX_REASONING_EFFORTS } from './minimax'

type JsonValue = Record<string, unknown>

export interface AiRequestConfig {
  baseUrl: string
  apiKey?: string
  customHeaders?: Record<string, string>
  proxy?: AiProxyConfig
}

export type AiProxyConfig =
  | { mode: 'direct' }
  | { mode: 'system' }
  | { mode: 'custom'; url: string }

const SUPPORTED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:'])

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

// Only documented IDs on native endpoints are classified; gateways and aliases
// remain unknown. See the model pages linked below before extending this list.
export function getReasoningEfforts(aiConfig?: AiConfig): readonly ReasoningEffort[] | undefined {
  const model = aiConfig?.model?.trim().toLowerCase() || ''
  const hostname = getProviderHostname(aiConfig)
  const matches = (name: string) => model === name
    || (model.startsWith(`${name}-`) && /^\d{4}-\d{2}-\d{2}$/.test(model.slice(name.length + 1)))
  // https://developers.openai.com/api/docs/models/gpt-5.1
  // https://developers.openai.com/api/docs/models/gpt-5.2
  // https://developers.openai.com/api/docs/models/gpt-4.1
  if (hostname === 'api.openai.com') {
    if (matches('gpt-5.1')) return ['none', 'low', 'medium', 'high']
    if (matches('gpt-5.2')) return ['none', 'low', 'medium', 'high', 'xhigh']
    if (matches('gpt-4.1')) return []
  }
  // https://ai.google.dev/gemini-api/docs/openai
  if (hostname === 'generativelanguage.googleapis.com') {
    if (['gemini-2.5-flash', 'gemini-2.5-flash-lite'].includes(model)) {
      return ['none', 'minimal', 'low', 'medium', 'high']
    }
    if (['gemini-2.5-pro', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-3.1-flash-lite-preview'].includes(model)) {
      return ['minimal', 'low', 'medium', 'high']
    }
  }
  // Thinking switches, not discrete effort levels:
  // https://platform.kimi.ai/docs/api/models-overview.md
  // https://platform.minimaxi.com/docs/api-reference/text-chat-openai.md
  if (['api.moonshot.cn', 'api.moonshot.ai'].includes(hostname) && model === 'kimi-k2.6') return ['none']
  const miniMaxRoute = getMiniMaxRoute(aiConfig?.baseURL)
  if (isAlwaysThinkingMiniMaxModel(miniMaxRoute, aiConfig?.model)) return MINIMAX_REASONING_EFFORTS
  if (miniMaxRoute === 'direct') {
    if (model === 'minimax-m3') return ['none']
    if (['minimax-m2', 'minimax-m2.1', 'minimax-m2.5'].includes(model)) return []
  }
  return undefined
}

type ReasoningRequestFields = {
  reasoning_effort?: ReasoningEffort
  reasoning?: Record<string, unknown> & { effort: ReasoningEffort }
  thinking?: { type: 'disabled' }
  enable_thinking?: false
}

export function normalizeReasoningEffort(value: unknown): ReasoningEffort | undefined {
  return value === 'none'
    || value === 'minimal'
    || value === 'low'
    || value === 'medium'
    || value === 'high'
    || value === 'xhigh'
    || value === 'max'
    ? value
    : undefined
}

function getProviderHostname(aiConfig?: AiConfig): string {
  try {
    return new URL(aiConfig?.baseURL || '').hostname.toLowerCase()
  } catch {
    return ''
  }
}

function isProvider(aiConfig: AiConfig | undefined, keys: string[], hostnames: string[]): boolean {
  const providerKey = (aiConfig?.templateKey || aiConfig?.key || '').toLowerCase()
  const hostname = getProviderHostname(aiConfig)
  return keys.includes(providerKey) || hostnames.some(domain => (
    hostname === domain || hostname.endsWith(`.${domain}`)
  ))
}

function isOpenRouterProvider(aiConfig?: AiConfig): boolean {
  return isProvider(aiConfig, ['openrouter'], ['openrouter.ai'])
}

function isDeepSeekProvider(aiConfig?: AiConfig): boolean {
  return isProvider(aiConfig, ['deepseek'], ['api.deepseek.com'])
}

function isMoonshotProvider(aiConfig?: AiConfig): boolean {
  return isProvider(aiConfig, ['kimi', 'moonshot'], ['api.moonshot.cn', 'api.moonshot.ai'])
}

function isMiniMaxProvider(aiConfig?: AiConfig): boolean {
  return getMiniMaxRoute(aiConfig?.baseURL) === 'direct'
}

function isZhipuProvider(aiConfig?: AiConfig): boolean {
  return isProvider(aiConfig, ['bigmodel', 'zhipu'], ['open.bigmodel.cn'])
}

function usesThinkingObjectForDisabledReasoning(aiConfig?: AiConfig): boolean {
  const model = aiConfig?.model?.trim().toLowerCase() || ''

  if (isDeepSeekProvider(aiConfig)) {
    return true
  }

  if (isMoonshotProvider(aiConfig) && /^kimi-k2\.6(?:$|[-_.])/.test(model)) {
    return true
  }

  if (isMiniMaxProvider(aiConfig) && /^minimax-m3(?:$|[-_.])/.test(model)) {
    return true
  }

  if (!isZhipuProvider(aiConfig)) {
    return false
  }

  return /^glm-4\.[5-9]v?(?:$|[-_.])/.test(model)
    || /^glm-5(?:$|[-v_])/.test(model)
    || /^glm-5\.1(?:$|[-_.])/.test(model)
}

function usesEnableThinkingForDisabledReasoning(aiConfig?: AiConfig): boolean {
  const model = aiConfig?.model?.toLowerCase() || ''
  const isKnownQwenProvider = isProvider(
    aiConfig,
    ['aliyun', 'bailian', 'qwen', 'siliconflow'],
    [
      'dashscope.aliyuncs.com',
      'dashscope-intl.aliyuncs.com',
      'api.siliconflow.cn',
      'api.siliconflow.com',
      'api.notegen.top',
    ]
  )

  return isKnownQwenProvider && (model.includes('qwen') || model.includes('qwq'))
}

/**
 * Reasoning controls differ across otherwise OpenAI-compatible providers.
 * Unknown custom endpoints receive the standard reasoning_effort field. An
 * explicitly selected value is never silently discarded: unsupported values
 * remain visible as provider errors, while an unset value preserves old requests.
 */
function applyReasoningEffort<T extends OpenAI.Chat.ChatCompletionCreateParams>(
  body: T,
  aiConfig?: AiConfig
): T {
  const miniMaxRoute = getMiniMaxRoute(aiConfig?.baseURL)
  const alwaysThinking = isAlwaysThinkingMiniMaxModel(miniMaxRoute, body.model)
  const isM3 = miniMaxRoute === 'direct' && body.model === 'MiniMax-M3'
  if (alwaysThinking || isM3) {
    const request = { ...body } as unknown as Record<string, unknown>
    const thinking = request.thinking as { type?: string } | undefined
    const reasoning = request.reasoning as Record<string, unknown> | undefined
    const selectedEffort = aiConfig?.reasoningEffort ?? request.reasoning_effort ?? reasoning?.effort
    if (alwaysThinking && (thinking?.type === 'disabled' || reasoning?.enabled === false
      || selectedEffort !== undefined && !MINIMAX_REASONING_EFFORTS.includes(selectedEffort as typeof MINIMAX_REASONING_EFFORTS[number]))) {
      throw new Error('This MiniMax model requires adaptive thinking with low, medium, high, xhigh, or max effort.')
    }
    if (alwaysThinking && request.reasoning_split === false) {
      throw new Error('This MiniMax model requires separate reasoning output.')
    }
    if (alwaysThinking) delete request.service_tier
    // These controls are ignored by the native M3 APIs; do not advertise them on the wire.
    for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'logprobs', 'top_logprobs', 'logit_bias', 'n', 'seed']) delete request[key]
    if (miniMaxRoute === 'direct') {
      if (request.max_completion_tokens !== undefined && request.max_tokens === undefined) request.max_tokens = request.max_completion_tokens
      delete request.max_completion_tokens
      request.thinking = { type: isM3 && (selectedEffort === 'none' || thinking?.type === 'disabled') ? 'disabled' : 'adaptive' }
      if (alwaysThinking) request.reasoning_effort = selectedEffort ?? 'max'
      else delete request.reasoning_effort
      delete request.reasoning
    } else {
      request.reasoning = { ...reasoning, enabled: true, effort: selectedEffort ?? 'max' }
      delete request.reasoning_effort
      delete request.thinking
    }
    return request as unknown as T
  }
  const effort = normalizeReasoningEffort(aiConfig?.reasoningEffort)
  if (!effort) {
    return body
  }

  let reasoningFields: ReasoningRequestFields
  if (isOpenRouterProvider(aiConfig)) {
    const existingReasoning = (body as unknown as Record<string, unknown>).reasoning
    reasoningFields = {
      reasoning: {
        ...(existingReasoning && typeof existingReasoning === 'object' && !Array.isArray(existingReasoning)
          ? existingReasoning as Record<string, unknown>
          : {}),
        effort,
      },
    }
  } else if (effort === 'none' && usesThinkingObjectForDisabledReasoning(aiConfig)) {
    reasoningFields = { thinking: { type: 'disabled' } }
  } else if (effort === 'none' && usesEnableThinkingForDisabledReasoning(aiConfig)) {
    reasoningFields = { enable_thinking: false }
  } else {
    reasoningFields = { reasoning_effort: effort }
  }

  return { ...body, ...reasoningFields } as T
}

export function isValidProxyURL(proxyURL: string | undefined): boolean {
  const value = proxyURL?.trim()
  if (!value) return false

  try {
    const normalizedValue = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `http://${value}`
    const url = new URL(normalizedValue)
    return !!url.hostname && SUPPORTED_PROXY_PROTOCOLS.has(url.protocol)
  } catch {
    return false
  }
}

interface JsonRequestPayload {
  config: AiRequestConfig
  path: string
  method?: string
  body?: unknown
  requestId?: string
}

interface MultipartRequestPayload {
  config: AiRequestConfig
  path: string
  fields?: Record<string, string>
  fileFieldName: string
  file: {
    bytes: number[]
    fileName: string
    contentType?: string
  }
  requestId?: string
}

type StreamEvent<T> =
  | { type: 'chunk'; data: T }
  | { type: 'error'; data: string }
  | { type: 'done' }

class AbortError extends Error {
  constructor() {
    super('Request was aborted.')
    this.name = 'AbortError'
  }
}

class AsyncQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private values: T[] = []
  private waiters: Array<{ resolve: (value: IteratorResult<T>) => void; reject: (reason?: unknown) => void }> = []
  private completed = false
  private failure: Error | null = null

  push(value: T) {
    if (this.completed || this.failure) return
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.resolve({ value, done: false })
      return
    }
    this.values.push(value)
  }

  close() {
    if (this.completed) return
    this.completed = true
    while (this.waiters.length) {
      const waiter = this.waiters.shift()
      waiter?.resolve({ value: undefined as T, done: true })
    }
  }

  fail(error: Error) {
    if (this.completed || this.failure) return
    this.failure = error
    while (this.waiters.length) {
      const waiter = this.waiters.shift()
      waiter?.reject(error)
    }
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.failure) {
      throw this.failure
    }
    if (this.values.length) {
      const value = this.values.shift() as T
      return { value, done: false }
    }
    if (this.completed) {
      return { value: undefined as T, done: true }
    }
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      this.waiters.push({ resolve, reject })
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this
  }
}

function createRequestId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`
}

export async function resolveAiRequestConfig(aiConfig?: AiConfig): Promise<AiRequestConfig> {
  const proxyMode = aiConfig?.proxyMode || 'inherit'
  let proxy: AiProxyConfig = { mode: 'direct' }

  if (proxyMode === 'inherit') {
    const store = await Store.load('store.json')
    const globalProxyURL = (await store.get<string>('proxy'))?.trim()
    if ((await store.get<boolean>('systemProxy')) === true) {
      proxy = { mode: 'system' }
    } else if (globalProxyURL) {
      proxy = { mode: 'custom', url: globalProxyURL }
    }
  } else if (proxyMode === 'custom') {
    const customProxyURL = aiConfig?.proxyURL?.trim()
    if (!isValidProxyURL(customProxyURL)) {
      throw new Error('Invalid custom proxy URL.')
    }
    proxy = { mode: 'custom', url: customProxyURL as string }
  }

  return {
    baseUrl: aiConfig?.baseURL || '',
    apiKey: aiConfig?.apiKey,
    customHeaders: aiConfig?.customHeaders,
    proxy,
  }
}

function toAbortError(error: unknown) {
  if (error instanceof Error && (error.name === 'AbortError' || error.message === 'Request was aborted.')) {
    return new AbortError()
  }
  if (error instanceof Error) return error
  return new Error(String(error))
}

async function cancelRequest(requestId: string) {
  try {
    await invoke('cancel_ai_request', { requestId })
  } catch {
    // ignore cancellation race
  }
}

function attachAbort(signal: AbortSignal | undefined, requestId: string) {
  if (!signal) return () => {}
  if (signal.aborted) {
    void cancelRequest(requestId)
    throw new AbortError()
  }

  const onAbort = () => {
    void cancelRequest(requestId)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

export async function invokeAiJson<T = JsonValue>(
  payload: Omit<JsonRequestPayload, 'requestId'>,
  signal?: AbortSignal
): Promise<T> {
  if ((payload.method || 'POST') === 'POST' && ['/chat/completions', '/completions', '/responses', '/messages'].includes(payload.path)) {
    payload = { ...payload, body: await reserveSponsoredRequest(payload.config, payload.body, signal) }
  }
  const recordUsage = createSponsoredUsageRecorder(payload.config, payload.body)
  const requestId = signal ? createRequestId() : undefined
  const detachAbort = requestId ? attachAbort(signal, requestId) : () => {}
  try {
    const response = await invoke<T>('ai_json_request', {
      request: {
        ...payload,
        requestId,
      },
    })
    await recordUsage(response)
    return response
  } catch (error) {
    throw toAbortError(error)
  } finally {
    detachAbort()
  }
}

// AIHubMix can return a signed DashScope URL instead of inline audio.
function speechDownloadUrl(bytes: Uint8Array<ArrayBuffer>) {
  if (!bytes.length) throw new Error('Empty speech response')
  if (!new TextDecoder().decode(bytes.subarray(0, 32)).trimStart().startsWith('{')) return undefined
  const payload = JSON.parse(new TextDecoder().decode(bytes))
  const source = payload?.output?.audio?.url
  if (typeof source !== 'string') throw new Error('Missing speech audio URL')
  return source
}

async function downloadSpeech(source: string, signal?: AbortSignal) {
  const url = new URL(source)
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password ||
      !/^dashscope-result-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)) {
    throw new Error('Unexpected speech audio URL')
  }
  url.protocol = 'https:'
  // Never forward the model API key to the object store.
  const response = await httpFetch(url.href, { signal, maxRedirections: 0, connectTimeout: 15000 })
  if (!response.ok) throw new Error('Speech audio download failed')
  return response
}

async function readAudioFile(response: Response) {
  if (!response.headers.get('content-type')?.startsWith('audio/')) throw new Error('Unexpected speech format')
  return response.arrayBuffer()
}

interface SpeechChunk {
  type?: string
  audio?: string
  output?: { audio?: { data?: string; url?: string } }
  error?: unknown
  code?: string
}

// A null result means audio was already delivered over the channel.
export async function invokeSpeechStream(
  config: AiRequestConfig,
  body: JsonValue,
  signal: AbortSignal,
  onPcm: (bytes: Uint8Array) => void,
): Promise<ArrayBuffer | null> {
  const requestId = createRequestId()
  const detach = attachAbort(signal, requestId)
  let received = false
  let cancel: (() => void) | undefined
  let url: string | undefined
  try {
    const result = await new Promise<number[]>((resolve, reject) => {
      cancel = () => reject(new AbortError())
      signal.addEventListener('abort', cancel, { once: true })
      const channel = new Channel<StreamEvent<SpeechChunk>>(event => {
        if (signal.aborted) return
        try {
          if (event.type === 'error') throw new Error(event.data)
          if (event.type === 'done') {
            resolve([])
            return
          }
          const chunk = event.data
          if (chunk.type === 'speech.audio.done') return
          if (chunk.error || chunk.code || chunk.type === 'error') throw new Error('Speech stream failed')
          const audio = chunk.output?.audio
          url = audio?.url || url
          const data = audio?.data || chunk.audio
          if (data) {
            const raw = atob(data)
            onPcm(Uint8Array.from(raw, c => c.charCodeAt(0)))
            received = true
          }
        } catch (error) {
          void cancelRequest(requestId)
          reject(error)
        }
      })
      void invoke<number[]>('ai_speech_stream', {
        request: { config, path: '/audio/speech', body, requestId },
        onAudio: channel,
      }).then(bytes => {
        // Tauri can deliver the final IPC chunks after the command returns.
        if (bytes.length) resolve(bytes)
      }).catch(reject)
    })
    if (received) return null
    const bytes = Uint8Array.from(result)
    if (!url && !bytes.length) throw new Error('Empty speech stream')
    const source = url || speechDownloadUrl(bytes)
    if (!source) return bytes.buffer
    const response = await downloadSpeech(source, signal)
    const mime = response.headers.get('content-type')?.split(';')[0].trim()
    // DashScope labels signed raw PCM files as generic binary data.
    if (body.response_format === 'pcm' && (mime === 'application/octet-stream' || mime === 'audio/pcm')) {
      const pcm = new Uint8Array(await response.arrayBuffer())
      if (!pcm.length || pcm.length % 2) throw new Error('Invalid PCM response')
      if (signal.aborted) throw new AbortError()
      onPcm(pcm)
      return null
    }
    return await readAudioFile(response)
  } catch (error) {
    throw toAbortError(error)
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel)
    detach()
  }
}

export async function invokeAiBinary(
  payload: Omit<JsonRequestPayload, 'requestId'>,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const requestId = signal ? createRequestId() : undefined
  const detachAbort = requestId ? attachAbort(signal, requestId) : () => {}
  try {
    const response = await invoke<number[]>('ai_binary_request', {
      request: {
        ...payload,
        requestId,
      },
    })
    const bytes = Uint8Array.from(response)
    const source = payload.path === '/audio/speech' && speechDownloadUrl(bytes)
    return source ? await readAudioFile(await downloadSpeech(source, signal)) : bytes.buffer
  } catch (error) {
    throw toAbortError(error)
  } finally {
    detachAbort()
  }
}

export async function invokeAiMultipart<T = JsonValue>(
  payload: Omit<MultipartRequestPayload, 'requestId'>,
  signal?: AbortSignal
): Promise<T> {
  const requestId = signal ? createRequestId() : undefined
  const detachAbort = requestId ? attachAbort(signal, requestId) : () => {}
  try {
    return await invoke<T>('ai_multipart_request', {
      request: {
        ...payload,
        requestId,
      },
    })
  } catch (error) {
    throw toAbortError(error)
  } finally {
    detachAbort()
  }
}

async function createStreamingIterable<T>(
  request: {
    config: AiRequestConfig
    requestId: string
    body: unknown
  },
  signal?: AbortSignal
) {
  request = { ...request, body: await reserveSponsoredRequest(request.config, request.body, signal) }
  const recordUsage = createSponsoredUsageRecorder(request.config, request.body)
  const queue = new AsyncQueue<T>()
  const detachAbort = attachAbort(signal, request.requestId)
  const channel = new Channel<StreamEvent<T>>((event) => {
    if (event.type === 'chunk') {
      void recordUsage(event.data)
      queue.push(event.data)
      return
    }
    if (event.type === 'error') {
      queue.fail(new Error(event.data))
      return
    }
    queue.close()
  })

  void invoke('ai_chat_completion_stream', {
    request,
    onEvent: channel,
  }).then(() => {
    queue.close()
  }).catch((error) => {
    queue.fail(toAbortError(error))
  }).finally(() => {
    detachAbort()
  })

  return queue
}

type ChatCompletionCreate = {
  (body: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<OpenAI.Chat.ChatCompletion>
  (body: OpenAI.Chat.ChatCompletionCreateParamsStreaming, options?: { signal?: AbortSignal }): Promise<AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>>
}

export type OpenAICompatibleClient = {
  chat: {
    completions: {
      create: ChatCompletionCreate
    }
  }
  models: {
    list: (options?: { signal?: AbortSignal }) => Promise<ModelsPage>
  }
}

export async function createTauriOpenAIClient(aiConfig?: AiConfig): Promise<OpenAICompatibleClient> {
  const config = await resolveAiRequestConfig(aiConfig)

  return {
    chat: {
      completions: {
        create: (async (body, options) => {
          const requestBody = applyReasoningEffort(body, aiConfig)
          if ('stream' in body && body.stream) {
            return createStreamingIterable<OpenAI.Chat.Completions.ChatCompletionChunk>({
              config,
              requestId: createRequestId(),
              body: requestBody,
            }, options?.signal)
          }

          return invokeAiJson<OpenAI.Chat.ChatCompletion>({
            config,
            path: '/chat/completions',
            method: 'POST',
            body: requestBody,
          }, options?.signal)
        }) as ChatCompletionCreate,
      },
    },
    models: {
      list: async (options) =>
        invokeAiJson<ModelsPage>({
          config,
          path: '/models',
          method: 'GET',
        }, options?.signal),
    },
  }
}

export async function blobToBytes(blob: Blob) {
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}

type DictationEvent = { type: 'ready' } | { type: 'delta'; text: string }

export function openRealtimeTranscription(
  config: AiConfig,
  transcription: Record<string, unknown>,
  signal: AbortSignal,
  preview: (text: string) => void,
  queryMode = 'auto',
) {
  const requestId = createRequestId()
  const detach = attachAbort(signal, requestId)
  let ready = false
  let closed = false
  let partial = ''
  let failure: unknown
  const queue: string[] = []
  let sending = false

  function fail() {
    closed = true
    queue.length = 0
    void cancelRequest(requestId)
  }

  async function flush() {
    if (!ready || sending || closed || signal.aborted) return
    sending = true
    try {
      while (queue.length && !closed && !signal.aborted) {
        await invoke('ai_transcribe_append', { requestId, audio: queue.shift() })
      }
    } catch {
      fail()
    } finally {
      sending = false
    }
  }

  const onEvent = new Channel<DictationEvent>(event => {
    if (signal.aborted || closed) return fail()
    if (event.type === 'ready') {
      ready = true
      void flush()
    } else {
      partial += event.text
      preview(partial)
    }
  })
  const result = resolveAiRequestConfig(config).then(requestConfig => {
    if (signal.aborted || closed) return null
    return invoke<string>('ai_transcribe_stream', { config: requestConfig, transcription, queryMode, requestId, onEvent })
  }).catch(error => {
    failure = toAbortError(error)
    return null
  }).finally(() => {
    closed = true
    queue.length = 0
    detach()
  })

  return {
    get unavailable() {
      return closed && !signal.aborted && !/handshake failed: (401|403|429)/.test(String(failure))
    },
    append(pcm: Int16Array) {
      if (closed || signal.aborted) return
      if (queue.length >= 128) return fail()
      const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
      queue.push(btoa(String.fromCharCode(...bytes)))
      void flush()
    },
    async finish() {
      if (!closed) {
        queue.push('') // End of input. Commit after every preceding frame has been sent.
        void flush()
      }
      let timeout: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<null>(resolve => {
        timeout = setTimeout(() => {
          fail()
          resolve(null)
        }, 15_000)
      })
      try {
        const transcript = await Promise.race([result, deadline])
        if (transcript === null) throw failure ?? new Error('Realtime transcription unavailable')
        return transcript
      } finally {
        clearTimeout(timeout)
      }
    },
  }
}
