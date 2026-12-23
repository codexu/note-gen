'use client'

import { useEffect, useState } from 'react'
import { CircleAlert, FileSearch, FolderOpen, NotebookTabs, RefreshCw, Trash2, WifiOff, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

type Layout = 'records' | 'files' | 'document' | 'canvas' | 'history'

// Keep fast local reads visually quiet. Delaying the placeholder never delays content.
export function MobileLoading({ layout }: { layout: Layout }) {
  const t = useTranslations('common')
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 160)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible) return null
  const isDocument = layout === 'document'
  const canvas = layout === 'canvas'
  const rows = layout === 'records'
  return (
    <div role="status" className="min-h-0 w-full overflow-hidden">
      <span className="sr-only">{t('loading')}</span>
      <div aria-hidden="true" className={cn('mobile-skeleton', canvas ? 'grid grid-cols-2 gap-3 min-[700px]:grid-cols-3 min-[980px]:grid-cols-4'
        : isDocument ? 'space-y-4 px-5 py-6' : rows ? 'space-y-2 pt-3' : 'space-y-1 px-2 py-1')}>
        {isDocument && <Skeleton className="mb-7 h-6 w-2/3" />}
        {['w-4/5', 'w-2/3', 'w-5/6', 'w-1/2', 'w-3/4', 'w-2/3'].map((width, index) => (
          canvas ? (
            <div key={index} className="overflow-hidden rounded-xl border">
              <Skeleton className="aspect-[4/3] rounded-none" />
              <Skeleton className={cn('m-3 h-3', width)} />
            </div>
          ) : isDocument ? <Skeleton key={index} className={cn('h-3', width)} /> : (
            <div key={index} className={cn('flex items-center gap-3', rows ? 'rounded-xl border p-3' : 'min-h-14 px-1')}>
              {!rows && <Skeleton className={layout === 'files' ? 'size-5' : 'size-8 rounded-full'} />}
              <div className="flex-1 space-y-2">
                <Skeleton className={cn('h-3', rows ? 'w-16' : width)} />
                <Skeleton className={cn('h-2.5', rows ? width : 'w-1/3')} />
                {rows && <Skeleton className="h-2.5 w-1/2" />}
              </div>
            </div>
          )
        ))}
      </div>
    </div>
  )
}

const icons = { records: NotebookTabs, files: FolderOpen, trash: Trash2, search: FileSearch, error: CircleAlert }

export function MobileState({ kind, title, hint, action, onAction }: {
  kind: keyof typeof icons
  title: string
  hint?: string
  action?: string
  onAction?: () => void
}) {
  const t = useTranslations('mobileFeedback')
  const Icon = icons[kind]
  return (
    <div className="mobile-state">
      <Icon aria-hidden strokeWidth={1.5} className="size-8 text-muted-foreground" />
      <div role="status" className="flex max-w-xs flex-col gap-1">
        <p className="mobile-list-title font-medium">{title}</p>
        {hint && <p className="mobile-caption text-muted-foreground">{hint}</p>}
      </div>
      {onAction && <Button type="button" variant="secondary" onClick={onAction}>
        {kind === 'error' && <RefreshCw aria-hidden />}{action ?? t('retry')}
      </Button>}
    </div>
  )
}

// Render failures beside the affected content, without covering another tab.
export function MobileNotice({ title, onRetry, onDismiss, offline = false, busy = false }: {
  title: string
  onRetry: () => void
  onDismiss?: () => void
  offline?: boolean
  busy?: boolean
}) {
  const t = useTranslations()
  const Icon = offline ? WifiOff : CircleAlert
  return (
    <div className="mobile-notice" data-swipe-back-ignore>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span role="status" className="min-w-0 flex-1">{offline ? t('mobileFeedback.offline') : title}</span>
      <Button type="button" variant="ghost" disabled={busy} aria-busy={busy} onClick={onRetry}>
        {t('mobileFeedback.retry')}
      </Button>
      {onDismiss && <Button type="button" size="icon" variant="ghost" aria-label={t('common.close')} onClick={onDismiss}><X /></Button>}
    </div>
  )
}
