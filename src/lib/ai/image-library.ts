import { readFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { getFilePathOptions, getWorkspacePath } from '@/lib/workspace'
import { toMarkdownImagePath } from '@/lib/markdown-image-path'
import { getWritingAssetsDirName } from '@/lib/writing-assets-path'
import { isSafeWorkspaceFile } from '@/lib/sync/static-asset-sync-queue'
import { measureCanvasImage, saveCanvasImage, type SavedCanvasImage } from '@/lib/canvas/image'
import { convertImageByWorkspace } from '@/lib/utils'
import emitter, { type Events } from '@/lib/emitter'
import { generateImage, imagePrompt, type ImageModel } from './image-generation'
import { isGeneratedImagePath, validAssetDirectory, type ImagePreferences, type ImageSize } from './image-preferences'

export interface ImageRecord extends SavedCanvasImage {
  time: number
  modelId: string
  model: string
  prompt: string
  effectivePrompt: string
  size: ImageSize
  options: Pick<ImagePreferences, 'quality' | 'style' | 'resolution' | 'background' | 'format' | 'language' | 'prefix' | 'negative'>
  hosted?: string
  uploadFailed?: boolean
  historyFailed?: boolean
}

type Workspace = Awaited<ReturnType<typeof getWorkspacePath>>
const key = (root: Workspace) => root.isCustom ? 'workspace:' + root.path : 'default'
const library = () => Store.load('generated-images.json')
let queue = Promise.resolve()
export async function imageHistory(root: Workspace) {
  await queue
  const entries = await (await library()).get<ImageRecord[]>(key(root))
  return Array.isArray(entries) ? entries.filter(entry => isGeneratedImagePath(entry?.imagePath)) : []
}

export function updateImageHistory(root: Workspace, update: (entries: ImageRecord[]) => ImageRecord[]) {
  const task = queue.then(async () => {
    const store = await library()
    const entries = await store.get<ImageRecord[]>(key(root))
    await store.set(key(root), update(Array.isArray(entries) ? entries : []).slice(0, 200))
    await store.save()
  })
  queue = task.catch(() => undefined)
  return task
}

export async function readReference(path: string) {
  if ((!isGeneratedImagePath(path) && !/^画布资源\/[a-z0-9_-]+\.(png|jpe?g|webp|gif)$/i.test(path))
    || !await isSafeWorkspaceFile(path)) throw new Error('Invalid reference')
  const source = await getFilePathOptions(path)
  const data = await readFile(source.path, { baseDir: source.baseDir })
  return new Blob([new Uint8Array(data)], { type: 'image/' + path.split('.').pop()?.replace('jpg', 'jpeg') })
}

export async function imageFolder(options: ImagePreferences, notePath?: string) {
  if (options.storage === 'custom') return options.directory.trim()
  if (options.storage !== 'attachments') return '画布资源'
  const assets = getWritingAssetsDirName(await (await Store.load('store.json')).get<string>('assetsPath'))
  const parent = notePath?.split('/').slice(0, -1).join('/')
  return [parent, assets.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')].filter(Boolean).join('/')
}

export async function createImageRecord(input: {
  model: ImageModel; prompt: string; size: ImageSize; options: ImagePreferences; references?: File[]
  mask?: string; signal: AbortSignal; workspace: Workspace; notePath?: string
}): Promise<ImageRecord> {
  const { model, prompt, size, options, signal, workspace, references, mask } = input
  const folder = await imageFolder(options, input.notePath)
  if (!validAssetDirectory(folder) || !await isSafeWorkspaceFile(folder, { allowMissing: true, directory: true })) {
    throw new Error('Invalid output folder')
  }
  const check = async () => {
    if (key(workspace) !== key(await getWorkspacePath())) throw new Error('Workspace changed')
    signal.throwIfAborted()
  }
  await check()
  const file = await generateImage(model, prompt, size, options, signal, references, mask)
  if (!file) throw new Error('Invalid image response')
  const dimensions = await measureCanvasImage(file)
  await check()
  const imagePath = await saveCanvasImage(file, workspace, folder, options.naming === 'date')
  const { quality, style, resolution, background, format, language, prefix, negative } = options
  const record: ImageRecord = {
    imagePath, label: file.name, ...dimensions, prompt, time: Date.now(),
    modelId: model.id, model: model.model, size, effectivePrompt: imagePrompt(prompt, options),
    options: { quality, style, resolution, background, format, language, prefix, negative },
  }
  if (options.upload && !signal.aborted) {
    try {
      const { uploadImage, isImageHostingReady } = await import('@/lib/imageHosting')
      if (!await isImageHostingReady()) throw new Error('Image hosting unavailable')
      await check()
      const url = await uploadImage(file)
      if (!url || !/^https?:\/\//.test(url)) throw new Error('Image hosting unavailable')
      record.hosted = url
    } catch {
      record.uploadFailed = true
    }
  }
  if (options.history) {
    await updateImageHistory(workspace, entries => [record, ...entries]).catch(() => { record.historyFailed = true })
  }
  await check()
  void import('@/stores/article').then(({ default: store }) => store.getState().loadFileTree({ skipRemoteSync: true })).catch(() => undefined)
  return record
}

export async function insertImagesInNote(path: string, records: (SavedCanvasImage & { hosted?: string })[],
  position: Events['editor-insert-generated-images']['position'] = 'cursor', signal?: AbortSignal) {
  if (!/\.md$/i.test(path) || !records.length) return false
  const images = await Promise.all(records.map(async record => {
    if (!isGeneratedImagePath(record.imagePath) || !await isSafeWorkspaceFile(record.imagePath)) throw new Error('Image unavailable')
    const remote = record.hosted && /^https?:\/\//.test(record.hosted) ? record.hosted : undefined
    return {
      src: remote ?? await convertImageByWorkspace(record.imagePath),
      relativeSrc: remote ?? toMarkdownImagePath(path, record.imagePath),
      alt: record.label,
    }
  }))
  const request = { path, images, position, inserted: false }
  if (!signal?.aborted) emitter.emit('editor-insert-generated-images', request)
  return request.inserted
}
