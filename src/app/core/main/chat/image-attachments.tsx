"use client"
import { useTranslations } from 'next-intl'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { previewMedia } from '@/stores/mobile-preview'
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PhotoPreviewProvider } from "@/components/photo-preview-provider"
import { LocalImage } from '@/components/local-image'

export interface ImageAttachment {
  id: string
  url: string
  name?: string
  source?: 'paste' | 'file' | 'record'
}

interface ImageAttachmentsProps {
  images: ImageAttachment[]
  onRemove: (id: string) => void
}

export function ImageAttachments({ images, onRemove }: ImageAttachmentsProps) {
  const mobile = useIsMobileApp()
  const t = useTranslations('mobilePreview')
  if (images.length === 0) return null

  return (
    <PhotoPreviewProvider>
      <div className="flex flex-wrap gap-2 p-1">
        {images.map((image, index) => (
          <div
            key={image.id}
            className="relative group rounded-lg overflow-hidden border bg-muted cursor-pointer"
            style={{ width: mobile ? 88 : 40, height: mobile ? 64 : 40 }}
          >
            <LocalImage
              src={image.url}
              alt={image.name || 'Attached image'}
              fill
              className="object-cover"
              unoptimized
            />
            {mobile && (
              <button type="button" className="absolute inset-y-0 left-0 w-11" aria-label={t('image') + ' ' + (index + 1)}
                onClick={() => previewMedia(images.map(({ url, name }) => ({ src: url, name })), index)} />
            )}
            <Button
              variant="destructive"
              size="icon"
              aria-label={t('remove')}
              className={mobile ? 'absolute right-0 top-0 size-11! rounded-bl-xl rounded-tr-none bg-black/55 text-white'
                : 'absolute right-0 top-0 size-6 opacity-100 transition-opacity md:size-4 md:opacity-0 md:group-hover:opacity-100'}
              onClick={(e) => {
                e.stopPropagation()
                onRemove(image.id)
              }}
            >
              <X className="h-2.5 w-2.5" />
            </Button>
          </div>
        ))}
      </div>
    </PhotoPreviewProvider>
  )
}
