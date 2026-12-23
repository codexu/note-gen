'use client'

import { useCallback, useState } from 'react'
import { useMobileSettingAdd } from '../components/setting-base'
import { CollectionSearch } from '../components/setting-collection'
import { useTranslations } from 'next-intl'
import {
  ItemGroup,
  Item,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemMedia,
  ItemActions,
  ItemFooter,
} from '@/components/ui/item'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group'
import { Sheet, SheetHeader, SheetTitle, SheetContent, SheetDescription } from '@/components/ui/sheet'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { sanitizeMcpError } from '@/lib/mcp/diagnostics'
import { Switch } from '@/components/ui/switch'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Plus,
  Pencil,
  Trash2,
  Terminal,
  Globe,
  Search,
  Ellipsis,
  FileJson,
  PlugZap,
  Copy,
  CopyCheck,
  ShieldAlert,
  Store,
  SlidersHorizontal,
} from 'lucide-react'
import { useMcpStore } from '@/stores/mcp'
import { ServerConfigDialog } from './server-config-dialog'
import { JsonImportDialog } from './json-import-dialog'
import type { MCPServerConfig } from '@/lib/mcp/types'
import { useToast } from '@/hooks/use-toast'
import { mcpServerManager } from '@/lib/mcp/server-manager'
import { Spinner } from '@/components/ui/spinner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

import { McpDiagnostics, ServerControls, ToolControls } from './server-controls'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'

function endpoint(server: MCPServerConfig) {
  if (server.type === 'stdio')
    return [server.command, server.marketPackage?.identifier].filter(Boolean).join(' · ')
  try {
    return new URL(server.url ?? '').origin
  } catch {
    return 'HTTP'
  }
}

export function ServerList({ mobile = false, onBrowse }: { mobile?: boolean; onBrowse?: () => void }) {
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const { servers, updateServer, deleteServer, getServerState, storageError, loadMcpConfig, saveDefault } =
    useMcpStore()

  const initialized = useMcpStore((state) => state.initialized)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingServer, setEditingServer] = useState<MCPServerConfig | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [jsonImportOpen, setJsonImportOpen] = useState(false)
  const [serverToDelete, setServerToDelete] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string>()
  const [query, setQuery] = useState('')
  const [toolQuery, setToolQuery] = useState('')
  const [privateOpen, setPrivateOpen] = useState(false)
  const [pending, setPending] = useState<Set<string>>(new Set())
  const selected = servers.find((server) => server.id === detailId)
  const selectedState = selected ? getServerState(selected.id) : undefined
  const tools = selectedState?.tools ?? []
  const matches = tools.filter((tool) =>
    [tool.name, tool.description].join(' ').toLowerCase().includes(toolQuery.trim().toLowerCase()),
  )
  const filtered = servers.filter((server) =>
    [server.name, endpoint(server), server.type].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  const connected = servers.filter(
    (server) => server.enabled && getServerState(server.id)?.status === 'connected',
  ).length

  const [testingAll, setTestingAll] = useState(false)

  async function copyServers(includePrivate: boolean) {
    try {
      const data = servers.map((s) => {
        if (s.type === 'stdio') {
          const args = includePrivate ? s.args : []
          return {
            name: s.name,
            type: s.type,
            command: s.command,
            args,
            env: includePrivate ? s.env : undefined,
            enabled: false,
          }
        }
        const url = new URL(s.url!)
        return {
          name: s.name,
          type: s.type,
          url: includePrivate ? s.url : url.origin,
          headers: includePrivate ? s.headers : undefined,
          enabled: false,
        }
      })
      await writeText(JSON.stringify(data, null, 2))
      toast({ description: t(includePrivate ? 'copiedPrivate' : 'exported') })
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    }
  }

  const handleAddServer = useCallback(() => {
    setEditingServer(null)
    setDialogOpen(true)
  }, [])
  const addInHeader = useMobileSettingAdd(t('addServer'), handleAddServer, mobile && servers.length > 0)

  const handleEditServer = (server: MCPServerConfig) => {
    setEditingServer(server)
    setDialogOpen(true)
  }

  const handleDeleteClick = (serverId: string) => {
    setServerToDelete(serverId)
    setDeleteDialogOpen(true)
  }

  const handleServerEnabledChange = async (server: MCPServerConfig, enabled: boolean) => {
    setPending((ids) => new Set(ids).add(server.id))
    try {
      if (!enabled) await mcpServerManager.disconnectServer(server.id)
      await updateServer(server.id, { enabled })
      if (enabled) await mcpServerManager.connectServer({ ...server, enabled: true })
    } catch (error) {
      toast({ description: sanitizeMcpError(error), variant: 'destructive' })
    } finally {
      setPending((ids) => {
        const next = new Set(ids)
        next.delete(server.id)
        return next
      })
    }
  }

  const handleDeleteConfirm = async () => {
    if (serverToDelete) {
      await mcpServerManager.disconnectServer(serverToDelete)
      await deleteServer(serverToDelete)
      toast({ description: t('serverDeleted') })
      setServerToDelete(null)
    }
    setDeleteDialogOpen(false)
  }

  function renderStatus(server: MCPServerConfig) {
    const status = server.enabled ? getServerState(server.id)?.status ?? 'disconnected' : 'disabled'
    const failed = status === 'error' || status === 'needs_auth'
    return (
      <Badge variant={failed ? 'destructive' : status === 'connected' ? 'success' : 'secondary'}>
        {status === 'connecting' && <Spinner aria-hidden="true" />}
        {t(status === 'needs_auth' ? 'authorize' : status)}
      </Badge>
    )
  }

  const handleTestAllConnections = async () => {
    setTestingAll(true)
    const enabledServers = servers.filter((s) => s.enabled)

    try {
      const result = await mcpServerManager.testConnections(enabledServers)

      const description =
        result.failed === 0
          ? t('testAllCompleted')
          : `${t('testAllCompleted')} (${result.success}/${result.total})`

      toast({
        description,
        variant: result.failed === 0 ? 'default' : 'destructive',
      })
    } catch {
      toast({
        description: t('testAllFailed'),
        variant: 'destructive',
      })
    } finally {
      setTestingAll(false)
    }
  }

  if (!initialized && !storageError)
    return (
      <div className="flex justify-center py-12" aria-busy="true">
        <Spinner />
      </div>
    )

  return (
    <div className="flex flex-col gap-4">
      {storageError && (
        <Alert variant="destructive">
          <AlertDescription className="flex-row flex-wrap items-center justify-between gap-2">
            {storageError}
            <Button variant="outline" onClick={() => void loadMcpConfig()}>
              {t('retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className={cn('flex flex-wrap items-center gap-2', !mobile && !servers.length && 'hidden')}>
        {servers.length > 0 && (mobile ? (
          <CollectionSearch value={query} onChange={setQuery} placeholder={t('filterServers')} />
        ) : (
          <InputGroup className="min-w-32 flex-1">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              placeholder={t('filterServers')}
              aria-label={t('filterServers')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </InputGroup>
        ))}
        {mobile && <McpDiagnostics />}
        <div className="ml-auto flex items-center gap-2">
          {servers.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" title={t('more')} aria-label={t('more')}>
                  {testingAll ? <Spinner /> : <Ellipsis />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-max max-w-[88vw]">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    disabled={testingAll || !servers.some((s) => s.enabled)}
                    onSelect={() => void handleTestAllConnections()}
                  >
                    <PlugZap />
                    {t('testAll')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void saveDefault()
                        .then(() => toast({ description: t('defaultSaved') }))
                        .catch((error) => toast({ description: String(error), variant: 'destructive' }))
                    }
                  >
                    <CopyCheck />
                    {t('defaultSelection')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => setJsonImportOpen(true)}>
                    <FileJson />
                    {t('importJson')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void copyServers(false)}>
                    <Copy />
                    {t('export')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setPrivateOpen(true)}>
                    <ShieldAlert />
                    {t('copyPrivate')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!addInHeader && servers.length > 0 && (
            <Button onClick={handleAddServer}>
              <Plus data-icon="inline-start" />
              {t('addServer')}
            </Button>
          )}
        </div>
      </div>
      {servers.length === 0 ? (
        <Empty className="border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugZap />
            </EmptyMedia>
            <EmptyTitle>{t('emptyTitle')}</EmptyTitle>
            <EmptyDescription>{mobile ? t('mobileHttpOnlyDesc') : t('emptyHelp')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row flex-wrap justify-center">
            {onBrowse && (
              <Button onClick={onBrowse}>
                <Store />
                {t('browse')}
              </Button>
            )}
            <Button variant={onBrowse ? 'outline' : 'default'} onClick={handleAddServer}>
              <Plus />
              {t('addServer')}
            </Button>
            <Button variant="ghost" onClick={() => setJsonImportOpen(true)}>
              <FileJson />
              {t('importJson')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {query ? t('matches', { count: filtered.length }) : t('summary', { connected, total: servers.length })}
          </p>
          {filtered.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{t('noMatches')}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <ItemGroup className="gap-2">
              {filtered.map((server) => {
                const state = getServerState(server.id)
                const Icon = server.type === 'stdio' ? Terminal : Globe
                return (
                  <Item key={server.id} variant="outline" size="sm" className={cn('relative min-w-0 flex-nowrap', mobile && 'setting-collection-row')}>
                    <ItemMedia variant="icon">
                      <Icon />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="max-w-full">
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="min-w-0 px-0 after:absolute after:inset-0"
                          aria-haspopup="dialog"
                          onClick={() => {
                            setToolQuery('')
                            setDetailId(server.id)
                          }}
                        >
                          <span className="truncate">{server.name}</span>
                        </Button>
                        {renderStatus(server)}
                      </ItemTitle>
                      <ItemDescription className="flex min-w-0 items-center gap-2">
                        <span className="truncate">{endpoint(server)}</span>
                        {server.enabled && state?.status === 'connected' && (
                          <span className="shrink-0">
                            · {state.tools.length} {t('tools')}
                          </span>
                        )}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="relative">
                      <Switch
                        checked={server.enabled}
                        disabled={pending.has(server.id) || (mobile && server.type === 'stdio' && !server.enabled)}
                        onCheckedChange={(enabled) => void handleServerEnabledChange(server, enabled)}
                        aria-label={t('serverEnabled') + ' ' + server.name}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={t('more') + ' ' + server.name}>
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-max">
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              onSelect={() => {
                                setToolQuery('')
                                setDetailId(server.id)
                              }}
                            >
                              <SlidersHorizontal />
                              {t('details')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => handleEditServer(server)}>
                              <Pencil />
                              {t('editServer')}
                            </DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" onSelect={() => handleDeleteClick(server.id)}>
                              <Trash2 />
                              {t('delete')}
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </ItemActions>
                  </Item>
                )
              })}
            </ItemGroup>
          )}
        </>
      )}
      <Sheet
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setDetailId(undefined)
        }}
      >
        {selected && (
          <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
            <SheetHeader className="gap-1.5 border-b px-5 py-5 pr-12">
              <SheetTitle className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-all">{selected.name}</span>
                {renderStatus(selected)}
              </SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 break-all">{endpoint(selected)}</span>
                {selectedState?.protocolVersion && (
                  <span className="whitespace-nowrap">· MCP {selectedState.protocolVersion}</span>
                )}
              </SheetDescription>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
              <ServerControls server={selected} onEdit={() => handleEditServer(selected)} />
              {selected.enabled && selectedState?.status === 'connected' && (
                <>
                  <Separator />
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-medium">
                      {t('tools')} · {tools.length}
                    </h3>
                    {tools.length > 0 && (
                      <InputGroup className="max-w-56 flex-1">
                        <InputGroupAddon>
                          <Search />
                        </InputGroupAddon>
                        <InputGroupInput
                          placeholder={t('searchTools')}
                          aria-label={t('searchTools')}
                          value={toolQuery}
                          onChange={(e) => setToolQuery(e.target.value)}
                        />
                      </InputGroup>
                    )}
                  </div>
                  {!matches.length ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>{t('noToolsFound')}</EmptyTitle>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <ItemGroup>
                      {matches.map((tool) => (
                        <Item key={tool.name} variant="outline" size="sm">
                          <ItemContent className="min-w-0">
                            <ItemTitle className="max-w-full">
                              <code className="break-all">{tool.name}</code>
                            </ItemTitle>
                            {tool.description && (
                              <ItemDescription className="line-clamp-none break-words">
                                {tool.description}
                              </ItemDescription>
                            )}
                            {tool.inputSchema?.properties && (
                              <ItemDescription className="line-clamp-none break-all">
                                {t('parameters')} · {Object.keys(tool.inputSchema.properties).join(', ')}
                              </ItemDescription>
                            )}
                          </ItemContent>
                          <ItemFooter>
                            <ToolControls server={selected} tool={tool} />
                          </ItemFooter>
                        </Item>
                      ))}
                    </ItemGroup>
                  )}
                </>
              )}
            </div>
          </SheetContent>
        )}
      </Sheet>
      <AlertDialog open={privateOpen} onOpenChange={setPrivateOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('copyPrivate')}</AlertDialogTitle>
            <AlertDialogDescription>{t('privateWarning')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void copyServers(true)}>{t('copyPrivate')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ServerConfigDialog open={dialogOpen} onOpenChange={setDialogOpen} editingServer={editingServer} />

      <JsonImportDialog open={jsonImportOpen} onOpenChange={setJsonImportOpen} />

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('deleteServerTitle')} · {servers.find((server) => server.id === serverToDelete)?.name}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('deleteServerDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                void handleDeleteConfirm().catch((error) =>
                  toast({ description: String(error), variant: 'destructive' }),
                )
              }
            >
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
