'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { mobileHaptic } from '@/lib/mobile-haptics'

type Resolution = 'both' | 'merge' | 'local' | 'remote' | 'copy' | 'dismiss' | 'recreate'

interface MobileConflictActionsProps {
  local: string
  remote: string
  merged: string
  busy: boolean
  disabled: boolean
  changed: boolean
  actions: Partial<Record<Resolution, () => void>>
  refresh: () => void
}

export function MobileConflictActions({
  local, remote, merged, busy, disabled, changed, actions, refresh,
}: MobileConflictActionsProps) {
  const t = useTranslations('syncOverview.mobile')
  const c = useTranslations('syncOverview.selfHostedConflict')
  const a = useTranslations('syncOverview.activity')
  const cancel = useTranslations('common')('cancel')
  const footer = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState<'review' | 'choose' | Resolution>('review')
  const labels = {
    both: a('both'), merge: c('saveMerge'), local: c('keepLocal'), remote: c('keepRemote'),
    copy: a('remoteCopy'), dismiss: a('dismiss'), recreate: a('recreate'),
  }
  const choices = (Object.keys(labels) as Resolution[]).filter(choice => actions[choice])
  const selected = step === 'review' || step === 'choose' ? null : step
  // A confirmation applies only to the exact versions and draft on screen.
  if (useInputsChanged([local, remote, merged, changed, choices.join(), disabled && !busy])) {
    setStep('review')
  }

  useLayoutEffect(() => {
    const root = footer.current
    if (!root) return
    root.scrollTop = 0
    if (step !== 'review') root.querySelector<HTMLElement>('[role="status"], button:not(:disabled)')?.focus({ preventScroll: true })
  }, [step])

  return <div ref={footer} className="mobile-conflict-actions" data-vaul-no-drag aria-busy={busy}>
    {selected ? <>
      <div role="status" tabIndex={-1} className="col-span-2 text-sm outline-none">
        <p>{t(`effect.${selected}`)}</p>
        {selected === 'merge' && <>
          {merged === local && <p className="font-medium">{t('sameLocal')}</p>}
          <pre className="mt-2 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted p-2 text-xs select-text [overflow-wrap:anywhere]">
            {merged || c('emptyVersion')}
          </pre>
        </>}
      </div>
      <Button type="button" variant="outline" disabled={busy} onClick={() => setStep('review')}>{cancel}</Button>
      <Button type="button" disabled={disabled || busy || (selected === 'merge' && changed)}
        onClick={() => {
          mobileHaptic('selection')
          actions[selected]?.()
        }}>
        {busy && <Spinner />}{t('confirm', { action: labels[selected] })}
      </Button>
    </> : step === 'choose' ? <>
      {choices.map(choice => <Button key={choice} type="button" variant="outline"
        disabled={disabled || (choice === 'merge' && changed)}
        onClick={() => {
          mobileHaptic('selection')
          setStep(choice)
        }}>{labels[choice]}</Button>)}
      <Button type="button" className="col-span-2" variant="ghost" disabled={busy} onClick={() => setStep('review')}>{cancel}</Button>
    </> : <>
      <Button type="button" variant="outline" disabled={busy} onClick={refresh}>{c('refresh')}</Button>
      <Button type="button" disabled={disabled || busy} onClick={() => {
        mobileHaptic('selection')
        setStep(choices.length === 1 ? choices[0] : 'choose')
      }}>{choices.length === 1 ? labels[choices[0]] : t('choose')}</Button>
    </>}
  </div>
}
