import type { AiConfig, ModelConfig } from '@/app/core/setting/config'
import { blobToBytes, invokeAiBinary, invokeAiMultipart, invokeSpeechStream, resolveAiRequestConfig } from '@/lib/ai/tauri-client'
import { requestSponsoredSpeech, requestSponsoredTranscription } from '@/lib/ai/sponsored-model-limits'
import { pcmToWav } from '@/lib/audio-converter'
import type { SpeechOptions } from './types'

function getAudioFileName(audioBlob: Blob): string {
  const mimeType = audioBlob.type.toLowerCase()

  if (mimeType.includes('wav')) return 'audio.wav'
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'audio.mp3'
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'audio.mp4'
  if (mimeType.includes('ogg')) return 'audio.ogg'
  if (mimeType.includes('flac')) return 'audio.flac'
  if (mimeType.includes('aac')) return 'audio.aac'

  return 'audio.webm'
}

// Extra parameters are body fields only. Routing, audio data and transport
// choices belong to the client and must not be overridden by arbitrary JSON.
const reserved = new Set(['model', 'input', 'file', 'audio', 'voice', 'speed', 'stream',
  'stream_format', 'response_format', 'language', 'prompt', 'temperature', '__proto__', 'constructor', 'prototype'])

export function speechParameters(raw?: string): Record<string, unknown> {
  if (!raw?.trim()) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || Object.keys(parsed).some(key => !key.trim() || reserved.has(key))) {
    throw new Error('Invalid or reserved speech parameters')
  }
  return Object.fromEntries(Object.entries(parsed))
}

export function transcriptionOptions(model: ModelConfig, options: SpeechOptions = {}) {
  return {
    ...speechParameters(options.parameters),
    model: model.model,
    ...(options.language?.trim() && { language: options.language.trim() }),
    ...(options.prompt?.trim() && { prompt: options.prompt.trim() }),
  }
}

// Some transcription services accept PCM WAV but reject fragmented MP4 from WebKit.
// Decode locally so the original recording stays intact and no failed upload is needed.
async function recordingWav(blob: Blob) {
  const decoder = new OfflineAudioContext(1, 1, 16000)
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer())
  const mono = new Float32Array(audio.length)
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel)
    for (let i = 0; i < mono.length; i++) mono[i] += samples[i] / audio.numberOfChannels
  }
  return pcmToWav(mono, audio.sampleRate)
}

export async function requestTranscription(
  config: AiConfig, model: ModelConfig, blob: Blob, signal?: AbortSignal, locale?: string, intermediate = false,
) {
  const builtin = config.key === 'note-gen-free'
  const options: SpeechOptions = builtin ? {} : model.speech ?? {}
  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries(transcriptionOptions(model, options))) {
    fields[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  if (options.temperature !== undefined) fields.temperature = String(options.temperature)
  if (builtin && model.model === 'whisper-large-v3') {
    fields.temperature = '0.2'
    if (locale === '简体中文') fields.prompt = '以下是简体中文录音的逐字稿，保留英文和标点。'
  }
  const send = async () => {
    signal?.throwIfAborted()
    const file = options.convertRecordingToWav && !blob.type.toLowerCase().includes('wav')
      ? await recordingWav(blob) : blob
    signal?.throwIfAborted()
    const result = await invokeAiMultipart<{ text?: unknown }>({
      config: await resolveAiRequestConfig(config),
      path: '/audio/transcriptions',
      fileFieldName: 'file',
      fields,
      file: {
        bytes: await blobToBytes(file),
        fileName: getAudioFileName(file),
        contentType: file.type.split(';')[0] || 'audio/webm',
      },
    }, signal)
    if (typeof result?.text !== 'string') throw new Error('Invalid transcription response')
    return result.text.trim()
  }
  return builtin ? requestSponsoredTranscription(send, intermediate) : send()
}

// Keep the negotiated transport for subsequent sentences of this reading.
export async function createSpeechRequest(
  config: AiConfig, model: ModelConfig, signal: AbortSignal, voice?: string, speed?: number,
) {
  const api = await resolveAiRequestConfig(config)
  const builtin = config.key === 'note-gen-free'
  const options: SpeechOptions = builtin ? {} : model.speech ?? {}
  const extra = speechParameters(options.parameters)
  const mode = options.playback ?? 'auto'
  const format = options.format === 'auto' ? undefined : options.format
  const rate = speed ?? model.speed ?? config.speed ?? 1
  let streaming = mode !== 'file' && !(mode === 'auto' && format)
  let minimal = false

  return async (input: string, onPcm?: (bytes: Uint8Array) => void) => {
    let delivered = false
    const send = () => {
      signal.throwIfAborted()
      const body = {
        ...extra, model: model.model, input,
        ...(!options.omitVoice && { voice: voice || model.voice?.trim() || config.voice || 'alloy' }),
        ...(!minimal && !options.omitSpeed && (rate !== 1 || builtin) && { speed: rate }),
      }
      const request = () => streaming && onPcm
        ? invokeSpeechStream(api, {
            ...body, response_format: 'pcm',
            ...(builtin || mode === 'gateway' ? { stream: true } : mode === 'sse' ? { stream_format: 'sse' } : {}),
          }, signal, bytes => {
            delivered = true
            onPcm(bytes)
          })
        : invokeAiBinary({
            config: api, path: '/audio/speech',
            body: { ...body, ...(format && { response_format: format }) },
          }, signal)
      return builtin ? requestSponsoredSpeech(input, request) : request()
    }
    try {
      const file = await send()
      if (file) streaming = false
      return file
    } catch (error) {
      // Retry unsupported optional fields only before playback starts.
      if (mode !== 'auto' || delivered || signal.aborted || !/Request failed: (400|415|422)\b/.test(String(error))) throw error
      if (!(streaming && onPcm) && (minimal || options.omitSpeed || rate === 1)) throw error
      streaming = false
      minimal = true
      return send()
    }
  }
}
