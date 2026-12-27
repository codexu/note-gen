import { mobileHaptic } from '@/lib/mobile-haptics'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { scheduleInitialLoad } from '@/lib/schedule-initial-load'
import * as React from "react"
import { useEffect, useState } from "react"
import { AiConfig, ModelConfig } from "../../setting/config"
import { availableAiProviders, isNoteGenModelSelection, supportsNoteGenModels } from '@/app/model-config'
import { Store } from "@tauri-apps/plugin-store"
import useSettingStore from "@/stores/setting"
import { ChevronsUpDown, X } from "lucide-react"
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from "@/components/responsive-popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { TooltipButton } from "@/components/tooltip-button"
import { NoteGenModelLabel, noteGenModelDisplayName } from '@/components/notegen-model-label'

interface GroupedModel {
  configKey: string
  configTitle: string
  model: ModelConfig
}

export function ModelSelect({
  modelKey,
  emptyLabel,
  clearTooltip,
  onValueChange,
  value,
  persistSelection = true,
  configs,
}: {
  modelKey: string
  emptyLabel?: string
  clearTooltip?: string
  onValueChange?: (model: string) => void | Promise<void>
  value?: string
  persistSelection?: boolean
  configs?: AiConfig[]
}) {
  const [groupedModels, setGroupedModels] = useState<GroupedModel[]>([])
  const { setCompletionModel, setEditorModel, setMarkDescModel, setPrimaryModel, setImageMethodModel, setAudioModel, setSttModel, setEmbeddingModel, setRerankingModel } = useSettingStore()
  const [localModel, setModel] = useState<string>('')
  const model = value ?? localModel
  const [open, setOpen] = React.useState(false)
  const t = useTranslations('settings.defaultModel')
  const mobileT = useTranslations('settings.mobile')
  const mobile = useIsMobileApp()

  // 获取正确的存储键名
  function getStoreKey(modelKey: string): string {
    switch (modelKey) {
      case 'primaryModel':
        return 'primaryModel'
      case 'imageMethod':
        return 'imageMethodModel'
      case 'completion':
        return 'completionModel'
      case 'markDesc':
        return 'markDescModel'
      case 'audio':
      case 'tts':
        return 'audioModel'
      case 'stt':
        return 'sttModel'
      case 'embedding':
        return 'embeddingModel'
      case 'reranking':
        return 'rerankingModel'
      default:
        return `${modelKey}Model`
    }
  }

  function setPrimaryModelHandler(primaryModel: string) {
    setModel(primaryModel)
    switch (modelKey) {
      case 'primaryModel':
        setPrimaryModel(primaryModel)
        break;
      case 'editor':
        setEditorModel(primaryModel)
        break;
      case 'imageMethod':
        setImageMethodModel(primaryModel)
        break;
      case 'completion':
        setCompletionModel(primaryModel)
        break;
      case 'markDesc':
        setMarkDescModel(primaryModel)
        break;
      case 'audio':
      case 'tts':
        setAudioModel(primaryModel)
        break;
      case 'stt':
        setSttModel(primaryModel)
        break;
      case 'embedding':
        setEmbeddingModel(primaryModel)
        break;
      case 'reranking':
        setRerankingModel(primaryModel)
        break;
      default:
        break;
    }
  }

  // 获取需要过滤的模型类型
  function getTargetModelType(modelKey: string): string {
    switch (modelKey) {
      case 'imageGeneration':
        return 'image'
      case 'embedding':
        return 'embedding'
      case 'reranking':
        return 'rerank'
      case 'audio':
      case 'tts':
        return 'tts'
      case 'stt':
        return 'stt'
      default:
        return 'chat'
    }
  }

  function groupModels(aiConfigs: AiConfig[]) {
    const models: GroupedModel[] = []
    const targetModelType = getTargetModelType(modelKey)
    
    availableAiProviders(aiConfigs).forEach(config => {
      // 检查配置是否有效
      if (!config.baseURL) return
      
      // 处理新的 models 数组结构
      if (config.models && config.models.length > 0) {
        config.models.forEach(model => {
          // 根据modelKey过滤对应类型的模型
          if (model.modelType === targetModelType && model.model) {
            models.push({
              configKey: config.key,
              configTitle: config.title,
              model,
            })
          }
        })
      } else {
        // 向后兼容：处理旧的单模型结构
        const configModelType = config.modelType || 'chat'
        if (configModelType === targetModelType && config.model) {
          models.push({
            configKey: config.key,
            configTitle: config.title,
            model: {
              id: config.key,
              model: config.model,
              modelType: configModelType,
              temperature: config.temperature,
              topP: config.topP,
              voice: config.voice,
              enableStream: config.enableStream
            }
          })
        }
      }
    })

    return models
  }

  async function initModelList() {
    const store = await Store.load('store.json');
    const aiConfigs = await store.get<AiConfig[]>('aiModelList')
    if (!aiConfigs) return
    setGroupedModels(groupModels(aiConfigs))
    if (value !== undefined) {
      setModel(value)
      return
    }
    
    const storeKey = getStoreKey(modelKey)
    const primaryModel = await store.get<string>(storeKey)
    if (!primaryModel || (!supportsNoteGenModels() && isNoteGenModelSelection(primaryModel))) return
    setPrimaryModelHandler(primaryModel)
  }

  async function modelSelectChangeHandler(e: string) {
    if (!persistSelection) {
      await onValueChange?.(e)
      if (value === undefined) setModel(e)
      return
    }
    setPrimaryModelHandler(e)
    const store = await Store.load('store.json');
    const storeKey = getStoreKey(modelKey)
    store.set(storeKey, e)
    await store.save()
    await onValueChange?.(e)
  }

  async function resetDefaultModel() {
    if (!persistSelection) {
      await onValueChange?.('')
      if (value === undefined) setModel('')
      return
    }
    const store = await Store.load('store.json');
    const storeKey = getStoreKey(modelKey)
    store.set(storeKey, '')
    await store.save()
    setPrimaryModelHandler('')
    await onValueChange?.('')
  }

  // 检查模型是否被选中（支持向后兼容）
  const isModelSelected = (item: GroupedModel): boolean => {
    if (!model) return false
    
    return model === item.model.id || model === `${item.configKey}-${item.model.id}`
  }

  const availableModels = configs ? groupModels(configs) : groupedModels

  // 查找当前选中的模型显示信息
  const findSelectedModelDisplay = () => {
    if (!model || !availableModels.length) return null
    
    // 首先尝试精确匹配（新格式的组合键）
    const selectedItem = availableModels.find(isModelSelected)
    
    if (selectedItem) {
      if (selectedItem.configKey === 'note-gen-free') return <span className="truncate"><NoteGenModelLabel model={selectedItem.model.model} modelType={selectedItem.model.modelType} builtin /></span>
      return `${selectedItem.model.model}(${selectedItem.configTitle})`
    }
    
    return null
  }

  // 按配置分组模型
  const groupedByConfig = availableModels.reduce((acc, item) => {
    if (!acc[item.configTitle]) {
      acc[item.configTitle] = []
    }
    acc[item.configTitle].push(item)
    return acc
  }, {} as Record<string, GroupedModel[]>)

  useEffect(() => {
    if (!configs) return scheduleInitialLoad(initModelList)
  }, [])
  
  return (
    <ResponsivePopover open={open} onOpenChange={setOpen} mobileTitle={mobileT('chooseModel')}>
      <div className="setting-model-picker flex w-full min-w-0 gap-2 sm:w-auto">
        <div className="min-w-0 flex-1 overflow-hidden">
          <ResponsivePopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              className="w-full min-w-0 justify-between sm:w-[280px]"
            >
              <span className="min-w-0 truncate">{model
                ? findSelectedModelDisplay() || t('modelUnavailable')
                : emptyLabel || (modelKey === 'primaryModel' ? t('noModel') : t('tooltip'))}</span>
              <ChevronsUpDown className="opacity-50" />
            </Button>
          </ResponsivePopoverTrigger>
        </div>
        <TooltipButton
          disabled={!model}
          icon={<X className="h-4 w-4" />}
          onClick={resetDefaultModel}
          variant="outline"
          tooltipText={clearTooltip || mobileT('clearModel')}
        />
      </div>
      <ResponsivePopoverContent align="end" className="p-0">
        <Command>
          <CommandInput autoCorrect="off" autoCapitalize="none" spellCheck={false} aria-label={t('placeholder')} placeholder={t('placeholder')} className="h-9" />
          <CommandList>
            <CommandEmpty>{mobileT('noModels')}</CommandEmpty>
            {Object.entries(groupedByConfig).map(([configTitle, models]) => (
              <CommandGroup
                key={configTitle}
                heading={configTitle}
              >
                {models.map((item) => (
                  <CommandItem
                    key={`${item.configKey}-${item.model.id}`}
                    value={persistSelection ? item.model.id : `${item.configKey}-${item.model.id}`}
                    keywords={[item.configTitle, noteGenModelDisplayName(item.model.model, item.configKey === 'note-gen-free', item.model.modelType)]}
                    data-checked={isModelSelected(item)}
                    onSelect={(currentValue) => {
                      if (mobile) mobileHaptic('selection')
                      void modelSelectChangeHandler(currentValue)
                      setOpen(false)
                    }}
                  >
                    <NoteGenModelLabel model={item.model.model} modelType={item.model.modelType} builtin={item.configKey === 'note-gen-free'} showFree />
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
