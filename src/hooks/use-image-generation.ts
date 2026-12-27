'use client'

import { useEffect, useState } from 'react'
import { imageModelOptions, normalizeImageSize, resolveImageModels } from '@/lib/ai/image-generation'
import { isMainlandChinaAppStore } from '@/lib/ai/storefront-policy'
import useSettingStore from '@/stores/setting'

export function useImageGeneration() {
  const preferences = useSettingStore(state => state.imagePreferences)
  const providers = useSettingStore(state => state.aiModelList)
  const modelId = useSettingStore(state => state.imageGenerationModel)
  const size = useSettingStore(state => state.imageGenerationSize)
  const [hideBuiltIn, setHideBuiltIn] = useState(true)
  useEffect(() => {
    void isMainlandChinaAppStore().then(setHideBuiltIn)
  }, [])
  const options = imageModelOptions(providers, hideBuiltIn)
  return { options, preferences, size: normalizeImageSize(size), ...resolveImageModels(options, modelId, preferences.editModel) }
}
