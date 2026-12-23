'use client'

import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTranslations } from 'next-intl'
import { FileDown, Loader2, Share, Text } from 'lucide-react'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { type ShareSource, useMobileTransfer } from '@/stores/mobile-transfer'

type Action = 'text' | 'share' | 'save'
type Result = { status: 'saved' | 'shared' | 'presented' | 'cancelled' }
const formats = ['md', 'html', 'json'] as const
const names = { md: 'Markdown', html: 'HTML', json: 'JSON' }

export function MobileExport({ source }: { source: ShareSource }) {
  const t = useTranslations('mobileTransfer')
  const common = useTranslations('common')
  const [format, setFormat] = useState<typeof formats[number]>('md')
  const [pending, setPending] = useState<Action>()
  const [error, setError] = useState('')
  const lock = useRef(false)
  const title = source.kind ? source.baseName : source.baseName.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '')
  const stem = Array.from((title || 'NoteGen').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/^\.+/, ''))
    .slice(0, 56).join('') || 'NoteGen'
  const filename = `${stem}.${format}`

  function close() {
    useMobileTransfer.setState({ source: undefined })
  }

  async function run(action: Action) {
    if (lock.current) return
    lock.current = true
    setPending(action)
    setError('')
    try {
      let text = source.markdown
      if (action !== 'text' && format !== 'md') {
        const { buildMarkdownExportDocument, parseMarkdownToJson } = await import('@/app/core/main/editor/markdown/markdown-export')
        text = format === 'html'
          ? await buildMarkdownExportDocument(source)
          : JSON.stringify(parseMarkdownToJson(text), null, 2)
      }
      if (new Blob([text]).size > (action === 'text' ? 128 * 1024 : 16 * 1024 * 1024)) {
        setError(t(action === 'text' ? 'longText' : 'largeFile'))
        return
      }
      const { status } = await invoke<Result>('export_mobile_document', {
        action, text, name: action === 'text' ? `${stem}.txt` : filename,
      })
      if (status === 'cancelled') return
      // Android's chooser only reports presentation, not delivery.
      if (status === 'saved' || status === 'shared') {
        mobileHaptic('success')
        toast({ title: t(status), mobile: true })
      }
      close()
    } catch {
      setError(t('exportError'))
    } finally {
      lock.current = false
      setPending(undefined)
    }
  }

  return (
    <Drawer open dismissible={!pending} onOpenChange={open => { if (!open && !lock.current) close() }}>
      <DrawerContent className="mx-auto max-w-lg" aria-describedby={undefined}>
        <DrawerHeader>
          <DrawerTitle>{t('shareTitle')}</DrawerTitle>
          <p className="truncate text-muted-foreground" dir="auto">{filename}</p>
        </DrawerHeader>
        <div className="flex flex-col gap-1 px-3 pb-[calc(0.75rem+var(--mobile-safe-bottom))]">
          <div className="mb-2 flex gap-1 rounded-xl bg-muted p-1" role="group" aria-label={t('format')}>
            {formats.map(key => (
              <button type="button" key={key} aria-pressed={format === key} disabled={!!pending}
                className="min-h-11 flex-1 rounded-lg aria-pressed:bg-background aria-pressed:font-medium aria-pressed:shadow-sm"
                onClick={() => { setFormat(key); setError(''); mobileHaptic('selection') }}>
                {names[key]}
              </button>
            ))}
          </div>
          {(['share', 'save', 'text'] as const).map(action => (
            <Button key={action} variant="ghost" className="h-auto min-h-12 justify-start gap-3 text-base whitespace-normal"
              disabled={!!pending || (action === 'text' && !source.markdown.trim())}
              onClick={() => void run(action)}>
              {action === 'share' ? <Share /> : action === 'save' ? <FileDown /> : <Text />}
              {t(action)}
              {pending === action && <Loader2 className="ml-auto animate-spin" />}
            </Button>
          ))}
          {pending && <p role="status" className="px-3 text-muted-foreground">{t('preparing')}</p>}
          {error && <p role="alert" className="px-3 text-destructive">{error}</p>}
          <Button className="mt-2 min-h-11" variant="secondary" disabled={!!pending} onClick={close}>{common('cancel')}</Button>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
