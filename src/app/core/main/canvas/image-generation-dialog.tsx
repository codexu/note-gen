'use client'

import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Check, History, ImagePlus, LoaderCircle, Minus, Settings2, Sparkles, X } from 'lucide-react'
import { useImageGeneration } from '@/hooks/use-image-generation'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { ResponsiveSelect } from '@/components/responsive-select'
import { ImageOptions } from '@/app/core/setting/components/image-options'
import { ImageHistory } from '@/app/core/setting/components/image-history'
import { enhanceImagePrompt, fileDataUrl, prepareReference } from '@/lib/ai/image-generation'
import { createImageRecord, imageHistory, readReference, type ImageRecord } from '@/lib/ai/image-library'
import { getWorkspacePath } from '@/lib/workspace'
import { isSafeWorkspaceFile } from '@/lib/sync/static-asset-sync-queue'
import { convertImageByWorkspace } from '@/lib/utils'
import { LocalImage } from '@/components/local-image'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { ImageMask } from './image-mask'

type Reference = Awaited<ReturnType<typeof prepareReference>> & { url: string }
type Preview = ImageRecord & { url: string }

async function newRef(file: Blob) {
  const ref = await prepareReference(file)
  return { ...ref, url: await fileDataUrl(ref.file) }
}

function GenerationPanel({ floating, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { floating: boolean }) {
  const layout = '@container grid grid-cols-1 gap-4 overflow-y-auto overscroll-contain p-4 text-sm outline-none'
  if (!floating) return <DialogContent {...props} showCloseButton={false} className={layout + ' max-h-[90dvh] sm:max-w-xl'} />
  return (
    <DialogPrimitive.Content {...props} data-generation-panel=""
      onInteractOutside={event => event.preventDefault()}
      className={layout + ' absolute right-3 top-3 z-30 max-h-[calc(100%-1.5rem)] w-[min(26rem,calc(100%-1.5rem))] rounded-xl border bg-popover text-popover-foreground shadow-lg'} />
  )
}

export function ImageGenerationDialog({ mobile, selection, minimized, onMinimize, onRestore, onClose, onInsert, source, canReplace, notePath }: {
  minimized: boolean
  onMinimize: () => void
  onRestore: () => void
  mobile: boolean
  selection?: string
  source?: string
  canReplace?: boolean
  notePath?: string
  onClose: () => void
  onInsert: (records: ImageRecord[], replace: boolean) => boolean | Promise<boolean>
}) {
  const floating = !mobile && !notePath
  const t = useTranslations('canvas.imageGeneration')
  const settings = useTranslations('settings.imageGeneration')
  const router = useRouter()
  const { generationModels, model, editModels, editModel, preferences, size: defaultSize } = useImageGeneration()
  const [original] = useState(source)
  const [params, setParams] = useState(preferences)
  const [size, setSize] = useState(defaultSize)
  const [modelId, setModelId] = useState('')
  const [compare, setCompare] = useState('')
  const [prompt, setPrompt] = useState('')
  const [refs, setRefs] = useState<Reference[]>([])
  const [mask, setMask] = useState<string>()
  const [mode, setMode] = useState<'edit' | 'mask' | 'expand'>('edit')
  const [history, setHistory] = useState(false)
  const [results, setResults] = useState<Preview[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [replace, setReplace] = useState(!preferences.keepOriginal)
  const request = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<ReturnType<typeof getWorkspacePath> | null>(null)
  const models = refs.length ? editModels : generationModels
  const preferred = refs.length ? editModel : model
  const selected = models.find(item => item.id === modelId) ?? models.find(item => item.id === preferred?.id) ?? models[0]
  const other = models.find(item => item.id === compare && item.id !== selected?.id)
  const total = Number(params.count) * (other ? 2 : 1)
  const chosen = results.filter(item => picked.includes(item.imagePath))
  const allowReplace = canReplace && source === original && chosen.length === 1
  const maskAllowed = selected?.capabilities.mask && (!other || other.capabilities.mask)
  const modelItems = models.map(item => ({ value: item.id, label: item.provider.title + ' · ' + item.model }))
  const [progress, setProgress] = useState(0)
  const [loadingSource, setLoadingSource] = useState(!!source)


  useEffect(() => {
    root.current = getWorkspacePath()
    let active = true
    if (original) {
      void readReference(original).then(newRef).then(ref => {
        if (active) setRefs([ref])
      }).catch(() => { if (active) setError(t('referenceError')) })
        .finally(() => { if (active) setLoadingSource(false) })
    }
    return () => { active = false; request.current?.abort() }
  }, [original, t])

  async function addFiles(files: File[]) {
    if (!files.length) return
    setLoadingSource(true)
    try {
      const items = await Promise.all(files.slice(0, 4 - refs.length).map(newRef))
      setRefs(current => [...current, ...items].slice(0, 4))
      setError('')
    } catch { setError(t('referenceError')) } finally { setLoadingSource(false) }
  }

  async function preview(item: ImageRecord) {
    if (!await isSafeWorkspaceFile(item.imagePath)) throw new Error(t('referenceError'))
    const url = await convertImageByWorkspace(item.imagePath)
    setResults(current => [...current.filter(entry => entry.imagePath !== item.imagePath), { ...item, url }])
    setPicked(current => [...new Set([...current, item.imagePath])])
    if (item.uploadFailed || item.historyFailed) setError(settings(item.uploadFailed ? 'uploadFailed' : 'historyFailed'))
    setHistory(false)
  }

  function reuse(item: ImageRecord) {
    setPrompt(item.prompt)
    setSize(item.size)
    setParams(current => ({ ...current, ...item.options, enhance: false }))
    setModelId(item.modelId)
    setCompare('')
    setMode('edit')
    setMask(undefined)
    setHistory(false)
  }

  async function generate() {
    if (!selected || loadingSource || !prompt.trim() || request.current || busy || !root.current) return
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setProgress(0)
    setBusy(true)
    setError('')
    try {
      if (mode === 'mask' && (!mask || !maskAllowed)) throw new Error(t('maskHint'))
      if (mode === 'expand' && !maskAllowed) throw new Error(t('referenceError'))
      if (refs.length > 1 && (selected.capabilities.comfy || other?.capabilities.comfy)) throw new Error(t('singleReference'))
      const workspace = await root.current
      const expanded = mode === 'expand' && refs.length ? await prepareReference(refs[0].file, true) : undefined
      const references = refs.map((ref, index) => index === 0 && expanded ? expanded.file : ref.file)
      const text = params.enhance ? await enhanceImagePrompt(prompt.trim(), signal) : prompt.trim()
      let first = true
      for (const choice of other ? [selected, other] : [selected]) {
        for (let i = 0; i < Number(params.count); i++) {
          signal.throwIfAborted()
          const item = await createImageRecord({
            workspace, signal, model: choice, size, options: params, prompt: text, references,
            mask: expanded?.mask ?? (mode === 'mask' ? mask : undefined), notePath,
          })
          if (signal.aborted) return
          if (first) {
            setPrompt(text)
            setResults([])
            setPicked([])
            first = false
          }
          await preview(item)
          setProgress(value => value + 1)
        }
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error && cause.message ? cause.message : t('failed'))
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false) }
    }
  }

  async function insert() {
    if (busy || !chosen.length) return
    setBusy(true)
    try {
      const initial = await root.current
      const current = await getWorkspacePath()
      if (!initial || initial.path !== current.path || initial.isCustom !== current.isCustom ||
        !await onInsert(chosen, !!allowReplace && replace)) throw new Error()
      onClose()
    } catch { setError(t('saveFailed')); setBusy(false) }
  }

  function openSettings() {
    if (busy) return
    onClose()
    if (mobile) router.push('/mobile/setting/pages/imageGeneration')
    else useSettingsDialogStore.getState().openSettings('imageGeneration')
  }

  if (minimized) return (
    <Button onClick={onRestore} variant="outline" className="absolute bottom-3 left-1/2 z-20 max-w-[75%] -translate-x-1/2 shadow-md">
      {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
      <span role="status" className="truncate">{t(busy ? 'generating' : error ? 'viewError' : results.length ? 'ready' : 'title')}</span>
    </Button>
  )

  return (
    <Dialog open modal={!floating} onOpenChange={open => {
      if (!open) {
        if (busy || results.length) onMinimize()
        else onClose()
      }
    }}>
      <GenerationPanel floating={floating}
        onPaste={event => {
          const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (images.length && !busy) {
            event.preventDefault()
            event.stopPropagation()
            void addFiles(images)
          }
        }}
        onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault()
          if (!busy) void addFiles(Array.from(event.dataTransfer.files).filter(file => file.type.startsWith('image/')))
        }}>
        <DialogHeader>
          <div className="flex items-center gap-1">
            <DialogTitle className="mr-auto flex items-center gap-2"><Sparkles className="size-4" />{t('title')}</DialogTitle>
            <Button size="icon-sm" disabled={busy} variant={history ? 'secondary' : 'ghost'} aria-label={settings('recent')} onClick={() => setHistory(!history)}><History /></Button>
            <Button size="icon-sm" disabled={busy} variant="ghost" aria-label={t('configure')} onClick={openSettings}><Settings2 /></Button>
            <Button size="icon-sm" variant="ghost" aria-label={t('minimize')} onClick={onMinimize}><Minus /></Button>
            <Button size="icon-sm" disabled={busy} variant="ghost" aria-label={t('close')} onClick={onClose}><X /></Button>
          </div>
          <DialogDescription className="text-left text-xs">{history ? settings('historyHint') : t('description')}</DialogDescription>
        </DialogHeader>
        {history ? <ImageHistory onPick={item => void preview(item).catch(() => setError(t('referenceError')))} onReuse={reuse} /> : (
          <fieldset disabled={busy || loadingSource} className="grid min-w-0 gap-3">
            <Textarea autoFocus={!mobile} rows={3} maxRows={7} value={prompt} aria-label={t('prompt')}
              placeholder={t('placeholder')} onChange={event => setPrompt(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !event.repeat) {
                  event.preventDefault()
                  void generate()
                }
              }} />
            <div className="flex flex-wrap items-center gap-2">
              <input type="file" hidden ref={input} multiple accept="image/png,image/jpeg,image/webp" onChange={event => {
                void addFiles(Array.from(event.target.files ?? []))
                event.target.value = ''
              }} />
              {refs.map((ref, index) => (
                <button key={index} className="relative rounded-md border" aria-label={settings('remove')} onClick={() => {
                  setRefs(refs.filter((_, i) => i !== index)); setMode('edit'); setMask(undefined)
                }}>
                  <Image src={ref.url} alt={t('reference')} unoptimized width={52} height={52} className="size-13 rounded-md object-cover" />
                  <X className="absolute -right-1 -top-1 size-4 rounded-full bg-background" />
                </button>
              ))}
              {refs.length < 4 && <Button variant="outline" size="sm" onClick={() => input.current?.click()}><ImagePlus />{t('reference')}</Button>}
              {source && source !== original && refs.length < 4 && (
                <Button size="sm" variant="ghost" onClick={() => void readReference(source)
                  .then(blob => new File([blob], 'reference', { type: blob.type }))
                  .then(file => addFiles([file])).catch(() => setError(t('referenceError')))}>
                  {t('useImage')}
                </Button>
              )}
              {selection && <Button size="sm" variant="ghost" onClick={() => setPrompt(selection)}>{t('useSelection')}</Button>}
              {original && <Button size="sm" variant="ghost" onClick={async () => {
                const previous = (await imageHistory(await getWorkspacePath()).catch(() => [])).find(item => item.imagePath === original)
                if (previous) reuse(previous)
                else setError(settings('emptyHistory'))
              }}>{settings('reuse')}</Button>}
            </div>
            {!!refs.length && maskAllowed && <>
              <div className="flex flex-wrap gap-1">
                {(['edit', 'mask', 'expand'] as const).map(action => (
                  <Button key={action} size="sm" variant={mode === action ? 'secondary' : 'ghost'} onClick={() => {
                    if (action === mode) return
                    setMode(action)
                    setMask(undefined)
                    if (action === 'expand') setPrompt(t('expandPrompt'))
                  }}>{t(action)}</Button>
                ))}
                {selected?.capabilities.transparent && <Button size="sm" variant="ghost" onClick={() => {
                  setMode('edit'); setPrompt(t('removePrompt')); setParams({ ...params, background: 'transparent', format: 'png' })
                }}>{t('removeBg')}</Button>}
                {selected?.capabilities.gpt && <Button size="sm" variant="ghost" onClick={() => {
                  setMode('edit'); setPrompt(t('upscalePrompt'))
                  setSize(refs[0].width === refs[0].height ? '1024x1024' : refs[0].width > refs[0].height ? '1536x1024' : '1024x1536')
                  setParams({ ...params, resolution: '4K', quality: 'high' })
                }}>{t('upscale')}</Button>}
              </div>
              {mode === 'mask' && <ImageMask src={refs[0].url} width={refs[0].width} height={refs[0].height} onChange={setMask} />}
            </>}
            {selected ? <>
              <ResponsiveSelect title={t('model')} className="w-full" value={selected.id} options={modelItems}
                onValueChange={id => { setModelId(id); setCompare(''); setMode('edit'); setMask(undefined) }} />
              {models.length > 1 && <ResponsiveSelect title={t('compare')} value={other?.id ?? 'none'} className="w-full"
                options={[{ value: 'none', label: t('compare') }, ...modelItems.filter(item => item.value !== selected.id)]}
                onValueChange={value => { setCompare(value); setMode('edit'); setMask(undefined) }} />}
              <ImageOptions model={selected} options={params} onChange={patch => setParams({ ...params, ...patch })}
                size={size} onSize={setSize} compact />
              <p className="text-xs text-muted-foreground">{t('cost', { count: total })} {refs.length ? t('sendRefs') : ''} {params.upload ? settings('uploadHint') : ''}</p>
            </> : (
              <Button variant="outline" className="h-auto whitespace-normal" onClick={openSettings}>{t(refs.length ? 'noEdit' : 'noModel')}</Button>
            )}
          </fieldset>
        )}
        {!history && results.length > 0 && <div className={results.length === 1 ? 'grid' : 'grid grid-cols-2 gap-2'}>
          {results.map(item => (
            <button key={item.imagePath} disabled={busy} className="relative min-w-0 overflow-hidden rounded-lg border bg-muted/30 text-left aria-pressed:border-primary" aria-pressed={picked.includes(item.imagePath)}
              onClick={() => setPicked(current => current.includes(item.imagePath) ? current.filter(path => path !== item.imagePath) : [...current, item.imagePath])}>
              <LocalImage src={item.url} alt={item.prompt} unoptimized width={item.width} height={item.height} className="max-h-[30dvh] w-full object-contain" />
              <span className="block truncate px-2 py-1 text-xs">{item.model} · {item.width} × {item.height}</span>
              {picked.includes(item.imagePath) && <Check className="absolute right-2 top-2 size-5 rounded-full bg-primary p-0.5 text-primary-foreground" />}
            </button>
          ))}
        </div>}
        {error && <p role="alert" className="max-h-24 overflow-y-auto text-sm break-words text-destructive">{error}</p>}
        {!history && <div className="sticky -bottom-4 flex flex-wrap items-center justify-end gap-2 border-t bg-background py-3">
          {busy ? <>
            <span role="status" className="mr-auto flex items-center gap-2 text-sm"><LoaderCircle className="animate-spin" />{t('generating')}{total > 1 && ` ${progress}/${total}`}</span>
            <Button variant="outline" onClick={() => request.current?.abort()}>{t('stop')}</Button>
          </> : <>
            {allowReplace && <label className="mr-auto flex items-center gap-2 text-xs"><input type="checkbox" checked={replace} onChange={event => setReplace(event.target.checked)} />{t('replace')}</label>}
            <Button disabled={!selected || loadingSource || !prompt.trim()} variant={results.length ? 'outline' : 'default'} onClick={generate}>
              <Sparkles />{t(results.length ? 'again' : 'generate')}
            </Button>
            {!!chosen.length && <Button onClick={insert}><ImagePlus />{t(notePath ? 'insertNote' : allowReplace && replace ? 'replace' : 'insert')} · {chosen.length}</Button>}
          </>}
        </div>}
      </GenerationPanel>
    </Dialog>
  )
}
