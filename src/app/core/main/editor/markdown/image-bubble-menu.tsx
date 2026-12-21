'use client'

import { Editor } from '@tiptap/react'
import { Check, RotateCcw, Trash2, X, Lock, LockOpen, ZoomIn, Settings2, Copy, Link, Download, Replace, Ellipsis } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { PhotoSlider } from 'react-photo-view'
import { PhotoOverlay } from '@/components/photo-preview-provider'
import { writeClipboardText } from './editor-clipboard'
import { toast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PluginEditorToolbar } from '@/components/plugins/plugin-editor-toolbar'

interface ImageBubbleMenuProps {
  showOnClick: boolean
  editor: Editor
  pluginsEnabled?: boolean
  onReplace: () => void
}

interface ImageInfo {
  pos: number
}

// A URL can occur in several places, including different table cells. A
// node view may wrap its img, so validate both sides of the DOM boundary.
function imagePosition(editor: Editor, image: HTMLImageElement | null) {
  if (editor.isDestroyed || !editor.isEditable || !image || !editor.view.dom.contains(image)) return null
  const boundary = editor.view.posAtDOM(image, 0)
  for (const pos of [boundary, boundary - 1]) {
    if (pos < 0 || pos >= editor.state.doc.content.size) continue
    const node = editor.state.doc.nodeAt(pos)
    if (node?.type.name !== 'image') continue
    const dom = editor.view.nodeDOM(pos)
    if (dom?.contains(image)) return { pos, node }
  }
  return null
}

interface MenuPosition {
  top: number
  left: number
  width: number
  maxHeight: number
}

function parseImageDimension(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null
  }

  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) return null

  const parsed = Number.parseInt(trimmed.replace(/px$/i, ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function parseDimensionInput(value: string): number | null {
  return value.trim() ? parseImageDimension(value) : null
}

async function transferImage(src: string, copy: boolean) {
  const response = /^https?:/.test(src) && !src.startsWith('http://asset.localhost/')
    ? await (await import('@tauri-apps/plugin-http')).fetch(src)
    : await fetch(src)
  if (!response.ok) throw new Error(response.statusText)
  const blob = await response.blob()
  if (!blob.type.startsWith('image/') && blob.type !== 'application/octet-stream') throw new Error(blob.type)
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(bitmap, 0, 0)
  } finally {
    bitmap.close()
  }
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(), 'image/png'))
  const bytes = new Uint8Array(await png.arrayBuffer())
  if (copy) {
    const { writeImage } = await import('@tauri-apps/plugin-clipboard-manager')
    await writeImage(bytes)
  } else {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const path = await save({ defaultPath: 'image.png', filters: [{ name: 'PNG', extensions: ['png'] }] })
    if (path) await (await import('@tauri-apps/plugin-fs')).writeFile(path, bytes)
  }
}

export function ImageBubbleMenu({ editor, showOnClick, pluginsEnabled = false, onReplace }: ImageBubbleMenuProps) {
  const t = useTranslations('editor.image')
  const [panel, setPanel] = useState<'quick' | 'actions' | 'settings'>('quick')
  const [preview, setPreview] = useState('')
  const [imageInfo, setImageInfo] = useState<ImageInfo | null>(null)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)
  const [altText, setAltText] = useState('')
  const [srcText, setSrcText] = useState('')
  const [widthText, setWidthText] = useState('')
  const [heightText, setHeightText] = useState('')
  const [locked, setLocked] = useState(true)
  const aspect = useRef(1)
  const [sizeChanged, setSizeChanged] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const selectedImageRef = useRef<HTMLImageElement | null>(null)

  const updateMenuPosition = useCallback(() => {
    if (editor.isDestroyed) {
      setMenuPosition(null)
      return
    }
    const image = selectedImageRef.current
    const positionContainer = editor.view.dom.parentElement
    const scrollContainer = editor.view.dom.closest<HTMLElement>('.editor-scroll-container')
    if (!image || !positionContainer || !scrollContainer || !image.isConnected) {
      setMenuPosition(null)
      return
    }

    const imageBounds = image.getBoundingClientRect()
    const positionBounds = positionContainer.getBoundingClientRect()
    const scrollBounds = scrollContainer.getBoundingClientRect()
    if (imageBounds.bottom < scrollBounds.top || imageBounds.top > scrollBounds.bottom) {
      setMenuPosition(null)
      return
    }

    const width = Math.min(panel === 'quick' ? 344 : panel === 'actions' ? 210 : 372, scrollBounds.width - 24)
    if (width < 200) {
      setMenuPosition(null)
      return
    }

    const imageCenter = imageBounds.left - positionBounds.left
      + positionContainer.scrollLeft
      + imageBounds.width / 2
    const minimumLeft = scrollBounds.left - positionBounds.left + positionContainer.scrollLeft + 12
    const maximumLeft = scrollBounds.right - positionBounds.left + positionContainer.scrollLeft - width - 12
    const left = Math.max(minimumLeft, Math.min(imageCenter - width / 2, maximumLeft))
    const menuHeight = menuRef.current?.offsetHeight || (panel === 'quick' ? 42 : 300)
    const visibleTop = scrollBounds.top - positionBounds.top + positionContainer.scrollTop + 12
    const visibleBottom = scrollBounds.bottom - positionBounds.top + positionContainer.scrollTop - 12
    const visibleImageTop = Math.max(imageBounds.top, scrollBounds.top)
    const visibleImageBottom = Math.min(imageBounds.bottom, scrollBounds.bottom)
    const visibleImageCenter = (visibleImageTop + visibleImageBottom) / 2
      - positionBounds.top
      + positionContainer.scrollTop
    const below = visibleImageCenter + (visibleImageBottom - visibleImageTop) / 2 + 8
    const above = visibleImageCenter - (visibleImageBottom - visibleImageTop) / 2 - menuHeight - 8
    const top = below + menuHeight <= visibleBottom ? below
      : above >= visibleTop ? above : Math.max(visibleTop, visibleBottom - menuHeight)

    setMenuPosition({ top, left, width, maxHeight: Math.max(0, visibleBottom - visibleTop) })
  }, [editor, panel])

  const handleImageClick = useCallback((event: MouseEvent) => {
    if (event.altKey || !editor.isEditable) return
    const target = event.target as HTMLElement
    if (target.closest('[data-resize-handle], .editor-upload-preview')) return
    const resizeContainer = target.closest<HTMLElement>('[data-resize-container][data-node="image"]')
    const image = target.closest<HTMLImageElement>('img')
      ?? resizeContainer?.querySelector<HTMLImageElement>('img')
    if (!image) return

    const targetImage = imagePosition(editor, image)
    if (!targetImage) return
    const { node, pos } = targetImage
    if (event.type === 'contextmenu') {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.type === 'dblclick' && image.src) {
      setPreview(image.currentSrc || image.src)
      return
    }
    setPanel(event.type === 'contextmenu' ? 'actions' : 'quick')
    editor.commands.setNodeSelection(pos)
    selectedImageRef.current = image
    setImageInfo({ pos })
    setAltText(node.attrs.alt || '')
    setSrcText(node.attrs.relativeSrc || node.attrs.src?.replace(/^(tauri|asset|http):\/\/localhost\//, '') || '')
    const imageBounds = image.getBoundingClientRect()
    const width = parseImageDimension(node.attrs.width) ?? Math.round(imageBounds.width)
    const height = parseImageDimension(node.attrs.height) ?? Math.round(imageBounds.height)
    aspect.current = width > 0 && height > 0 ? width / height : 1
    setLocked(true)
    setSizeChanged(false)
    setWidthText(width > 0 ? String(width) : '')
    setHeightText(height > 0 ? String(height) : '')
    window.requestAnimationFrame(updateMenuPosition)
  }, [editor, updateMenuPosition])

  const closeMenu = useCallback(() => {
    selectedImageRef.current = null
    setImageInfo(null)
    setMenuPosition(null)
  }, [])

  const saveImage = useCallback(() => {
    const source = srcText.trim()
    const current = imagePosition(editor, selectedImageRef.current)
    if (current && source) {
      const width = parseDimensionInput(widthText)
      const height = parseDimensionInput(heightText)
      editor.chain().setNodeSelection(current.pos).updateAttributes('image', {
        src: source,
        relativeSrc: source,
        alt: altText,
        ...(sizeChanged ? { width, height } : {}),
      }).run()
    }
    closeMenu()
    if (!editor.isDestroyed) editor.view.focus()
  }, [altText, closeMenu, editor, heightText, sizeChanged, srcText, widthText])

  const resetSize = () => {
    setSizeChanged(true)
    setWidthText('')
    setHeightText('')
  }

  const resize = (axis: 'width' | 'height', value: string) => {
    const horizontal = axis === 'width'
    setSizeChanged(true)
    const change = horizontal ? setWidthText : setHeightText
    change(value)
    if (!locked) return
    const other = horizontal ? setHeightText : setWidthText
    const scaled = horizontal ? Number(value) / aspect.current : Number(value) * aspect.current
    other(value ? String(Math.max(1, Math.round(scaled))) : '')
  }

  const deleteImage = useCallback(() => {
    const current = imagePosition(editor, selectedImageRef.current)
    if (current) {
      editor.chain().focus().deleteRange({ from: current.pos, to: current.pos + current.node.nodeSize }).run()
    }
    closeMenu()
  }, [closeMenu, editor])

  useEffect(() => {
    if (editor.isDestroyed) return
    const editorElement = editor.view.dom
    const scrollContainer = editorElement.closest<HTMLElement>('.editor-scroll-container')

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (menuRef.current?.contains(target)) return
      if (selectedImageRef.current && target.closest('img') === selectedImageRef.current) return
      if (target.closest('[data-resize-container][data-node="image"]')?.contains(selectedImageRef.current)) return
      closeMenu()
    }

    // Native focus on a previously inactive editor can scroll to the old
    // caret between press and release, moving the image out from under the pointer.
    const focusWithoutScrolling = (event: MouseEvent) => {
      if (event.button !== 0 || editor.view.hasFocus() || !editor.isEditable) return
      if (event.target instanceof Element && event.target.closest('[data-resize-container][data-node="image"]')) {
        editor.view.focus()
      }
    }

    editorElement.addEventListener('mousedown', focusWithoutScrolling, true)
    if (showOnClick) editorElement.addEventListener('click', handleImageClick)
    editorElement.addEventListener('dblclick', handleImageClick)
    editorElement.addEventListener('contextmenu', handleImageClick)
    document.addEventListener('mousedown', handleClickOutside)
    scrollContainer?.addEventListener('scroll', updateMenuPosition, { passive: true })
    window.addEventListener('resize', updateMenuPosition)

    return () => {
      editorElement.removeEventListener('mousedown', focusWithoutScrolling, true)
      editorElement.removeEventListener('click', handleImageClick)
      editorElement.removeEventListener('dblclick', handleImageClick)
      editorElement.removeEventListener('contextmenu', handleImageClick)
      document.removeEventListener('mousedown', handleClickOutside)
      scrollContainer?.removeEventListener('scroll', updateMenuPosition)
      window.removeEventListener('resize', updateMenuPosition)
    }
  }, [closeMenu, editor, handleImageClick, showOnClick, updateMenuPosition])

  const menuVisible = !!menuPosition
  useEffect(() => {
    if (!imageInfo) return
    const frame = window.requestAnimationFrame(updateMenuPosition)
    const observer = new ResizeObserver(updateMenuPosition)
    if (menuRef.current) observer.observe(menuRef.current)
    if (selectedImageRef.current) observer.observe(selectedImageRef.current)
    return () => { window.cancelAnimationFrame(frame); observer.disconnect() }
  }, [imageInfo, menuVisible, updateMenuPosition])

  useEffect(() => {
    if (!imageInfo || preview) return
    const check = () => {
      const current = imagePosition(editor, selectedImageRef.current)
      if (!current || current.pos !== editor.state.selection.from || editor.state.selection.to !== current.pos + current.node.nodeSize) closeMenu()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || editor.isDestroyed) return
      event.preventDefault()
      closeMenu()
      editor.view.focus()
    }
    document.addEventListener('keydown', escape)
    editor.on('selectionUpdate', check)
    return () => {
      document.removeEventListener('keydown', escape)
      editor.off('selectionUpdate', check)
    }
  }, [imageInfo, preview, editor, closeMenu])

  if (preview) return <PhotoSlider visible images={[{ key: preview, src: preview }]} maskOpacity={0.92}
    className="notegen-photo-preview select-none" overlayRender={PhotoOverlay} onClose={() => {
      setPreview('')
      closeMenu()
      if (!editor.isDestroyed) editor.view.focus()
    }} />

  if (!imageInfo || !menuPosition) return null
  const resizePreset = (ratio: number) => {
    const image = selectedImageRef.current
    const current = imagePosition(editor, image)
    if (!current || !image) return
    const available = image.closest('td, th, p')?.clientWidth || editor.view.dom.clientWidth
    const width = ratio ? Math.max(1, Math.round(available * ratio)) : null
    editor.chain().setNodeSelection(current.pos).updateAttributes('image', { width, height: null }).run()
    closeMenu()
    editor.view.focus()
  }

  const runAction = async (action: 'copyPicture' | 'copyAddress' | 'savePng' | 'replacePicture') => {
    const image = selectedImageRef.current
    const current = imagePosition(editor, image)
    if (!current || !image) return
    closeMenu()
    try {
      if (action === 'replacePicture') {
        editor.commands.setNodeSelection(current.pos)
        onReplace()
      } else if (action === 'copyAddress') await writeClipboardText(srcText)
      else await transferImage(image.currentSrc || image.src, action === 'copyPicture')
    } catch {
      toast({ title: t('actionFailed'), variant: 'destructive' })
    }
  }

  if (panel !== 'settings') return (
    <div ref={menuRef} className="editor-panel editor-tools absolute z-40 max-h-[calc(100dvh-2rem)] overflow-auto p-1"
      style={menuPosition} data-editor-image-menu onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}>
      {panel === 'quick' ? <div role="toolbar" aria-label={t('settings')} className="flex flex-wrap items-center justify-center gap-0.5">
        {[0.25, 0.5, 0.75, 1, 0].map(ratio => (
          <Button key={ratio} type="button" variant="ghost" size="xs" className="px-1.5 tabular-nums" onClick={() => resizePreset(ratio)}>
            {ratio ? ratio * 100 + '%' : t('sizeOriginal')}
          </Button>
        ))}
        <Button type="button" variant="ghost" size="icon-sm" title={t('previewImage')} aria-label={t('previewImage')}
          onClick={() => setPreview(selectedImageRef.current?.src || '')}><ZoomIn /></Button>
        <Button type="button" variant="ghost" size="icon-sm" title={t('settings')} aria-label={t('settings')} onClick={() => setPanel('settings')}><Settings2 /></Button>
        <Button type="button" variant="ghost" size="icon-sm" title={t('actions')} aria-label={t('actions')} onClick={() => setPanel('actions')}><Ellipsis /></Button>
      </div> : <div className="grid gap-0.5">
        {([['copyPicture', Copy], ['copyAddress', Link], ['replacePicture', Replace], ['savePng', Download]] as const).map(([key, Icon]) =>
          <Button key={key} type="button" variant="ghost" size="sm" className="justify-start" onClick={() => void runAction(key)}><Icon />{t(key)}</Button>)}
        <Button type="button" variant="ghost" size="sm" className="justify-start" onClick={() => setPanel('settings')}><Settings2 />{t('settings')}</Button>
        <Button type="button" variant="ghost" size="sm" className="justify-start text-destructive" onClick={deleteImage}><Trash2 />{t('deleteShort')}</Button>
      </div>}
    </div>
  )


  const handleFieldKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      saveImage()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu()
      if (!editor.isDestroyed) editor.view.focus()
    }
  }

  return (
    <div
      ref={menuRef}
      className="editor-panel absolute z-40 max-h-[calc(100dvh-2rem)] overflow-auto p-3"
      style={menuPosition}
      data-editor-image-menu
      onMouseDown={event => event.stopPropagation()}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="text-sm font-medium">{t('settings')}</div>
        {pluginsEnabled && imageInfo ? <PluginEditorToolbar editor={editor} location="editor/node-actions" target={{ nodeKind: 'image', nodePosition: imageInfo.pos }} /> : null}
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('cancel')} onClick={closeMenu}>
          <X />
        </Button>
      </div>

      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="image-alt">{t('alt')}</FieldLabel>
          <Input
            id="image-alt"
            autoFocus
            value={altText}
            placeholder={t('altPlaceholder')}
            onChange={event => setAltText(event.target.value)}
            onKeyDown={handleFieldKeyDown}
            onFocus={event => event.target.select()}
          />
        </Field>

        <Field>
          <FieldLabel htmlFor="image-source">{t('source')}</FieldLabel>
          <Input
            id="image-source"
            value={srcText}
            placeholder={t('srcPlaceholder')}
            onChange={event => setSrcText(event.target.value)}
            onKeyDown={handleFieldKeyDown}
            onFocus={event => event.target.select()}
          />
        </Field>

        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
          <Field>
            <FieldLabel htmlFor="image-width">{t('widthPlaceholder')}</FieldLabel>
            <Input
              id="image-width"
              type="number"
              min={1}
              step={1}
              value={widthText}
              onChange={event => resize('width', event.target.value)}
              onKeyDown={handleFieldKeyDown}
              onFocus={event => event.target.select()}
            />
          </Field>
          <Button type="button" variant="ghost" size="icon-sm" aria-pressed={locked}
            title={t('aspectRatio')} aria-label={t('aspectRatio')} onClick={() => {
              if (!locked && Number(widthText) > 0 && Number(heightText) > 0) {
                aspect.current = Number(widthText) / Number(heightText)
              }
              setLocked(value => !value)
            }}>
            {locked ? <Lock /> : <LockOpen />}
          </Button>
          <Field>
            <FieldLabel htmlFor="image-height">{t('heightPlaceholder')}</FieldLabel>
            <Input
              id="image-height"
              type="number"
              min={1}
              step={1}
              value={heightText}
              onChange={event => resize('height', event.target.value)}
              onKeyDown={handleFieldKeyDown}
              onFocus={event => event.target.select()}
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={resetSize}>
              <RotateCcw data-icon="inline-start" />
              {t('resetSize')}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10" onClick={deleteImage}>
              <Trash2 data-icon="inline-start" />
              {t('deleteShort')}
            </Button>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={closeMenu}>
              <X data-icon="inline-start" />
              {t('cancel')}
            </Button>
            <Button type="button" size="sm" disabled={!srcText.trim()} onClick={saveImage}>
              <Check data-icon="inline-start" />
              {t('confirm')}
            </Button>
          </div>
        </div>
      </FieldGroup>
    </div>
  )
}
