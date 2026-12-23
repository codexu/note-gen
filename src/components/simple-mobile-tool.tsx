'use client'

import { Button } from "@/components/ui/button"
import { AudioLines, Camera, CheckSquare, ImagePlus, Link, Mic, Paperclip, Sparkles, SquarePen, Type } from "lucide-react"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"

interface SimpleMobileToolProps {
  toolId: string
  onToolClick?: (toolId: string) => void
  label?: string
  active?: boolean
}

export function SimpleMobileTool({ toolId, onToolClick, label, active = false }: SimpleMobileToolProps) {
  const t = useTranslations()

  const getToolInfo = (id: string) => {
    switch (id) {
      case 'text':
        return { icon: <Type className="size-4" />, label: t('record.mark.type.text') }
      case 'recording':
        return { icon: <Mic className="size-4" />, label: t('record.mark.type.recording') }
      case 'image':
        return { icon: <ImagePlus className="size-4" />, label: t('mobile.chat.drawer.attachments.gallery') }
      case 'camera':
        return { icon: <Camera className="size-4" />, label: t('mobile.chat.drawer.attachments.camera') }
      case 'audio':
        return { icon: <AudioLines className="size-4" />, label: t('record.capture.importAudio') }
      case 'link':
        return { icon: <Link className="size-4" />, label: t('record.mark.type.link') }
      case 'file':
        return { icon: <Paperclip className="size-4" />, label: t('record.mark.type.file') }
      case 'todo':
        return { icon: <CheckSquare className="size-4" />, label: t('record.mark.type.todo') }
      case 'write':
        return { icon: <SquarePen className="size-4" />, label: t('navigation.write') }
      case 'organize':
        return { icon: <Sparkles className="size-4" />, label: t('record.chat.note.organize') }
      default:
        return { icon: null, label: '' }
    }
  }

  const toolInfo = getToolInfo(toolId)
  const toolLabel = label ?? toolInfo.label

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={() => onToolClick?.(toolId)}
      className={cn(
        'h-auto min-h-14 min-w-0 justify-start gap-2 rounded-xl px-2 py-2 text-left whitespace-normal active:bg-muted',
        active && 'text-destructive',
      )}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted">
        {toolInfo.icon}
      </span>
      <span className="min-w-0 leading-snug">{toolLabel}</span>
    </Button>
  )
}
