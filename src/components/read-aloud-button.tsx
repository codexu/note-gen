'use client'

import { useEffect } from 'react'
import { Loader2, Volume2, VolumeX } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { create } from 'zustand'
import { toast } from 'sonner'
import { TooltipButton } from '@/components/tooltip-button'
import { stopCurrentAudio, textToSpeechAndPlay } from '@/lib/audio'
import { markdownToPlainText } from '@/lib/markdown-to-plain-text'

type Source = string | object
interface Playback {
  source: Source | null
  playing: boolean
  request: symbol | null
}

const idle = { source: null, playing: false, request: null }
const usePlayback = create<Playback>(() => idle)

export function useReadAloud(source: Source, getText: () => string, plainText = false) {
  const t = useTranslations('record.chat.messageControl')
  const speech = useTranslations('recording')
  const active = usePlayback(state => state.source === source)
  const loading = usePlayback(state => state.source === source && !state.playing)

  // Selection controls can disappear while the document control still owns playback.
  useEffect(() => () => {
    if (!plainText && usePlayback.getState().source === source) {
      usePlayback.setState(idle)
      stopCurrentAudio()
    }
  }, [plainText, source])

  async function toggle() {
    if (usePlayback.getState().source === source) {
      usePlayback.setState(idle)
      stopCurrentAudio()
      return
    }
    const request = Symbol()
    const current = () => usePlayback.getState().request === request
    try {
      const raw = getText()
      const text = (plainText ? raw : markdownToPlainText(raw)).trim()
      if (!text) {
        toast.info(speech('nothingToRead'))
        return
      }
      usePlayback.setState({ source, playing: false, request })
      await textToSpeechAndPlay(text, undefined, undefined, playing => {
        if (current()) usePlayback.setState({ playing })
      }, () => {
        if (current()) toast.info(t('speechFallback'))
      })
    } catch {
      if (current() || !usePlayback.getState().request) toast.error(t('speechFailed'))
    } finally {
      if (current()) usePlayback.setState(idle)
    }
  }

  return { toggle, active, loading, label: active ? t('stop') : t('readAloud') }
}

export function ReadAloudButton({ source, getText, selection = false, size = 'icon-xs' }: {
  source: Source
  getText: () => string
  selection?: boolean
  size?: 'icon-xs' | 'icon-sm' | 'icon'
}) {
  const { toggle, active, loading, label } = useReadAloud(source, getText, selection)
  const t = useTranslations('recording')
  return (
    <TooltipButton
      icon={loading ? <Loader2 className="animate-spin" /> : active ? <VolumeX /> : <Volume2 />}
      tooltipText={active ? label : selection ? t('readSelection') : typeof source === 'object' ? t('readDocument') : label}
      size={size}
      buttonClassName={size === 'icon-xs' ? '[&_svg:not([class*="size-"])]:size-3.5' : undefined}
      onClick={toggle}
    />
  )
}
