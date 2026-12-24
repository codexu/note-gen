'use client'

import { useEffect, useMemo, useState } from 'react'
import { checkSyncProviderStatus } from '@/lib/sync/provider-status'
import { refreshGitSyncProviderStatus, type AccountFailure } from '@/lib/sync/repository-check'
import { SYNC_REPO_PLATFORMS } from '@/lib/sync/workspace-repos'
import useSettingStore from '@/stores/setting'
import type { SyncPlatform } from '@/types/sync'

export function useSyncProviderCheck(platform: SyncPlatform, enabled: boolean) {
  const repository = SYNC_REPO_PLATFORMS.find(value => value === platform)
  const token = useSettingStore(state => platform === 'github' ? state.accessToken
    : platform === 'gitee' ? state.giteeAccessToken : platform === 'gitlab' ? state.gitlabAccessToken
      : platform === 'gitea' ? state.giteaAccessToken : undefined)
  const instance = useSettingStore(state => platform === 'gitlab'
    ? JSON.stringify([state.gitlabInstanceType, state.gitlabCustomUrl])
    : platform === 'gitea' ? state.giteaConnectionRevision : undefined)
  const workspace = useSettingStore(state => state.workspacePath)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ id: symbol; verified: boolean; failed: boolean; accountFailure?: AccountFailure }>()
  // A new input invalidates the last result during render, before the debounce starts.
  const id = useMemo(() => Symbol(platform), [platform, enabled, token, instance, workspace, revision])
  const active = enabled && platform !== 'local'
  const hasToken = Boolean(token?.trim())

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const isActive = () => !cancelled && useSettingStore.getState().workspacePath === workspace
    const check = async () => {
      try {
        if (repository) {
          const account = await refreshGitSyncProviderStatus(repository, { isActive })
          if (isActive()) setResult({
            id, verified: Boolean(account?.verified), failed: false,
            accountFailure: hasToken && account && !account.verified ? account.accountFailure ?? 'unavailable' : undefined,
          })
        } else {
          await checkSyncProviderStatus(platform, { isActive })
          if (isActive()) setResult({ id, verified: false, failed: false })
        }
      } catch {
        if (isActive()) setResult({
          id, verified: false, failed: true,
          accountFailure: repository && hasToken ? 'unavailable' : undefined,
        })
      }
    }
    const timer = setTimeout(() => void check(), hasToken ? 650 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [active, id, platform, repository, hasToken, workspace])

  const current = active && result?.id === id ? result : undefined
  return {
    hasToken,
    checking: active && !current,
    checkFailed: Boolean(current?.failed),
    accountVerified: hasToken && Boolean(current?.verified),
    accountFailure: current?.accountFailure,
    isRepository: Boolean(repository),
    recheck: () => setRevision(value => value + 1),
  }
}
