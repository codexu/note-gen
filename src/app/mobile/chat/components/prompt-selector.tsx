"use client"

import * as React from "react"
import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { Check, Drama } from "lucide-react"
import usePromptStore from "@/stores/prompt"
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

function PromptListContent({
  promptList,
  currentPromptId,
  onSelect,
}: {
  promptList: { id: string; title: string }[]
  currentPromptId?: string
  onSelect: (id: string) => void
}) {
  return (
    <div className="space-y-1">
      {promptList.map((item) => {
        const isSelected = currentPromptId === item.id

        return (
          <button
            key={item.id}
            onClick={() => onSelect(item.id)}
            className={cn(
              "w-full flex items-center justify-between gap-3 px-3 py-3 rounded-lg text-left transition-colors",
              isSelected ? "bg-accent" : "hover:bg-muted/50"
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium text-sm truncate">{item.title}</div>
            </div>
            <div
              className={cn(
                "flex items-center justify-center w-5 h-5 rounded border transition-colors shrink-0",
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
  )
}

export function PromptSelector() {
  const { promptList, currentPrompt, initPromptData, setCurrentPrompt } = usePromptStore()
  const common = useTranslations('common')
  const [open, setOpen] = useState(false)
  const t = useTranslations('record.chat.input.promptSelect')
  const tTools = useTranslations('record.chat.input.toolsMenu')

  useEffect(() => {
    initPromptData()
  }, [])

  async function promptSelectChangeHandler(id: string) {
    const selectedPrompt = promptList.find(item => item.id === id)
    if (!selectedPrompt) return
    await setCurrentPrompt(selectedPrompt)
  }

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerTrigger asChild>
        <ChatToolItem
          icon={Drama}
          title={tTools('prompt.title')}
          description={tTools('prompt.description')}
          value={<span title={currentPrompt?.title}>{currentPrompt?.title || '-'}</span>}
        />
      </DrawerTrigger>
      <DrawerContent aria-describedby={undefined} className="max-h-[70vh]">
        <DrawerHeader className="flex-row items-center gap-2 py-2">
          <DrawerTitle className="min-w-0 flex-1 text-start">{t('tooltip')}</DrawerTitle>
          <DrawerClose className="mobile-picker-done">{common('done')}</DrawerClose>
        </DrawerHeader>
        <div className="mobile-panel-end p-4">
          <PromptListContent
            promptList={promptList.map(({ id, title }) => ({ id, title }))}
            currentPromptId={currentPrompt?.id}
            onSelect={async (id) => {
              await promptSelectChangeHandler(id)
              setOpen(false)
            }}
          />
        </div>
      </DrawerContent>
    </Drawer>
  )
}
