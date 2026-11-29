import * as React from "react"
import { useMemo } from "react"
import useSettingStore, { useSettingsHydrationStore } from "@/stores/setting"
import { useSettingsDialogStore } from "@/stores/settings-dialog"
import { useUiV3 } from "@/lib/fork-ui"
import useChatStore from "@/stores/chat"
import { BotMessageSquare, BotOff } from "lucide-react"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { useTranslations } from "next-intl"
import { TooltipButton } from "@/components/tooltip-button"
import { Button } from "@/components/ui/button"
import { ChatToolItem } from "./chat-tool-item"
import { Badge } from "@/components/ui/badge"
import { toast } from "@/hooks/use-toast"
import { NoteGenModelLabel, noteGenModelDisplayName } from '@/components/notegen-model-label'
import {
  changePrimaryChatModel,
  collectGroupedChatModels,
  findGroupedChatModel,
  type GroupedChatModel,
} from "./model-selection"
import { StatusBarSettingsTooltip } from "../status-bar-settings-tooltip"

interface ModelSelectProps {
  display?: 'icon' | 'status' | 'panel'
  disabled?: boolean
}

export function ModelSelect({ display = 'icon', disabled = false }: ModelSelectProps) {
  const isV3 = useUiV3()
  const settingsLoading = useSettingsHydrationStore(state => state.status === 'loading')
  const { primaryModel, aiModelList } = useSettingStore()
  const groupedModels = useMemo(() => collectGroupedChatModels(aiModelList), [aiModelList])
  const { loading, agentState } = useChatStore()
  const [open, setOpen] = React.useState(false)
  const t = useTranslations('record.chat.input.modelSelect')
  const tTools = useTranslations('record.chat.input.toolsMenu')

  async function modelSelectChangeHandler(modelId: string) {
    const nextModel = groupedModels.find(item => item.model.id === modelId)
    const previousModel = findGroupedChatModel(groupedModels, primaryModel)
    const nextName = noteGenModelDisplayName(nextModel?.model.model || modelId, nextModel?.configKey === 'note-gen-free')
    const previousName = noteGenModelDisplayName(previousModel?.model.model || primaryModel, previousModel?.configKey === 'note-gen-free')
    const result = await changePrimaryChatModel({
      modelId,
      modelName: nextName,
      previousModelName: previousName,
    })
    if (result.changed && result.hasConversationHistory) {
      toast({
        title: result.appliesNextTurn
          ? t('nextTurn', { model: nextName })
          : t('changed', {
              from: previousName,
              to: nextName,
            }),
        description: result.appliesNextTurn
          ? t('changeWarning')
          : t('continuityWarning'),
      })
    }
  }

  function handleSetOpen(isOpen: boolean) {
    setOpen(isOpen)
  }

  // 按配置分组模型
  const groupedByConfig = groupedModels.reduce((acc, item) => {
    if (!acc[item.configTitle]) {
      acc[item.configTitle] = []
    }
    acc[item.configTitle].push(item)
    return acc
  }, {} as Record<string, GroupedChatModel[]>)

  const selectedModel = findGroupedChatModel(groupedModels, primaryModel)
  const appliesNextTurn = Boolean(
    (loading || agentState.isRunning)
    && agentState.activeModelId
    && agentState.activeModelId !== primaryModel
  )
  const selectedModelLabel = selectedModel?.model.model || t('noModel')
  const selectedDisplayName = noteGenModelDisplayName(selectedModelLabel, selectedModel?.configKey === 'note-gen-free')
  const displayedModelLabel = appliesNextTurn
    ? `${agentState.activeModelName || agentState.activeModelId} → ${selectedDisplayName}`
    : selectedDisplayName

  const opensModelSettings = isV3 && display === 'status' && !settingsLoading && !selectedModel
  const statusButton = (
    <Button
      variant="ghost"
      size="xs"
      disabled={disabled}
      onClick={opensModelSettings ? () => useSettingsDialogStore.getState().openSettings('ai') : undefined}
      className="h-5 min-w-0 max-w-80 gap-1 px-1 text-xs v3:text-ui-compact font-normal text-muted-foreground"
      aria-label={opensModelSettings ? selectedModelLabel : t('tooltip')}
      title={opensModelSettings ? undefined : displayedModelLabel}
    >
      {selectedModel ? <BotMessageSquare data-icon="inline-start" /> : <BotOff data-icon="inline-start" />}
      <span className="truncate">
        {appliesNextTurn && `${agentState.activeModelName || agentState.activeModelId} → `}
        {selectedDisplayName}
      </span>
      {appliesNextTurn && <Badge variant="secondary">{t('nextTurnBadge')}</Badge>}
    </Button>
  )

  if (opensModelSettings) {
    return <StatusBarSettingsTooltip reason={selectedModelLabel}>{statusButton}</StatusBarSettingsTooltip>
  }

  return (
    <Popover open={open} onOpenChange={handleSetOpen}>
      <PopoverTrigger asChild>
        {display === 'status' ? statusButton : display === 'panel' ? (
          <ChatToolItem
            icon={selectedModel ? BotMessageSquare : BotOff}
            title={tTools('model.title')}
            description={appliesNextTurn ? t('nextTurn', { model: selectedDisplayName }) : tTools('model.description')}
            disabled={disabled}
            value={
              <span title={displayedModelLabel}>
                {appliesNextTurn && `${agentState.activeModelName || agentState.activeModelId} → `}
                {selectedDisplayName}
              </span>
            }
          />
        ) : (
          <div className="hidden md:block">
            <TooltipButton
              icon={groupedModels.length > 0 ? <BotMessageSquare className="size-4" /> : <BotOff className="size-4" />}
              tooltipText={t('tooltip')}
              size="icon"
            />
          </div>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={display === 'icon' ? 'center' : 'start'}
        side={display === 'panel' ? 'right' : undefined}
        className="w-[400px] max-w-[calc(100vw-2rem)] p-0"
      >
        <Command>
          <CommandInput placeholder={t('placeholder')} className="h-9" />
          <CommandList className="min-w-0 overflow-x-hidden">
            <CommandEmpty>{t('noModel')}</CommandEmpty>
            {Object.entries(groupedByConfig).map(([configTitle, models]) => (
              <CommandGroup
                key={configTitle}
                heading={configTitle}
              >
                {models.map((item) => (
                  <CommandItem
                    className="min-w-0"
                    key={item.model.id}
                    value={item.model.id}
                    data-checked={selectedModel === item}
                    onSelect={(currentValue) => {
                      modelSelectChangeHandler(currentValue)
                      setOpen(false)
                    }}
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium"><NoteGenModelLabel model={item.model.model} builtin={item.configKey === 'note-gen-free'} showFree /></span>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
