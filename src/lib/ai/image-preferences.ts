export const imageSizes = ['auto', '1024x1024', '1536x1024', '1024x1536', '1152x864', '864x1152', '1536x864', '864x1536'] as const
export type ImageSize = typeof imageSizes[number]
export const ratios: Record<ImageSize, string> = {
  auto: 'auto', '1024x1024': '1:1', '1536x1024': '3:2', '1024x1536': '2:3',
  '1152x864': '4:3', '864x1152': '3:4', '1536x864': '16:9', '864x1536': '9:16',
}
export const imageStyles = ['auto', 'minimal', 'sketch', 'flat', 'watercolor', 'photo', 'tech', 'infographic'] as const
export const imageApis = ['auto', 'compatible', 'gpt', 'gpt2', 'comfy'] as const
export type ImageApi = typeof imageApis[number]

export const choices = {
  quality: ['auto', 'low', 'medium', 'high'],
  resolution: ['auto', '1K', '2K', '4K'],
  format: ['auto', 'png', 'jpeg', 'webp'],
  background: ['auto', 'opaque', 'transparent'],
  count: ['1', '2', '4'],
  style: imageStyles,
  language: ['auto', 'zh', 'en', 'ja'],
  canvas: ['insert', 'preview'],
  note: ['ask', 'insert', 'preview'],
  storage: ['canvasFolder', 'attachments', 'custom'],
  naming: ['uuid', 'date'],
} as const
export type ImagePreferences = { [K in keyof typeof choices]: typeof choices[K][number] } & {
  editModel: string
  agent: boolean
  confirm: boolean
  enhance: boolean
  prefix: string
  negative: string
  directory: string
  upload: boolean
  history: boolean
  keepOriginal: boolean
  useNote: boolean
}
export const defaultImagePreferences: ImagePreferences = {
  quality: 'auto', resolution: 'auto', format: 'auto', background: 'auto', count: '1',
  style: 'auto', language: 'auto', canvas: 'insert', note: 'ask', storage: 'canvasFolder', naming: 'uuid',
  editModel: '', agent: true, confirm: true, enhance: false, prefix: '', negative: '',
  directory: '', upload: false, history: true, keepOriginal: true, useNote: true,
}

export function normalizeImageSize(value: unknown): ImageSize {
  return imageSizes.find(size => size === value) ?? 'auto'
}

export function normalizeImagePreferences(value: unknown): ImagePreferences {
  const result = { ...defaultImagePreferences }
  if (!value || typeof value !== 'object') return result
  for (const [key, fallback] of Object.entries(result)) {
    const item = (value as Record<string, unknown>)[key]
    if (typeof item !== typeof fallback) continue
    if (key in choices && !(choices[key as keyof typeof choices] as readonly unknown[]).includes(item)) continue
    Object.assign(result, { [key]: item })
  }
  return result
}

export function imageCapabilities(model: string, api: ImageApi = 'auto', workflow = '') {
  const kind: Exclude<ImageApi, 'auto'> = api !== 'auto' ? api : /^gpt-image-2/i.test(model) ? 'gpt2'
    : /^(gpt-image-1|chatgpt-image)/i.test(model) ? 'gpt' : 'compatible'
  const gpt = kind === 'gpt' || kind === 'gpt2'
  const comfy = kind === 'comfy'
  const custom = kind === 'gpt2' || comfy && workflow.includes('{{width}}') && workflow.includes('{{height}}')
  return {
    kind, gpt, comfy, custom, edit: gpt || comfy && workflow.includes('{{image}}'),
    mask: gpt, transparent: kind === 'gpt' || kind === 'gpt2' && /gpt-image-2\.6/i.test(model),
    sizes: custom ? imageSizes : comfy ? imageSizes.slice(0, 1) : imageSizes.slice(0, 4),
  }
}

export function outputSize(size: ImageSize, resolution: ImagePreferences['resolution'], custom: boolean) {
  if (!custom) return imageSizes.slice(0, 4).includes(size) ? size : 'auto'
  if (resolution === 'auto') return size
  const index = imageSizes.indexOf(size)
  // Multiples of 16 within the 8,294,400-pixel limit, including portrait sizes.
  const sizes = resolution === '4K' ? ['2880x2880', '2880x2880', '3456x2304', '2304x3456', '3264x2448', '2448x3264', '3840x2160', '2160x3840']
    : resolution === '2K' ? ['2048x2048', '2048x2048', '2016x1344', '1344x2016', '2048x1536', '1536x2048', '2048x1152', '1152x2048']
    : ['1024x1024', '1024x1024', '1056x704', '704x1056', '960x720', '720x960', '1280x720', '720x1280']
  return sizes[index]
}

export function validAssetDirectory(dir: string) {
  return dir.length > 0 && dir.length <= 220 && dir.split('/').every(part =>
    !!part && !/^[. ]|[. ]$|[\p{Cc}<>:"\\|?*]/u.test(part))
}

export function isGeneratedImagePath(path: unknown): path is string {
  if (typeof path !== 'string') return false
  const index = path.lastIndexOf('/')
  return index > 0 && validAssetDirectory(path.slice(0, index))
    && /^(?:AI-\d{14}-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(png|jpg|webp)$/.test(path.slice(index + 1))
}
