'use client'

import { useTranslations } from 'next-intl'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { choices, normalizeImageSize, ratios, outputSize, type ImagePreferences, type ImageSize } from '@/lib/ai/image-preferences'
import type { ImageModel } from '@/lib/ai/image-generation'

type Choice = keyof typeof choices
type Toggle = { [K in keyof ImagePreferences]: ImagePreferences[K] extends boolean ? K : never }[keyof ImagePreferences]
type Props = { options: ImagePreferences; onChange: (patch: Partial<ImagePreferences>) => void }

function ImageToggle({ field, options, onChange }: Props & { field: Toggle }) {
  const t = useTranslations('settings.imageGeneration')
  return (
    <label className="flex items-center justify-between gap-4 text-sm">
      <span>{t(field)}</span>
      <Switch checked={options[field]} onCheckedChange={checked => onChange({ [field]: checked })} />
    </label>
  )
}

export function ImageChoice({ field, options, onChange, inline }: Props & { field: Choice; inline?: boolean }) {
  const t = useTranslations('settings.imageGeneration')
  const select = (
    <ResponsiveSelect className={inline ? 'w-full sm:w-48' : 'w-full min-w-0'} title={t(field)} value={options[field]}
      onValueChange={value => onChange({ [field]: value })}
      options={choices[field].map(value => ({
        value, label: t.has('values.' + value) ? t('values.' + value) : value.toUpperCase(),
        disabled: field === 'format' && value === 'jpeg' && options.background === 'transparent',
      }))} />
  )
  if (inline) return select
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-xs text-muted-foreground">{t(field)}</span>
      {select}
    </div>
  )
}

export function ImageOptions({ model, options, onChange, size, onSize, compact }: Props & {
  model?: ImageModel; size: ImageSize; onSize: (size: ImageSize) => void; compact?: boolean
}) {
  const t = useTranslations('settings.imageGeneration')
  const caps = model?.capabilities
  const sizes: readonly ImageSize[] = caps?.sizes ?? ['auto']
  const actual = outputSize(sizes.includes(size) ? size : 'auto', options.resolution, !!caps?.custom)
  const props = { options, onChange }
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 @lg:grid-cols-3">
        {sizes.length > 1 && (
          <div className="grid min-w-0 gap-1.5">
            <span className="text-xs text-muted-foreground">{t('size')}</span>
            <ResponsiveSelect className="w-full" title={t('size')} value={sizes.includes(size) ? size : 'auto'}
              onValueChange={value => onSize(normalizeImageSize(value))}
              options={sizes.map(item => ({ value: item, label: item === 'auto' ? t('auto') : ratios[item] }))} />
          </div>
        )}
        <ImageChoice {...props} field="count" />
        <ImageChoice {...props} field="style" />
        {caps?.custom && <ImageChoice {...props} field="resolution" />}
        {caps?.gpt && <ImageChoice {...props} field="quality" />}
        {caps?.transparent && <ImageChoice {...props} field="background" onChange={patch => onChange({
          ...patch, ...(patch.background === 'transparent' && options.format === 'jpeg' && { format: 'png' as const }),
        })} />}
        {caps?.gpt && <ImageChoice {...props} field="format" />}
        <ImageChoice {...props} field="language" />
      </div>
      {actual !== 'auto' && sizes.length > 1 && <p className="text-xs text-muted-foreground">{actual.replace('x', ' × ')} px</p>}
      <details open={!compact} className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('prompts')}</summary>
        <div className="grid gap-3 pt-3">
          <ImageToggle {...props} field="enhance" />
          {(['prefix', 'negative'] as const).map(key => (
            <label key={key} className="grid gap-1.5 text-xs text-muted-foreground">
              {t(key)}
              <Textarea rows={2} maxRows={5} value={options[key]} onChange={event => onChange({ [key]: event.target.value })} />
            </label>
          ))}
        </div>
      </details>
    </div>
  )
}
