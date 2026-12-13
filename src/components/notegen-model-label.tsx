'use client'

import { useTranslations } from 'next-intl'
import type { ModelType } from '@/app/core/setting/config'
import { Badge } from '@/components/ui/badge'
import { NOTEGEN_FREE_MODEL, NOTEGEN_LIMITED_MODEL } from '@/lib/ai/sponsored-model-limits'

export function noteGenModelDisplayName(model: string, builtin: boolean, modelType?: ModelType): string {
  if (builtin && modelType === 'stt') return 'NoteGen STT'
  if (builtin && modelType === 'tts') return 'NoteGen TTS'
  if (builtin && (model === NOTEGEN_LIMITED_MODEL || model === NOTEGEN_FREE_MODEL)) return 'NoteGen AI'
  return model
}

export function NoteGenModelLabel({ model, modelType, builtin = false, showFree = false }: { model: string; modelType?: ModelType; builtin?: boolean; showFree?: boolean }) {
  const t = useTranslations('common')
  const displayName = noteGenModelDisplayName(model, builtin, modelType)
  const isFree = builtin && (modelType === 'tts' || modelType === 'stt' || model === NOTEGEN_LIMITED_MODEL || model === NOTEGEN_FREE_MODEL)

  return (
    <>
      <span className="min-w-0 truncate">{displayName}</span>
      {showFree && isFree && (
        <Badge variant="secondary" className="order-last shrink-0">{t('noteGenFree')}</Badge>
      )}
    </>
  )
}
