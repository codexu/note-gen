'use client'

import { Dialog } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, ImageOff, Images, Loader2, Minus, Plus, Share, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { convertFileSrc } from '@tauri-apps/api/core'
import { remove } from '@tauri-apps/plugin-fs'
import { imageFile, useMobilePreview, type PreviewItem } from '@/stores/mobile-preview'
import { isAnydocDocumentName, isTextDocumentName, parseLocalDocument } from '@/lib/document-parser'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { toast } from '@/hooks/use-toast'
import { filename, imageURL, renderPage, sendFile, stage, textExcerpt, type FileAction, type StagedFile } from './asset'
import { usePreviewGestures } from './use-preview-gestures'

const control = 'inline-flex size-11 shrink-0 items-center justify-center rounded-full active:bg-white/20 disabled:opacity-35 focus-visible:outline-2 [&_svg]:size-5'
const bar = 'absolute inset-x-0 z-10 flex items-center justify-between px-[max(0.75rem,var(--mobile-safe-left),var(--mobile-safe-right))]'

export function MobilePreview() {
  const session = useMobilePreview(state => state.session)
  if (!session) return null
  return <Viewer items={session.items} initial={session.index} />
}

function Viewer({ items, initial }: { items: PreviewItem[]; initial: number }) {
  const t = useTranslations('mobilePreview')
  const common = useTranslations('common')
  const [index, setIndex] = useState(initial)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(1)
  const [hidden, setHidden] = useState(false)
  const [pending, setPending] = useState<FileAction>()
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const lock = useRef(false)
  const item = items[index]
  const name = filename(item)
  const picture = !!item.src || imageFile.test(name)
  const video = !picture && /\.(mp4|mov|m4v|webm)$/i.test(name)
  const audio = !picture && /\.(wav|mp3|m4a|aac|ogg|flac)$/i.test(name)
  const pdf = !picture && /\.pdf$/i.test(name)
  const position = pdf ? page : index
  const count = pdf ? pages : items.length
  const label = count > 1 ? t(pdf ? 'page' : 'position', { number: position + 1, count }) : ''
  const staged = useRef<Promise<StagedFile> | null>(null)
  const abort = useRef(new AbortController())

  const getFile = useCallback(() => {
    if (!staged.current) {
      const operation = stage(item, abort.current.signal)
      staged.current = operation
      void operation.catch(() => {
        if (staged.current === operation) staged.current = null
      })
    }
    return staged.current
  }, [item])

  useEffect(() => {
    return () => {
      abort.current.abort()
      abort.current = new AbortController()
      void staged.current?.then(file => file.dispose()).catch(() => {})
      staged.current = null
    }
  }, [item])

  function close() {
    if (!lock.current) useMobilePreview.setState({ session: null })
  }

  function change(direction: number) {
    const to = position + direction
    if (lock.current || to < 0 || to >= count) return
    setFailure('')
    if (pdf) setPage(to)
    else setIndex(to)
    mobileHaptic('selection')
  }

  async function perform(action: FileAction) {
    if (lock.current) return
    lock.current = true
    setPending(action)
    setFailure('')
    try {
      const { status } = await sendFile(await getFile(), action)
      if (status === 'denied') setFailure(t('denied'))
      else if (status !== 'presented' && status !== 'cancelled') {
        mobileHaptic('success')
        toast({ title: t(status === 'photos' ? 'photoSaved' : status), mobile: true })
      }
    } catch (error) {
      setFailure(t(error instanceof Error && error.message === 'limit' ? 'limit' : action === 'open' ? 'openFailed' : 'actionFailed'))
    } finally {
      lock.current = false
      setPending(undefined)
    }
  }

  const actionButton = (action: FileAction) => {
    const Icon = { save: Download, photos: Images, open: ExternalLink, share: Share }[action]
    return <button type="button" className={control} disabled={!!pending} aria-label={t(action)} title={t(action)}
      onClick={() => void perform(action)}>
      {pending === action ? <Loader2 className="animate-spin" /> : <Icon />}
    </button>
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90]" />
        <Dialog.Content data-swipe-back-ignore aria-describedby={undefined}
          className="fixed inset-x-0 top-[var(--mobile-viewport-offset-top)] z-[91] h-[var(--mobile-viewport-height)] overflow-hidden text-white outline-none"
          onCloseAutoFocus={event => event.preventDefault()}
          onEscapeKeyDown={event => { if (lock.current) event.preventDefault() }}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              event.stopPropagation()
              change(event.key === 'ArrowLeft' ? -1 : 1)
            }
          }}>
          <Dialog.Title className="sr-only">{t(picture ? 'image' : 'file')}</Dialog.Title>
          {picture || pdf ? (
            <Lightbox key={`${index}-${page}-${retry}`} item={item} page={pdf ? page : undefined}
              prior={items[index - 1]} following={items[index + 1]} position={position} count={count}
              getFile={getFile} setPages={setPages} retry={() => setRetry(value => value + 1)}
              change={change} close={close} locked={!!pending} hidden={hidden} toggle={() => setHidden(value => !value)}
              reveal={() => setHidden(false)} />
          ) : audio || video ? (
            <Playback key={retry} video={video} getFile={getFile} retry={() => setRetry(value => value + 1)} />
          ) : (
            <Document key={retry} item={item} retry={() => setRetry(value => value + 1)} />
          )}
          <div hidden={hidden}>
            <header className={bar + ' top-0 bg-linear-to-b from-black/85 to-transparent pt-[max(0.5rem,var(--mobile-safe-top))] pb-5'}>
              <button type="button" className={control} disabled={!!pending} aria-label={common('close')} onClick={close}><X /></button>
              <div aria-live="polite" className="min-w-0 flex-1 text-center text-sm">
                <div className="truncate font-medium" dir="auto">{picture ? label || t('image') : name}</div>
                {!picture && label && <div className="text-xs text-white/75">{label}</div>}
              </div>
              {actionButton('share')}
            </header>
            <footer className={bar + ' bottom-0 bg-linear-to-t from-black/90 via-black/65 to-transparent pt-5 pb-[max(0.5rem,var(--mobile-safe-bottom))]'}>
              {count > 1 && <button type="button" className={control} disabled={!position || !!pending} aria-label={t('previous')} onClick={() => change(-1)}><ChevronLeft /></button>}
              <div className="mx-auto flex gap-3">
                {picture ? actionButton('photos') : actionButton('open')}
                {actionButton('save')}
              </div>
              {count > 1 && <button type="button" className={control} disabled={position + 1 >= count || !!pending} aria-label={t('next')} onClick={() => change(1)}><ChevronRight /></button>}
            </footer>
            {(failure || pending) && <p role={failure ? 'alert' : 'status'}
              className="absolute inset-x-4 bottom-[calc(7.5rem+var(--mobile-safe-bottom))] z-20 mx-auto w-fit max-w-sm rounded-xl bg-black/85 px-4 py-2 text-center text-sm">
              {failure || t('preparing')}
            </p>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Playback({ video, getFile, retry }: { video: boolean; getFile: () => Promise<StagedFile>; retry: () => void }) {
  const t = useTranslations('mobilePreview')
  const [source, setSource] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    void getFile().then(file => {
      if (current) setSource(convertFileSrc(file.path))
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [getFile])
  return (
    <div className="grid h-full place-items-center bg-black px-4 pt-[calc(4rem+var(--mobile-safe-top))] pb-[calc(4rem+var(--mobile-safe-bottom))]">
      {failed ? (
        <div role="alert" className="text-center">
          <p>{t('readFailed')}</p>
          <button className="min-h-11 px-4 underline" onClick={retry}>{t('retry')}</button>
        </div>
      ) : !source ? <Loader2 role="status" aria-label={t('preparing')} className="animate-spin" /> : video ? (
        <video playsInline controls preload="metadata" src={source} onError={() => setFailed(true)}
          className="h-full min-h-0 w-full object-contain" />
      ) : (
        <audio controls preload="metadata" src={source} onError={() => setFailed(true)} className="w-full max-w-lg" />
      )}
    </div>
  )
}

function Document({ item, retry }: { item: PreviewItem; retry: () => void }) {
  const t = useTranslations('mobilePreview')
  const name = filename(item)
  const [data, setData] = useState<{ text: string; truncated: boolean }>()
  const [error, setError] = useState(false)
  const supported = isTextDocumentName(name) || isAnydocDocumentName(name)
  useEffect(() => {
    if (!supported || !item.path) return
    let live = true
    const result = isTextDocumentName(name) ? textExcerpt(item.path)
      : parseLocalDocument(item.path, name).then(({ markdown }) => ({
        text: markdown.slice(0, 200000), truncated: markdown.length > 200000,
      }))
    void result.then(value => { if (live) setData(value) }).catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [item, name, supported])

  return (
    <section className="flex h-full flex-col bg-neutral-950 pt-[calc(4rem+var(--mobile-safe-top))] pb-[calc(4rem+var(--mobile-safe-bottom))]">
      {data ? (
        <article className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background px-[max(1rem,var(--mobile-safe-left),var(--mobile-safe-right))] py-5 text-foreground">
          <div className="mx-auto max-w-prose">
            {!isTextDocumentName(name) && <p className="mb-4 text-xs text-muted-foreground">{t('extracted')}</p>}
            <div dir="auto" className="select-text text-base leading-relaxed whitespace-pre-wrap wrap-anywhere">{data.text || t('empty')}</div>
            {data.truncated && <p className="mt-5 text-sm text-muted-foreground">{t('truncated')}</p>}
          </div>
        </article>
      ) : !supported || error ? (
        <div className="m-auto flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <FileText className="size-10" />
          <span className="max-w-full truncate">{name}</span>
          <span className="text-sm text-white/70">{t(error ? 'readFailed' : 'system')}</span>
          {error && <button className="min-h-11 px-4" onClick={retry}>{t('retry')}</button>}
        </div>
      ) : <Loader2 role="status" aria-label={t('preparing')} className="m-auto animate-spin" />}
    </section>
  )
}

function Neighbor({ item, side }: { item?: PreviewItem; side: number }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!item || (item.src && /^https?:/i.test(item.src) && !/^https?:\/\/asset\.localhost\//i.test(item.src))) return
    let active = true
    void imageURL(item).then(value => { if (active) setUrl(value) }).catch(() => {})
    return () => { active = false }
  }, [item])
  return url ? <img src={url} alt="" aria-hidden draggable={false} referrerPolicy="no-referrer"
    className="absolute inset-0 size-full object-contain" style={{ transform: `translateX(${side * 100}%)` }} /> : null
}

interface LightboxProps {
  item: PreviewItem
  prior?: PreviewItem
  following?: PreviewItem
  page?: number
  position: number
  count: number
  getFile: () => Promise<StagedFile>
  setPages: (count: number) => void
  retry: () => void
  change: (direction: number) => void
  close: () => void
  hidden: boolean
  locked: boolean
  toggle: () => void
  reveal: () => void
}

function Lightbox(props: LightboxProps) {
  const { item, page, getFile, setPages, position, count, hidden, locked } = props
  const t = useTranslations('mobilePreview')
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'limit'>('loading')
  const ready = status === 'ready'
  const { stage, strip, image, backdrop, scale, zoom } = usePreviewGestures({
    ready, locked, previous: position > 0, next: position + 1 < count, change: props.change,
    close: props.close, toggle: () => { if (ready) props.toggle() },
  })
  const reveal = useRef(props.reveal)
  useEffect(() => {
    let active = true
    let pagePath = ''
    const clearPage = () => { if (pagePath) void remove(pagePath).catch(() => {}) }
    async function resolve() {
      if (page !== undefined) {
        const file = await getFile()
        if (!active) return
        const result = await renderPage(file, page)
        pagePath = result.path
        if (!active) { clearPage(); return }
        setPages(result.count)
        setUrl(convertFileSrc(pagePath))
      } else {
        const src = item.path?.startsWith('content://') ? convertFileSrc((await getFile()).path) : await imageURL(item)
        if (active) setUrl(src)
      }
    }
    void resolve().catch(error => {
      if (!active) return
      setStatus(error instanceof Error && error.message === 'limit' ? 'limit' : 'error')
      reveal.current()
    })
    return () => { active = false; clearPage() }
  }, [getFile, item, page, setPages])

  return (
    <>
      <div ref={backdrop} className="absolute inset-0 bg-black" />
      <div ref={stage} className="absolute inset-0 touch-none overflow-hidden select-none [-webkit-touch-callout:none]"
        onContextMenu={event => event.preventDefault()}>
        <div ref={strip} className="absolute inset-0 will-change-transform">
          <Neighbor item={props.prior} side={-1} />
          <Neighbor item={props.following} side={1} />
          <div className="absolute inset-0 overflow-hidden">
            {url && status !== 'error' && <img ref={image} src={url} alt={filename(item)} draggable={false}
              referrerPolicy="no-referrer" onLoad={() => setStatus('ready')}
              onError={() => { setStatus('error'); props.reveal() }}
              className="pointer-events-none size-full object-contain will-change-transform" />}
          </div>
          {status === 'loading' && <Loader2 role="status" aria-label={t('preparing')} className="absolute inset-0 m-auto animate-spin" />}
          {(status === 'error' || status === 'limit') && <div role="alert" className="absolute inset-0 m-auto flex h-fit max-w-xs flex-col items-center gap-2 px-4 text-center">
            <ImageOff className="size-8" />
            {t(status === 'limit' ? 'limit' : 'readFailed')}
            <button type="button" className="min-h-11 px-5 underline" onClick={props.retry}>{t('retry')}</button>
          </div>}
        </div>
      </div>
      {!hidden && ready && !locked && (
        <div className="absolute bottom-[calc(3.75rem+var(--mobile-safe-bottom))] left-1/2 z-20 flex -translate-x-1/2 rounded-full bg-black/55 backdrop-blur-md">
          <button className={control} aria-label={t('less')} disabled={scale <= 1} onClick={() => zoom.current(scale / 1.6)}><Minus /></button>
          <button className="min-w-14 text-sm tabular-nums" aria-label={t('reset')} onClick={() => zoom.current(1)}>{Math.round(scale * 100)}%</button>
          <button className={control} aria-label={t('more')} disabled={scale >= 8} onClick={() => zoom.current(scale * 1.6)}><Plus /></button>
        </div>
      )}
    </>
  )
}
