'use client'

import dynamic from 'next/dynamic'
import { useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { invoke } from '@tauri-apps/api/core'
import { platform } from '@tauri-apps/plugin-os'
import { toast } from '@/hooks/use-toast'
import { listenTauriEvent } from '@/lib/tauri-event-listener'
import { enqueueImport, type Selection, useMobileTransfer } from '@/stores/mobile-transfer'

type InboxResult = Selection & { unreadableBatch?: boolean }
type InboxTrigger = 'resume' | 'share' | 'retry'

const MobileExport = dynamic(
  () => import('./mobile-export').then(module => module.MobileExport),
  { ssr: false },
)
const Review = dynamic(
  () => import('./import-review').then(module => module.Review),
  { ssr: false },
)

export function MobileTransfers() {
  const t = useTranslations('mobileTransfer')
  const source = useMobileTransfer(state => state.source)
  const batch = useMobileTransfer(state => state.queue[0])

  useEffect(() => {
    const os = platform()
    if (os !== 'ios' && os !== 'android') return
    let disposed = false
    let running = false
    let pending: InboxTrigger | undefined
    let stop: (() => void) | undefined
    let timer: number | undefined
    let dismissError: (() => void) | undefined

    function showReadError() {
      if (disposed || document.hidden || dismissError) return
      dismissError = toast({
        title: t('receiveError'),
        variant: 'destructive',
        action: { label: t('retry'), onClick: () => schedule('retry') },
      }).dismiss
    }

    async function receive() {
      if (running || disposed || document.hidden) return
      running = true
      try {
        while (pending && !disposed && !document.hidden) {
          const trigger = pending
          pending = undefined
          // A new share or an explicit retry can report a fresh failure.
          if (trigger !== 'resume') {
            dismissError?.()
            dismissError = undefined
          }
          let confirmed = trigger !== 'resume'
          try {
            const result = await invoke<InboxResult>('mobile_inbox')
            if (result.files.length || result.skipped) {
              confirmed = true
              enqueueImport({ files: result.files, skipped: result.skipped }, true)
            }
            if (result.unreadableBatch) {
              showReadError()
            } else {
              dismissError?.()
              dismissError = undefined
            }
          } catch (error) {
            // A failed startup/focus probe is not evidence of a share.
            if (confirmed) showReadError()
            else console.debug('Mobile inbox check unavailable', error)
          }
        }
      } finally {
        running = false
      }
    }

    // Focus, resume and an incoming intent can arrive in any order. Keep
    // the explicit request across a hidden WebView and a concurrent read.
    function schedule(trigger: InboxTrigger) {
      if (disposed) return
      if (!pending || trigger !== 'resume') pending = trigger
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(receive, 80)
    }
    const checkInbox = () => schedule('resume')
    document.addEventListener('visibilitychange', checkInbox)
    window.addEventListener('focus', checkInbox)
    void listenTauriEvent<'share' | 'resume'>('mobile-inbox-ready', event => {
      schedule(event.payload === 'share' ? 'share' : 'resume')
    }).then(unlisten => {
      if (disposed) unlisten()
      else stop = unlisten
    }).catch(() => {}).finally(checkInbox)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      stop?.()
      dismissError?.()
      document.removeEventListener('visibilitychange', checkInbox)
      window.removeEventListener('focus', checkInbox)
    }
  }, [t])

  if (source) return <MobileExport source={source} />
  return batch ? <Review key={batch.key} batch={batch} /> : null
}
