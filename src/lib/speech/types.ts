export type SpeechTask = 'tts' | 'stt'

export type SpeechMode = 'auto' | 'local' | 'model'

export type DictationMode = 'auto' | 'realtime' | 'segmented' | 'file'

export type SpeechEngine = 'local' | 'model'

export interface SpeechCapabilities {
  localTtsAvailable: boolean
  localSttAvailable: boolean
  modelTtsAvailable: boolean
  modelSttAvailable: boolean
}

export interface SpeechCapabilityInput {
  audioModel: string
  sttModel: string
}

export interface SpeechEngineResolution {
  available: boolean
  engine: SpeechEngine
  reason: 'local-preferred' | 'model-preferred' | 'model-fallback' | 'local-unavailable' | 'model-unavailable'
}

export interface SpeechOptions {
  dictation?: DictationMode
  convertRecordingToWav?: boolean
  realtimeQuery?: 'auto' | 'intent' | 'model'
  language?: string
  prompt?: string
  temperature?: number
  playback?: 'auto' | 'pcm' | 'sse' | 'gateway' | 'file'
  format?: 'auto' | 'mp3' | 'wav' | 'opus' | 'aac' | 'flac'
  omitSpeed?: boolean
  omitVoice?: boolean
  parameters?: string
}
