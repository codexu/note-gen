import { create } from 'zustand'

export type PreviewItem = {
  name?: string
  // Images use the same source as LocalImage. Files use the picker URI
  // or an absolute path, never a URL taken from rendered note text.
  src?: string
  path?: string
}

export const imageFile = /\.(?:png|jpe?g|jfif|webp|gif|avif|heic|heif|bmp|tiff?|svg)$/i

interface Preview {
  items: PreviewItem[]
  index: number
}

export const useMobilePreview = create<{ session: Preview | null }>(() => ({ session: null }))

export function previewMedia(items: PreviewItem[], index = 0) {
  if (!items[index] || useMobilePreview.getState().session) return
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  useMobilePreview.setState({ session: { items, index } })
}

export function previewEditorImage(root: HTMLElement, target: Element | null) {
  if (!target) return
  const images = Array.from(root.querySelectorAll<HTMLImageElement>('img')).filter(image =>
    !image.closest('.editor-upload-preview, a, [data-emoji]') && (image.currentSrc || image.src))
  const index = images.findIndex(image => image === target || target.contains(image))
  if (index < 0) return
  previewMedia(images.map(image => ({ src: image.currentSrc || image.src })), index)
}
