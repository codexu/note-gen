'use client'

import { invoke } from '@tauri-apps/api/core'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { AlertTriangle, Cable, Copy, KeyRound, Network, Waypoints } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { z } from 'zod'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/hooks/use-toast'
import { supportsNativeDeveloperTools } from '@/lib/developer-tools'
import type { LocalMcpConnectionSecret, LocalMcpStatus } from '@/lib/local-mcp/types'
import { getWorkspacePath } from '@/lib/workspace'
import useSettingStore from '@/stores/setting'

import { SettingSection } from '../components/setting-base'

type NetworkAction = 'toggle' | 'copy' | 'host'
type PendingAction = NetworkAction | 'reset' | 'port' | null

const DEFAULT_HOST = '127.0.0.1'
const ALL_IPV4 = '0.0.0.0'
const ipAddress = z.union([z.ipv4(), z.ipv6()])

function isLoopback(host: string) {
  return host.startsWith('127.') || host === '::1'
}

function toEndpointHost(host: string) {
  if (host === ALL_IPV4) return DEFAULT_HOST
  if (host === '::') return '[::1]'
  return host.includes(':') ? `[${host}]` : host
}

function connectionConfig(url: string, token: string) {
  return JSON.stringify({
    name: 'notegen',
    transport: 'streamable-http',
    url,
    headers: { Authorization: `Bearer ${token}` },
  }, null, 2)
}

export function LocalMcpServer() {
  const t = useTranslations('settings.localMcp')
  const { toast } = useToast()
  const [status, setStatus] = useState<LocalMcpStatus | null>(null)
  const [workspace, setWorkspace] = useState('')
  const [portDraft, setPortDraft] = useState('37422')
  const [scope, setScope] = useState(DEFAULT_HOST)
  const [customHost, setCustomHost] = useState('')
  const [confirmation, setConfirmation] = useState<NetworkAction | null>(null)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [secret, setSecret] = useState<LocalMcpConnectionSecret | null>(null)
  const workspacePath = useSettingStore(state => state.workspacePath)
  const desktop = supportsNativeDeveloperTools()
  const host = status?.host ?? DEFAULT_HOST
  const endpoint = `http://${toEndpointHost(host)}:${status?.port ?? 37422}/mcp`
  const wildcard = host === ALL_IPV4 || host === '::'
  const exposed = status?.enabled && !status.serverError && !isLoopback(host)
  const hostDraft = scope === 'custom' ? customHost.trim() : scope
  const hostChanged = status !== null && hostDraft !== host
  const hostIsInvalid = !ipAddress.safeParse(hostDraft).success
  const parsedPort = Number(portDraft)
  const portIsInvalid = portDraft.length === 0 || !Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535
  const busy = pendingAction !== null
  const config = secret ? connectionConfig(endpoint, secret.token) : null

  function requestAction(action: NetworkAction) {
    const needsConfirmation = action === 'host'
      ? !isLoopback(hostDraft)
      : !status?.enabled && !isLoopback(host)
    if (needsConfirmation) setConfirmation(action)
    else runAction(action)
  }

  function runAction(action: NetworkAction) {
    if (action === 'host') void saveHost()
    else if (action === 'toggle') void toggle(true)
    else void copyConnectionConfig()
  }

  async function refresh() {
    setStatus(await invoke<LocalMcpStatus>('get_local_mcp_status'))
  }

  useEffect(() => {
    if (!desktop) return
    void refresh().catch(error => toast({ title: t('loadFailed'), description: String(error), variant: 'destructive' }))
    const timer = window.setInterval(() => {
      void invoke<LocalMcpStatus>('get_local_mcp_status').then(nextStatus => {
        setStatus(nextStatus)
      }).catch(() => undefined)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [desktop])

  useEffect(() => {
    if (!desktop) return
    void getWorkspacePath().then(currentWorkspace => {
      setWorkspace(currentWorkspace.isCustom ? currentWorkspace.path : t('defaultWorkspace'))
    })
  }, [desktop, workspacePath])

  useEffect(() => {
    if (status) setPortDraft(String(status.port))
  }, [status?.port])

  useEffect(() => {
    if (!status?.host) return
    const preset = status.host === DEFAULT_HOST || status.host === ALL_IPV4
    setScope(preset ? status.host : 'custom')
    setCustomHost(preset ? '' : status.host)
  }, [status?.host])

  async function toggle(enabled: boolean) {
    setPendingAction('toggle')
    try {
      await invoke('set_local_mcp_enabled', { enabled })
      await refresh()
    } catch (error) {
      toast({ title: t('updateFailed'), description: String(error), variant: 'destructive' })
    } finally {
      setPendingAction(null)
    }
  }

  async function copy(value: string) {
    try {
      await writeText(value)
      toast({ title: t('configCopied') })
    } catch (error) {
      toast({ title: t('actionFailed'), description: String(error), variant: 'destructive' })
    }
  }

  async function copyConnectionConfig() {
    setPendingAction('copy')
    try {
      if (!status?.enabled) {
        await invoke('set_local_mcp_enabled', { enabled: true })
        await refresh()
      }
      const nextSecret = await invoke<LocalMcpConnectionSecret>('get_or_create_local_mcp_connection', {
        name: t('defaultConnectionName'),
      })
      setSecret(nextSecret)
      await copy(connectionConfig(endpoint, nextSecret.token))
    } catch (error) {
      toast({ title: t('actionFailed'), description: String(error), variant: 'destructive' })
    } finally {
      setPendingAction(null)
    }
  }

  async function resetAccessToken() {
    setPendingAction('reset')
    try {
      const nextSecret = await invoke<LocalMcpConnectionSecret>('reset_local_mcp_access_token', {
        name: t('defaultConnectionName'),
      })
      setSecret(nextSecret)
      await copy(connectionConfig(endpoint, nextSecret.token))
    } catch (error) {
      toast({ title: t('actionFailed'), description: String(error), variant: 'destructive' })
    } finally {
      setPendingAction(null)
    }
  }

  async function savePort() {
    if (portIsInvalid) {
      toast({ title: t('portInvalid'), variant: 'destructive' })
      return
    }
    setPendingAction('port')
    try {
      const nextStatus = await invoke<LocalMcpStatus>('set_local_mcp_port', { port: parsedPort })
      setStatus(nextStatus)
      toast({ title: t('portSaved') })
    } catch (error) {
      toast({ title: t('portUpdateFailed'), description: String(error), variant: 'destructive' })
    } finally {
      setPendingAction(null)
    }
  }

  async function saveHost() {
    if (hostIsInvalid) {
      toast({ title: t('hostInvalid'), variant: 'destructive' })
      return
    }
    setPendingAction('host')
    try {
      const nextStatus = await invoke<LocalMcpStatus>('set_local_mcp_host', { host: hostDraft.trim() })
      setStatus(nextStatus)
      toast({ title: t('hostSaved') })
    } catch (error) {
      await refresh().catch(() => undefined)
      toast({ title: t('hostUpdateFailed'), description: String(error), variant: 'destructive' })
    } finally {
      setPendingAction(null)
    }
  }

  if (!desktop) return null

  return (
    <SettingSection
      title={t('title')}
      desc={t('desc')}
      actions={(
        <Button
          disabled={busy || !status || hostChanged || Boolean(status.serverError)}
          onClick={() => requestAction('copy')}
        >
          {pendingAction === 'copy' ? <Spinner data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {status?.enabled ? t('copyConfig') : t('connect')}
        </Button>
      )}
    >
      <ItemGroup className="gap-3">
        <Item variant="outline">
          <ItemMedia variant="icon"><Network /></ItemMedia>
          <ItemContent>
            <ItemTitle className="flex items-center gap-2">
              {t('serviceTitle')}
              <Badge variant={status?.enabled && status.ready && !status.serverError ? 'default' : 'secondary'}>
                {status?.serverError ? t('error') : status?.enabled && status.ready ? t('running') : t('stopped')}
              </Badge>
            </ItemTitle>
            <ItemDescription>{t('permissionDesc', { workspace })}</ItemDescription>
          </ItemContent>
          <ItemActions className="ml-auto">
            <Switch
              checked={status?.enabled ?? false}
              disabled={busy || !status || (!status.enabled && hostChanged)}
              aria-label={t('serviceTitle')}
              onCheckedChange={value => value ? requestAction('toggle') : void toggle(false)}
            />
          </ItemActions>
        </Item>

        {status?.serverError ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>{t('portErrorTitle')}</AlertTitle>
            <AlertDescription>{status.serverError}</AlertDescription>
          </Alert>
        ) : null}

        <Item variant="outline" size="sm">
          <ItemMedia variant="icon"><Cable /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('portTitle')}</ItemTitle>
            <ItemDescription>{t('portDesc')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Field data-invalid={portIsInvalid}>
              <FieldLabel htmlFor="local-mcp-port" className="sr-only">{t('portTitle')}</FieldLabel>
              <InputGroup className="w-40">
                <InputGroupInput
                  id="local-mcp-port"
                  type="number"
                  min={1024}
                  max={65535}
                  value={portDraft}
                  disabled={busy}
                  aria-invalid={portIsInvalid}
                  onChange={event => setPortDraft(event.target.value)}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton disabled={busy || portDraft === String(status?.port ?? '')} onClick={() => void savePort()}>
                    {pendingAction === 'port' ? <Spinner /> : t('save')}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>
          </ItemActions>
        </Item>

        <Item variant="outline" size="sm">
          <ItemMedia variant="icon"><Waypoints /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('hostTitle')}</ItemTitle>
            <ItemDescription>{t('hostDesc')}</ItemDescription>
            {hostChanged ? <ItemDescription className="break-all">{t('unsavedHost', { host })}</ItemDescription> : null}
          </ItemContent>
          <ItemActions className="flex-wrap">
            <Select value={scope} onValueChange={setScope} disabled={busy || !status}>
              <SelectTrigger aria-label={t('hostTitle')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={DEFAULT_HOST}>{t('localOnly')}</SelectItem>
                  <SelectItem value={ALL_IPV4}>{t('allIpv4')}</SelectItem>
                  <SelectItem value="custom">{t('customHost')}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            {scope === 'custom' ? (
              <Field className="w-52" data-invalid={hostIsInvalid} data-disabled={busy}>
                <FieldLabel htmlFor="local-mcp-host" className="sr-only">{t('customHost')}</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="local-mcp-host"
                    spellCheck={false}
                    placeholder="192.168.1.10"
                    value={customHost}
                    disabled={busy}
                    aria-invalid={hostIsInvalid}
                    onChange={event => setCustomHost(event.target.value)}
                  />
                </InputGroup>
                {hostIsInvalid && customHost ? <FieldError>{t('hostInvalid')}</FieldError> : null}
              </Field>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !status || hostIsInvalid || (hostDraft === host && !status.serverError)}
              onClick={() => requestAction('host')}
            >
              {pendingAction === 'host' ? <Spinner /> : t('save')}
            </Button>
          </ItemActions>
        </Item>

        {exposed ? (
          <Alert variant="warning">
            <AlertTriangle />
            <AlertTitle>{t('exposedTitle')}</AlertTitle>
            <AlertDescription>
              {t('exposedDesc', { host })}
              {wildcard ? <span>{t('wildcardHint', { endpoint })}</span> : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <Item variant="outline" size="sm">
          <ItemMedia variant="icon"><KeyRound /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('resetAccessTitle')}</ItemTitle>
            <ItemDescription>{t('resetAccessDesc')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" disabled={busy || status === null}>
                  {t('resetAccess')}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogMedia><AlertTriangle /></AlertDialogMedia>
                  <AlertDialogTitle>{t('regenerateTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>{t('regenerateDesc')}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void resetAccessToken()}>{t('resetAccess')}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </ItemActions>
        </Item>
      </ItemGroup>

      <AlertDialog open={confirmation !== null} onOpenChange={open => !open && setConfirmation(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia><AlertTriangle /></AlertDialogMedia>
            <AlertDialogTitle>{t('confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t('confirmDesc', { host: confirmation === 'host' ? hostDraft : host })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmation && runAction(confirmation)}>
              {confirmation === 'host' ? t('save') : confirmation === 'copy' ? t('connect') : t('enableServer')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={secret !== null} onOpenChange={open => !open && setSecret(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('secretTitle')}</DialogTitle>
            <DialogDescription>
              {t('secretDesc')}
              {wildcard ? <span className="block">{t('wildcardHint', { endpoint })}</span> : null}
            </DialogDescription>
          </DialogHeader>
          {config ? <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-all">{config}</pre> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => config && void copy(config)}>
              <Copy data-icon="inline-start" />
              {t('copyConfig')}
            </Button>
            <Button onClick={() => setSecret(null)}>{t('done')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingSection>
  )
}
