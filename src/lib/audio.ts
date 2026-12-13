import { SpeechPlayer, speechSegments } from '@/lib/speech/playback'
import { loadNoteGenModelPolicy } from '@/lib/ai/notegen-model-policy'
import { SpeechLimitError } from '@/lib/ai/sponsored-model-limits'
import { resolveSttModel, resolveTtsModel, selectedSttId } from '@/lib/speech/preferences'
import useSettingStore from '@/stores/setting'
import { resolvePreferredSpeechEngine } from '@/lib/speech/runtime.ts'
import type { SpeechTask } from '@/lib/speech/types.ts'
import { NO_TRANSCRIPTION_MESSAGE } from '@/lib/speech/transcription-fallback.ts'
import { createSpeechRequest, requestTranscription } from '@/lib/speech/openai-compatible'

/**
 * 使用浏览器原生语音合成API进行朗读
 */
export function speakWithSystemVoice(
  text: string, 
  speed: number = 1,
  onStart?: () => void,
  onEnd?: () => void
): void {
  if (!text.trim()) {
    throw new Error('文本内容为空')
  }

  // 检查浏览器是否支持语音合成
  if (!('speechSynthesis' in window)) {
    throw new Error('当前浏览器不支持语音合成功能')
  }

  // 停止当前的语音合成
  window.speechSynthesis.cancel()

  const utterance = new SpeechSynthesisUtterance(text)
  
  // 设置语音参数
  utterance.rate = Math.max(0.1, Math.min(10, speed)) // 限制速度范围
  utterance.volume = 1
  utterance.pitch = 1

  // 设置事件监听器
  if (onStart) {
    utterance.onstart = onStart
  }
  
  if (onEnd) {
    utterance.onend = onEnd
    utterance.onerror = onEnd
  }

  // 开始朗读
  window.speechSynthesis.speak(utterance)
}

/**
 * 停止系统语音合成
 */
export function stopSystemVoice(): void {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel()
  }
}

export interface AudioSpeechRequest {
  model: string
  input: string
  voice?: string
  speed?: number
}

export interface AudioSpeechResponse {
  audio: ArrayBuffer
}

export function resolveCurrentSpeechEngine(task: SpeechTask) {
  const settings = useSettingStore.getState()
  return resolvePreferredSpeechEngine(task, {
    ...settings,
    audioModel: resolveTtsModel(settings)?.model.id ?? '',
    sttModel: selectedSttId(settings),
  })
}

export async function fetchAudioSpeech(text: string, customVoice?: string, customSpeed?: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  const selected = resolveTtsModel(useSettingStore.getState())
  if (!selected) throw new Error('未配置音频模型')
  const { config, model } = selected
  if (config.key === 'note-gen-free' && !config.apiKey) throw new Error('音频模型配置不完整')

  const request = await createSpeechRequest(config, model, signal ?? new AbortController().signal, customVoice, customSpeed)
  const audio = await request(text)
  if (!audio) throw new Error('Empty speech response')
  return audio
}

// 全局音频控制器
let currentAudioController: SpeechPlayer | null = null
let playbackVersion = 0
let pendingSpeech: AbortController | undefined
let finishSystemSpeech: (() => void) | undefined

export async function playAudioBuffer(audioBuffer: ArrayBuffer): Promise<void> {
  const player = new SpeechPlayer()
  try {
    await player.appendFile(audioBuffer)
    await player.drain()
  } finally {
    player.stop()
  }
}

/**
 * 文本转语音并播放（支持状态回调）
 * 如果没有配置AI音频模型，则使用系统原生朗读功能
 */
export async function textToSpeechAndPlay(
  text: string, 
  customVoice?: string,
  customSpeed?: number,
  onPlayingChange?: (playing: boolean) => void,
  onFallback?: () => void
): Promise<void> {
  if (!text.trim()) {
    throw new Error('文本内容为空')
  }

  const resolution = resolveCurrentSpeechEngine('tts')

  if (!resolution.available) {
    throw new Error('当前朗读模式不可用，请检查本地语音支持或模型配置')
  }

  stopCurrentAudio()
  const version = playbackVersion
  const settings = useSettingStore.getState()
  const selected = resolveTtsModel(settings)
  const speed = customSpeed ?? selected?.model.speed ?? selected?.config.speed ?? 1
  if (resolution.engine === 'model' && selected) {
    const controller = new AbortController()
    const { signal } = controller
    pendingSpeech = controller
    let player: SpeechPlayer | undefined
    let remaining = text
    let partial = false
    try {
      const playback = new SpeechPlayer(onPlayingChange)
      currentAudioController = player = playback
      const { config, model } = selected
      const builtin = config.key === 'note-gen-free'
      if (builtin && !config.apiKey) throw new Error('音频模型配置不完整')
      const limit = builtin ? (await loadNoteGenModelPolicy()).tts.maxCharactersPerRequest : 2000
      if (limit <= 0) throw new SpeechLimitError('Speech limit reached')
      const request = await createSpeechRequest(config, model, signal, customVoice, speed)
      let previous = Promise.resolve()
      for (const input of speechSegments(text, limit)) {
        if (signal.aborted) return
        const file = await request(input, bytes => {
          playback.appendPcm(bytes)
          partial = true
        })
        if (signal.aborted) return
        if (file) await playback.appendFile(file)
        partial = false
        remaining = remaining.slice(remaining.indexOf(input) + input.length)
        // Only prefetch one segment while the preceding one is playing.
        await previous
        previous = playback.drain()
      }
      await playback.drain()
      return
    } catch (error) {
      if (version !== playbackVersion) return
      await player?.drain()
      if (version !== playbackVersion) return
      // Never repeat a partially spoken sentence after an interrupted stream.
      if (partial || settings.textToSpeechMode !== 'auto' || !window.speechSynthesis) throw error
      text = remaining.trim()
      if (!text) return
      onFallback?.()
    } finally {
      if (pendingSpeech === controller) pendingSpeech = undefined
      if (currentAudioController === player) currentAudioController = null
      player?.stop()
    }
  }

  await new Promise<void>(resolve => {
    const finish = () => {
      if (finishSystemSpeech !== finish) return
      finishSystemSpeech = undefined
      onPlayingChange?.(false)
      resolve()
    }
    finishSystemSpeech = finish
    speakWithSystemVoice(text, speed, () => onPlayingChange?.(true), finish)
  })
}

/**
 * 停止当前播放的音频（包括AI音频和系统朗读）
 */
export function stopCurrentAudio(): void {
  playbackVersion++
  pendingSpeech?.abort()
  pendingSpeech = undefined
  finishSystemSpeech?.()
  if (currentAudioController) {
    currentAudioController.stop()
    currentAudioController = null
  }
  // 同时停止系统朗读
  stopSystemVoice()
}

/**
 * 获取当前音频播放状态
 */
export function getCurrentAudioPlayingState(): boolean {
  return currentAudioController?.getIsPlaying() ?? false
}

/**
 * 语音转文本请求接口
 */
export interface AudioTranscriptionRequest {
  file: Blob
  model: string
}

/**
 * 语音转文本响应接口
 */
export interface AudioTranscriptionResponse {
  text: string
}

export { NO_TRANSCRIPTION_MESSAGE }

class RecordingTooLargeError extends Error {}

export function transcriptionErrorKey(error: unknown) {
  if (error instanceof SpeechLimitError) return 'transcriptionLimit'
  if (error instanceof RecordingTooLargeError) return 'transcriptionTooLarge'
  return 'transcriptionError'
}

export async function transcribeRecording(audioBlob: Blob, signal?: AbortSignal): Promise<string> {
  if (!selectedSttId(useSettingStore.getState())) return ''
  return fetchAudioTranscription(audioBlob, signal)
}

/**
 * 调用STT模型将音频转换为文本
 */
export async function fetchAudioTranscription(
  audioBlob: Blob,
  signal?: AbortSignal,
  settings = useSettingStore.getState(),
  intermediate = false,
): Promise<string> {
  const selected = resolveSttModel(settings)
  if (!selected || settings.speechToTextMode === 'local') throw new Error('未配置语音识别模型')
  const { config, model } = selected
  const builtin = config.key === 'note-gen-free'
  if (builtin && audioBlob.size > 25_000_000) throw new RecordingTooLargeError('NoteGen STT: 25 MB')

  return requestTranscription(config, model, audioBlob, signal, settings.language, intermediate)
}
