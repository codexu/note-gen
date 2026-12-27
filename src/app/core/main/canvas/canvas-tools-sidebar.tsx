'use client'

import { useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  Box,
  ChartNoAxesCombined,
  Circle,
  Database,
  Diamond,
  Eraser,
  FileStack,
  FileText,
  Hand,
  HardDrive,
  Hexagon,
  Highlighter,
  ImagePlus,
  Keyboard,
  Layers3,
  Monitor,
  MousePointer2,
  PanelTop,
  Pentagon,
  Pencil,
  RectangleHorizontal,
  Search,
  Shapes,
  Sparkles,
  SquareRoundCorner,
  Timer,
  Trash2,
  Type,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { CanvasCustomComponent, CanvasTool } from '@/types/canvas'
import type { CanvasFlowchartNodeType } from '@/lib/canvas/shapes'
import { cn } from '@/lib/utils'

export type InsertableCanvasNodeType = CanvasFlowchartNodeType | 'text'

export type ToolPanel = 'shapes' | 'customComponents' | null
export const TOOL_SHORTCUTS = {
  v: 'select', h: 'hand', p: 'pen', b: 'highlighter', e: 'eraser',
} as const
type ShapeGroup = 'common' | 'flowchart' | 'data'

interface ShapeDefinition {
  type: InsertableCanvasNodeType
  icon: LucideIcon
  labelKey: string
  group: ShapeGroup
}

export const CANVAS_SHAPE_DEFINITIONS: readonly ShapeDefinition[] = [
  { type: 'process', icon: RectangleHorizontal, labelKey: 'process', group: 'common' },
  { type: 'decision', icon: Diamond, labelKey: 'decision', group: 'common' },
  { type: 'terminator', icon: SquareRoundCorner, labelKey: 'terminator', group: 'common' },
  { type: 'text', icon: Type, labelKey: 'text', group: 'common' },
  { type: 'input-output', icon: ArrowRightLeft, labelKey: 'inputOutput', group: 'flowchart' },
  { type: 'document', icon: FileText, labelKey: 'document', group: 'flowchart' },
  { type: 'multi-document', icon: FileStack, labelKey: 'multiDocument', group: 'flowchart' },
  { type: 'predefined-process', icon: PanelTop, labelKey: 'predefinedProcess', group: 'flowchart' },
  { type: 'manual-input', icon: Keyboard, labelKey: 'manualInput', group: 'flowchart' },
  { type: 'preparation', icon: Hexagon, labelKey: 'preparation', group: 'flowchart' },
  { type: 'delay', icon: Timer, labelKey: 'delay', group: 'flowchart' },
  { type: 'display', icon: Monitor, labelKey: 'display', group: 'flowchart' },
  { type: 'connector', icon: Circle, labelKey: 'connector', group: 'flowchart' },
  { type: 'off-page-connector', icon: Pentagon, labelKey: 'offPageConnector', group: 'flowchart' },
  { type: 'internal-storage', icon: Box, labelKey: 'internalStorage', group: 'data' },
  { type: 'database', icon: Database, labelKey: 'database', group: 'data' },
  { type: 'stored-data', icon: HardDrive, labelKey: 'storedData', group: 'data' },
] as const

interface CanvasToolButtonProps {
  label: string
  active?: boolean
  onClick: () => void
  icon: LucideIcon
  mobile?: boolean
  shortcut?: string
  disabled?: boolean
  size?: 'icon' | 'icon-lg'
  side?: 'right' | 'bottom' | 'top'
}

export function CanvasToolButton({
  label, active, onClick, icon: Icon, shortcut, side, mobile = false, disabled, size = 'icon-lg',
}: CanvasToolButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? 'default' : 'ghost'}
          size={size}
          disabled={disabled}
          aria-label={label}
          aria-pressed={active}
          aria-keyshortcuts={mobile ? undefined : shortcut}
          onClick={onClick}
          onMouseDown={event => { if (!mobile) event.preventDefault() }}
          className={cn(!active && 'text-muted-foreground', mobile && 'h-12 min-w-11 flex-1')}
        >
          <Icon data-icon="inline-start" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side ?? (mobile ? 'bottom' : 'right')}>
        {label}
        {!mobile && shortcut && <kbd className="ml-2 font-sans opacity-70">{shortcut}</kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

export function CanvasToolsSidebar({
  tool,
  customComponents,
  chartOpen,
  onToolChange,
  onAddNode,
  onAddImage,
  onOpenChart,
  onCloseChart,
  panel,
  onPanelChange,
  onGenerateImage,
  onInsertCustomComponent,
  onDeleteCustomComponent,
  onShapePreferenceChange,
  mobile = false,
}: {
  tool: CanvasTool
  customComponents: CanvasCustomComponent[]
  chartOpen: boolean
  onToolChange: (tool: CanvasTool) => void
  onAddNode: (nodeType: InsertableCanvasNodeType) => void
  onAddImage: () => void
  onOpenChart: () => void
  onCloseChart: () => void
  panel: ToolPanel
  onPanelChange: (panel: ToolPanel) => void
  onGenerateImage: () => void
  onInsertCustomComponent: (component: CanvasCustomComponent) => void
  onDeleteCustomComponent: (id: string) => void
  onShapePreferenceChange: (nodeType: InsertableCanvasNodeType) => void
  mobile?: boolean
}) {
  const t = useTranslations('canvas')
  const [search, setSearch] = useState('')
  if (panel !== 'shapes' && search) setSearch('')

  const shapeGroups = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    const shapes = CANVAS_SHAPE_DEFINITIONS.filter(item =>
      t(`nodes.${item.labelKey}`).toLocaleLowerCase().includes(query) || item.type.includes(query))
    return [
      { id: 'common', title: t('toolbox.commonShapes') },
      { id: 'flowchart', title: t('toolbox.flowchartShapes') },
      { id: 'data', title: t('toolbox.dataShapes') },
    ].map(group => ({ ...group, items: shapes.filter(item => item.group === group.id) }))
      .filter(group => group.items.length)
  }, [search, t])

  const openPanel = (nextPanel: ToolPanel) => {
    onCloseChart()
    onPanelChange(panel === nextPanel ? null : nextPanel)
  }
  const selectTool = (nextTool: CanvasTool) => {
    onToolChange(nextTool)
    onCloseChart()
    onPanelChange(null)
  }
  const insertNode = (nodeType: InsertableCanvasNodeType) => {
    if (nodeType !== 'text') onShapePreferenceChange(nodeType)
    onAddNode(nodeType)
    onPanelChange(null)
  }
  return (
    <div className={cn(
      'pointer-events-none absolute z-10 flex',
      mobile
        ? 'inset-x-0 top-0 max-w-none flex-col items-stretch'
        : 'left-3 top-3 max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] items-start'
    )}>
      <div
        role="toolbar"
        aria-label={t('tools.label')}
        className={cn(
          'pointer-events-auto flex shrink-0 items-center bg-background',
          mobile
            ? 'h-14 w-full flex-row overflow-x-auto overscroll-x-contain border-b px-1 scrollbar-hide'
            : 'max-h-[calc(100cqh-1.5rem)] w-12 flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-xl border p-1 shadow-md scrollbar-hide'
        )}
      >
        {Object.entries(TOOL_SHORTCUTS).map(([key, value]) => {
          if (mobile && value === 'hand') return null
          const icon = { select: MousePointer2, hand: Hand, pen: Pencil, highlighter: Highlighter, eraser: Eraser }[value]
          return (
            <CanvasToolButton key={value} label={t(`tools.${value}`)} active={tool === value && !panel && !chartOpen}
              shortcut={key.toUpperCase()} icon={icon} onClick={() => selectTool(value)} mobile={mobile} />
          )
        })}
        {!mobile && <Separator className="my-1" />}
        <CanvasToolButton label={t('nodes.text')} icon={Type} shortcut="T" mobile={mobile}
          onClick={() => {
            onCloseChart()
            insertNode('text')
          }} />
        <CanvasToolButton
          label={t('toolbox.shapes')}
          active={panel === 'shapes'}
          icon={Shapes}
          onClick={() => openPanel('shapes')}
          mobile={mobile}
        />
        {!mobile && <Separator className="my-1" />}
        <CanvasToolButton
          label={t('imageGeneration.title')}
          icon={Sparkles}
          onClick={() => {
            onCloseChart()
            onPanelChange(null)
            onGenerateImage()
          }}
          mobile={mobile}
        />
        {customComponents.length > 0 && (
          <CanvasToolButton
            label={t('toolbox.customComponents')}
            active={panel === 'customComponents'}
            icon={Layers3}
            onClick={() => openPanel('customComponents')}
            mobile={mobile}
          />
        )}
        <CanvasToolButton
          label={t('nodes.chart')}
          active={chartOpen}
          icon={ChartNoAxesCombined}
          onClick={() => {
            if (chartOpen) onCloseChart()
            else onOpenChart()
            onPanelChange(null)
          }}
          mobile={mobile}
        />
        <CanvasToolButton
          label={t('nodes.image')}
          icon={ImagePlus}
          onClick={() => {
            onCloseChart()
            onPanelChange(null)
            onAddImage()
          }}
          mobile={mobile}
        />
      </div>

      {panel && (
        <div className={cn(
          'pointer-events-auto flex flex-col overflow-hidden rounded-xl border bg-background shadow-lg',
          mobile
            ? 'mx-3 mt-2 max-h-[min(60vh,32rem)] w-[calc(100%-1.5rem)]'
            : 'ml-2 max-h-[calc(100cqh-1.5rem)] w-72 min-w-0'
        )}>
          <div className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
            <span className="text-sm font-medium">{t(`toolbox.${panel}`)}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-mobile-dismiss={mobile ? '' : undefined}
              aria-label={t('toolbox.close')}
              onClick={() => onPanelChange(null)}
            >
              <X data-icon="inline-start" />
            </Button>
          </div>
          <Separator />
          {panel === 'shapes' && (
            <div className="relative mx-3 mt-3">
              <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" value={search} className="pl-8" aria-label={t('toolbox.searchShapes')}
                placeholder={t('toolbox.searchShapes')} onChange={event => setSearch(event.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    if (search) setSearch('')
                    else onPanelChange(null)
                  }
                  if (event.key === 'Enter' && shapeGroups.length) insertNode(shapeGroups[0].items[0].type)
                }} />
            </div>
          )}
          {panel === 'shapes' && (
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-4 p-3">
                {!shapeGroups.length && <p className="py-5 text-center text-sm text-muted-foreground">{t('toolbox.noShapes')}</p>}
                {shapeGroups.map(group => (
                  <section key={group.id} className="flex flex-col gap-1.5">
                    <h3 className="px-1 text-xs font-medium text-muted-foreground">{group.title}</h3>
                    <div className="grid grid-cols-2 gap-1.5">
                      {group.items.map(item => (
                        <Button
                          key={`${group.id}-${item.type}`}
                          type="button"
                          variant="outline"
                          draggable={!mobile}
                          className="h-10 min-w-0 justify-start gap-2 px-2 text-xs font-normal"
                          onClick={() => insertNode(item.type)}
                          onDragStart={(event) => {
                            if (item.type !== 'text') onShapePreferenceChange(item.type)
                            event.dataTransfer.effectAllowed = 'copy'
                            event.dataTransfer.setData('application/x-notegen-canvas-node', item.type)
                          }}
                        >
                          <item.icon data-icon="inline-start" />
                          <span className="truncate">{t(`nodes.${item.labelKey}`)}</span>
                        </Button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </ScrollArea>
          )}
          {panel === 'customComponents' && (
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-2 p-3">
                {customComponents.map(component => (
                  <div key={component.id} className="flex gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-w-0 flex-1 justify-start"
                      draggable={!mobile}
                      onClick={() => {
                        onInsertCustomComponent(component)
                        onPanelChange(null)
                      }}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = 'copy'
                        event.dataTransfer.setData('application/x-notegen-canvas-component', component.id)
                      }}
                    >
                      <Layers3 data-icon="inline-start" />
                      <span className="truncate">{component.name}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('toolbox.deleteCustomComponent')}
                      onClick={() => onDeleteCustomComponent(component.id)}
                    >
                      <Trash2 data-icon="inline-start" />
                    </Button>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </div>
      )}
    </div>
  )
}
