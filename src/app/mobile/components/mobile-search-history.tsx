'use client'

import { useState } from 'react'
import { History, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { updateSearchHistory, useMobileSearch } from '@/stores/mobile-search'

export function MobileSearchHistory({ workspace, onChoose }: { workspace: string; onChoose: (term: string) => void }) {
  const history = useMobileSearch(state => state.history.get(workspace))
  const [confirm, setConfirm] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const t = useTranslations('search.mobile')
  const common = useTranslations('common')
  if (!history?.length) return null

  return <section className="mb-2 px-1" aria-label={t('history')}>
    <div className="flex min-h-11 items-center justify-between gap-2 pl-2">
      <h2 className="text-sm font-medium text-muted-foreground">{t(confirm ? 'confirmClear' : 'history')}</h2>
      <div className="flex shrink-0">
        {confirm && <Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>{common('cancel')}</Button>}
        <Button variant="ghost" size="sm" className={confirm ? 'text-destructive' : 'text-muted-foreground'}
          onClick={() => {
            if (!confirm) return setConfirm(true)
            updateSearchHistory(workspace, '', true)
            setConfirm(false)
            mobileHaptic('selection')
          }}>{t('clearAll')}</Button>
      </div>
    </div>
    {(expanded ? history : history.slice(0, 4)).map(term => (
      <div key={term} className="flex items-center border-b border-border/50">
        <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left active:bg-muted"
          onClick={() => onChoose(term)}>
          <History aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{term}</span>
        </button>
        <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('remove', { term })}
          onClick={() => {
            setConfirm(false)
            updateSearchHistory(workspace, term, true)
          }}><X /></Button>
      </div>
    ))}
    {history.length > 4 && <Button variant="ghost" className="w-full text-muted-foreground" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{t(expanded ? 'less' : 'more')}</Button>}
  </section>
}
