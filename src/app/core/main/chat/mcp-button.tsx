'use client'

import * as React from 'react'
import { useState } from 'react'
import { Server, PlugZap, Globe, Terminal } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { TooltipButton } from '@/components/tooltip-button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { useMcpStore } from '@/stores/mcp'
import { useTranslations } from 'next-intl'

interface McpServerListProps {
  onInitialize?: boolean
  searchable?: boolean
}

export function McpServerList({ onInitialize = false, searchable = true }: McpServerListProps) {
  const t = useTranslations('mcp')
  const statusText = useTranslations('settings.mcp')
  const { servers, selectedServerIds, toggleServerSelection, initMcpData, serverStates } = useMcpStore()

  React.useEffect(() => {
    if (onInitialize) {
      void initMcpData()
    }
  }, [initMcpData, onInitialize])

  const enabledServers = servers.filter((server) => server.enabled)

  return (
    <Command>
      {searchable && <CommandInput placeholder={t('searchServers')} className="h-9" />}
      <CommandList className="max-h-72">
        <CommandEmpty>{enabledServers.length ? t('noServersFound') : t('noServers')}</CommandEmpty>
        <CommandGroup>
          {enabledServers.map((server) => {
            const state = serverStates.get(server.id)
            const status = state?.status || 'disconnected'
            const toolCount = state?.tools?.length || 0

            return (
              <CommandItem key={server.id} value={server.name} onSelect={() => toggleServerSelection(server.id)}>
                {server.type === 'stdio' ? <Terminal /> : <Globe />}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate">{server.name}</span>
                  {state?.progress && (
                    <span className="truncate text-xs text-muted-foreground">
                      {state.progress.message} {state.progress.value} / {state.progress.total ?? '…'}
                    </span>
                  )}
                </div>
                <Badge
                  variant={
                    status === 'connected'
                      ? 'success'
                      : status === 'needs_auth' || status === 'error'
                        ? 'destructive'
                        : 'secondary'
                  }
                >
                  {status === 'connected'
                    ? toolCount + ' ' + t('tools')
                    : status === 'needs_auth'
                      ? statusText('authorize')
                      : status === 'error'
                        ? statusText('error')
                        : status === 'connecting'
                          ? t('connecting')
                          : t('disconnected')}
                </Badge>
                <div
                  className="ml-2 shrink-0"
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <Switch
                    checked={selectedServerIds.includes(server.id)}
                    aria-label={`${t('selectServers')}: ${server.name}`}
                    onCheckedChange={() => toggleServerSelection(server.id)}
                  />
                </div>
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

export function McpButton() {
  const t = useTranslations('mcp')
  const [open, setOpen] = useState(false)
  const { selectedServerIds, initMcpData } = useMcpStore()

  function handleSetOpen(isOpen: boolean) {
    setOpen(isOpen)
    if (isOpen) {
      initMcpData()
    }
  }

  return (
    <Popover open={open} onOpenChange={handleSetOpen}>
      <PopoverTrigger asChild>
        <div className="hidden md:block relative">
          <TooltipButton
            icon={selectedServerIds.length ? <PlugZap className="size-4" /> : <Server className="size-4" />}
            tooltipText={t('selectServers')}
            size="icon"
            side="bottom"
          />
        </div>
      </PopoverTrigger>
      <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] p-0">
        <McpServerList />
      </PopoverContent>
    </Popover>
  )
}
