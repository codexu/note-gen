'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  ClipboardPaste, Copy, CopyPlus, Hand, ListChecks, Maximize, Minus, type LucideIcon,
  MousePointer2, Pencil, Plus, Route, SlidersHorizontal, SquareDashedMousePointer, Trash2, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { CANVAS_SHAPE_DEFINITIONS, type InsertableCanvasNodeType } from './canvas-tools-sidebar'

export type LabelDraft = { id: string; kind: 'node' | 'edge'; original: string }
export type InsertionPoint = { x: number; y: number; sourceId?: string; reverse?: boolean; handleId?: string | null }

export function MobileLabelDrawer({ draft, onSave, onClose }: {
  draft: LabelDraft
  onSave: (value: string) => boolean
  onClose: () => void
}) {
  const t = useTranslations()
  const [value, setValue] = useState(draft.original)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [conflict, setConflict] = useState(false)
  const title = t(draft.kind === 'node' ? 'canvas.mobile.editLabel' : 'canvas.edge.editLabel')
  function save() {
    if (!onSave(value)) setConflict(true)
  }
  return (
    <Drawer open onOpenChange={open => { if (!open) onClose() }}>
      <DrawerContent aria-describedby={undefined} onOpenAutoFocus={event => {
        event.preventDefault()
        const input = textarea.current
        input?.focus({ preventScroll: true })
        input?.select()
      }}>
        <DrawerHeader className="flex-row items-center justify-between px-3 py-1">
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <DrawerTitle className="truncate">{title}</DrawerTitle>
          <Button className="rounded-full" onClick={save} disabled={conflict}>{t('common.save')}</Button>
        </DrawerHeader>
        <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Textarea ref={textarea} rows={3} maxRows={8} aria-label={title} value={value} enterKeyHint="enter"
            className="overscroll-contain text-base leading-relaxed md:text-base" onChange={event => setValue(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                if (!conflict) save()
              }
            }} />
          {conflict && <p role="alert" className="mt-2 text-sm text-destructive">{t('canvas.mobile.changed')}</p>}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

export function MobileInsertDrawer({ point, onInsert, onClose }: {
  point: InsertionPoint
  onInsert: (type: InsertableCanvasNodeType) => void
  onClose: () => void
}) {
  const t = useTranslations()
  return (
    <Drawer open onOpenChange={open => { if (!open) onClose() }}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader>
          <DrawerTitle>{t(point.sourceId ? 'canvas.toolbox.connectionShape' : 'canvas.mobile.addHere')}</DrawerTitle>
        </DrawerHeader>
        <div data-vaul-no-drag className="grid grid-cols-3 gap-2 overflow-y-auto overscroll-contain px-3 sm:grid-cols-4">
          {CANVAS_SHAPE_DEFINITIONS.filter(shape => !point.sourceId || shape.type !== 'text').map(({ type, icon: Icon, labelKey }) => (
            <Button key={type} className="h-auto min-h-18 flex-col gap-1.5 rounded-xl px-1 py-2 text-xs whitespace-normal"
              variant="secondary" onClick={() => onInsert(type)}>
              <Icon />{t(`canvas.nodes.${labelKey}`)}
            </Button>
          ))}
        </div>
        <DrawerFooter className="pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}

interface BarProps {
  zoom: number
  count: number
  multi: boolean
  hand: boolean
  connecting: boolean
  inspector: boolean
  onZoom: (zoom: number) => void
  onFit: () => void
  onHand: () => void
  onMulti: () => void
  onSelectAll: () => void
  onClose: () => void
  onStyle: () => void
  onEdit?: () => void
  onConnect?: () => void
  onDelete?: () => void
  onCopy?: () => void
  onDuplicate?: () => void
  onPaste?: () => void
}

export function MobileCanvasBar(props: BarProps) {
  const t = useTranslations('canvas')
  const { count, zoom, multi, connecting, hand, inspector } = props
  const selecting = count > 0 || multi
  function action(label: string, Icon: LucideIcon, onClick: () => void, pressed?: boolean, disabled = false) {
    return (
      <Button aria-label={label} title={label} size="icon" variant="ghost" aria-pressed={pressed}
        data-mobile-dismiss={Icon === X || (hand && Icon === MousePointer2) ? '' : undefined}
        className={cn('size-11 shrink-0 rounded-xl', pressed && 'bg-primary/10 text-primary', Icon === Trash2 && 'text-destructive')}
        onClick={onClick} disabled={disabled}><Icon /></Button>
    )
  }
  return (
    <div role="toolbar" aria-label={t('mobile.actions')} data-swipe-back-ignore
      className="flex shrink-0 items-center justify-center border-t bg-background px-1 py-1">
      {connecting ? (
        <span className="flex min-w-0 items-center gap-2 px-2 text-sm" role="status"><Route className="size-4" />{t('mobile.chooseTarget')}</span>
      ) : (
        <div key={multi ? 'multi' : selecting ? 'selection' : 'view'} className="scrollbar-hide flex min-w-0 items-center gap-0.5 overflow-x-auto overscroll-x-contain">
          {multi && <span role="status" className="shrink-0 px-2 text-sm tabular-nums">{count ? t('mobile.selected', { count }) : t('mobile.multiHint')}</span>}
          {!selecting && <>
            {action(t('footer.zoomOut'), Minus, () => props.onZoom(zoom / 1.25), undefined, zoom <= 0.25)}
            <Button variant="ghost" className="min-w-14 px-1 tabular-nums" aria-label={t('mobile.resetZoom')}
              onClick={() => props.onZoom(1)}>{Math.round(zoom * 100)}%</Button>
            {action(t('footer.zoomIn'), Plus, () => props.onZoom(zoom * 1.25), undefined, zoom >= 2)}
            {action(t('footer.fit'), Maximize, props.onFit)}
            {action(t(hand ? 'tools.select' : 'tools.hand'), hand ? MousePointer2 : Hand, props.onHand, hand)}
          </>}
          {!multi && props.onEdit && action(t('mobile.edit'), Pencil, props.onEdit)}
          {!multi && props.onConnect && action(t('tools.connector'), Route, props.onConnect)}
          {action(t('mobile.multi'), SquareDashedMousePointer, props.onMulti, multi)}
          {multi && action(t('contextMenu.selectAll'), ListChecks, props.onSelectAll)}
          {!!count && action(t('selection.tools'), SlidersHorizontal, props.onStyle, inspector)}
          {props.onDuplicate && action(t('contextMenu.duplicate'), CopyPlus, props.onDuplicate)}
          {props.onCopy && action(t('contextMenu.copy'), Copy, props.onCopy)}
          {props.onPaste && action(t('contextMenu.paste'), ClipboardPaste, props.onPaste)}
          {props.onDelete && action(t('contextMenu.delete'), Trash2, props.onDelete)}
        </div>
      )}
      {(selecting || connecting) && action(t(inspector ? 'toolbox.close' : connecting ? 'mobile.cancelWire' : 'mobile.clearSelection'), X, props.onClose)}
    </div>
  )
}
