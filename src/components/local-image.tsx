'use client'
import Image from "next/image"
import React, { useEffect, useRef, useState } from "react";
import { convertImage } from '@/lib/utils'
import { getCachedRecordImageThumbnailPath, getRecordImageThumbnailPath } from "@/lib/record-image-thumbnail";
import emitter from '@/lib/emitter'

const BLANK_IMAGE_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

type LocalImageProps = React.ComponentProps<typeof Image> & {
  onResolvedSrc?: (src: string) => void
  useThumbnail?: boolean
  recycleOffscreen?: boolean
  thumbnailMaxSize?: number
  generateThumbnail?: boolean
}

function getImageSrcString(src: LocalImageProps['src']) {
  if (typeof src === 'string') {
    return src
  }

  return 'src' in src ? src.src : src.default.src
}

// Share one observer per scrolling list. A viewport observer cannot overscan
// through a clipping scroll container in WKWebView.
const listObservers = new WeakMap<Element, IntersectionObserver>()
const subscriptions = new WeakMap<Element, (visible: boolean) => void>()

function observeListImage(image: HTMLImageElement, notify: (visible: boolean) => void) {
  const root = image.closest('[data-mobile-scroll-root]') ?? document.documentElement
  let observer = listObservers.get(root)
  if (!observer) {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) subscriptions.get(entry.target)?.(entry.isIntersecting)
    }, { root, rootMargin: '480px 0px' })
    listObservers.set(root, observer)
  }
  subscriptions.set(image, notify)
  observer.observe(image)
  return () => {
    subscriptions.delete(image)
    observer.unobserve(image)
  }
}

export function LocalImage({
  onError,
  onLoad,
  onResolvedSrc,
  useThumbnail = false,
  recycleOffscreen = false,
  thumbnailMaxSize,
  generateThumbnail = true,
  src,
  alt = '',
  width = 0,
  height = 0,
  loading,
  decoding,
  ...props
}: LocalImageProps) {
  const [resolvedImage, setResolvedImage] = useState<{ src: string; originalSrc: string; path: string } | null>(null)
  const [inView, setInView] = useState(false)
  const shouldResolve = loading === 'eager' || inView
  const [resolveVersion, setResolveVersion] = useState(0)
  const imageRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    const sourcePath = getImageSrcString(src).trim().replace(/^\/+/, '')
    const handleAssetsDownloaded = ({ paths }: { paths: string[] }) => {
      if (!paths.includes(sourcePath)) {
        return
      }

      setResolvedImage(null)
      setResolveVersion(version => version + 1)
    }

    emitter.on('record-assets-downloaded', handleAssetsDownloaded)
    return () => {
      emitter.off('record-assets-downloaded', handleAssetsDownloaded)
    }
  }, [src])

  useEffect(() => {
    if (!onResolvedSrc) {
      return
    }

    let cancelled = false

    async function resolveOriginalSrc() {
      const sourcePath = getImageSrcString(src)
      const originalSrc = await convertImage(sourcePath)

      if (!cancelled) {
        onResolvedSrc?.(originalSrc)
      }
    }

    void resolveOriginalSrc()

    return () => {
      cancelled = true
    }
  }, [onResolvedSrc, src])

  const seen = !recycleOffscreen && inView
  useEffect(() => {
    if (loading === 'eager' || seen) {
      return
    }

    const imageElement = imageRef.current
    if (!imageElement || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }

    if (recycleOffscreen) return observeListImage(imageElement, setInView)

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setInView(true)
        observer.disconnect()
      }
    }, {
      rootMargin: useThumbnail ? '120px' : '320px',
    })

    observer.observe(imageElement)

    return () => {
      observer.disconnect()
    }
  }, [seen, loading, recycleOffscreen, useThumbnail])

  const recycled = recycleOffscreen && resolvedImage?.path === getImageSrcString(src)
  useEffect(() => {
    if (!shouldResolve || recycled) {
      return
    }

    let cancelled = false

    async function resolveSrc() {
      const sourcePath = getImageSrcString(src)
      const originalSrc = await convertImage(sourcePath)
      if (cancelled) return
      let nextSrc = originalSrc
      if (useThumbnail) {
        const resolveThumbnail = generateThumbnail ? getRecordImageThumbnailPath : getCachedRecordImageThumbnailPath
        const thumbnailPath = await resolveThumbnail(sourcePath, thumbnailMaxSize).catch(() => null)
        if (thumbnailPath) {
          nextSrc = await convertImage(thumbnailPath).catch(() => originalSrc)
        }
      }

      if (cancelled) {
        return
      }

      setResolvedImage({ src: nextSrc, originalSrc, path: sourcePath })
    }

    void resolveSrc()

    return () => {
      cancelled = true
    }
  }, [generateThumbnail, recycled, resolveVersion, shouldResolve, src, thumbnailMaxSize, useThumbnail])

  const visible = (!recycleOffscreen || shouldResolve) && resolvedImage?.path === getImageSrcString(src)
  const handleThumbnailError = visible && resolvedImage && resolvedImage.src !== resolvedImage.originalSrc ? () => {
    const originalSrc = resolvedImage.originalSrc
    setResolvedImage(current => current === resolvedImage ? { ...current, src: originalSrc } : current)
  } : undefined

  return (
    <Image
      ref={imageRef}
      {...props}
      onError={handleThumbnailError ?? onError}
      onLoad={visible ? onLoad : undefined}
      src={visible && resolvedImage ? resolvedImage.src : BLANK_IMAGE_SRC}
      alt={alt}
      {...(!props.fill ? { width, height } : {})}
      loading={loading ?? 'lazy'}
      decoding={decoding ?? 'async'}
      unoptimized
    />
  )
}
