'use client'

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowLeftRight, Check, ChevronDown, ChevronRight, CircleAlert, Cloud, GitBranch, KeyRound, LockKeyhole, Settings2 } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Accordion } from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { SyncStateEnum } from '@/lib/sync/github.types'
import { SYNC_REPO_PLATFORMS } from '@/lib/sync/workspace-repos'
import { cn } from '@/lib/utils'
import type { SyncProvider } from '@/types/sync'
import type { AccountFailure } from '@/lib/sync/repository-check'
import { SyncHint } from './sync-hint'
import { TokenFeedbackContext, type TokenFeedback } from './token-input-control'
import { RepositoryLink } from './repository-link'
import { GeneralSyncSettings } from './data-sync-overview'
import { SyncHistoryAndRecovery } from './sync-history-and-recovery'
import { ServiceIcon, SyncServicePicker, type ServiceOption } from './sync-service-picker'

export type SyncScreen = 'overview' | 'services' | 'connection'

function SyncSky() {
  return <svg aria-hidden viewBox="0 0 360 164" fill="none" preserveAspectRatio="xMaxYMax meet" className="pointer-events-none absolute inset-y-0 right-0 h-full w-[54%] text-sky-600 [mask-image:linear-gradient(to_right,transparent,black_42%)] max-sm:opacity-45 dark:text-sky-400">
    <circle cx="262" cy="62" r="42" fill="currentColor" opacity=".05" />
    <circle cx="262" cy="62" r="30" fill="currentColor" opacity=".07" />
    <path d="M0 137Q40 84 87 108T180 111Q236 70 287 104T360 80V164H0Z" fill="currentColor" opacity=".07" />
    <path d="M0 150Q60 117 114 135Q190 156 247 118T360 119V164H0Z" fill="currentColor" opacity=".09" />
    <path d="M0 164Q97 115 220 150Q301 166 360 126V164Z" fill="currentColor" opacity=".12" />
    <path d="M38 115C104 66 132 121 164 89C192 61 134 52 141 81C148 110 209 97 236 68" stroke="currentColor" opacity=".55" strokeWidth="1.8" strokeLinecap="round" strokeDasharray="4 6" />
    <g stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
      <path d="m220 46 76-22-33 67-12-28-31-17Z" className="fill-background" />
      <path d="m251 63 45-39-56 32-2 24Z" fill="currentColor" fillOpacity=".24" />
      <path d="m238 80 16-10-3-7Z" fill="currentColor" fillOpacity=".4" />
      <path d="M196 24v10m-5-5h10m106 45v12m-6-6h12M105 49v6m-3-3h6" opacity=".5" />
    </g>
  </svg>
}

function StepIndicator({ number, current = false }: { number: 1 | 2 | 3; current?: boolean }) {
  const Icon = number === 1 ? KeyRound : GitBranch
  return <>
    {current ? <Icon aria-hidden className="sync-step-default size-4 shrink-0 text-muted-foreground" />
      : <span className="sync-step-default grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold tabular-nums text-foreground">
        {number}
      </span>}
    <span aria-hidden className="sync-step-verified size-6 shrink-0 items-center justify-center rounded-full bg-success/15 text-success-foreground">
      <Check className="size-4" strokeWidth={3} />
    </span>
    <CircleAlert aria-hidden className="sync-step-failed size-6 shrink-0 text-destructive" />
  </>
}

function StepResult({ success, failure }: { success: string; failure: string }) {
  return <span aria-live="polite" className="contents">
    <span className="sync-step-verified text-xs font-medium text-foreground">{success}</span>
    <span className="sync-step-failed text-xs font-medium text-danger-text">{failure}</span>
  </span>
}

function ConnectionSection({ field, current, title, summary, disabled = false, status, children }: {
  field: 'token' | 'repository'
  current: boolean
  title: string
  summary?: ReactNode
  disabled?: boolean
  status?: TokenFeedback['status']
  children: ReactNode
}) {
  const t = useTranslations('settings.sync')
  const failed = status === 'failed'
  const [open, setOpen] = useState(!current || failed)
  if (useInputsChanged([current])) setOpen(!current || failed)
  if (useInputsChanged([failed]) && failed) setOpen(true)

  return <Collapsible disabled={disabled} open={!disabled && open} onOpenChange={setOpen}
    className={cn('relative min-w-0 rounded-xl border bg-card text-card-foreground', !disabled && 'sync-setup-step')}>
    <div data-sync-step-state={field === 'token' && open ? undefined : status}
      className="relative flex min-w-0 items-center gap-3 pe-11 ps-4 sm:pe-12 sm:ps-5">
      <CollapsibleTrigger className="group flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left text-sm after:absolute after:inset-0 enabled:hover:text-primary disabled:cursor-not-allowed disabled:text-muted-foreground">
        <StepIndicator number={field === 'token' ? 1 : 2} current={current} />
        <span className="min-w-0 flex-1 font-medium">{title}</span>
        {typeof summary === 'string' && <span className="sync-step-default max-w-[45%] text-xs text-muted-foreground">{summary}</span>}
        <StepResult success={t(field === 'token' ? 'status.verified' : 'workspaceConnection.connected')}
          failure={t(field === 'token' ? 'services.verificationFailed' : failed ? 'services.repositoryLoadFailed' : 'status.failed')} />
        {disabled ? <LockKeyhole aria-hidden className="absolute end-4 size-4 sm:end-5" />
          : <ChevronDown aria-hidden className="absolute end-4 size-4 text-muted-foreground group-data-[state=open]:rotate-180 sm:end-5" />}
      </CollapsibleTrigger>
      {typeof summary !== 'string' && summary && !open && <div className="sync-step-verified relative min-w-0 max-w-[40%]">{summary}</div>}
    </div>
    {/* Keep workspace drafts and pending repository operations alive when collapsed. */}
    <CollapsibleContent inert={disabled} forceMount={field === 'repository' ? true : undefined}
      className="px-4 pb-4 text-sm data-[state=closed]:hidden sm:px-5 sm:pb-5">
      {children}
    </CollapsibleContent>
    {!disabled && <span aria-hidden="true" className="sync-step-beam" />}
  </Collapsible>
}

interface SyncSettingsViewProps {
  screen: SyncScreen
  current: SyncProvider
  selected: SyncProvider
  options: ServiceOption[]
  embedded: boolean
  locked: boolean
  status: ReactNode
  connectionForm: ReactNode
  connectionState: SyncStateEnum
  hasToken: boolean
  accountVerified: boolean
  accountFailure?: AccountFailure
  recheck: () => void
  repositoryError?: boolean
  connectionStatus?: ReactNode
  start?: ReactNode
  children: ReactNode
  navigate: (screen: SyncScreen, provider: SyncProvider) => void
}

export function SyncSettingsView({ screen, current, selected, options, embedded, locked,
  status, connectionForm, connectionState, hasToken, accountVerified, accountFailure, recheck, repositoryError, connectionStatus, start, children, navigate }: SyncSettingsViewProps) {
  const t = useTranslations('settings.sync')
  // Keep the connection summary stable during a background check.
  const [lastResult, setLastResult] = useState({ provider: selected, state: connectionState })
  const pending = connectionState === SyncStateEnum.checking || connectionState === SyncStateEnum.creating
  const displayState = pending && lastResult.provider === selected ? lastResult.state : connectionState
  if (lastResult.provider !== selected || lastResult.state !== displayState) {
    setLastResult({ provider: selected, state: displayState })
  }
  const repositoryPlatform = SYNC_REPO_PLATFORMS.find(provider => provider === selected)
  const isRepository = Boolean(repositoryPlatform)
  const tokenFeedback: TokenFeedback | null = !hasToken ? null
    : accountFailure ? {
      status: 'failed',
      message: t(`services.tokenFailure.${accountFailure}`),
      invalid: accountFailure === 'rejected',
      retry: recheck,
    }
    : accountVerified ? { status: 'verified' }
    : pending ? { status: 'checking' } : null
  const repositoryDisabled = !hasToken || !accountVerified
  const ready = displayState === SyncStateEnum.success && (!isRepository || accountVerified)
  const isCurrent = selected === current
  const showActivation = screen === 'connection' && Boolean(start) && !isCurrent && selected !== 'local' && ready
  const label = (provider: SyncProvider) => options.find(option => option.value === provider)?.label || provider
  const root = useRef<HTMLDivElement>(null)
  const activation = useRef<HTMLElement>(null)
  const previous = useRef(screen)
  useLayoutEffect(() => {
    if (previous.current === screen || embedded) return
    previous.current = screen
    root.current?.focus({ preventScroll: true })
    root.current?.scrollIntoView({ block: 'start' })
  }, [screen, embedded])
  useLayoutEffect(() => {
    // Opening an expanded setup should start at the first field.
    if (isRepository || !showActivation || document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return
    activation.current?.scrollIntoView({ block: 'nearest' })
  }, [showActivation, selected, isRepository])
  const choosing = screen === 'services' || (screen === 'overview' && current === 'local')
  const back = (destination: SyncScreen, text: string) => <button type="button" disabled={locked}
    onClick={() => navigate(destination, current)}
    className="inline-flex min-h-9 items-center max-sm:min-h-11 gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">
    <ArrowLeft className="size-4" />{text}
  </button>

  return <div ref={root} tabIndex={-1} className="flex min-w-0 scroll-mt-2 flex-col gap-5 outline-none">
    {choosing ? <>
      {current !== 'local' && back('overview', t('switchPlan.returnCurrent'))}
      <div className={cn('relative isolate overflow-hidden', current === 'local' &&
        'rounded-2xl border bg-linear-to-r from-sky-500/5 to-sky-500/10 px-4 py-5 sm:px-6 sm:py-6')}>
        {current === 'local' && <SyncSky />}
        <div className={cn('relative space-y-1', current === 'local' && 'pr-[22%] sm:pr-[30%]')}>
          <h2 className="text-lg font-semibold tracking-tight">{t('services.choose')}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{current === 'local'
            ? t('firstConnection') : t('services.stillActive', { name: label(current) })}</p>
        </div>
      </div>
      <SyncServicePicker options={options} current={current} disabled={locked}
        onChoose={provider => navigate('connection', provider)} />
    </> : screen === 'overview' ? <>
      <section className="overflow-hidden rounded-2xl border bg-card">
        <div className="relative isolate overflow-hidden bg-linear-to-r from-sky-500/5 to-sky-500/10">
          <SyncSky />
          <div className="relative p-4 sm:px-6 sm:py-5">{status}</div>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3 sm:px-6">
          <button type="button" disabled={locked} onClick={() => navigate('connection', current)}
            className="group flex min-w-32 flex-1 items-center gap-3 text-left">
            <ServiceIcon provider={current} />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {label(current)}<Badge variant="secondary">{t('currentPlatform')}</Badge>
              </span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground">
                {t('connectionTab')}<ChevronRight className="size-3" />
              </span>
            </span>
          </button>
          <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => navigate('services', current)}
            className="min-h-9 max-sm:min-h-11"><ArrowLeftRight />{t('switchPlan.changeService')}</Button>
        </div>
      </section>
      {current === 'selfHosted' ? (
        <button type="button" disabled={locked} onClick={() => navigate('connection', current)}
          className="flex w-full items-center gap-3 rounded-xl border bg-card p-4 text-left hover:bg-muted/50">
          <Settings2 className="size-5 text-muted-foreground" />
          <span className="min-w-0 flex-1 space-y-1">
            <span className="block text-sm font-medium">{t('services.manageLibrary')}</span>
            <span className="block text-xs leading-relaxed text-muted-foreground">{t('selfHosted.automaticSyncDescription')}</span>
          </span>
          <ChevronRight className="size-4" />
        </button>
      ) : (
        <Accordion type="multiple" inert={locked} className="rounded-xl border bg-card px-3 sm:px-4">
          <SyncHistoryAndRecovery />
        </Accordion>
      )}
    </> : <div inert={locked} className="flex min-w-0 flex-col gap-4">
      {!embedded && (selected === current
        ? back('overview', t('switchPlan.returnCurrent'))
        : back('services', t('services.choose')))}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <ServiceIcon provider={selected} />
        <div className="min-w-28 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
            {label(selected)}
            {selected !== 'local' && (isCurrent || ready) && (
              <Badge variant={isCurrent ? 'secondary' : 'outline'}>{t(isCurrent ? 'currentPlatform' : 'services.notActive')}</Badge>
            )}
            {selected === 'selfHosted' && <span className="rounded-md bg-warning/10 px-2 py-0.5 text-xs text-warning-foreground">
              {t('experimental')}
            </span>}
          </h2>
          {!showActivation && !isCurrent && current !== 'local' && <p className="text-xs leading-relaxed text-muted-foreground">
            {t('services.stillActive', { name: label(current) })}
          </p>}
        </div>
        {connectionStatus}
      </div>
      <div className={cn('flex min-w-0 flex-col', isRepository ? 'gap-3' : 'gap-4')}>
        {isRepository ? <div key={selected} className="flex min-w-0 flex-col gap-3">
          <ConnectionSection field="token" current={isCurrent} title={t(isCurrent ? 'services.accessToken' : 'services.tokenStep')}
            status={tokenFeedback?.status}
            summary={tokenFeedback?.status === 'checking' ? t('checking') : hasToken ? t('services.tokenEntered') : undefined}>
            <TokenFeedbackContext.Provider value={tokenFeedback}>
              {connectionForm}
            </TokenFeedbackContext.Provider>
          </ConnectionSection>
          <ConnectionSection field="repository" current={isCurrent} title={t(isCurrent ? 'syncRepo' : 'workspaceRepoMapping')} disabled={repositoryDisabled}
            status={repositoryError ? 'failed' : undefined}
            summary={!hasToken ? t('services.enterTokenFirst') : pending && !accountVerified ? t('checking')
              : !accountVerified ? t('services.verifyAccountFirst')
              : ready && repositoryPlatform ? <RepositoryLink platform={repositoryPlatform} /> : undefined}>
            {children}
          </ConnectionSection>
        </div> : <div className={cn('flex min-w-0 flex-col gap-4', selected === 'local' && 'rounded-xl border p-4')}>
          {connectionForm}
        </div>}
        {start && <section ref={activation} className={cn('@container scroll-my-4',
          isRepository ? 'sync-setup-step relative rounded-xl border p-4 sm:p-5' : showActivation
            ? 'order-first rounded-xl border border-sky-500/30 p-4 sm:p-5' : 'border-t pt-4',
          showActivation && 'bg-sky-500/5')}>
          <div className="flex flex-col gap-4 @2xl:flex-row @2xl:items-center">
            {selected !== 'local' && <div className="min-w-0 flex-1 space-y-1.5" aria-live="polite">
              {(isRepository || showActivation) && <h3 className="flex items-center gap-3 text-base font-semibold">
                {isRepository ? <StepIndicator number={3} /> : current === 'local'
                  ? <Cloud aria-hidden className="size-5 shrink-0 text-sky-600 dark:text-sky-400" />
                  : <ArrowLeftRight aria-hidden className="size-5 shrink-0 text-sky-600 dark:text-sky-400" />}
                <span className="flex min-w-0 items-center gap-1">
                  {current === 'local'
                    ? t('switchPlan.enableTitle', { name: label(selected) })
                    : t('switchPlan.switchTitle', { current: label(current), name: label(selected) })}
                  {isRepository && <SyncHint text={t(showActivation ? 'switchPlan.startHint' : 'switchPlan.verifyFirst')} />}
                </span>
                {isRepository && <StepResult success={t('switchPlan.completed')} failure={t('switchPlan.failed')} />}
              </h3>}
              {!isRepository && <p className="text-sm leading-relaxed text-muted-foreground">{t('switchPlan.startHint')}</p>}
            </div>}
            <div className="ml-auto w-full @2xl:w-auto">{start}</div>
          </div>
          {isRepository && <span aria-hidden="true" className="sync-step-beam" />}
        </section>}
      </div>
      {selected !== 'local' && selected !== 'selfHosted' && (
        <GeneralSyncSettings key={selected} locked={locked} provider={selected} defaultOpen={selected === current} />
      )}
    </div>}
  </div>
}
