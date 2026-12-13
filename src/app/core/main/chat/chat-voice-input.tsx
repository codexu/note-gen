'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { ArrowUp, Loader2, Mic, Square, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { stopCurrentAudio, transcriptionErrorKey } from '@/lib/audio'
import { startDictation } from '@/lib/speech/dictation'
import { selectedSttId } from '@/lib/speech/preferences'
import { cn } from '@/lib/utils'
import useRecordingStore, { useDictationStore } from '@/stores/recording'
import useSettingStore from '@/stores/setting'

interface VoiceInputProps {
  textarea: RefObject<HTMLTextAreaElement | null>
  draft: string
  onPreview: (preview: { base: string; value: string } | null) => void
  onChange: (text: string, send: boolean) => void
  sendDisabled: boolean
  onActiveChange: (active: boolean) => void
  disabled: boolean
}

const HOLD_MS = 300
const CANCEL_DISTANCE = 48

function VoiceWaveform({ stream }: { stream: MediaStream }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || !window.AudioContext) return
    let audio: AudioContext | undefined
    let frame = 0
    try {
      audio = new AudioContext()
      const analyser = audio.createAnalyser()
      analyser.fftSize = 512
      audio.createMediaStreamSource(stream).connect(analyser)
      const samples = new Uint8Array(analyser.fftSize)
      const bars: number[] = []
      let last = 0
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw)
        if (now - last < 48) return
        last = now
        analyser.getByteTimeDomainData(samples)
        const energy = samples.reduce((sum, n) => sum + (n - 128) ** 2, 0)
        const width = ctx.canvas.clientWidth
        const scale = window.devicePixelRatio || 1
        const count = Math.floor(width / 5)
        if (!count) return
        if (ctx.canvas.width !== Math.round(width * scale) || ctx.canvas.height !== Math.round(24 * scale)) {
          ctx.canvas.width = Math.round(width * scale)
          ctx.canvas.height = Math.round(24 * scale)
          ctx.setTransform(scale, 0, 0, scale, 0, 0)
        }
        bars.push(Math.min(1, Math.sqrt(energy / samples.length) / 32))
        if (bars.length > count) bars.splice(0, bars.length - count)
        ctx.clearRect(0, 0, width, 24)
        ctx.strokeStyle = getComputedStyle(ctx.canvas).color
        ctx.lineCap = 'round'
        ctx.lineWidth = 2
        for (let i = 0; i < count; i++) {
          const volume = bars[i - count + bars.length] ?? 0
          const x = (width - (count - 1) * 5) / 2 + i * 5
          const height = Math.max(0.01, volume * 10)
          ctx.globalAlpha = i < count - bars.length ? 0.13 : 0.24 + volume * 0.4
          ctx.beginPath()
          ctx.moveTo(x, 12 - height)
          ctx.lineTo(x, 12 + height)
          ctx.stroke()
        }
      }
      frame = requestAnimationFrame(draw)
    } catch {
      // Metering is optional on WebViews that only support MediaRecorder.
    }
    return () => {
      cancelAnimationFrame(frame)
      void audio?.close().catch(() => {})
    }
  }, [stream])

  return <canvas ref={canvas} aria-hidden className="h-6 w-full min-w-0 [mask-image:linear-gradient(to_right,transparent,black_5%,black_95%,transparent)]" />
}

export function ChatVoiceInput({ textarea, draft, onPreview, onChange, onActiveChange, disabled, sendDisabled }: VoiceInputProps) {
  const t = useTranslations('recording')
  const recordingNote = useRecordingStore(state => state.isRecording)
  const mediaRecorder = useDictationStore(state => state.mediaRecorder)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'processing'>('idle')
  const [gesture, setGesture] = useState<'hold' | 'cancel' | 'tap'>('tap')
  const pointer = useRef<{ id: number; y: number; time: number } | null>(null)
  const session = useRef<AbortController | null>(null)
  const dictation = useRef<ReturnType<typeof startDictation> | null>(null)
  const lastPreview = useRef('')
  const draftRef = useRef(draft)
  useEffect(() => { draftRef.current = draft }, [draft])
  const selection = useRef<{ value: string; start: number; end: number } | null>(null)
  const active = phase !== 'idle'

  const cancel = useCallback(() => {
    if (!session.current) return
    session.current.abort()
    session.current = null
    pointer.current = null
    dictation.current = null
    lastPreview.current = ''
    onPreview(null)
    selection.current = null
    useDictationStore.getState().cancelRecording()
    setPhase('idle')
    onActiveChange(false)
  }, [onActiveChange, onPreview])

  useEffect(() => cancel, [cancel])
  useEffect(() => {
    if (!active) return
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') cancel()
    }
    function hide() {
      if (document.hidden && phase !== 'processing') cancel()
    }
    function blur() {
      if (pointer.current && phase === 'recording') cancel()
    }
    window.addEventListener('blur', blur)
    document.addEventListener('keydown', escape)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', blur)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [active, phase, cancel])

  async function start(press: typeof pointer.current) {
    if (session.current || disabled || recordingNote) return
    if (!selectedSttId(useSettingStore.getState())) {
      toast.error(t('speechUnavailable'))
      return
    }
    stopCurrentAudio()
    const controller = new AbortController()
    session.current = controller
    pointer.current = press
    setGesture(press ? 'hold' : 'tap')
    setPhase('starting')
    onActiveChange(true)
    const input = textarea.current
    if (input) {
      selection.current = { value: input.value, start: input.selectionStart, end: input.selectionEnd }
      input.blur()
    }
    try {
      await useDictationStore.getState().startRecording()
      if (controller.signal.aborted) return
      const recorder = useDictationStore.getState().mediaRecorder
      if (!recorder) return cancel()
      dictation.current = startDictation(recorder.stream, controller.signal, partial => {
        const saved = selection.current
        if (!saved || controller.signal.aborted) return
        lastPreview.current = partial
        onPreview({
          base: saved.value,
          value: saved.value.slice(0, saved.start) + partial + saved.value.slice(saved.end),
        })
      })
      recorder.addEventListener('stop', () => {
        if (session.current === controller && dictation.current) cancel()
      }, { signal: controller.signal })
      setPhase('recording')
    } catch (error) {
      if (controller.signal.aborted) return
      cancel()
      toast.error(error instanceof Error ? error.message : t('startError'))
    }
  }

  async function finish(send = false) {
    const request = session.current
    const complete = dictation.current
    if (!request || !complete || phase === 'processing') return
    if (!useDictationStore.getState().isRecording) return cancel()
    // The expected recorder stop must leave the network session alive until commit.
    dictation.current = null
    setPhase('processing')
    try {
      const blob = await useDictationStore.getState().stopRecording()
      if (request.signal.aborted) return
      if (!blob?.size) return toast.error(t('noAudioData'))
      const text = (await complete(blob)).trim()
      if (request.signal.aborted) return
      if (!text) return toast.error(t('transcriptionEmpty'))
      const input = textarea.current
      if (!input) return
      const saved = selection.current
      const value = draftRef.current
      const start = saved?.value === value ? saved.start : input.selectionStart
      const end = saved?.value === value ? saved.end : input.selectionEnd
      const cursor = start + text.length
      const shouldSend = send && saved?.value === value
      onPreview(null)
      onChange(value.slice(0, start) + text + value.slice(end), shouldSend)
      if (shouldSend) return
      requestAnimationFrame(() => {
        if (textarea.current !== input || session.current) return
        input.focus()
        input.setSelectionRange(cursor, cursor)
      })
    } catch (error) {
      if (request.signal.aborted) return
      const saved = selection.current
      // Preserve useful work on network failure, but never auto-send a partial transcript.
      if (saved && saved.value === draftRef.current && lastPreview.current.trim()) {
        onPreview(null)
        onChange(saved.value.slice(0, saved.start) + lastPreview.current + saved.value.slice(saved.end), false)
        toast.error(t('partialTranscriptSaved'))
      } else {
        toast.error(t(transcriptionErrorKey(error)))
      }
    } finally {
      if (session.current === request) cancel()
    }
  }

  const hint = phase === 'processing' ? t('processing')
    : gesture === 'cancel' ? t('releaseCancel')
    : phase === 'starting' ? t('openingMic')
    : gesture === 'hold' ? t('releaseTranscribe') : t('recording')

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('voiceInput')}
        title={t('voiceGesture')}
        aria-description={t('voiceGesture')}
        className={cn('touch-none select-none text-muted-foreground [-webkit-touch-callout:none]',
          active && 'pointer-events-none visible opacity-0')}
        tabIndex={active ? -1 : 0}
        disabled={!active && (disabled || recordingNote)}
        onContextMenu={event => event.preventDefault()}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || active) return
          event.currentTarget.setPointerCapture(event.pointerId)
          void start({ id: event.pointerId, y: event.clientY, time: event.timeStamp })
        }}
        onPointerMove={event => {
          const press = pointer.current
          if (press?.id === event.pointerId) {
            setGesture(press.y - event.clientY >= CANCEL_DISTANCE ? 'cancel' : 'hold')
          }
        }}
        onPointerUp={event => {
          const press = pointer.current
          if (press?.id !== event.pointerId) return
          pointer.current = null
          if (press.y - event.clientY >= CANCEL_DISTANCE) return cancel()
          if (event.timeStamp - press.time < HOLD_MS) setGesture('tap')
          else void finish()
        }}
        onLostPointerCapture={event => {
          if (pointer.current?.id === event.pointerId) cancel()
        }}
        onPointerCancel={event => {
          if (pointer.current?.id === event.pointerId) cancel()
        }}
        onClick={event => {
          if (event.detail !== 0) return
          if (!active) void start(null)
          else if (phase === 'recording') void finish()
        }}
      >
        <Mic />
      </Button>
      {active && (
        <div className="visible absolute inset-0 z-30 flex select-none items-center gap-2">
          <Button
            type="button" size="icon" variant="outline"
            className="size-7 rounded-full bg-transparent shadow-none"
            aria-label={t('cancel')} title={t('cancel')} onClick={cancel}
          >
            <X className="size-4" />
          </Button>
          <div role="status" className="mx-1 flex min-w-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground sm:mx-3">
            {gesture === 'cancel' ? (
              <span className="truncate text-destructive">{hint}</span>
            ) : phase === 'recording' && mediaRecorder ? (
              <>
                <span className="sr-only">{hint}</span>
                <VoiceWaveform stream={mediaRecorder.stream} />
              </>
            ) : (
              <>
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span className="truncate">{hint}</span>
              </>
            )}
          </div>
          <Button
            type="button" size="icon" variant="outline"
            className="size-7 rounded-full bg-transparent shadow-none"
            aria-label={t('finishRecording')} title={t('finishRecording')}
            disabled={phase !== 'recording' || gesture !== 'tap'}
            onClick={() => void finish()}
          >
            <Square className="size-2.5 fill-current" />
          </Button>
          <Button
            type="button" size="icon"
            className="size-7 rounded-full bg-foreground text-background shadow-none hover:bg-foreground/85"
            aria-label={t('transcribeAndSend')} title={t('transcribeAndSend')}
            disabled={phase !== 'recording' || gesture !== 'tap' || disabled || sendDisabled}
            onClick={() => void finish(true)}
          >
            <ArrowUp className="size-4" />
          </Button>
        </div>
      )}
    </>
  )
}
