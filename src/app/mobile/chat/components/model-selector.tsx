"use client"

import * as React from "react"
import { useMemo, useState } from "react"
import useSettingStore from "@/stores/setting"
import { supportsNoteGenModels } from '@/app/model-config'
import { useInitialSetupStore } from '@/stores/initial-setup'
import useChatStore from "@/stores/chat"
import { BotMessageSquare, BotOff, Check } from "lucide-react"
import { useTranslations } from "next-intl"
import { ChatToolItem } from "@/app/core/main/chat/chat-tool-item"
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
  DrawerClose,
} from "@/components/ui/drawer"
import { cn } from "@/lib/utils"
import { toast } from "@/hooks/use-toast"
import { NoteGenModelLabel, noteGenModelDisplayName } from '@/components/notegen-model-label'
import {
  changePrimaryChatModel,
  collectGroupedChatModels,
  type GroupedChatModel,
} from "@/app/core/main/chat/model-selection"

function ModelListContent({
  groupedByConfig,
  primaryModel,
  onSelect,
}: {
  groupedByConfig: Record<string, GroupedChatModel[]>
  primaryModel?: string
  onSelect: (modelId: string) => void
}) {
  return (
    <div className="space-y-4">
      {Object.entries(groupedByConfig).map(([configTitle, models]) => (
        <div key={configTitle} className="space-y-1">
          <div className="px-2 text-xs font-medium text-muted-foreground">
            {configTitle}
          </div>
          {models.map((item) => {
            const isSelected = primaryModel === item.model.id

            return (
              <button
                key={item.model.id}
                onClick={() => onSelect(item.model.id)}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-3 text-sm font-medium rounded-lg text-left transition-colors",
                  isSelected ? "bg-accent" : "hover:bg-muted/50"
                )}
              >
                <NoteGenModelLabel model={item.model.model} builtin={item.configKey === 'note-gen-free'} showFree />
                <div
                  className={cn(
                    "ml-auto flex items-center justify-center w-5 h-5 rounded border transition-colors shrink-0",
                    isSelected
                      ? "bg-primary border-primary text-primary-foreground"
                      : "border-muted-foreground/30"
                  )}
                >
                  {isSelected && <Check className="size-3.5" />}
                </div>
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export function ModelSelector() {
  const common = useTranslations('common')
  const [open, setOpen] = useState(false)
  const primaryModel = useSettingStore(state => state.primaryModel)
  const aiModelList = useSettingStore(state => state.aiModelList)
  const groupedModels = useMemo(() => collectGroupedChatModels(aiModelList), [aiModelList])
  const { loading, agentState } = useChatStore()
  const t = useTranslations('record.chat.input.modelSelect')
  const tTools = useTranslations('record.chat.input.toolsMenu')

  async function modelSelectChangeHandler(modelId: string) {
    const nextModel = groupedModels.find(item => item.model.id === modelId)
    const previousModel = groupedModels.find(item => item.model.id === primaryModel)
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

  const groupedByConfig = groupedModels.reduce((acc, item) => {
    if (!acc[item.configTitle]) {
      acc[item.configTitle] = []
    }
    acc[item.configTitle].push(item)
    return acc
  }, {} as Record<string, GroupedChatModel[]>)

  const selectedModel = groupedModels.find((item) => item.model.id === primaryModel)
  const appliesNextTurn = Boolean(
    (loading || agentState.isRunning)
    && agentState.activeModelId
    && agentState.activeModelId !== primaryModel
  )
  const selectedModelLabel = selectedModel?.model.model || t('placeholder')
  const selectedDisplayName = noteGenModelDisplayName(selectedModelLabel, selectedModel?.configKey === 'note-gen-free')
  const displayedModelLabel = appliesNextTurn
    ? `${agentState.activeModelName || agentState.activeModelId} → ${selectedDisplayName}`
    : selectedDisplayName

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerTrigger asChild>
        <ChatToolItem
          icon={selectedModel ? BotMessageSquare : BotOff}
          title={tTools('model.title')}
          description={appliesNextTurn ? t('nextTurn', { model: selectedDisplayName }) : tTools('model.description')}
          onClick={event => {
            if (!supportsNoteGenModels() && !groupedModels.length) {
              event.preventDefault()
              void useInitialSetupStore.getState().openStep('model')
            }
          }}
          value={
            <span title={displayedModelLabel}>
              {appliesNextTurn && `${agentState.activeModelName || agentState.activeModelId} → `}
              {selectedDisplayName}
            </span>
          }
        />
      </DrawerTrigger>
      <DrawerContent aria-describedby={undefined} className="max-h-[70vh]">
        <DrawerHeader className="flex-row items-center gap-2 py-2">
          <DrawerTitle className="min-w-0 flex-1 text-start">{t('tooltip')}</DrawerTitle>
          <DrawerClose className="mobile-picker-done">{common('done')}</DrawerClose>
        </DrawerHeader>
        <div className="mobile-panel-end min-w-0 p-4">
          <ModelListContent
            groupedByConfig={groupedByConfig}
            primaryModel={primaryModel}
            onSelect={async (modelId) => {
              await modelSelectChangeHandler(modelId)
              setOpen(false)
            }}
          />
        </div>
      </DrawerContent>
    </Drawer>
  )
}
