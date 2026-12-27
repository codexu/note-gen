'use client'

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { useConnectionStore, useInternalNodes, useReactFlow, useSelectionStore, useViewportStore } from '@xyflow/react'
import { useTranslations } from 'next-intl'
import type { LucideIcon } from 'lucide-react'
import { Popover as RadixPopover } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CanvasToolButton } from './canvas-tools-sidebar'

export interface SelectionAction {
  icon: LucideIcon
  label: string
  onClick: () => void
  disabled?: boolean
}

export interface SelectionPanel {
  icon: LucideIcon
  label: string
  description?: string
  content: ReactNode
  color?: string
}

export function SelectionCommands({ actions }: { actions: SelectionAction[] }) {
  return (
    <div className="flex flex-col gap-0.5">
      {actions.map(({ label, icon: Icon, onClick, disabled }) => (
        <RadixPopover.Close key={label} asChild>
          <Button variant="ghost" size="sm" className="h-auto min-h-8 justify-start whitespace-normal text-left" disabled={disabled} onClick={onClick}>
            <Icon data-icon="inline-start" />
            {label}
          </Button>
        </RadixPopover.Close>
      ))}
    </div>
  )
}

interface SelectionBarProps {
  nodeIds: string[]
  count: number
  minimap?: { width: number; height: number }
  panels: SelectionPanel[]
  actions: SelectionAction[]
}

const rail = 68
const margin = 12
const gap = 16

export function CanvasSelectionBar({ nodeIds, count, minimap, panels, actions }: SelectionBarProps) {
  const t = useTranslations('canvas')
  const nodes = useInternalNodes(nodeIds)
  const { getNodesBounds } = useReactFlow()
  const { width, height, transform: [x, y, zoom] } = useViewportStore()
  const selecting = useSelectionStore(state => !!state.userSelectionRect)
  const connecting = useConnectionStore(state => state.connection.inProgress)
  const [bar, setBar] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  useLayoutEffect(() => {
    if (!bar) return
    const measure = () => setSize({ width: bar.offsetWidth, height: bar.offsetHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [bar])

  if (selecting || connecting || nodes.some(node => node.dragging || node.resizing)) return null
  if (!width || !height || nodes.length !== nodeIds.length) return null

  // Screen-space coordinates keep the controls the same size at every zoom.
  let center = width / 2
  let top = margin
  let above = false
  if (nodes.length) {
    const bounds = getNodesBounds(nodes)
    const left = x + bounds.x * zoom
    const right = left + bounds.width * zoom
    const start = y + bounds.y * zoom
    const end = start + bounds.height * zoom
    if (right < 0 || left > width || end < 0 || start > height) return null
    center = (left + right) / 2
    above = start >= size.height + gap + margin || (end + gap + size.height + margin > height && start > height - end)
    top = above ? start - gap - size.height : end + gap
  }
  top = Math.max(margin, Math.min(top, height - size.height - margin))
  let left = Math.max(rail, Math.min(center - size.width / 2, width - size.width - margin))
  if (minimap) {
    const mapLeft = width - minimap.width - 2 * margin
    const mapTop = height - minimap.height - 2 * margin
    if (top + size.height > mapTop && left + size.width > mapLeft) {
      if (mapLeft - size.width >= rail) left = mapLeft - size.width
      else top = Math.max(margin, mapTop - size.height)
    }
  }

  return (
    <div
      ref={setBar}
      data-canvas-selection-bar=""
      role="toolbar"
      aria-label={t('mobile.actions')}
      className="absolute z-10 flex w-max items-center gap-0.5 overflow-x-auto overscroll-contain rounded-xl border bg-background p-1 shadow-md"
      style={{ left, top, maxWidth: Math.max(0, width - rail - margin), visibility: size.width ? 'visible' : 'hidden' }}
      onWheel={event => {
        const target = event.currentTarget
        if (event.deltaX || event.ctrlKey || target.scrollWidth <= target.clientWidth) return
        if (event.target instanceof Node && target.contains(event.target)) target.scrollLeft += event.deltaY
      }}
    >
      {count > 1 && width >= 480 && <span className="shrink-0 px-2 text-xs tabular-nums text-muted-foreground">{t('mobile.selected', { count })}</span>}
      <SelectionPanels panels={panels} above={above} boundary={bar?.parentElement} />
      {panels.length > 0 && actions.length > 0 && (
        <Separator orientation="vertical" className="mx-1 data-vertical:h-4 data-vertical:self-center" />
      )}
      {actions.map(action => (
        <CanvasToolButton key={action.label} {...action} size="icon" side={above ? 'top' : 'bottom'} />
      ))}
    </div>
  )
}

function SelectionPanels({ panels, above, boundary }: {
  panels: SelectionPanel[]
  above: boolean
  boundary?: HTMLElement | null
}) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <>
      {panels.map(({ icon: Icon, label, content, color }) => (
        <Popover key={label} open={open === label} onOpenChange={next => setOpen(current => next ? label : current === label ? null : current)}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="icon" aria-label={label} className="relative">
                  <Icon data-icon="inline-start" />
                  {color && color !== 'transparent' && (
                    <span className="absolute bottom-0.5 h-1 w-4 rounded-full border" style={{ backgroundColor: color }} />
                  )}
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            {open !== label && <TooltipContent side={above ? 'top' : 'bottom'}>{label}</TooltipContent>}
          </Tooltip>
          <PopoverContent
            aria-label={label}
            side={above ? 'top' : 'bottom'}
            sideOffset={9}
            collisionBoundary={boundary}
            collisionPadding={{ top: 8, bottom: 8, left: rail, right: 8 }}
            updatePositionStrategy="always"
            className="max-h-[var(--radix-popover-content-available-height)] w-64 max-w-[var(--radix-popover-content-available-width)] overflow-y-auto overscroll-contain p-3 *:shrink-0"
          >
            {content}
          </PopoverContent>
        </Popover>
      ))}
    </>
  )
}
