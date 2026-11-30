'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { generateLivePage, livePageExample, type LivePageUsage } from '@/lib/live-pages/generate'
import { LivePagePreview } from '@/lib/live-pages/preview'
import { MAX_PAGE_LENGTH, normalizeLivePageSource, validateLivePage } from '@/lib/live-pages/program'
import { createLivePageQueries, createLivePageVault } from '@/lib/live-pages/vault'
import { getWorkspaceAbsolutePath } from '@/lib/workspace'

export default function LivePagesDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('livePages')
  const locale = useLocale()
  const id = useId()
  const request = useRef<AbortController | null>(null)
  const [workspace, setWorkspace] = useState<string>()
  const vault = useMemo(() => workspace ? createLivePageVault(workspace) : undefined, [workspace])
  const queries = useMemo(() => workspace ? createLivePageQueries(workspace) : undefined, [workspace])
  const [saved, setSaved] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const [name, setName] = useState('')
  const [instruction, setInstruction] = useState('')
  const [source, setSource] = useState('')
  const [preview, setPreview] = useState<{ source: string; version: number }>()
  const [busy, setBusy] = useState<'generate' | 'disk' | null>(null)
  const [error, setError] = useState<'noModel' | 'generationError' | 'vaultError'>()
  const [savedName, setSavedName] = useState('')
  const [usage, setUsage] = useState<LivePageUsage | null>(null)
  const streaming = busy === 'generate'
  const saveable = useMemo(() => preview && preview.source === normalizeLivePageSource(source)
    && !streaming && !validateLivePage(preview.source), [preview, source, streaming])

  useEffect(() => {
    let active = true
    void getWorkspaceAbsolutePath().then(async root => {
      if (!active) return
      const current = createLivePageVault(root)
      const names = await current.list()
      if (active) {
        setWorkspace(root)
        setSaved(names)
      }
    }).catch(() => { if (active) setError('vaultError') })
    return () => {
      active = false
      request.current?.abort()
    }
  }, [])

  function showPreview(text: string) {
    const normalized = normalizeLivePageSource(text)
    setSource(normalized)
    setPreview(previous => ({ source: normalized, version: (previous?.version ?? 0) + 1 }))
  }

  async function generate() {
    const controller = new AbortController()
    request.current = controller
    setBusy('generate')
    setError(undefined)
    setSavedName('')
    setUsage(null)
    let firstChunk = true
    try {
      const result = await generateLivePage(instruction.trim(), text => {
        const first = firstChunk
        firstChunk = false
        setSource(text)
        setPreview(previous => ({ source: text, version: (previous?.version ?? 0) + Number(first) }))
      }, controller.signal, locale)
      if (controller.signal.aborted) return
      if (result) {
        setSource(result.source)
        setPreview(previous => ({ source: result.source, version: previous?.version ?? 0 }))
        setUsage(result.usage)
      } else setError('noModel')
    } catch {
      if (!controller.signal.aborted) setError('generationError')
    } finally {
      request.current = null
      setBusy(null)
    }
  }

  async function openSaved() {
    if (!vault || !selected) return
    setBusy('disk')
    setError(undefined)
    setSavedName('')
    try {
      showPreview(await vault.open(selected))
      setName(selected)
      setUsage(null)
    } catch {
      setError('vaultError')
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    if (!saveable || !vault || !preview) return
    setBusy('disk')
    setError(undefined)
    setSavedName('')
    const filename = name.trim()
    try {
      await vault.save(filename, preview.source)
      setSaved(previous => [...previous, filename].sort((a, b) => a.localeCompare(b)))
      setSelected(filename)
      setSavedName(filename)
    } catch {
      setError('vaultError')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent showCloseButton={false} className="flex max-h-[85vh] flex-col overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-3">
            <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (!busy && instruction.trim()) void generate() }}>
              <label htmlFor={`${id}-request`}>{t('instruction')}</label>
              <div className="flex gap-2">
                <Input id={`${id}-request`} value={instruction} maxLength={1000} disabled={!!busy}
                  onChange={event => setInstruction(event.target.value)} />
                {streaming
                  ? <Button type="button" variant="outline" onClick={() => request.current?.abort()}>{t('cancel')}</Button>
                  : <Button type="submit" disabled={!!busy || !instruction.trim()}>{t('generate')}</Button>}
              </div>
            </form>
            <label htmlFor={`${id}-source`}>{t('source')}</label>
            <Textarea id={`${id}-source`} className="min-h-40 font-mono" value={source}
              disabled={!!busy} maxLength={MAX_PAGE_LENGTH} onChange={event => setSource(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={!!busy} onClick={() => {
                setError(undefined)
                setUsage(null)
                showPreview(livePageExample)
              }}>{t('example')}</Button>
              <Button type="button" variant="outline" disabled={!!busy || !source.trim()} onClick={() => {
                setError(undefined)
                setUsage(null)
                showPreview(source)
              }}>{t('preview')}</Button>
            </div>
            <label htmlFor={`${id}-name`}>{t('pageName')}</label>
            <div className="flex gap-2">
              <Input id={`${id}-name`} value={name} maxLength={60} disabled={!!busy}
                onChange={event => setName(event.target.value)} />
              <Button type="button" variant="outline" disabled={!!busy || !vault || !saveable || !name.trim()}
                onClick={() => void save()}>{t('save')}</Button>
            </div>
            {saved.length ? (
              <>
                <label htmlFor={`${id}-saved`}>{t('savedPages')}</label>
                <div className="flex gap-2">
                  <select id={`${id}-saved`} className="min-w-0 flex-1 rounded-md border bg-background px-2"
                    disabled={!!busy} value={selected} onChange={event => setSelected(event.target.value)}>
                    <option value="">{t('choosePage')}</option>
                    {saved.map(page => <option key={page}>{page}</option>)}
                  </select>
                  <Button type="button" variant="outline" disabled={!!busy || !selected}
                    onClick={() => void openSaved()}>{t('open')}</Button>
                </div>
              </>
            ) : null}
          </div>
          <div className="min-w-0 space-y-3" aria-label={t('preview')} role="region">
            {streaming ? <p role="status" className="text-muted-ink">{t('generating')}</p> : null}
            {usage ? <p className="text-muted-ink">{t('usage', { ...usage })}</p> : null}
            {preview ? <LivePagePreview key={preview.version} source={preview.source} streaming={streaming} tools={queries} /> : null}
          </div>
        </div>
        {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
        {savedName ? <p role="status" className="text-muted-ink">{t('saved', { name: savedName })}</p> : null}
        <Button className="self-end" type="button" variant="outline" onClick={onClose}>{t('close')}</Button>
      </DialogContent>
    </Dialog>
  )
}
