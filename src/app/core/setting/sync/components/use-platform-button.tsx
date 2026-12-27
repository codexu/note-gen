'use client'

import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { toast } from '@/hooks/use-toast'
import { verifySyncProviderConnection } from '@/lib/sync/provider-status'
import useSyncStore from '@/stores/sync'
import useSettingStore from '@/stores/setting'
import type { SyncPlatform } from '@/types/sync'
import { setPlatformSwitchRecoveryVisible, switchSyncPlatform, usePlatformSwitchStore } from '@/stores/sync-platform-switch'

interface UsePlatformButtonProps {
  platform: SyncPlatform
  disabled?: boolean
  size?: 'default' | 'sm'
  onActivate?: () => void
}

export function UsePlatformButton({
  platform,
  disabled = false,
  size = 'default',
  onActivate,
}: UsePlatformButtonProps) {
  const t = useTranslations()
  const p = useTranslations('settings.sync.switchPlan')
  const primaryBackupMethod = useSettingStore(state => state.primaryBackupMethod)
  const switchingPlatform = usePlatformSwitchStore(state => state.platform)
  const step = usePlatformSwitchStore(state => state.step)
  const skipped = usePlatformSwitchStore(state => state.skipped)
  const cancelledHidden = usePlatformSwitchStore(state => state.cancelledHidden)
  const canResume = switchingPlatform === platform && step === 'cancelled' && cancelledHidden
  const isSaving = switchingPlatform === platform && !['error', 'cancelled', 'review', 'confirm', 'completed'].includes(step)
  const pendingDraft = useSyncStore(state => Boolean(state.connectionDrafts[platform]))
  const isCurrent = primaryBackupMethod === platform
  const pendingLabel = step === 'cancelled' ? p('cancelled') : step === 'error' ? p('failed') : step === 'review' || step === 'confirm' ? p('waitingChoice') : p('working')
  const [check, setCheck] = useState<'idle' | 'checking' | 'failed'>('idle')
  const platformChanged = useInputsChanged([platform])
  const disabledChanged = useInputsChanged([disabled])
  if (platformChanged || (disabledChanged && check === 'failed')) setCheck('idle')
  const checking = check === 'checking'
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [platform])
  const buttonRef = useRef<HTMLButtonElement>(null)
  const previousTarget = useRef(switchingPlatform)
  useEffect(() => {
    if (previousTarget.current === platform && switchingPlatform === null && !buttonRef.current?.disabled) {
      buttonRef.current?.focus()
    }
    previousTarget.current = switchingPlatform
  }, [platform, switchingPlatform])

  if (isCurrent && !canResume) return null
  const stepState = switchingPlatform !== platform ? check
    : isSaving ? 'checking'
    : step === 'error' ? 'failed'
    : step === 'completed' && !skipped ? 'verified' : undefined
  const locked = checking || (!canResume && (disabled || pendingDraft || (switchingPlatform !== null && !(step === 'completed' && skipped))))
  const start = async () => {
    if (locked) return
    if (canResume) return setPlatformSwitchRecoveryVisible(true)
    if (onActivate) return onActivate()
    const request = ++generation.current
    const workspace = useSettingStore.getState().workspacePath
    const isActive = () => generation.current === request && !useSyncStore.getState().connectionDrafts[platform] && useSettingStore.getState().workspacePath === workspace
      && useSettingStore.getState().primaryBackupMethod === primaryBackupMethod
    setCheck('checking')
    try {
      const connected = await verifySyncProviderConnection(platform, isActive)
      if (!isActive()) return
      if (!connected) throw new Error('Connection unavailable')
      await switchSyncPlatform(platform, false, undefined, false, { useRecommended: false, isActive })
    } catch {
      if (isActive()) {
        setCheck('failed')
        toast({ title: t('initialSetup.sync.connectionFailed'), variant: 'destructive' })
      }
    } finally {
      if (request === generation.current) setCheck(value => value === 'checking' ? 'idle' : value)
    }
  }
  return (
    <Button
      ref={buttonRef}
      data-sync-step-state={stepState}
      type="button"
      variant={canResume ? 'outline' : 'default'}
      className="h-auto min-h-11 w-full whitespace-normal px-5"
      size={size}
      disabled={locked}
      onClick={() => void start()}
    >
      {stepState === 'checking' && <Loader2 data-icon="inline-start" className="animate-spin" />}
      {canResume ? p('resumeReview') : switchingPlatform === platform ? pendingLabel
        : platform === 'local' ? t('initialSetup.sync.useLocal')
        : p('choosePlan')}
    </Button>
  )
}
