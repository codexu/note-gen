'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { BaseDirectory, readFile } from '@tauri-apps/plugin-fs'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Spinner } from '@/components/ui/spinner'
import { getMarkLocalAssetPath, type Mark } from '@/db/marks'
import { transcribeRecording, transcriptionErrorKey } from '@/lib/audio'
import { getDocumentParseMessageKey, normalizeDocumentParseError, parseLocalDocument } from '@/lib/document-parser'
import { recognizeImageWithFallback } from '@/lib/image-recognition'
import { selectedSttId } from '@/lib/speech/preferences'
import useSettingStore from '@/stores/setting'
import { isHttpUrl } from '@/lib/utils'
import { getRecordBodyMarkdown } from '@/app/core/main/mark/mark-list-item-content'
import { AUDIO_MIME_TYPES } from '@/lib/audio-mime'

async function getRecognitionImage(mark: Mark, imagePath: string | null) {
  if (!imagePath) return isHttpUrl(mark.url) ? mark.url : null

  const bytes = await readFile(imagePath, { baseDir: BaseDirectory.AppData })
  const extension = imagePath.split('.').pop()?.toLowerCase() || 'png'
  const mime = extension === 'jpg' ? 'jpeg' : extension
  const blob = new Blob([new Uint8Array(bytes)], { type: `image/${mime}` })

  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result) : reject(new Error('Could not read the record image'))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

interface ExtractionProps {
  mark: Mark
  saving: boolean
  onApply: (text: string) => Promise<void>
  onClose: () => void
}

// Keep the source and the original body together until the user accepts
// the result. Closing this sheet never edits the live document.
export function MobileRecordExtraction({ mark, saving, onApply, onClose }: ExtractionProps) {
  const t = useTranslations()
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const before = getRecordBodyMarkdown(mark)
  const title = t(mark.type === 'recording' ? 'recording.retryTranscription'
    : mark.type === 'file' ? 'record.capture.reparseFile' : 'record.mark.detail.recognizeText')

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function extract() {
      if (mark.type === 'file') {
        try {
          return (await parseLocalDocument(mark.url, mark.desc || mark.url)).markdown
        } catch (error) {
          const code = normalizeDocumentParseError(error).code
          throw new Error(t(`record.capture.${getDocumentParseMessageKey(code)}`))
        }
      }
      if (mark.type === 'recording') {
        if (!selectedSttId(useSettingStore.getState())) throw new Error(t('recording.noModelConfigured'))
        const bytes = await readFile(mark.url, { baseDir: BaseDirectory.AppData })
        if (signal.aborted) return ''
        const ext = mark.url.split('.').pop()?.toLowerCase() ?? ''
        const blob = new Blob([new Uint8Array(bytes)], { type: AUDIO_MIME_TYPES[ext] ?? '' })
        try {
          return await transcribeRecording(blob, signal)
        } catch (error) {
          throw new Error(t(`recording.${transcriptionErrorKey(error)}`))
        }
      }
      const imagePath = getMarkLocalAssetPath(mark)
      const base64 = await getRecognitionImage(mark, imagePath)
      if (signal.aborted) return ''
      const response = await recognizeImageWithFallback({ imagePath, base64 })
      if (response.method === 'none') throw new Error(t('record.capture.screenshotRecognitionFailed'))
      return response.content
    }

    void extract().then(text => {
      if (signal.aborted) return
      if (text.trim()) setResult(text)
      else setError(t(mark.type === 'recording' ? 'recording.transcriptionEmpty' : 'record.mark.detail.noExtractedText'))
    }).catch(reason => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => controller.abort()
  }, [mark, t])

  return (
    <Drawer open onOpenChange={open => { if (!open && !saving) onClose() }} dismissible={!saving}>
      <DrawerContent aria-describedby={undefined} onOpenAutoFocus={event => event.preventDefault()}>
        <DrawerHeader><DrawerTitle>{title}</DrawerTitle></DrawerHeader>
        <div className="min-h-20 overflow-y-auto overscroll-contain px-4 py-2" data-vaul-no-drag>
          {error ? <p role="alert" className="text-destructive">{error}</p> : result ? (
            <div className="select-text text-base leading-relaxed whitespace-pre-wrap wrap-anywhere" data-allow-text-selection>{result}</div>
          ) : (
            <div role="status" className="flex items-center justify-center gap-2 text-muted-foreground">
              <Spinner />{t('common.loading')}
            </div>
          )}
        </div>
        <DrawerFooter className="flex-row flex-wrap gap-2 pb-[max(1rem,var(--mobile-safe-bottom))]">
          <Button variant="ghost" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          {result && before.trim() && (
            <Button variant="outline" className="flex-1" disabled={saving} onClick={() => void onApply(before + '\n\n' + result)}>
              {t('record.mark.detail.appendText')}
            </Button>
          )}
          {result && (
            <Button className="flex-1" disabled={saving} onClick={() => void onApply(result)}>
              {before.trim() ? t('record.mark.detail.replaceText') : t('common.save')}
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
