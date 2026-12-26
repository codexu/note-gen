'use client'

import { desktopShortcutBlocked } from '@/lib/desktop-keyboard'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { getPluginIcon } from './plugin-icon'
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command'
import { toast } from 'sonner'
import { useInitialSetupStore } from '@/stores/initial-setup'
import {
  executePluginUserCommand,
  getPluginCommands,
  subscribePluginCommands,
  type RegisteredPluginCommand,
} from '@/lib/plugins/command-registry'

export function PluginCommandPalette() {
  const t = useTranslations('settings.plugins.commandPalette')
  const [open, setOpen] = useState(false)
  const [commands, setCommands] = useState<RegisteredPluginCommand[]>(() => getPluginCommands())
  const setupVisible = useInitialSetupStore(state => state.visible)

  useEffect(() => subscribePluginCommands(() => setCommands(getPluginCommands())), [])
  if (useInputsChanged([setupVisible], true) && setupVisible) setOpen(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (useInitialSetupStore.getState().visible || event.isComposing || event.repeat || event.altKey) return
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        if (!open && desktopShortcutBlocked(event)) return
        event.preventDefault()
        setOpen((current) => !current)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [open])

  const runCommand = async (command: RegisteredPluginCommand) => {
    if (useInitialSetupStore.getState().visible) return
    setOpen(false)
    try {
      await executePluginUserCommand(command.id)
    } catch (error) {
      toast.error(command.title, {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <CommandDialog
      open={open && !setupVisible}
      onOpenChange={nextOpen => {
        if (nextOpen && useInitialSetupStore.getState().visible) return
        setOpen(nextOpen)
      }}
      title={t('title')}
      description={t('description')}
    >
      <Command>
      <CommandInput placeholder={t('placeholder')} />
      <CommandList>
        <CommandEmpty>{t('empty')}</CommandEmpty>
        <CommandGroup heading={t('group')}>
          {commands.map((command) => {
            const Icon = getPluginIcon(command.icon)
            // cmdk ranks prefix matches first. Searching a plugin name should open
            // its main view or dialog before offering actions that need a form.
            const primary = command.id === `${command.pluginId}.open`
            return (
              <CommandItem
                key={command.id}
                value={`${primary ? command.pluginName : command.title} ${command.id}`}
                keywords={[primary ? command.title : command.pluginName, command.description ?? '', ...(command.keywords ?? [])]}
                onSelect={() => void runCommand(command)}
              >
                <Icon aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{command.title}</div>
                  <div className="truncate text-xs text-muted-foreground">{command.pluginName}</div>
                </div>
                {command.suggestedShortcut ? (
                  <CommandShortcut>{command.suggestedShortcut}</CommandShortcut>
                ) : null}
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
      </Command>
    </CommandDialog>
  )
}
