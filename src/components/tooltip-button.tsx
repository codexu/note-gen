"use client"

import { Kbd } from "@/components/ui/kbd"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useIsMobileApp } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

export function ButtonTooltip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild aria-label={label}>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="pointer-events-none z-[60]">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function TooltipButton({
  icon,
  tooltipText,
  shortcut,
  variant = "ghost",
  size = "icon",
  side = "top",
  buttonClassName,
  buttonId,
  className,
  ...props
}: React.ComponentProps<typeof Button> & {
  icon: React.ReactNode
  tooltipText: string
  shortcut?: string
  side?: "top" | "right" | "bottom" | "left"
  buttonClassName?: string
  buttonId?: string
}) {
  const isMobile = useIsMobileApp()
  const button = (
    <Button
      type="button"
      id={buttonId}
      size={size}
      variant={variant}
      aria-label={tooltipText}
      {...props}
      className={cn("relative", buttonClassName, className)}
      title={isMobile ? tooltipText : undefined}
    >
      {icon}
    </Button>
  )

  if (isMobile) return button

  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={side} className="pointer-events-none">
        {tooltipText}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}
