'use client'

import { FileText, NotebookTabs } from 'lucide-react'
import { useTranslations } from 'next-intl'

export function MobileEmptyPane({ kind }: { kind: 'note' | 'record' }) {
  const t = useTranslations('mobile.split')
  const Icon = kind === 'note' ? FileText : NotebookTabs
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-muted/20 p-6 text-center text-muted-foreground">
      <Icon aria-hidden className="size-9 opacity-60" strokeWidth={1.4} />
      <p className="mobile-list-title">{t(kind)}</p>
    </div>
  )
}
