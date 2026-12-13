import type { AiConfig, ModelConfig } from '@/app/core/setting/config'
import { openRealtimeTranscription } from '@/lib/ai/tauri-client'
import { pcmToWav } from '@/lib/audio-converter'
import useSettingStore from '@/stores/setting'
import { createSpeechRequest, requestTranscription, transcriptionOptions } from './openai-compatible'
import { resolveDictationMode } from './preferences'

// Exercise the selected transport without recording from the microphone or
// playing the test response. Silence can legitimately yield an empty transcript.
export async function checkSpeechConnection(config: AiConfig, model: ModelConfig, signal: AbortSignal) {
  if (model.modelType === 'tts') {
    const request = await createSpeechRequest(config, model, signal)
    let pcmBytes = 0
    const file = await request('Hello', bytes => { pcmBytes += bytes.length })
    if (!file) {
      if (pcmBytes < 2 || pcmBytes % 2) throw new Error('Invalid PCM audio')
      return
    }
    const context = new AudioContext()
    try {
      const decoded = await context.decodeAudioData(file)
      if (!decoded.length) throw new Error('Empty speech audio')
    } finally {
      await context.close()
    }
    return
  }

  const settings = useSettingStore.getState()
  const mode = resolveDictationMode(model.speech?.dictation ?? settings.dictationMode, model.model, config.key === 'note-gen-free')
  if (mode === 'realtime') {
    const socket = openRealtimeTranscription(config, transcriptionOptions(model, model.speech), signal, () => {}, model.speech?.realtimeQuery)
    for (let i = 0; i < 10; i++) socket.append(new Int16Array(2400))
    await socket.finish()
    return
  }
  await requestTranscription(config, model, pcmToWav(new Float32Array(24000), 24000), signal, settings.language)
}
