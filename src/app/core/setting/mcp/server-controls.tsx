'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { History, CircleAlert, CircleCheck, Trash2, Pencil } from 'lucide-react'
import {
  Sheet,
  SheetTrigger,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetContent,
} from '@/components/ui/sheet'
import { Empty, EmptyHeader, EmptyTitle, EmptyMedia } from '@/components/ui/empty'
import {
  ItemGroup,
  Item,
  ItemMedia,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
} from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useToast } from '@/hooks/use-toast'
import { useMcpStore } from '@/stores/mcp'
import { mcpServerManager as manager } from '@/lib/mcp/server-manager'
import { authorize } from '@/lib/mcp/oauth'
import { useMcpEvents, sanitizeMcpError } from '@/lib/mcp/diagnostics'
import { stringMap } from '@/lib/mcp/config'
import { estimateTokens } from '@/lib/ai/token-counter'
import type { MCPServerConfig, MCPTool } from '@/lib/mcp/types'
import { isMobileDevice } from '@/lib/check'

export function McpDiagnostics() {
  const t = useTranslations('settings.mcp')
  const events = useMcpEvents((state) => state.events)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [filter, setFilter] = useState('')
  const visible = events.filter(
    (event) =>
      (!errorsOnly || event.error) &&
      [event.server, event.method, event.error].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  )
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={t('recent')} title={t('recent')}>
          <History data-icon="inline-start" />
          <span className="hidden @2xl:inline">{t('recent')}</span>
        </Button>
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="gap-1 px-5 py-5 pr-12">
          <SheetTitle>
            {t('recent')} · {events.length}
          </SheetTitle>
          <SheetDescription>{t('logHelp')}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-wrap items-center gap-3 border-b px-5 pb-4">
          <Input
            className="min-w-28 flex-1"
            placeholder={t('searchLog')}
            aria-label={t('searchLog')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Label>
            <Switch checked={errorsOnly} onCheckedChange={setErrorsOnly} />
            {t('errorsOnly')}
          </Label>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('clearLog')}
            title={t('clearLog')}
            disabled={!events.length}
            onClick={() => useMcpEvents.setState({ events: [] })}
          >
            <Trash2 />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {visible.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <History />
                </EmptyMedia>
                <EmptyTitle>{events.length ? t('noMatches') : t('emptyLog')}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
          <ItemGroup>
            {visible.map((event, index) => (
              <Item key={event.at + '-' + index} variant="outline" size="xs" className="flex-nowrap">
                <ItemMedia variant="icon">
                  {event.error ? (
                    <CircleAlert className="text-destructive" />
                  ) : (
                    <CircleCheck className="text-success" />
                  )}
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="max-w-full">
                    <span className="truncate">{event.server}</span>
                  </ItemTitle>
                  <ItemDescription className="break-all">
                    <code>{event.method}</code>
                  </ItemDescription>
                  {event.error && (
                    <ItemDescription className="line-clamp-none break-all">{event.error}</ItemDescription>
                  )}
                </ItemContent>
                <ItemActions className="flex-col items-end gap-1">
                  <time className="text-xs text-muted-foreground tabular-nums">
                    {new Date(event.at).toLocaleTimeString()}
                  </time>
                  {event.elapsed != null && <Badge variant="secondary">{event.elapsed} ms</Badge>}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </div>
      </SheetContent>
    </Sheet>
  )
}

function RequestDialog({ server, tool }: { server: MCPServerConfig; tool?: MCPTool }) {
  const t = useTranslations('settings.mcp')
  const [args, setArgs] = useState('{}')
  const [name, setName] = useState('')
  const [output, setOutput] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  async function run() {
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    try {
      const client = manager.getClient(server.id)
      if (!client) throw new Error(t('disconnected'))
      const data: unknown = JSON.parse(args)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(t('jsonInvalidFormat'))
      const result = tool
        ? await manager.callTool(server.id, tool.name, data as Record<string, unknown>, controller.signal)
        : name
          ? await client.getPrompt(name, stringMap(data))
          : await client.listPrompts()
      setOutput(JSON.stringify(result, null, 2).slice(0, 64000))
    } catch (error) {
      setOutput(sanitizeMcpError(error))
    } finally {
      setBusy(false)
      active.current = null
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          active.current?.abort()
          setOutput('')
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {tool ? t('debug') : t('prompts')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {server.name} · {tool?.name ?? t('prompts')}
          </DialogTitle>
          <DialogDescription>{tool ? t('debugWarning') : t('promptHelp')}</DialogDescription>
        </DialogHeader>
        {tool ? (
          <pre className="max-h-32 overflow-auto text-xs">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
        ) : (
          <Input
            aria-label={t('promptName')}
            value={name}
            placeholder={t('promptName')}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        <Field>
          <FieldLabel>{t('args')} · JSON</FieldLabel>
          <Textarea
            aria-label={t('args')}
            spellCheck={false}
            className="font-mono"
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
        </Field>
        <Button disabled={busy} onClick={() => void run()}>
          {tool ? t('execute') : t('fetchPrompt')}
        </Button>
        {output && (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
            {output}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function ToolControls({ server, tool }: { server: MCPServerConfig; tool: MCPTool }) {
  const t = useTranslations('settings.mcp')
  const policy = server.toolPolicy?.[tool.name] ?? 'inherit'
  const { toast } = useToast()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">
        ≈ {estimateTokens(JSON.stringify(tool.inputSchema))} tokens
      </span>
      <Select
        value={policy}
        onValueChange={(value) => {
          const toolPolicy = { ...server.toolPolicy }
          if (value === 'inherit') delete toolPolicy[tool.name]
          else if (value === 'auto-read' || value === 'ask' || value === 'disabled') toolPolicy[tool.name] = value
          void useMcpStore
            .getState()
            .updateServer(server.id, { toolPolicy })
            .catch((error) => toast({ description: String(error), variant: 'destructive' }))
        }}
      >
        <SelectTrigger aria-label={tool.name}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {(['inherit', 'ask', 'auto-read', 'disabled'] as const).map((v) => (
              <SelectItem key={v} value={v}>
                {t(v)}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {policy !== 'disabled' && <RequestDialog server={server} tool={tool} />}
    </div>
  )
}

function OAuthDialog({ server }: { server: MCPServerConfig }) {
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [options, setOptions] = useState({
    clientId: server.oauth?.clientId ?? '',
    authorizationUrl: server.oauth?.authorizationUrl ?? '',
    tokenUrl: server.oauth?.tokenUrl ?? '',
    scope: server.oauth?.scope ?? '',
  })
  async function login() {
    setBusy(true)
    try {
      const updated = await authorize(server, options)
      setOpen(false)
      if (updated.enabled) await manager.reconnectServer(updated)
    } catch (error) {
      toast({ description: sanitizeMcpError(error), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          OAuth
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[88dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>OAuth · {server.name}</DialogTitle>
          <DialogDescription>{t('oauthHelp')}</DialogDescription>
        </DialogHeader>
        {(['clientId', 'authorizationUrl', 'tokenUrl', 'scope'] as const).map((key) => (
          <Field key={key}>
            <FieldLabel>{t(key)}</FieldLabel>
            <Input
              aria-label={t(key)}
              value={options[key]}
              onChange={(e) => setOptions({ ...options, [key]: e.target.value })}
            />
          </Field>
        ))}
        <Button disabled={busy} onClick={() => void login()}>
          {t('authorize')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}

export function ServerControls({ server, onEdit }: { server: MCPServerConfig; onEdit: () => void }) {
  const t = useTranslations('settings.mcp')
  const state = useMcpStore((store) => store.serverStates.get(server.id))
  const { toast } = useToast()
  const progress = state?.progress
  const mobile = isMobileDevice()
  const canRetry = server.enabled && state?.status === 'error' && !(server.type === 'stdio' && mobile)

  function retryConnection() {
    void manager.connectServer(server).catch((error) => {
      toast({ description: sanitizeMcpError(error), variant: 'destructive' })
    })
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onEdit}>
          <Pencil data-icon="inline-start" />
          {t('editServer')}
        </Button>
        {server.type === 'http' && !mobile && <OAuthDialog server={server} />}
        {state?.capabilities?.prompts && <RequestDialog server={server} />}
      </div>
      {progress && (
        <span>
          {progress.message} {progress.value} / {progress.total ?? '…'}
        </span>
      )}
      {server.enabled && (state?.status === 'error' || state?.status === 'needs_auth') && (
        <Alert variant="destructive" className="min-h-10 items-center">
          <AlertDescription className="break-all">
            {state.error || t(state.status === 'needs_auth' ? 'authorize' : 'error')}
            {state.retryAt && <p>{t('retryAt', { time: new Date(state.retryAt).toLocaleTimeString() })}</p>}
          </AlertDescription>
          {canRetry && (
            <AlertAction>
              <Button variant="outline" size="xs" onClick={retryConnection}>
                {t('retry')}
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}
    </div>
  )
}
