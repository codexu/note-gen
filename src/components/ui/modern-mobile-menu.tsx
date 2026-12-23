'use client'

import type { LucideIcon } from 'lucide-react'

export interface InteractiveMenuItem {
  id: string
  label: string
  icon: LucideIcon
  isQuickAction?: boolean
}

interface InteractiveMenuProps {
  items: InteractiveMenuItem[]
  activeIndex: number
  pendingIndex?: number
  label: string
  quickActionOpen: boolean
  recordingLabel?: string
  onPressStart?: (index: number) => void
  onActiveIndexChange: (index: number) => void
}

// Equal tracks keep every tap target stationary, including during recording.
export function InteractiveMenu({
  items, activeIndex, pendingIndex = -1, label, quickActionOpen, recordingLabel, onPressStart, onActiveIndexChange,
}: InteractiveMenuProps) {
  return (
    <nav aria-label={label} className="mobile-tabs">
      {items.map(({ id, label, icon: Icon, isQuickAction }, index) => (
        <button
          key={id}
          type="button"
          className="mobile-tab"
          data-pending={index === pendingIndex || undefined}
          aria-busy={index === pendingIndex || undefined}
          aria-current={!isQuickAction && index === activeIndex ? 'page' : undefined}
          aria-label={isQuickAction && recordingLabel ? recordingLabel : label}
          aria-haspopup={isQuickAction && !recordingLabel ? 'dialog' : undefined}
          aria-expanded={isQuickAction && !recordingLabel ? quickActionOpen : undefined}
          data-quick={isQuickAction || undefined}
          data-recording={isQuickAction && recordingLabel ? true : undefined}
          onPointerDown={event => { if (event.isPrimary && event.button === 0) onPressStart?.(index) }}
          onClick={() => onActiveIndexChange(index)}
        >
          <span className="mobile-tab-icon"><Icon aria-hidden /></span>
          <span className="max-w-full truncate">{label}</span>
        </button>
      ))}
    </nav>
  )
}
