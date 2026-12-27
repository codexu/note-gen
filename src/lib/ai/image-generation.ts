import { fetch as httpFetch } from '@tauri-apps/plugin-http'
import type { AiConfig, ModelConfig } from '@/app/core/setting/config'
import { availableAiProviders } from '@/app/model-config'
import { isBuiltInOpenAIProvider } from './storefront-policy'
import { invokeAiJson, resolveAiRequestConfig } from './tauri-client'

import { imageCapabilities, outputSize, type ImagePreferences, type ImageSize } from './image-preferences'
export { imageSizes, normalizeImageSize, type ImageSize } from './image-preferences'

export function imageModelOptions(providers: AiConfig[], hideBuiltIn: boolean) {
  return availableAiProviders(providers).flatMap(provider => {
    if (!provider.baseURL?.trim() || (hideBuiltIn && isBuiltInOpenAIProvider(provider))) return []
    const models: ModelConfig[] = provider.models?.length ? provider.models
      : provider.modelType === 'image' && provider.model
        ? [{ id: provider.key, model: provider.model, modelType: 'image' }] : []
    return models.flatMap(item => item.modelType === 'image' && item.model?.trim()
      ? [{ id: `${provider.key}-${item.id}`, provider, model: item.model.trim(),
        capabilities: imageCapabilities(item.model.trim(), item.imageApi, item.imageWorkflow),
        workflow: item.imageWorkflow }]
      : [])
  })
}

export function resolveImageModels(options: ImageModel[], id: string, editId: string) {
  const generationModels = options.filter(item => !(item.capabilities.comfy && item.capabilities.edit))
  const editModels = options.filter(item => item.capabilities.edit)
  // Never silently switch a paid request to another provider after deletion.
  const model = !id && generationModels.length === 1 ? generationModels[0] : generationModels.find(item => item.id === id)
  const editModel = editId ? editModels.find(item => item.id === editId) : model?.capabilities.edit ? model : undefined
  return { generationModels, model, editModels, editModel }
}

interface ImageResponse {
  data?: { b64_json?: string; url?: string }[]
}

async function readImage(result: ImageResponse, baseUrl: string, signal: AbortSignal) {
  const image = result?.data?.[0]
  const encoded = image?.b64_json || (image?.url?.startsWith('data:image/') ? image.url : undefined)
  if (encoded) {
    const binary = atob(encoded.replace(/^data:image\/[^;,]+;base64,/i, ''))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }
  if (!image?.url) return null

  // Signed download URLs must never receive provider credentials or custom headers.
  const url = new URL(image.url)
  if (url.username || url.password || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && url.origin === new URL(baseUrl).origin))) return null
  const response = await httpFetch(url.href, { signal, maxRedirections: 0, connectTimeout: 15000 })
  if (!response.ok) return null
  return new Uint8Array(await response.arrayBuffer())
}

export type ImageModel = ReturnType<typeof imageModelOptions>[number]

export function imagePrompt(prompt: string, options: ImagePreferences, nativeNegative = false) {
  const styles = {
    auto: '', minimal: 'Minimalist, generous negative space', sketch: 'Hand-drawn ink sketch',
    flat: 'Flat vector illustration', watercolor: 'Watercolor illustration', photo: 'Editorial photography',
    tech: 'Futuristic technical illustration', infographic: 'Structured infographic, clear visual hierarchy',
  }
  return [options.prefix.trim(), prompt.trim(), styles[options.style],
    options.language !== 'auto' && 'Language for visible text: ' + options.language,
    !nativeNegative && options.negative.trim() && 'Avoid: ' + options.negative.trim(),
  ].filter(Boolean).join('\n')
}

export async function enhanceImagePrompt(prompt: string, signal: AbortSignal) {
  const { createOpenAIClient, getAISettings } = await import('./utils')
  const config = await getAISettings()
  if (!config?.model) throw new Error('Missing chat model')
  const client = await createOpenAIClient(config)
  const result = await client.chat.completions.create({
    model: config.model, stream: false,
    messages: [
      { role: 'system', content: 'Rewrite the user description into a concise visual prompt in the same language. Preserve literal text, constraints and edit instructions. Suggest composition, light and palette where appropriate. Return the prompt only.' },
      { role: 'user', content: prompt },
    ],
  }, { signal })
  return result.choices[0]?.message.content?.trim() || prompt
}

export async function generateImage(
  selected: ImageModel, prompt: string, size: ImageSize, options: ImagePreferences,
  signal: AbortSignal, references: File[] = [], mask?: string,
) {
  const { provider, model, capabilities: caps, workflow } = selected
  if (references.length && (!caps.edit || caps.comfy && references.length > 1)) throw new Error('Image editing unavailable')
  if (mask && (!caps.mask || !references.length)) throw new Error('Image mask unavailable')
  signal.throwIfAborted()
  const config = await resolveAiRequestConfig(provider)
  const dimensions = outputSize(size, options.resolution, caps.custom)
  const text = imagePrompt(prompt, options, caps.comfy && workflow?.includes('{{negative}}'))
  let bytes: Uint8Array<ArrayBuffer> | null
  if (caps.comfy) {
    const { runComfyImage } = await import('./comfy-image')
    bytes = await runComfyImage(config, workflow ?? '', text, options.negative, dimensions, signal, references[0])
  } else {
    const images = await Promise.all(references.map(async file => ({ image_url: await fileDataUrl(file) })))
    const format = options.background === 'transparent' && caps.transparent && options.format === 'jpeg' ? 'png' : options.format
    signal.throwIfAborted()
    const result = await invokeAiJson<ImageResponse>({
      config,
      path: images.length ? '/images/edits' : '/images/generations',
      method: 'POST',
      body: {
        model, prompt: text, ...(dimensions !== 'auto' && { size: dimensions }),
        ...(images.length && { images }), ...(mask && { mask: { image_url: mask } }),
        ...(caps.gpt && options.quality !== 'auto' && { quality: options.quality }),
        ...(caps.gpt && format !== 'auto' && { output_format: format }),
        ...(caps.transparent && options.background !== 'auto' && { background: options.background }),
      },
    }, signal)
    signal.throwIfAborted()
    bytes = await readImage(result, config.baseUrl, signal).catch(() => null)
  }
  signal.throwIfAborted()
  if (!bytes) return null
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  const format = header.startsWith('\x89PNG\r\n\x1a\n') ? 'png'
    : header.startsWith('\xff\xd8\xff') ? 'jpeg'
    : header.startsWith('RIFF') && header.endsWith('WEBP') ? 'webp' : null
  if (!format) return null
  return new File([bytes], `AI-${Date.now()}.${format}`, { type: 'image/' + format })
}

export function fileDataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export async function prepareReference(blob: Blob, expand = false) {
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, (expand ? 1536 : 2048) / Math.max(image.naturalWidth, image.naturalHeight))
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    const x = expand ? Math.round(width / 6) : 0
    const y = expand ? Math.round(height / 6) : 0
    canvas.width = width + x * 2
    canvas.height = height + y * 2
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, x, y, width, height)
    const file = await new Promise<File>((resolve, reject) => canvas.toBlob(data =>
      data ? resolve(new File([data], 'reference.png', { type: 'image/png' })) : reject(new Error('Invalid image'))))
    if (expand) ctx.fillRect(x, y, width, height)
    return { file, width, height, mask: expand ? canvas.toDataURL() : undefined }
  } finally {
    URL.revokeObjectURL(url)
  }
}
