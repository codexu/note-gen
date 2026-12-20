import Cropper from 'cropperjs'

// Cropper 2 uses custom elements. Load this module only in the browser.
export function createScreenshotCropper(image: HTMLImageElement) {
  const host = image.parentElement!
  const cropper = new Cropper(image)
  const canvas = cropper.getCropperCanvas()!
  const picture = cropper.getCropperImage()!
  const selection = cropper.getCropperSelection()!
  canvas.background = false
  picture.rotatable = false
  picture.skewable = false
  selection.precise = true
  selection.minInset = '0'
  let previousScale = 0

  function resize() {
    const scale = Math.min(host.clientWidth / image.naturalWidth, host.clientHeight / image.naturalHeight)
    if (!scale || scale === previousScale) return
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
    const ratio = previousScale ? scale / previousScale : 1
    const [zoom, , , , x, y] = picture.$getTransform()
    const nextZoom = previousScale ? zoom * ratio : scale
    // The matrix origin is the center of the unscaled source image.
    picture.maxInset = 'auto'
    picture.$setTransform(nextZoom, 0, 0, nextZoom,
      (previousScale ? (x + image.naturalWidth / 2) * ratio : width / 2) - image.naturalWidth / 2,
      (previousScale ? (y + image.naturalHeight / 2) * ratio : height / 2) - image.naturalHeight / 2)
    picture.maxInset = '0.5px'
    if (previousScale) {
      selection.$change(selection.x * ratio, selection.y * ratio, selection.width * ratio, selection.height * ratio)
    } else {
      selection.$change(width / 4, height / 4, width / 2, height / 2)
    }
    previousScale = scale
  }

  const observer = new ResizeObserver(resize)
  const ready = picture.$ready().then(() => {
    if (!canvas.isConnected) return
    resize()
    observer.observe(host)
  })

  return {
    ready,
    destroy() {
      observer.disconnect()
      cropper.destroy()
    },
    async pngBytes() {
      await ready
      const [scale] = picture.$getTransform()
      if (!scale || !selection.width || !selection.height) throw new Error('No screenshot area selected')
      // Selection coordinates are in display pixels. Keep the original capture resolution.
      const output = await selection.$toCanvas({ width: Math.round(selection.width / scale) })
      const blob = await new Promise<Blob | null>(resolve => output.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('Unable to export screenshot')
      return new Uint8Array(await blob.arrayBuffer())
    },
  }
}
