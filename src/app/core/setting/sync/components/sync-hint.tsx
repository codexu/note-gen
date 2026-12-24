'use client'

import { Info } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobileApp } from '@/hooks/use-mobile'

export function SyncHint({ text }: { text: string }) {
  const mobile = useIsMobileApp()
  const trigger = (
    <button type="button" aria-label={text}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-9">
      <Info aria-hidden className="size-3.5" />
    </button>
  )

  if (mobile) return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="top" className="leading-relaxed">{text}</PopoverContent>
    </Popover>
  )

  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent className="max-w-72 leading-relaxed">{text}</TooltipContent>
    </Tooltip>
  )
}
