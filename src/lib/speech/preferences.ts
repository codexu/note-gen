import type { AiConfig, ModelConfig } from '@/app/core/setting/config'
import type { DictationMode, SpeechMode } from './types.ts'

export function normalizeSpeechMode(value: unknown): SpeechMode {
  if (value === 'local' || value === 'model' || value === 'auto') {
    return value
  }

  return 'auto'
}

export function normalizeDictationMode(value: unknown): DictationMode {
  return value === 'realtime' || value === 'segmented' || value === 'file' ? value : 'auto'
}

export function resolveDictationMode(mode: DictationMode, model: string, builtin: boolean) {
  if (mode === 'file' || mode === 'segmented') return mode
  if (builtin) return mode === 'realtime' ? 'segmented' : 'file'
  if (mode === 'realtime' || /^(gpt-live-transcribe|gpt-4o(-mini)?-transcribe)(-\d{4}-\d{2}-\d{2})?$/.test(model)) return 'realtime'
  return 'file'
}

interface SpeechSelection {
  config: AiConfig
  model: ModelConfig
}

// Only explicit choices are persisted. Adding a personal speech model can then replace the implicit default.
function resolveSpeechModel(aiModelList: AiConfig[], selectedId: string, task: 'tts' | 'stt') {
  let builtin: SpeechSelection | undefined
  let personal: SpeechSelection | undefined
  for (const config of aiModelList) {
    if (!config.baseURL) continue
    const models: ModelConfig[] = config.models?.length ? config.models
      : config.modelType === task && config.model
        ? [{ ...config, id: config.key, model: config.model, modelType: config.modelType }]
        : []
    for (const model of models) {
      if (model.modelType !== task || !model.model?.trim()) continue
      const selection = { config, model }
      if (selectedId === model.id || selectedId === `${config.key}-${model.id}`) return selection
      if (config.key === 'note-gen-free') builtin ??= selection
      else personal ??= selection
    }
  }
  return personal ?? builtin
}

export function resolveTtsModel({ aiModelList, audioModel }: { aiModelList: AiConfig[]; audioModel: string }) {
  return resolveSpeechModel(aiModelList, audioModel, 'tts')
}

export function resolveSttModel({ aiModelList, sttModel }: { aiModelList: AiConfig[]; sttModel: string }) {
  // Older versions automatically stored the composite ID even without an explicit choice.
  const selected = sttModel === 'note-gen-free-note-gen-stt' ? '' : sttModel
  return resolveSpeechModel(aiModelList, selected, 'stt')
}

export function selectedSttId(settings: { aiModelList: AiConfig[]; sttModel: string; speechToTextMode: SpeechMode }) {
  return settings.speechToTextMode === 'local' ? '' : resolveSttModel(settings)?.model.id ?? ''
}
