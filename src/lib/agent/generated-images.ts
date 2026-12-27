import { isGeneratedImagePath } from '@/lib/ai/image-preferences'
import type { Chat } from '@/db/chats'
import type { ToolCall } from './types'

export interface GeneratedImage {
  imagePath: string
  width: number
  height: number
  canvasId?: string
  notePath?: string
}

export function readGeneratedImages(history?: string | null, calls?: ToolCall[]) {
  const images = new Map<string, GeneratedImage>()
  function collect(entries: ToolCall[] | undefined) {
    if (!Array.isArray(entries)) return
    for (const call of entries) {
      if (call?.toolName !== 'image_generate' || call.status !== 'success' || !call.result?.success) continue
      const data = call.result.data as { images?: GeneratedImage[] } | undefined
      const items = Array.isArray(data?.images) ? data.images : [data as GeneratedImage | undefined]
      for (const image of items) {
        if (!image || !isGeneratedImagePath(image.imagePath)) continue
        if (![image.width, image.height].every(value => Number.isSafeInteger(value) && value > 0)) continue
        const { imagePath, width, height, canvasId, notePath } = image
        images.set(imagePath, { imagePath, width, height, notePath: typeof notePath === 'string' ? notePath : undefined, canvasId: typeof canvasId === 'string' ? canvasId : undefined })
      }
    }
  }
  if (history) {
    try {
      const saved = JSON.parse(history) as { toolCalls?: ToolCall[] }
      collect(saved?.toolCalls)
    } catch { /* Ignore malformed historical messages. */ }
  }
  collect(calls)
  return Array.from(images.values())
}

export function lastGeneratedImage(chats: Chat[]) {
  for (let i = chats.length - 1; i >= 0; i--) {
    const chat = chats[i]
    if (chat.type === 'clear') break
    if (chat.role !== 'system' || !chat.agentHistory?.includes('image_generate')) continue
    const image = readGeneratedImages(chat.agentHistory).at(-1)
    if (image) return image
  }
}
