import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Renderer, type OpenUIError, type RendererProps } from './openui-local'
import { livePageLibrary, SelectionContext, selectionParams } from './library'
import { validateLivePage } from './program'

export interface LivePagePreviewProps {
  source: string
  tools?: RendererProps['toolProvider']
  streaming?: boolean
}

export function LivePagePreview({ source, tools, streaming = false }: LivePagePreviewProps) {
  const t = useTranslations('livePages')
  const [selection, setSelection] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [errors, setErrors] = useState<OpenUIError[]>([])
  const validationError = useMemo(() => streaming ? null : validateLivePage(source), [source, streaming])

  if (validationError) return <p role="alert" className="text-destructive">{t('previewError', { detail: validationError })}</p>
  return (
    <SelectionContext.Provider value={selection}>
      <Renderer response={source} library={livePageLibrary} isStreaming={streaming}
        toolProvider={streaming ? null : tools}
        queryLoader={<p role="status" className="text-muted-ink">{t('querying')}</p>}
        onError={setErrors}
        onAction={event => {
          if (event.type !== 'SelectOption') return
          const result = selectionParams.safeParse(event.params)
          if (result.success) {
            const { card, choice } = result.data
            setSelection(previous => new Map(previous).set(card, choice))
          }
        }}
      />
      {!streaming && errors.length ? (
        <p role="alert" className="text-destructive">{t('previewError', { detail: errors[0].message })}</p>
      ) : null}
    </SelectionContext.Provider>
  )
}
