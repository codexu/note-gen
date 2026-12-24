'use client'

import Image from 'next/image'
import { ChevronRight, Cloud, Database, FolderSync, HardDrive, Server } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import type { SyncProvider } from '@/types/sync'

export type ServiceOption = { value: SyncProvider; label: string }

const logos: Partial<Record<SyncProvider, string>> = {
  github: '/sync-platforms/github.svg',
  gitee: '/sync-platforms/gitee.svg',
  gitlab: '/sync-platforms/gitlab.svg',
  gitea: '/sync-platforms/gitea.svg',
  selfHosted: '/app-icon.png',
}

export function ServiceIcon({ provider }: { provider: SyncProvider }) {
  const logo = logos[provider]
  const Icon = provider === 'local' ? HardDrive : provider === 's3' ? Database
    : provider === 'webdav' ? Server : provider === 'cloudFolder' ? FolderSync : Cloud
  return <span aria-hidden className={cn(
    'grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground',
    logo && 'bg-background ring-1 ring-border/70',
    ['cloudFolder', 'oneDrive', 'iCloud'].includes(provider) && 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    provider === 'webdav' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    provider === 's3' && 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  )}>
    {logo ? <Image src={logo} width={24} height={24} alt="" className={cn('size-6 object-contain',
      provider === 'selfHosted' && 'rounded-md dark:invert', provider === 'github' && 'dark:invert')} /> : <Icon className="size-5" />}
  </span>
}

const groups = [
  { title: 'cloud', providers: ['selfHosted', 'cloudFolder', 'iCloud', 'oneDrive'] },
  { title: 'git', providers: ['github', 'gitee', 'gitlab', 'gitea'] },
  { title: 'storage', providers: ['webdav', 's3'] },
] as const

export function SyncServicePicker({ options, current, disabled, onChoose }: {
  options: ServiceOption[]
  current?: SyncProvider
  disabled: boolean
  onChoose: (provider: SyncProvider) => void
}) {
  const t = useTranslations('settings.sync')
  return <div className="@container flex min-w-0 flex-col gap-5">
    {groups.map(group => {
      const services = group.providers.flatMap(value => options.filter(option => option.value === value && value !== current))
      if (!services.length) return null
      return <section key={group.title} className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">{t(`services.${group.title}`)}</h3>
        <div className="grid gap-2 @lg:grid-cols-2">
          {services.map(({ value, label }) => <button key={value} type="button" disabled={disabled}
            onClick={() => onChoose(value)}
            className="group flex min-h-20 min-w-0 items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-left transition-colors hover:border-foreground/25 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
            <ServiceIcon provider={value} />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block text-sm font-semibold">{label}</span>
              <span className="block text-xs leading-relaxed text-muted-foreground">{t(`services.hints.${value}`)}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/70 group-hover:text-foreground" />
          </button>)}
        </div>
      </section>
    })}
    {current && current !== 'local' && options.some(option => option.value === 'local') && (
      <button type="button" disabled={disabled} onClick={() => onChoose('local')}
        className="flex items-center gap-2 self-start py-2 text-sm text-muted-foreground hover:text-foreground">
        <HardDrive className="size-4" />{t('services.localOnly')}<ChevronRight className="size-4" />
      </button>
    )}
  </div>
}
