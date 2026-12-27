"use client"
import { useIsMobileApp } from '@/hooks/use-mobile'
import { previewMedia } from '@/stores/mobile-preview'
import { useEffect, useMemo, useState } from "react"
import { toast } from 'sonner'
import emitter from '@/lib/emitter'
import { readGeneratedImages, type GeneratedImage } from '@/lib/agent/generated-images'
import type { ToolCall } from '@/lib/agent/types'
import { convertImageByWorkspace } from '@/lib/utils'
import { isSafeWorkspaceFile } from '@/lib/sync/static-asset-sync-queue'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import useCanvasStore from '@/stores/canvas'
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { ImagePlus, RotateCcw } from "lucide-react"
import type { PersistedChatImageAnalysis } from "@/lib/chat-image-context"
import { LocalImage } from '@/components/local-image'

interface ChatImagesProps {
  images: string[]
  generated?: boolean
  analyses?: PersistedChatImageAnalysis[]
  onRetry?: (analysis: PersistedChatImageAnalysis, index: number) => void
}

export function ChatImages({ images, generated, analyses = [], onRetry }: ChatImagesProps) {
  const mobile = useIsMobileApp()
  const [selectedImage, setSelectedImage] = useState<string | null>(null)
  const previewT = useTranslations('record.chat.preview')
  const t = useTranslations('record.chat.input.imageAttachment.analysis')

  if (!images || images.length === 0) return null

  return (
    <>
      <div className="flex flex-wrap gap-2 my-2">
        {images.map((imageUrl, index) => {
          const analysis = analyses[index]
          const canRetry = analysis && ['failed', 'cancelled'].includes(analysis.status) && onRetry

          return (
            <div key={analysis?.imageId || imageUrl} className={generated ? 'w-full max-w-sm' : 'flex flex-col items-start gap-1'}>
              <button
                type="button"
                className="relative cursor-pointer overflow-hidden rounded-lg border transition-colors hover:border-primary"
                style={generated ? { width: '100%', height: 'min(36vh, 300px)' } : { width: '120px', height: '120px' }}
                aria-label={previewT('image') + ' ' + (index + 1)}
                onClick={() => mobile ? previewMedia(images.map(src => ({ src })), index) : setSelectedImage(imageUrl)}
              >
                <LocalImage
                  src={imageUrl}
                  alt={`Image ${index + 1}`}
                  fill
                  className={generated ? 'object-contain bg-muted/30' : 'object-cover'}
                  unoptimized
                />
              </button>
              {canRetry && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={analysis.errorMessage}
                  onClick={() => onRetry(analysis, index)}
                >
                  <RotateCcw data-icon="inline-start" />
                  {t('retry')}
                </Button>
              )}
            </div>
          )
        })}
      </div>

      {selectedImage && (
        <Dialog open={!!selectedImage} onOpenChange={() => setSelectedImage(null)}>
          <DialogContent className="max-w-4xl max-h-[90vh] p-0">
            <DialogTitle className="sr-only">{previewT('image')}</DialogTitle>
            <div className="relative w-full h-full flex items-center justify-center p-4">
              <LocalImage
                src={selectedImage}
                alt={previewT('image')}
                width={1200}
                height={800}
                className="object-contain max-h-[85vh]"
                unoptimized
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export function GeneratedImages({ history, calls }: { history?: string | null; calls?: ToolCall[] }) {
  const images = useMemo(() => readGeneratedImages(history, calls), [history, calls])
  return images.map(image => <GeneratedImagePreview key={image.imagePath} image={image} />)
}

function GeneratedImagePreview({ image }: { image: GeneratedImage }) {
  const t = useTranslations('canvas')
  const canvasId = useCanvasStore(state => state.activeCanvasId)
  const notePath = useArticleStore(state => state.activeFilePath)
  const workspace = useSettingStore(state => state.workspacePath)
  const [inserted, setInserted] = useState(image.canvasId ?? image.notePath)
  const [url, setUrl] = useState<string>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      if (!await isSafeWorkspaceFile(image.imagePath)) throw new Error('Missing image')
      const src = await convertImageByWorkspace(image.imagePath)
      if (!cancelled) setUrl(src)
    }
    const refresh = () => { void load().catch(() => { if (!cancelled) setUrl('') }) }
    refresh()
    emitter.on('record-assets-downloaded', refresh)
    return () => { cancelled = true; emitter.off('record-assets-downloaded', refresh) }
  }, [image.imagePath, workspace])

  async function insert() {
    if (!canvasId || saving) return
    setSaving(true)
    try {
      const { insertGeneratedImage } = await import('@/lib/canvas/insert-image')
      const label = image.imagePath.split('/').pop() || t('nodes.image')
      if (!await isSafeWorkspaceFile(image.imagePath) || !await insertGeneratedImage(canvasId, { ...image, label })) {
        throw new Error('Image or canvas unavailable')
      }
      setInserted(canvasId)
      toast.success(t('selection.imagePasted'))
    } catch {
      toast.error(t('selection.imagePasteError'))
    } finally {
      setSaving(false)
    }
  }

  async function insertNote() {
    if (!notePath || saving) return
    setSaving(true)
    try {
      const { insertImagesInNote } = await import('@/lib/ai/image-library')
      if (!await insertImagesInNote(notePath, [{ ...image, label: t('nodes.image') }])) throw new Error()
      setInserted(notePath)
      toast.success(t('imageGeneration.noteSuccess'))
    } catch {
      toast.error(t('imageGeneration.noteFailed'))
    } finally { setSaving(false) }
  }

  if (url === '') return <p className="text-xs text-muted-foreground">{t('imageGeneration.unavailable')}</p>
  if (!url) return null
  return (
    <div>
      <ChatImages generated images={[url]} />
      {!canvasId && notePath && /\.md$/i.test(notePath) && notePath !== inserted && (
        <Button variant="outline" size="sm" disabled={saving} onClick={insertNote}>
          <ImagePlus />{t('imageGeneration.insertNote')}
        </Button>
      )}
      {canvasId && canvasId !== inserted && (
        <Button variant="outline" size="sm" disabled={saving} onClick={insert}>
          <ImagePlus />{t('imageGeneration.insert')}
        </Button>
      )}
    </div>
  )
}
