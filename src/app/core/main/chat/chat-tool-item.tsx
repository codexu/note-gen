'use client'

import * as React from 'react'
import { ChevronRight, Link2, TextCursorInput, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslations } from 'next-intl'
import useSettingStore from '@/stores/setting'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

type ChatToolItemProps = Omit<React.ComponentProps<typeof Button>, 'children' | 'title' | 'value'> & {
  icon: LucideIcon
  title: string
  description: string
  value?: React.ReactNode
}

export const ChatToolItem = React.forwardRef<HTMLButtonElement, ChatToolItemProps>(function ChatToolItem({
  icon: Icon,
  title,
  description,
  value,
  className,
  ...props
}, ref) {
  return (
    <Button
      {...props}
      ref={ref}
      type="button"
      variant="ghost"
      title={description}
      aria-description={description}
      className={cn('h-11 w-full min-w-0 justify-start gap-3 px-2 md:h-10', className)}
    >
      <Icon aria-hidden className="size-4" />
      <span className="min-w-0 flex-1 truncate text-left">{title}</span>
      {value && <span className="max-w-[52%] truncate text-xs font-normal text-muted-foreground">{value}</span>}
      <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
    </Button>
  )
})

type ChatToolSwitchProps = Pick<ChatToolItemProps, 'icon' | 'title' | 'description'> & {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

export function ChatToolSwitch({ icon: Icon, title, description, checked, onCheckedChange }: ChatToolSwitchProps) {
  const id = React.useId()

  return (
    <label
      htmlFor={id}
      title={description}
      className="flex h-11 min-w-0 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm font-medium hover:bg-muted md:h-10"
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <Switch id={id} checked={checked} aria-description={description} onCheckedChange={onCheckedChange} />
    </label>
  )
}

export function AutoConversationTitle() {
  const t = useTranslations('record.chat.input.toolsMenu.autoTitle')
  const enabled = useSettingStore(state => state.autoConversationTitle)
  const setEnabled = useSettingStore(state => state.setAutoConversationTitle)

  return (
    <ChatToolSwitch
      icon={TextCursorInput}
      title={t('title')}
      description={t('description')}
      checked={enabled}
      onCheckedChange={setEnabled}
    />
  )
}

export function AutoLinkOpenContent() {
  const t = useTranslations('record.chat.input.toolsMenu.autoLink')
  const enabled = useSettingStore(state => state.autoLinkOpenContent)
  const setEnabled = useSettingStore(state => state.setAutoLinkOpenContent)

  return (
    <ChatToolSwitch
      icon={Link2}
      title={t('title')}
      description={t('description')}
      checked={enabled}
      onCheckedChange={setEnabled}
    />
  )
}
