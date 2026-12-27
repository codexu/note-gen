'use client'

import { useEffect, useRef, useState } from 'react'
import { confirm } from '@tauri-apps/plugin-dialog'
import { ChevronDown, CircleCheck, CircleX, LoaderCircle } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { toast } from '@/hooks/use-toast'
import { generateImage } from '@/lib/ai/image-generation'
import { imageCapabilities, defaultImagePreferences, type ImageApi } from '@/lib/ai/image-preferences'
import { invokeAiJson, resolveAiRequestConfig } from '@/lib/ai/tauri-client'
import { measureCanvasImage } from '@/lib/canvas/image'
import type { AiConfig } from '../config'

async function blankReference() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 512, 512)
  return new Promise<File>((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(new File([blob], 'test.png', { type: 'image/png' }))
    else reject(new Error('Missing test image'))
  }))
}

export function ImageConnectionButton({ provider, model, api, workflow }: {
  provider: AiConfig
  model: string
  api?: ImageApi
  workflow?: string
}) {
  const t = useTranslations('settings.ai')
  const labels = useTranslations('settings.ai.imageTests')
  const common = useTranslations('common')
  const image = useTranslations('canvas.imageGeneration')
  const capabilities = imageCapabilities(model, api, workflow)
  const [status, setStatus] = useState<'idle' | 'checking' | 'success' | 'error'>('idle')
  const [trial, setTrial] = useState(false)
  const request = useRef<AbortController | null>(null)
  if (useInputsChanged([model, api, workflow, provider.key, provider.baseURL, provider.apiKey, provider.customHeaders, provider.proxyMode, provider.proxyURL])) {
    setStatus('idle')
  }
  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [model, api, workflow, provider.key, provider.baseURL, provider.apiKey, provider.customHeaders, provider.proxyMode, provider.proxyURL])

  async function check(mode: 'probe' | 'trial' | 'trialEdit') {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    try {
      if (mode === 'probe') {
        setTrial(false)
        setStatus('checking')
        const config = await resolveAiRequestConfig(provider)
        const response = await invokeAiJson<{ data?: unknown[]; system?: unknown }>({
          config, method: 'GET', path: capabilities.comfy ? '/system_stats' : '/models',
        }, signal)
        if (signal.aborted) return
        if (!(capabilities.comfy ? response?.system : Array.isArray(response?.data))) throw new Error(labels('probeError'))
        setStatus('success')
        toast({ description: labels('probeOk') })
        return
      }
      const useReference = mode === 'trialEdit'
      const trialLabel = labels(mode)
      const accepted = await confirm(useReference ? labels('trialEditConfirm', { model }) : t('imageCheckConfirm', { model }), {
        title: trialLabel,
        okLabel: trialLabel,
        cancelLabel: common('cancel'),
      })
      if (!accepted || signal.aborted) return
      setTrial(true)
      setStatus('checking')
      const references = useReference ? [await blankReference()] : []
      const file = await generateImage({ id: provider.key, provider, model: model.trim(), capabilities, workflow },
        'A blue circle on a white background.', 'auto', defaultImagePreferences, signal, references)
      const dimensions = file && await measureCanvasImage(file).catch(() => null)
      if (signal.aborted) return
      if (!dimensions) throw new Error(image('invalidImage'))
      setStatus('success')
      toast({ description: t('connectionSuccess') })
    } catch (error) {
      if (signal.aborted) return
      setTrial(mode !== 'probe')
      setStatus('error')
      toast({ description: error instanceof Error ? error.message : t('connectionFailed'), variant: 'destructive' })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  const indicator = status === 'checking' ? <LoaderCircle className="animate-spin" />
    : status === 'success' ? <CircleCheck />
    : status === 'error' ? <CircleX className="text-destructive" /> : null
  const disabled = !provider.baseURL?.trim() || status === 'checking'
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => check('probe')} disabled={disabled}>
        {!trial && indicator}{t('checkConnection')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon-sm" aria-label={labels('tests')} disabled={!model?.trim() || disabled}>
            {trial && indicator ? indicator : <ChevronDown />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!(capabilities.comfy && capabilities.edit) && (
            <DropdownMenuItem onSelect={() => void check('trial')}>{labels('trial')}</DropdownMenuItem>
          )}
          {capabilities.edit && (
            <DropdownMenuItem onSelect={() => void check('trialEdit')}>{labels('trialEdit')}</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
