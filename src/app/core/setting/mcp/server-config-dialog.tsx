'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerDescription,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Button } from '@/components/ui/button'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Field, FieldLabel, FieldGroup, FieldDescription } from '@/components/ui/field'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Spinner } from '@/components/ui/spinner'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { useMcpStore } from '@/stores/mcp'
import type { MCPServerConfig, MCPServerType } from '@/lib/mcp/types'
import { AlertTriangle, Terminal, Globe } from 'lucide-react'
import { parseLaunch, stringMap, httpUrl, parseServers } from '@/lib/mcp/config'
import { mcpServerManager } from '@/lib/mcp/server-manager'
import { useToast } from '@/hooks/use-toast'
import { useIsMobile } from '@/hooks/use-mobile'
import { isMobileDevice as checkIsMobileDevice } from '@/lib/check'

interface ServerConfigDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editingServer?: MCPServerConfig | null
}

export function ServerConfigDialog({ open, onOpenChange, editingServer }: ServerConfigDialogProps) {
  const isActualMobile = checkIsMobileDevice()
  const isMobile = useIsMobile() || isActualMobile
  const t = useTranslations('settings.mcp')
  const { toast } = useToast()
  const { addServer, updateServer } = useMcpStore()

  const [name, setName] = useState('')
  const [type, setType] = useState<MCPServerType>('stdio')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [env, setEnv] = useState('')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [trustToolAnnotations, setTrustToolAnnotations] = useState(false)
  const [structured, setStructured] = useState(false)
  const [raw, setRaw] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)

  const resetForm = () => {
    setName('')
    setType(isActualMobile ? 'http' : 'stdio')
    setCommand('')
    setArgs('')
    setEnv('')
    setUrl('')
    setHeaders('')
    setEnabled(true)
    setTrustToolAnnotations(false)
  }

  if (useInputsChanged([editingServer, open], true)) {
    if (open) {
      setStructured(false)
      setRaw(null)
      if (editingServer) {
        setName(editingServer.name)
        setType(editingServer.type)

        setCommand(editingServer.command || '')
        setArgs(JSON.stringify(editingServer.args || []))
        setEnv(JSON.stringify(editingServer.env || {}, null, 2))
        setUrl(editingServer.url || '')
        setHeaders(JSON.stringify(editingServer.headers || {}, null, 2))
        setEnabled(editingServer.enabled ?? true)
        setTrustToolAnnotations(editingServer.trustToolAnnotations === true)
      } else {
        resetForm()
      }
    }
  }

  const isUnsupportedMobileStdio = isActualMobile && type === 'stdio'

  const handleTestConnection = async () => {
    if (isUnsupportedMobileStdio) {
      toast({ description: t('mobileHttpOnlyDesc'), variant: 'destructive' })
      return
    }

    setTesting(true)
    try {
      // 使用临时 ID 进行测试
      const config = buildConfig(true)
      const result = await mcpServerManager.testConnectionDetailed(config)

      if (result.success) {
        toast({ description: t('testSuccess') })
      } else {
        toast({
          description: `${t('testFailed')}: ${result.error || t('testFailed')}`,
          variant: 'destructive',
        })
      }
    } catch (error) {
      toast({ description: t('testFailed') + ': ' + error, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const buildConfig = (isTest: boolean = false): MCPServerConfig => {
    const config: MCPServerConfig = {
      // 测试时使用临时 ID，避免与已存在的服务器冲突
      id: isTest ? `mcp-test-${Date.now()}` : editingServer?.id || `mcp-${Date.now()}`,
      name: name.trim(),
      type,
      enabled,
      trustToolAnnotations,
      createdAt: editingServer?.createdAt || Date.now(),
    }

    if (type === 'stdio') {
      Object.assign(config, parseLaunch(command, args))
      config.env = stringMap(env.trim() ? JSON.parse(env) : {})
      config.headers = undefined
      config.url = undefined
    } else {
      config.url = httpUrl(url)
      config.headers = stringMap(headers.trim() ? JSON.parse(headers) : {})
      config.command = undefined
      config.args = undefined
      config.env = undefined
    }
    config.oauth = editingServer?.url === config.url ? editingServer?.oauth : undefined
    const sameTarget =
      editingServer?.type === config.type &&
      editingServer.url === config.url &&
      editingServer.command === config.command &&
      JSON.stringify(editingServer.args) === JSON.stringify(config.args)
    if (editingServer && !sameTarget) config.trustToolAnnotations = false
    config.toolPolicy = sameTarget ? editingServer?.toolPolicy : undefined
    config.marketId = sameTarget ? editingServer?.marketId : undefined
    config.marketPackage = sameTarget ? editingServer?.marketPackage : undefined
    return config
  }

  const handleSave = async () => {
    if (!name.trim()) {
      toast({ description: t('nameRequired'), variant: 'destructive' })
      return
    }

    if (isUnsupportedMobileStdio) {
      toast({ description: t('mobileHttpOnlyDesc'), variant: 'destructive' })
      return
    }

    if (type === 'stdio' && !command.trim()) {
      toast({ description: t('commandRequired'), variant: 'destructive' })
      return
    }

    if (type === 'http' && !url.trim()) {
      toast({ description: t('urlRequired'), variant: 'destructive' })
      return
    }

    setSaving(true)
    try {
      const config = buildConfig()
      if (
        useMcpStore.getState().servers.some((server) => server.id !== config.id && server.name === config.name)
      ) {
        throw new Error(t('duplicateName', { name: config.name }))
      }

      if (editingServer) {
        const wasEnabled = editingServer.enabled ?? true

        if (wasEnabled && !config.enabled) {
          await mcpServerManager.disconnectServer(editingServer.id)
        }

        await updateServer(editingServer.id, config)
        toast({ description: t('serverUpdated') })

        if (config.enabled) {
          try {
            if (wasEnabled) await mcpServerManager.reconnectServer(config)
            else await mcpServerManager.connectServer(config)
          } catch (error) {
            console.error('Failed to reconnect after save:', error)
          }
        }
      } else {
        await addServer(config)
        toast({ description: t('serverAdded') })

        if (config.enabled) {
          try {
            await mcpServerManager.connectServer(config)
          } catch (error) {
            console.error('Failed to auto-connect after save:', error)
          }
        }
      }

      onOpenChange(false)
    } catch (error) {
      toast({ description: String(error), variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  const argumentEditor = () => {
    try {
      const items = parseLaunch('runtime', args).args
      return (
        <div className="flex flex-col gap-2">
          {items.map((value, i) => (
            <div key={i} className="flex gap-2">
              <Input
                aria-label={t('args') + ' ' + (i + 1)}
                value={value}
                onChange={(e) =>
                  setArgs(JSON.stringify(items.map((v, index) => (i === index ? e.target.value : v))))
                }
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => setArgs(JSON.stringify(items.filter((_, index) => i !== index)))}
              >
                {t('delete')}
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={() => setArgs(JSON.stringify([...items, '']))}>
            {t('addArgument')}
          </Button>
        </div>
      )
    } catch {
      return <p className="text-destructive">{t('jsonInvalidFormat')}</p>
    }
  }

  const jsonEditor = (
    <div className="flex flex-col gap-2">
      {raw === null ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            try {
              const { name, type, url, headers, command, args, env } = buildConfig()
              setRaw(JSON.stringify({ name, type, url, headers, command, args, env }, null, 2))
            } catch {
              setRaw('{}')
            }
          }}
        >
          {t('editJson')}
        </Button>
      ) : (
        <>
          <Textarea
            aria-label={t('jsonInput')}
            className="font-mono"
            spellCheck={false}
            value={raw}
            rows={12}
            maxRows={14}
            onChange={(e) => setRaw(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setRaw(null)}>
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                try {
                  const entries = parseServers(raw, isActualMobile)
                  if (entries.length !== 1) throw new Error(t('jsonInvalidFormat'))
                  const [item] = entries
                  setName(item.name)
                  setStructured(false)
                  setType(item.type)
                  setUrl(item.url ?? '')
                  setHeaders(JSON.stringify(item.headers ?? {}, null, 2))
                  setCommand(item.command ?? '')
                  setArgs(JSON.stringify(item.args ?? []))
                  setEnv(JSON.stringify(item.env ?? {}, null, 2))
                  setEnabled(false)
                  setTrustToolAnnotations(false)
                  setRaw(null)
                } catch (error) {
                  toast({ description: String(error), variant: 'destructive' })
                }
              }}
            >
              {t('applyJson')}
            </Button>
          </div>
        </>
      )}
    </div>
  )

  const options = (type === 'stdio' ? env : headers).replace(/\s/g, '')
  const title = editingServer ? t('editServer') : t('addServer')
  const disabled = raw !== null || saving || testing || isUnsupportedMobileStdio
  const content = (
    <FieldGroup className="min-w-0 gap-4 overflow-y-auto px-5 py-4">
      {isUnsupportedMobileStdio && (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>{t('mobileHttpOnlyTitle')}</AlertTitle>
          <AlertDescription>{t('mobileHttpOnlyDesc')}</AlertDescription>
        </Alert>
      )}
      {raw === null && (
        <>
          {!isActualMobile && (
            <Tabs value={type} onValueChange={(value) => setType(value === 'http' ? 'http' : 'stdio')}>
              <TabsList className="w-full" aria-label={t('serverType')}>
                <TabsTrigger value="stdio">
                  <Terminal />
                  {t('stdio')}
                </TabsTrigger>
                <TabsTrigger value="http">
                  <Globe />
                  {t('http')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          <Field>
            <FieldLabel htmlFor="mcp-name">{t('serverName')}</FieldLabel>
            <Input
              id="mcp-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('serverNamePlaceholder')}
            />
          </Field>
          {type === 'stdio' ? (
            <>
              <Field>
                <FieldLabel htmlFor="mcp-command">{t('command')}</FieldLabel>
                <Input
                  id="mcp-command"
                  className="font-mono"
                  spellCheck={false}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                />
              </Field>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>{t('args')}</FieldLabel>
                  <Button size="xs" variant="ghost" onClick={() => setStructured((value) => !value)}>
                    {structured ? t('asText') : t('byArgument')}
                  </Button>
                </div>
                {structured ? (
                  argumentEditor()
                ) : (
                  <Textarea
                    aria-label={t('args')}
                    value={args}
                    rows={2}
                    maxRows={6}
                    spellCheck={false}
                    className="font-mono"
                    onChange={(e) => setArgs(e.target.value)}
                    placeholder='["-y", "open-websearch"]'
                  />
                )}
                <FieldDescription>{t('argsDesc')}</FieldDescription>
              </Field>
            </>
          ) : (
            <Field>
              <FieldLabel htmlFor="mcp-url">{t('url')}</FieldLabel>
              <Input
                id="mcp-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/mcp"
                spellCheck={false}
              />
            </Field>
          )}
          <Accordion
            type="single"
            key={type}
            collapsible
            defaultValue={options && options !== '{}' ? 'options' : undefined}
          >
            <AccordionItem value="options">
              <AccordionTrigger>{type === 'stdio' ? t('env') : t('headers')} · JSON</AccordionTrigger>
              <AccordionContent className="flex flex-col gap-2">
                <Textarea
                  rows={3}
                  maxRows={8}
                  className="font-mono"
                  spellCheck={false}
                  aria-label={type === 'stdio' ? t('env') : t('headers')}
                  value={type === 'stdio' ? env : headers}
                  placeholder={type === 'stdio' ? '{"MODE":"stdio"}' : '{"Authorization":"Bearer …"}'}
                  onChange={(e) => (type === 'stdio' ? setEnv : setHeaders)(e.target.value)}
                />
                <FieldDescription>{t('plaintext')}</FieldDescription>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
          <Field orientation="horizontal">
            <div className="flex flex-1 flex-col gap-1">
              <FieldLabel htmlFor="mcp-enabled">{t('serverEnabled')}</FieldLabel>
              <FieldDescription>{t('serverEnabledDesc')}</FieldDescription>
            </div>
            <Switch id="mcp-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </Field>
          <Field orientation="horizontal">
            <div className="flex flex-1 flex-col gap-1">
              <FieldLabel htmlFor="mcp-trust">{t('trustToolAnnotations')}</FieldLabel>
              <FieldDescription>{t('trustToolAnnotationsDesc')}</FieldDescription>
            </div>
            <Switch id="mcp-trust" checked={trustToolAnnotations} onCheckedChange={setTrustToolAnnotations} />
          </Field>
        </>
      )}
      {!isUnsupportedMobileStdio && jsonEditor}
    </FieldGroup>
  )
  const actions = (
    <>
      <Button variant="outline" onClick={handleTestConnection} disabled={disabled}>
        {testing && <Spinner />}
        {t('testConnection')}
      </Button>
      <Button onClick={handleSave} disabled={disabled}>
        {saving && <Spinner />}
        {t('save')}
      </Button>
    </>
  )

  if (isMobile)
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[90dvh]">
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{t('configHelp')}</DrawerDescription>
          </DrawerHeader>
          {content}
          {raw === null && <DrawerFooter className="flex-row justify-end border-t">{actions}</DrawerFooter>}
        </DrawerContent>
      </Drawer>
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b p-5 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('configHelp')}</DialogDescription>
        </DialogHeader>
        {content}
        {raw === null && <DialogFooter className="m-0 shrink-0 border-t p-4">{actions}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
