'use client'

import { useId } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { ResponsiveSelect } from '@/components/responsive-select'
import { speechParameters } from '@/lib/speech/openai-compatible'
import type { SpeechOptions } from '@/lib/speech/types'
import type { ModelConfig } from '../config'

interface Props {
  model: ModelConfig
  onUpdate: (options: SpeechOptions) => void
  onVoiceChange: (voice: string) => void
}

export function SpeechModelOptions({ model, onUpdate, onVoiceChange }: Props) {
  const id = useId()
  const t = useTranslations('settings.ai')
  const s = useTranslations('settings.ai.speech')
  const d = useTranslations('settings.audio.stt.dictation')
  const options = model.speech ?? {}
  const update = (patch: SpeechOptions) => onUpdate({ ...options, ...patch })
  const tts = model.modelType === 'tts'
  const playback = options.playback ?? 'auto'
  let invalid = false
  try {
    speechParameters(options.parameters)
  } catch {
    invalid = true
  }

  return (
    <>
      {tts && !options.omitVoice && (
        <Field>
          <FieldLabel htmlFor={id}>{t('voice')}</FieldLabel>
          <Input id={id} value={model.voice ?? ''} onChange={e => onVoiceChange(e.target.value)} placeholder={t('voicePlaceholder')} />
        </Field>
      )}
      <Collapsible className="flex flex-col gap-3">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" className="group w-full justify-between px-0 hover:bg-transparent">
            {t('advancedParameters')}
            <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <FieldGroup>
            {tts ? (
              <>
                <Field>
                  <FieldLabel htmlFor={id + 'playback'}>{s('playback')}</FieldLabel>
                  <ResponsiveSelect id={id + 'playback'} title={s('playback')} value={playback} className="w-full"
                    options={(['auto', 'pcm', 'sse', 'gateway', 'file'] as const).map(value => ({ value, label: s(value) }))}
                    onValueChange={value => update({ playback: value as SpeechOptions['playback'] })} />
                </Field>
                {(playback === 'auto' || playback === 'file') && (
                  <Field>
                    <FieldLabel htmlFor={id + 'format'}>{s('format')}</FieldLabel>
                    <ResponsiveSelect id={id + 'format'} title={s('format')} value={options.format ?? 'auto'} className="w-full"
                      options={['auto', 'mp3', 'wav', 'opus', 'aac', 'flac'].map(value => ({ value, label: value === 'auto' ? s('auto') : value.toUpperCase() }))}
                      onValueChange={value => update({ format: value as SpeechOptions['format'] })} />
                    <FieldDescription>{s('formatHint')}</FieldDescription>
                  </Field>
                )}
                {(['omitVoice', 'omitSpeed'] as const).map(key => (
                  <Field key={key} orientation="horizontal">
                    <FieldLabel htmlFor={id + key}>{s(key)}</FieldLabel>
                    <Switch id={id + key} checked={options[key] ?? false} onCheckedChange={checked => update({ [key]: checked })} />
                  </Field>
                ))}
              </>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor={id + 'title'}>{d('title')}</FieldLabel>
                  <ResponsiveSelect id={id + 'title'} title={d('title')} value={options.dictation ?? 'inherit'} className="w-full"
                    options={[{ value: 'inherit', label: s('inherit') }, ...(['auto', 'realtime', 'segmented', 'file'] as const).map(value => ({ value, label: d(value) }))]}
                    onValueChange={value => update({ dictation: value === 'inherit' ? undefined : value as SpeechOptions['dictation'] })} />
                  <FieldDescription>{d('desc')}</FieldDescription>
                </Field>
                <Field orientation="horizontal">
                  <FieldLabel htmlFor={id + 'wav'}>{s('convertRecordingToWav')}</FieldLabel>
                  <Switch id={id + 'wav'} checked={options.convertRecordingToWav ?? false}
                    onCheckedChange={convertRecordingToWav => update({ convertRecordingToWav })} />
                </Field>
                {options.dictation !== 'file' && options.dictation !== 'segmented' && (
                  <Field>
                    <FieldLabel htmlFor={id + 'handshake'}>{s('handshake')}</FieldLabel>
                    <ResponsiveSelect id={id + 'handshake'} title={s('handshake')} value={options.realtimeQuery ?? 'auto'} className="w-full"
                      options={(['auto', 'intent', 'model'] as const).map(value => ({ value, label: s(value) }))}
                      onValueChange={value => update({ realtimeQuery: value as SpeechOptions['realtimeQuery'] })} />
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor={id + 'language'}>{s('language')}</FieldLabel>
                  <Input id={id + 'language'} value={options.language ?? ''} placeholder={s('languageHint')} onChange={e => update({ language: e.target.value })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor={id + 'prompt'}>{s('prompt')}</FieldLabel>
                  <Textarea id={id + 'prompt'} value={options.prompt ?? ''} onChange={e => update({ prompt: e.target.value })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor={id + 'temperature'}>{s('temperature')}</FieldLabel>
                  <Input id={id + 'temperature'} type="number" inputMode="decimal" min={0} max={1} step={0.1} placeholder={s('auto')}
                    value={options.temperature ?? ''} onChange={e => update({ temperature: e.target.value === '' ? undefined : Math.min(1, Math.max(0, Number(e.target.value))) })} />
                </Field>
              </>
            )}
            <Field>
              <FieldLabel htmlFor={id + 'params'}>{s('parameters')}</FieldLabel>
              <Textarea id={id + 'params'} className="font-mono" spellCheck={false} aria-invalid={invalid}
                value={options.parameters ?? ''} placeholder="{}" onChange={e => update({ parameters: e.target.value })} />
              <FieldDescription className={invalid ? 'text-destructive' : undefined}>
                {invalid ? s('invalid') : s('parametersHint')}
              </FieldDescription>
            </Field>
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}
