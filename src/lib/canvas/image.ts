import { isGeneratedImagePath, validAssetDirectory } from '@/lib/ai/image-preferences'
import { mkdir, readFile, writeFile } from '@tauri-apps/plugin-fs'
import { getFilePathOptions, getWorkspacePath } from '@/lib/workspace'

async function decodeImage(file: Blob) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid image dimensions')
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function measureCanvasImage(file: Blob) {
  const image = await decodeImage(file)
  return { width: image.naturalWidth, height: image.naturalHeight }
}

export interface SavedCanvasImage {
  imagePath: string
  label: string
  width: number
  height: number
}

export function createImageNode(image: SavedCanvasImage, center: { x: number; y: number }, viewport?: { width: number; height: number }) {
  const scale = Math.min(1, 400 / Math.max(image.width, image.height),
    viewport ? viewport.width * 0.72 / image.width : 1,
    viewport ? viewport.height * 0.72 / image.height : 1)
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  return {
    id: crypto.randomUUID(),
    type: 'image' as const,
    width,
    height,
    position: { x: center.x - width / 2, y: center.y - height / 2 },
    data: { label: image.label, imagePath: image.imagePath },
  }
}

export async function saveCanvasImage(file: File, workspace?: Awaited<ReturnType<typeof getWorkspacePath>>, folder = '画布资源', dated = false) {
  const { captureStaticAssetSyncSource, enqueueStaticAssetSync, isSafeWorkspaceFile } = await import('@/lib/sync/static-asset-sync-queue')
  const syncSource = captureStaticAssetSyncSource()
  const root = await getWorkspacePath()
  if (workspace && (workspace.isCustom !== root.isCustom || workspace.path !== root.path)) throw new Error('Workspace changed')
  if (!validAssetDirectory(folder) || !await isSafeWorkspaceFile(folder, { allowMissing: true, directory: true })) throw new Error('Invalid image directory')
  const extension = (file.type.split('/')[1] || file.name.split('.').pop() || 'png')
    .toLowerCase().replace('svg+xml', 'svg').replace('jpeg', 'jpg')
  const prefix = dated ? 'AI-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' : ''
  const path = `${folder}/${prefix}${crypto.randomUUID()}.${/^[a-z0-9]+$/.test(extension) ? extension : 'png'}`
  const directory = await getFilePathOptions(folder, root)
  await mkdir(directory.path, { baseDir: directory.baseDir, recursive: true })
  const target = await getFilePathOptions(path, root)
  await writeFile(target.path, new Uint8Array(await file.arrayBuffer()), { baseDir: target.baseDir, createNew: true })
  enqueueStaticAssetSync(path, syncSource)
  return path
}

// SVG loaded through an Image cannot fetch external assets. Embed a bounded
// raster copy, never an arbitrary path from an imported canvas document.
export async function canvasImageDataUrl(path: string, limit: number) {
  const match = /^画布资源\/[a-z0-9_-]+\.(png|jpe?g|webp|gif|svg)$/i.exec(path)
  if (!match && !isGeneratedImagePath(path)) return
  const { isSafeWorkspaceFile } = await import('@/lib/sync/static-asset-sync-queue')
  if (!await isSafeWorkspaceFile(path)) return
  const source = await getFilePathOptions(path)
  const bytes = await readFile(source.path, { baseDir: source.baseDir })
  const format = path.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')
  const image = await decodeImage(new Blob([bytes], { type: `image/${format}` }))
  const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) return
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL()
}
