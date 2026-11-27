'use client'

// Fork（almanac ALMNC-96.8／P08、R5）：收集或研究提案暫停時的說明與「重試」。收集頁與工作台共用。
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { isResearchMapAvailableNow, useResearchMapAvailable } from '@/lib/research-map/availability'
import useCollectStore from '@/stores/collect'
import { useResearchMapStore } from '@/stores/research-map'
import { BUTTON, TEXT } from '../research-map/research-ui'

export function CollectLoadNotice() {
  const t = useTranslations('researchMap.proposal.notice')
  const loadError = useCollectStore(state => state.loadError)
  const reconcileFailed = useResearchMapStore(state => state.reconcileFailed)
  const available = useResearchMapAvailable()
  const [busy, setBusy] = useState(false)
  // 重試要讀檔和對帳，回來時提示可能已經不在畫面上。
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const message = loadError ? t('quarantine') : available && reconcileFailed ? t('reconcile') : null
  if (!message) return null

  const retry = async () => {
    setBusy(true)
    try {
      await useCollectStore.getState().hydrate()
      // 收集恢復了，研究的送出紀錄跟著重對一次。
      if (!useCollectStore.getState().loadError && isResearchMapAvailableNow()) {
        await (await import('@/lib/research-map/proposal-runtime')).retryResearchReconcile()
      }
    } catch (error) {
      console.warn('[research-map] retry failed:', error)
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-line-soft px-6 py-2">
      <p className={`${TEXT} min-w-0 flex-1 basis-60`}>{message}</p>
      <button type="button" className={BUTTON} disabled={busy} onClick={() => void retry()}>{t('retry')}</button>
    </div>
  )
}
