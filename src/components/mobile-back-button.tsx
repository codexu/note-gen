"use client"

import { ArrowLeft, ChevronLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface MobileBackButtonProps {
  label: string
  onClick: () => void
  className?: string
}

export function MobileBackButton({
  label,
  onClick,
  className,
}: MobileBackButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("mobile-back-button size-11 shrink-0 rounded-full", className)}
      onClick={onClick}
      aria-label={label}
    >
      <ArrowLeft className="mobile-back-arrow" />
      <ChevronLeft className="mobile-back-chevron" />
    </Button>
  )
}
