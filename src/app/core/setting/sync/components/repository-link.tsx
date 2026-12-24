'use client'

import { openUrl } from '@tauri-apps/plugin-opener'
import { ExternalLink } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { getVerifiedRepository, subscribeRepositoryChecks } from '@/lib/sync/repository-check'
import type { SyncRepoPlatform } from '@/lib/sync/workspace-repos'
import useSettingStore from '@/stores/setting'

function repositoryPage(value: string) {
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
    url.search = ''
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}

export function RepositoryLink({ platform, repo }: { platform: SyncRepoPlatform; repo?: string }) {
  const t = useTranslations('settings.sync.workspaceConnection')
  const settings = useSettingStore()
  const info = useSyncExternalStore(subscribeRepositoryChecks,
    () => getVerifiedRepository(platform, settings, repo), () => undefined)
  if (!info) return null
  const label = 'path_with_namespace' in info ? info.path_with_namespace : info.full_name
  const url = repositoryPage('web_url' in info ? info.web_url : info.html_url)
  if (!url) return <span className="truncate text-xs text-muted-foreground">{label}</span>
  return <button type="button" title={url} aria-label={t('openRepository', { name: label })}
    className="inline-flex min-h-8 min-w-0 max-w-full items-center gap-1 text-xs font-medium text-sky-700 underline-offset-4 hover:underline dark:text-sky-400"
    onClick={() => void openUrl(url).catch(() => toast.error(t('openFailed')))}>
    <span className="truncate">{label}</span>
    <ExternalLink aria-hidden className="size-3.5 shrink-0" />
  </button>
}
