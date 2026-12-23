'use client'

import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { buildMobileEditorContextBarViewModel } from './mobile-editor-context-bar-view-model'

const toggles = new Set([
  'bold', 'italic', 'underline', 'strike', 'code', 'highlight',
  'blockquote', 'bulletList', 'orderedList', 'taskList', 'codeBlock',
])

interface MobileEditorContextBarProps {
  actions: string[]
  pressed: string[]
  history: { undo: boolean, redo: boolean }
  onAction: (action: string) => void
}

export function MobileEditorContextBar({ actions, pressed, history, onAction }: MobileEditorContextBarProps) {
  const t = useTranslations('mobile.editorTools')
  const { items } = buildMobileEditorContextBarViewModel(actions)
  return items.map(({ action, icon: Icon }) => {
    const selected = pressed.includes(action)
    const disabled = (action === 'undo' || action === 'redo') && !history[action]
    return (
      <Button
        key={action}
        type="button"
        aria-label={t(action)}
        aria-pressed={toggles.has(action) ? selected : undefined}
        title={t(action)}
        variant="ghost"
        size="icon"
        disabled={disabled}
        className={cn(
          'size-11 shrink-0 rounded-lg text-foreground active:bg-muted',
          selected && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
          action === 'delete-image' && 'text-destructive hover:bg-destructive/10 hover:text-destructive',
        )}
        onClick={() => onAction(action)}
      >
        <Icon aria-hidden />
      </Button>
    )
  })
}

export default MobileEditorContextBar
