'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { credentialAction, listCredentials, useCredentialPrompt } from '@/lib/plugins/credentials'
import type { InstalledPlugin } from '@/lib/plugins/internal-types'
import { useServices, pauseTask, runTask } from '@/lib/plugins/services'
import { usePluginStore } from '@/stores/plugins'

export function CredentialDialog() {
  const t = useTranslations('settings.plugins.services')
  const prompt = useCredentialPrompt(state => state.prompt)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!prompt) return null
  const { reference } = prompt
  return <Dialog open onOpenChange={open => { if (!open && !busy) prompt.cancel() }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t('credential')}</DialogTitle>
        <DialogDescription className="break-all">{t('credentialPurpose', { id: reference.pluginId, origin: reference.origin })}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={async event => {
        event.preventDefault()
        if (busy || !input.current) return
        setBusy(true)
        setFailed(false)
        try { await prompt.confirm(input.current.value) } catch { setFailed(true) }
        finally { if (input.current) input.current.value = ''; setBusy(false) }
      }}>
        <Field>
          <FieldLabel htmlFor="plugin-credential">{reference.alias}</FieldLabel>
          <Input ref={input} id="plugin-credential" type="password" autoComplete="new-password" maxLength={4096} required />
        </Field>
        {failed && <p role="alert">{t('failure')}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={prompt.cancel}>{t('cancel')}</Button>
          <Button disabled={busy} type="submit">{t('save')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

export function PluginServiceControls({ plugin, purpose }: { plugin: InstalledPlugin; purpose: string }) {
  const pluginId = plugin.manifest.id
  const promptController = useRef<AbortController | null>(null)
  useEffect(() => () => promptController.current?.abort(), [])
  const t = useTranslations('settings.plugins.services')
  const workspace = usePluginStore(state => state.currentWorkspaceId)
  const permissions = usePluginStore(state => state.getWorkspaceState(pluginId)?.permissions)
  const items = useServices(state => state.items)
  const [error, setError] = useState(false)
  const [, redraw] = useState(0)
  const origins = permissions?.['credentials.use']?.granted && permissions['network.fetch']?.granted
    ? permissions['network.fetch'].paths ?? [] : []
  const aliases = plugin.manifest.permissions['credentials.use']?.aliases ?? []
  const refs = listCredentials(pluginId).filter(ref => ref.workspace === workspace)
  const destinations = [...(permissions?.['network.fetch']?.paths ?? []), ...(permissions?.['notes.read']?.paths ?? [])]
  return <>
    {origins.length > 0 && aliases.length > 0 && <div className="flex flex-col gap-2">
      <p className="text-sm">{purpose}</p>
      {origins.flatMap(origin => aliases.map(alias => <div className="flex items-center gap-2" key={JSON.stringify([origin, alias])}>
        <span className="min-w-0 flex-1 break-all">{origin} · {alias}</span>
        <Button variant="outline" size="sm" onClick={async () => {
          const controller = new AbortController()
          promptController.current = controller
          try {
            const { configureCredentialFromSettings } = await import('@/lib/plugins/broker')
            await configureCredentialFromSettings(plugin, origin, alias, controller.signal)
            setError(false)
            redraw(v => v + 1)
          } catch { if (!controller.signal.aborted) setError(true) }
        }}>{t('credential')}</Button>
      </div>))}
    </div>}
    {refs.map(ref => <div className="flex items-center gap-2" key={JSON.stringify(ref)}>
      <span className="min-w-0 flex-1 break-all">{ref.origin} · {ref.alias}</span>
      <Button variant="outline" size="sm" onClick={async () => {
        try { await credentialAction(ref, 'delete'); setError(false); redraw(v => v + 1) }
        catch { setError(true) }
      }}>{t('remove')}</Button>
    </div>)}
    {error && <p role="alert">{t('failure')}</p>}
    {items.filter(item => item.pluginId === pluginId && item.workspace === workspace).map(item => {
      const task = item.task
      if (!task) return null
      return <div key={item.key} className="flex flex-col gap-2 rounded-lg border p-3">
        <strong>{item.title}</strong>
        <p className="break-all text-sm">{destinations.join(' · ')}</p>
        <p className="text-sm">{t('schedule', { minutes: task.interval / 60000, pending: task.pending,
          last: task.last ? new Date(task.last).toLocaleString() : '—',
          next: task.enabled ? new Date(task.next).toLocaleString() : t('paused') })}</p>
        {task.error && <p role="status">{task.error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={item.running} onClick={() => void runTask(item)}>
            {t(item.running ? 'running' : task.enabled ? 'run' : 'enable')}
          </Button>
          {task.enabled && <Button size="sm" variant="outline" onClick={() => pauseTask(item)}>{t('pause')}</Button>}
        </div>
      </div>
    })}
  </>
}
