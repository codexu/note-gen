'use client'

import { resolveTtsModel } from '@/lib/speech/preferences'
import useSettingStore from '@/stores/setting'

export function useTtsSettings() {
  const { aiModelList, audioModel, setAiModelList, textToSpeechMode, setTextToSpeechMode } = useSettingStore()
  const selected = resolveTtsModel({ aiModelList, audioModel })
  const handleSpeedChange = ([speed]: number[]) => {
    if (!selected) return
    setAiModelList(aiModelList.map(config => {
      if (config !== selected.config) return config
      if (!config.models?.length) return { ...config, speed }
      return { ...config, models: config.models.map(model => model === selected.model ? { ...model, speed } : model) }
    }))
  }

  return {
    aiModelList,
    audioModel: selected?.model.id ?? '',
    speed: selected?.model.speed ?? selected?.config.speed ?? 1,
    handleSpeedChange,
    textToSpeechMode,
    setTextToSpeechMode,
  }
}
