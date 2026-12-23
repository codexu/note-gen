'use client'

import { useRef, useState } from 'react'
import { Mic, Pause, Play, Square, Trash2, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { mobileHaptic } from '@/lib/mobile-haptics'
import emitter from '@/lib/emitter'
import useRecordingStore from '@/stores/recording'

export function MobileRecordingBar() {
  const t = useTranslations('recording')
  const { isStarting, isRecording, isPaused, recordingDuration, pauseRecording, resumeRecording, cancelRecording, mediaRecorder } = useRecordingStore()
  const discardButton = useRef<HTMLButtonElement>(null)
  const [discard, setDiscard] = useState<MediaRecorder | null>(null)
  if (!isStarting && !isRecording) return null
  const status = isStarting ? t('openingMic') : isPaused ? t('paused') : t('recording')
  const time = Math.floor(recordingDuration / 60) + ':' + String(recordingDuration % 60).padStart(2, '0')

  return (
    <div className="mobile-recording-bar flex shrink-0 items-center border-b bg-muted/50 px-2" data-swipe-back-ignore>
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-2 text-sm">
        {isStarting ? <Spinner /> : <Mic className="size-4 shrink-0 text-destructive" />}
        <span role="status" className="truncate">{status}</span>
        {!isStarting && <span className="font-medium tabular-nums">{time}</span>}
      </div>
      {isStarting ? (
        <Button variant="ghost" size="icon" aria-label={t('cancel')} onClick={cancelRecording}><X /></Button>
      ) : (
        <>
          <Button ref={discardButton} variant="ghost" size="icon" aria-label={t('discard')} onClick={() => setDiscard(mediaRecorder)}>
            <Trash2 className="text-muted-foreground" />
          </Button>
          <Button
            variant="ghost" size="icon" aria-label={t(isPaused ? 'resumeRecording' : 'pauseRecording')}
            onClick={() => {
              if (isPaused) resumeRecording()
              else pauseRecording()
              mobileHaptic('selection')
            }}
          >
            {isPaused ? <Play /> : <Pause />}
          </Button>
          <Button
            variant="ghost" size="icon" aria-label={t('stopAndSave')}
            onClick={() => emitter.emit('toolbar-stop-recording')}
          >
            <Square className="fill-current text-destructive" />
          </Button>
        </>
      )}
      <AlertDialog open={!!discard && discard === mediaRecorder} onOpenChange={open => { if (!open) setDiscard(null) }}>
        <AlertDialogContent onCloseAutoFocus={event => {
          event.preventDefault()
          discardButton.current?.focus({ preventScroll: true })
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('discard')}</AlertDialogTitle>
            <AlertDialogDescription>{t('discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (discard === useRecordingStore.getState().mediaRecorder) cancelRecording()
            }}>{t('discard')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
