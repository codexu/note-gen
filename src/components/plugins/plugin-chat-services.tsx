'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ArrowRight, Check, MessageSquareShare, Paperclip, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod/v3'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel } from '@/components/ui/field'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { usePluginStore } from '@/stores/plugins'
import useChatStore from '@/stores/chat'
import type { Chat } from '@/db/chats'
import { executePluginCommand } from '@/lib/plugins/command-registry'
import { currentService, dispatchMessage, useServices, type PluginService } from '@/lib/plugins/services'

function Destination({ service }: { service: PluginService }) {
  const grants = usePluginStore(state => state.getWorkspaceState(service.pluginId)?.permissions['network.fetch'])
  const t = useTranslations('settings.plugins.services')
  return <span className="block break-all text-xs text-muted-foreground">
    {service.pluginId} · {grants?.granted ? grants.paths?.join(', ') : t('offline')}
  </span>
}

export function MessageServiceActions({ chat }: { chat: Chat }) {
  const t = useTranslations('settings.plugins.services')
  const items = useServices(state => state.items)
  const [active, setActive] = useState<PluginService>()
  const [open, setOpen] = useState(false)
  const busy = useChatStore(state => state.loading || state.agentState.isRunning)
  const actions = items.filter(item => item.kind === 'message' && currentService(item))
  const original = chat.content
  if (useInputsChanged([chat.id, chat.conversationId, original])) {
    setActive(undefined)
    setOpen(false)
  }
  const read = () => {
    const state = useChatStore.getState()
    const latest = state.chats.find(entry => entry.id === chat.id)
    if (!latest || latest.type !== 'chat' || latest.role !== chat.role || latest.content !== original ||
        latest.createdAt !== chat.createdAt || latest.conversationId !== chat.conversationId ||
        (chat.conversationId ?? null) !== (state.currentConversationId ?? null) ||
        !original?.trim() || original.length > 20_000 || /<think(?:ing)?[>\s]/i.test(original) ||
        (chat.role === 'system' && (state.loading || state.agentState.isRunning))) return null
    return { id: chat.id, role: chat.role, messageType: chat.type, text: original }
  }
  if (!actions.length || chat.type !== 'chat' || (chat.role === 'system' && busy)) return null
  const available = original?.trim() && original.length <= 20_000 && !/<think(?:ing)?[>\s]/i.test(original)
  return <Dialog open={open} onOpenChange={value => { setOpen(value); setActive(undefined) }}>
    <DialogTrigger asChild>
      <Button variant="ghost" size="icon-sm" disabled={!available} title={t(available ? 'message' : 'ineligible')} aria-label={t('message')}><MessageSquareShare /></Button>
    </DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>{active?.title ?? t('message')}</DialogTitle><DialogDescription>{t('share')}</DialogDescription></DialogHeader>
      {active ? <>
        <Destination service={active} />
        <div className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words text-sm">{original}</div>
        <DialogFooter>
          <Button variant="outline" size="icon-sm" title={t('cancel')} aria-label={t('cancel')} onClick={() => setOpen(false)}><X aria-hidden /></Button>
          <Button size="icon-sm" title={active.title} aria-label={active.title} onClick={async () => {
            setOpen(false)
            try { await dispatchMessage(active, read); toast.success(t('complete')) }
            catch { toast.error(t('failed')) }
          }}><Check aria-hidden /></Button>
        </DialogFooter>
      </> : actions.map(item => <div key={item.key} className="flex items-center gap-3">
        <div className="min-w-0 flex-1 text-sm font-medium">{item.title}<Destination service={item} /></div>
        <Button variant="outline" size="icon-sm" title={item.title} aria-label={item.title} onClick={() => setActive(item)}><ArrowRight aria-hidden /></Button>
      </div>)}
    </DialogContent>
  </Dialog>
}

const candidates = z.array(z.object({
  id: z.string().min(1).max(120), title: z.string().min(1).max(180),
  source: z.string().max(300), text: z.string().trim().min(1).max(6000),
}).strict()).max(10)
type Citation = z.infer<typeof candidates>[number]
export type PluginReference = { provider: PluginService; value: Citation }

interface PluginReferenceProps {
  selected: PluginReference[]
  change: (items: PluginReference[]) => void
}

export function PluginContextPicker({ provider, selected, change, onClose, restoreFocus }: PluginReferenceProps & {
  provider: PluginService
  onClose: () => void
  restoreFocus: () => void
}) {
  const t = useTranslations('settings.plugins.services')
  const available = useServices(state => state.items.includes(provider)) && currentService(provider)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Citation[]>()
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState<Citation[]>([])
  const [failed, setFailed] = useState(false)
  const sequence = useRef(0)
  useEffect(() => () => { sequence.current++ }, [])
  function reset() {
    sequence.current++
    setChecked([])
    setResults(undefined)
    setBusy(false)
    setFailed(false)
  }
  async function search() {
    if (!query.trim() || busy || !currentService(provider)) return
    reset()
    const current = sequence.current
    setBusy(true)
    try {
      await provider.guard()
      if (current !== sequence.current || !currentService(provider)) return
      const response = await executePluginCommand(provider.command, { query: query.trim(), limit: 10, maxChars: 6000 })
      await provider.guard()
      if (current !== sequence.current || !currentService(provider)) return
      const rows = candidates.parse(response)
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error()
      setResults(rows)
    } catch { if (current === sequence.current) setFailed(true) }
    finally { if (current === sequence.current) setBusy(false) }
  }
  const combined = [...selected, ...checked.map(value => ({ provider, value }))]
  const tooMany = combined.length > 10 || combined.reduce((n, entry) => n + entry.value.text.length, 0) > 12000
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[80vh] overflow-y-auto" onCloseAutoFocus={event => {
      event.preventDefault()
      restoreFocus()
    }}>
      <DialogHeader>
        <DialogTitle>{provider.title}</DialogTitle>
        <DialogDescription>{t('queryPolicy')}</DialogDescription>
      </DialogHeader>
      <Destination service={provider} />
      {!available ? <p role="alert">{t('failed')}</p> : <>
        <form className="flex items-end gap-2" onSubmit={event => { event.preventDefault(); void search() }}>
          <Field><FieldLabel htmlFor="plugin-query">{t('query')}</FieldLabel>
            <Input id="plugin-query" value={query} maxLength={1000} onChange={event => { reset(); setQuery(event.target.value) }} />
          </Field>
          <Button type="submit" size="icon" disabled={!query.trim() || busy} aria-busy={busy}
            title={t('search')} aria-label={t(busy ? 'running' : 'search')}>
            {busy ? <Spinner /> : <Search aria-hidden />}
          </Button>
        </form>
        {failed && <p role="alert">{t('failed')}</p>}
        {results?.length === 0 && <p role="status">{t('empty')}</p>}
        {results?.map(value => <label key={value.id} className="flex min-w-0 items-start gap-2">
          <Checkbox checked={checked.includes(value)} disabled={selected.some(ref => ref.provider === provider && ref.value.id === value.id)}
            onCheckedChange={on => setChecked(list => on ? [...list, value] : list.filter(item => item !== value))} />
          <span className="min-w-0 whitespace-pre-wrap break-words text-sm"><strong>{value.title}</strong> · {value.source}{'\n'}{value.text}</span>
        </label>)}
        {tooMany && <p role="alert">{t('budget')}</p>}
        <DialogFooter><Button size="icon-sm" title={t('attach')} aria-label={t('attach')} disabled={!checked.length || tooMany} onClick={() => {
          if (!currentService(provider)) return
          change(combined)
          onClose()
        }}><Paperclip aria-hidden /></Button></DialogFooter>
      </>}
    </DialogContent>
  </Dialog>
}

export function PluginReferences({ selected, change }: PluginReferenceProps) {
  const t = useTranslations('settings.plugins.services')
  return <div className="flex min-w-0 flex-wrap gap-1">
    {selected.map(ref => <div className="flex min-w-0 items-center" key={JSON.stringify([ref.provider.key, ref.value.id])}>
      <Dialog>
        <DialogTrigger asChild><Button variant="secondary" size="sm" className="min-w-0"><span className="truncate">{ref.value.title}</span></Button></DialogTrigger>
        <DialogContent><DialogHeader><DialogTitle>{ref.value.title}</DialogTitle><DialogDescription>{ref.value.source}</DialogDescription></DialogHeader>
          <div className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words">{ref.value.text}</div>
        </DialogContent>
      </Dialog>
      <Button variant="ghost" size="icon-sm" title={t('remove')} aria-label={t('remove')} onClick={() => change(selected.filter(entry => entry !== ref))}><X /></Button>
    </div>)}
  </div>
}
