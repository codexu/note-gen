'use client'

import { useRef, type PointerEvent } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'

export function ImageMask({ src, width, height, onChange }: {
  src: string; width: number; height: number; onChange: (mask?: string) => void
}) {
  const t = useTranslations('canvas.imageGeneration')
  const canvas = useRef<HTMLCanvasElement>(null)
  const previous = useRef<{ x: number; y: number } | null>(null)
  function draw(event: PointerEvent<HTMLCanvasElement>) {
    const element = event.currentTarget
    if (!element.hasPointerCapture(event.pointerId)) return
    const rect = element.getBoundingClientRect()
    const x = (event.clientX - rect.left) * width / rect.width
    const y = (event.clientY - rect.top) * height / rect.height
    const ctx = element.getContext('2d')!
    ctx.beginPath()
    ctx.strokeStyle = '#ef4444'
    ctx.lineCap = 'round'
    ctx.lineWidth = width / rect.width * 26
    ctx.moveTo(previous.current?.x ?? x, previous.current?.y ?? y)
    ctx.lineTo(x + 0.01, y)
    ctx.stroke()
    previous.current = { x, y }
  }
  function finish() {
    if (!canvas.current || !previous.current) return
    previous.current = null
    const output = document.createElement('canvas')
    output.width = width
    output.height = height
    const ctx = output.getContext('2d')!
    ctx.fillRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.drawImage(canvas.current, 0, 0)
    onChange(output.toDataURL())
  }
  return (
    <div className="grid gap-2 rounded-lg border bg-muted/30 p-2">
      <div className="relative mx-auto" style={{ width: 'min(100%, ' + 32 * width / height + 'dvh)', aspectRatio: width / height }}>
        <Image src={src} alt={t('mask')} fill unoptimized className="object-contain" />
        <canvas aria-label={t('mask')} ref={canvas} width={width} height={height}
          className="absolute inset-0 size-full touch-none cursor-crosshair opacity-50"
          onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); draw(event) }}
          onPointerMove={draw} onLostPointerCapture={finish} />
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {t('maskHint')}
        <Button size="xs" variant="outline" onClick={() => {
          canvas.current?.getContext('2d')?.clearRect(0, 0, width, height)
          onChange()
        }}>{t('reset')}</Button>
      </div>
    </div>
  )
}
