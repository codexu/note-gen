'use client'

import { mobileHaptic } from '@/lib/mobile-haptics'
import { useMobileCanvasGestures } from './use-mobile-canvas-gestures'
import { MobileCanvasBar, MobileInsertDrawer, MobileLabelDrawer, type LabelDraft, type InsertionPoint } from './mobile-canvas-controls'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addEdge,
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  getViewportForBounds,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type NodeChangeset,
  type NodeTypes,
  SelectionMode,
} from '@xyflow/react'
import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js'
import { toPng, toSvg } from 'html-to-image'
import { open, save } from '@tauri-apps/plugin-dialog'
import { BaseDirectory, exists, mkdir, readFile, readTextFile, writeFile, writeTextFile } from '@tauri-apps/plugin-fs'
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  Blocks,
  ChartNoAxesCombined,
  CircleSlash2,
  ClipboardPaste,
  Copy,
  CopyPlus,
  CornerDownRight,
  Ellipsis,
  FolderKanban,
  Lock,
  MoveUpRight,
  Paintbrush,
  PaintBucket,
  Palette,
  Pencil,
  Route,
  Shapes,
  Sparkles,
  Spline,
  SquareDashed,
  Type,
  Trash2,
  Unlock,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { useTranslations } from 'next-intl'
import { useTheme } from 'next-themes'
import emitter, { type CanvasImageInsertion } from '@/lib/emitter'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  Field,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import useCanvasStore from '@/stores/canvas'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import useSyncStore from '@/stores/sync'
import useMarkStore from '@/stores/mark'
import { useSidebarStore } from '@/stores/sidebar'
import { insertMark, type Mark } from '@/db/marks'
import type {
  CanvasDocument,
  CanvasHistorySnapshot,
  CanvasChartAppearance,
  CanvasChartRequest,
  CanvasCustomComponent,
  CanvasNode,
  CanvasPoint,
  CanvasTool,
} from '@/types/canvas'
import { flattenFileTree } from '@/app/core/main/file/file-selection'
import { getMarkListItemContent } from '@/app/core/main/mark/mark-list-item-content'
import { applyCanvasOperations } from '@/lib/canvas/operations'
import { getFilePathOptions } from '@/lib/workspace'
import {
  beginCanvasLocalInteraction,
  clearCanvasDragPresence,
  endCanvasLocalInteraction,
  markCanvasLocalActivity,
  updateCanvasDragPresence,
} from '@/lib/self-hosted-sync/canvas-collaboration'
import {
  createFreehandGeometry,
  getFreehandOutline,
  getSvgPathFromStroke,
  HIGHLIGHTER_STYLE,
  PEN_STYLE,
} from '@/lib/canvas/freehand'
import {
  ChartCanvasNode,
  ConnectorNode,
  DatabaseNode,
  DelayNode,
  DecisionNode,
  DisplayNode,
  DocumentNode,
  FreehandNode,
  GroupCanvasNode,
  ImageCanvasNode,
  InputOutputNode,
  InternalStorageNode,
  LinkCanvasNode,
  ManualInputNode,
  MultiDocumentNode,
  NewTextNodeContext,
  NoteCanvasNode,
  OffPageConnectorNode,
  PredefinedProcessNode,
  PreparationNode,
  ProcessNode,
  RecordCanvasNode,
  StoredDataNode,
  TerminatorNode,
  TextCanvasNode,
  TodoCanvasNode,
  type FlowCanvasNode,
} from './nodes/canvas-nodes'
import { ImageGenerationDialog } from './image-generation-dialog'
import { createImageNode, measureCanvasImage, saveCanvasImage, type SavedCanvasImage } from '@/lib/canvas/image'
import { ChartEditorPanel } from './chart-editor-panel'
import { CanvasFooter } from './canvas-footer'
import {
  CanvasSelectionBar,
  SelectionCommands,
  type SelectionAction,
  type SelectionPanel,
} from './canvas-selection-bar'
import { MainStatusBarPortal } from '../main-status-bar'
import {
  CANVAS_SHAPE_DEFINITIONS,
  CanvasToolsSidebar,
  TOOL_SHORTCUTS,
  type ToolPanel,
  type InsertableCanvasNodeType,
} from './canvas-tools-sidebar'
import { canvasDocumentToMermaid, MermaidCanvasParseError, mermaidToCanvasDocument } from '@/lib/canvas/mermaid'
import { parseCanvasProjectFile, serializeCanvasProject } from '@/lib/canvas/file-format'
import { cn } from '@/lib/utils'
import {
  generateCanvasCharts,
  getChartErrorCode,
  type CanvasChartSource,
} from '@/lib/ai/chart'
import {
  DEFAULT_CANVAS_CHART_APPEARANCE,
  resolveCanvasChartAppearance,
} from '@/lib/canvas/chart-appearance'
import { serializeCanvasChartData } from '@/lib/canvas/chart-data'
import { getCanvasNodeDefaultSize } from '@/lib/canvas/shapes'
import { CANVAS_MARK_DRAG_TYPE } from '@/lib/canvas/drag-data'
import { getDefaultRecordSaveTagId } from '@/lib/record-save-target'
import { pickImagesFromPhotoLibrary } from '@/lib/image-picker'

const elk = new ELK()
const CUSTOM_COMPONENTS_KEY = 'canvas-custom-components'
const DRAWING_CURSORS = {
  pen: `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M4 20l3.5-1 11-11-2.5-2.5-11 11L4 20z' fill='%23fff' stroke='%2318181b' stroke-width='1.5'/><path d='M14.8 6.7l2.5 2.5' stroke='%2318181b' stroke-width='1.5'/></svg>") 4 20, crosshair`,
  highlighter: `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M4 19l4 1L20 8l-4-4L4 16z' fill='%23facc15' stroke='%2318181b' stroke-width='1.5'/><path d='M4 19h7' stroke='%2318181b' stroke-width='2'/></svg>") 4 19, crosshair`,
  eraser: `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M5 16L12 6l7 5-7 10H8z' fill='%23f4f4f5' stroke='%2318181b' stroke-width='1.5'/><path d='M5 16l7 5' stroke='%23f87171' stroke-width='4'/></svg>") 7 18, cell`,
} as const

const nodeTypes: NodeTypes = {
  process: ProcessNode,
  decision: DecisionNode,
  terminator: TerminatorNode,
  'input-output': InputOutputNode,
  document: DocumentNode,
  'multi-document': MultiDocumentNode,
  database: DatabaseNode,
  'predefined-process': PredefinedProcessNode,
  'manual-input': ManualInputNode,
  preparation: PreparationNode,
  delay: DelayNode,
  display: DisplayNode,
  connector: ConnectorNode,
  'off-page-connector': OffPageConnectorNode,
  'internal-storage': InternalStorageNode,
  'stored-data': StoredDataNode,
  text: TextCanvasNode,
  note: NoteCanvasNode,
  record: RecordCanvasNode,
  image: ImageCanvasNode,
  link: LinkCanvasNode,
  todo: TodoCanvasNode,
  group: GroupCanvasNode,
  freehand: FreehandNode,
  chart: ChartCanvasNode,
}

const MINIMAP_SIZE = { width: 152, height: 100 }

interface CanvasEditorProps {
  canvasId: string
  mobile?: boolean
  isActive?: boolean
}

function isFiniteCanvasViewport(viewport: CanvasDocument['viewport']) {
  return Number.isFinite(viewport.x)
    && Number.isFinite(viewport.y)
    && Number.isFinite(viewport.zoom)
    && viewport.zoom > 0
}

function getSafeCanvasViewport(
  viewport: CanvasDocument['viewport'],
  fallbackZoom: number,
): CanvasDocument['viewport'] {
  return {
    x: Number.isFinite(viewport.x) ? viewport.x : 0,
    y: Number.isFinite(viewport.y) ? viewport.y : 0,
    zoom: Number.isFinite(viewport.zoom) && viewport.zoom > 0
      ? viewport.zoom
      : fallbackZoom,
  }
}

interface CanvasSnapshot {
  nodes: FlowCanvasNode[]
  edges: Edge[]
}

function isInteractiveCanvasTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest(
    '[data-generation-panel], input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], [role="menuitem"]'
  ))
}

function cloneSnapshot(nodes: FlowCanvasNode[], edges: Edge[]): CanvasSnapshot {
  return structuredClone({ nodes, edges })
}

function serializeEdge(edge: Edge) {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
    ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    label: typeof edge.label === 'string' ? edge.label : undefined,
    type: edge.type,
  }
}

function canWire(node: FlowCanvasNode) {
  return !node.data.locked && node.connectable !== false && !['freehand', 'group', 'text'].includes(node.type)
}

function hasLinkedContent(node: FlowCanvasNode) {
  return node.type === 'link' || (node.type === 'record' && node.data.recordType === 'link')
}

function canEditLabel(node: FlowCanvasNode) {
  return !node.data.locked && !['freehand', 'image', 'note', 'chart'].includes(node.type)
}

function serializeHistorySnapshot(snapshot: CanvasSnapshot): CanvasHistorySnapshot {
  return {
    nodes: serializeNodes(snapshot.nodes),
    edges: snapshot.edges.map(serializeEdge),
  }
}

function restoreHistorySnapshot(snapshot: CanvasHistorySnapshot): CanvasSnapshot {
  return structuredClone({
    nodes: snapshot.nodes as FlowCanvasNode[],
    edges: snapshot.edges as Edge[],
  })
}

function serializeNodes(nodes: FlowCanvasNode[]): CanvasNode[] {
  return nodes.map(node => ({
    id: node.id,
    type: node.type || 'process',
    position: node.position,
    data: node.data,
    ...(typeof node.width === 'number' ? { width: node.width } : {}),
    ...(typeof node.height === 'number' ? { height: node.height } : {}),
    ...(node.connectable === false ? { connectable: false } : {}),
    ...(typeof node.zIndex === 'number' ? { zIndex: node.zIndex } : {}),
  }))
}

function havePersistentNodesChanged(previous: FlowCanvasNode[], current: FlowCanvasNode[]) {
  if (previous.length !== current.length) return true
  return current.some((node, index) => {
    const prior = previous[index]
    return !prior
      || prior.id !== node.id
      || prior.type !== node.type
      || prior.position.x !== node.position.x
      || prior.position.y !== node.position.y
      || (prior.data !== node.data && JSON.stringify(prior.data) !== JSON.stringify(node.data))
      || prior.width !== node.width
      || prior.height !== node.height
      || prior.draggable !== node.draggable
      || prior.connectable !== node.connectable
      || prior.zIndex !== node.zIndex
  })
}

function havePersistentEdgesChanged(previous: Edge[], current: Edge[]) {
  if (previous.length !== current.length) return true
  return current.some((edge, index) => {
    const prior = previous[index]
    return !prior
      || prior.id !== edge.id
      || prior.source !== edge.source
      || prior.target !== edge.target
      || prior.sourceHandle !== edge.sourceHandle
      || prior.targetHandle !== edge.targetHandle
      || prior.label !== edge.label
      || prior.type !== edge.type
  })
}

function CanvasColorPalette({ label, colors, value, customLabel, customColor, onCustomChange, onChange, mobile }: {
  label: string
  colors: string[]
  value?: string
  customLabel: string
  customColor: string
  onCustomChange: (color: string) => void
  onChange: (color: string) => void
  mobile: boolean
}) {
  const t = useTranslations('canvas.selection')
  const options = ['transparent', ...colors]
  const selected = value?.toLowerCase()
  const customSelected = selected && !options.includes(selected) && /^#[0-9a-f]{6}$/.test(selected)
  const swatch = cn(
    'relative flex shrink-0 items-center justify-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-within:outline-ring',
    mobile ? 'size-7 shadow-sm' : 'size-6',
  )
  const active = 'ring-2 ring-foreground/70 ring-offset-1 ring-offset-background'

  return (
    <div role="group" aria-label={label} className={cn('flex flex-col', mobile ? 'gap-2 text-sm' : 'gap-1.5 text-xs')}>
      <span className="text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-x-1 gap-y-2">
        {options.map(color => (
          <button
            key={color}
            type="button"
            aria-label={color === 'transparent' ? t('transparent') : color}
            aria-pressed={selected === color}
            className={cn(swatch, 'cursor-pointer text-muted-foreground', selected === color && active)}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
          >
            {color === 'transparent' && <CircleSlash2 className="size-4" aria-hidden="true" />}
          </button>
        ))}
        <label
          className={cn(
            swatch,
            'cursor-pointer overflow-hidden focus-within:outline-2 focus-within:outline-offset-2',
            customSelected ? active : 'bg-[conic-gradient(#ef4444,#f59e0b,#22c55e,#3b82f6,#8b5cf6,#ef4444)]',
          )}
          style={{ backgroundColor: customSelected ? selected : undefined }}
        >
          <Palette className="size-3.5 text-white drop-shadow-sm" aria-hidden="true" />
          <Input
            type="color"
            value={customSelected ? selected : customColor}
            aria-label={customLabel}
            onChange={event => {
              onCustomChange(event.target.value)
              onChange(event.target.value)
            }}
            className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
          />
        </label>
      </div>
    </div>
  )
}

function MobileSelectionActions({ actions }: { actions: SelectionAction[] }) {
  return actions.map(({ label, icon: Icon, onClick, disabled }) => (
    <Button key={label} variant="ghost" className="min-w-0 justify-start" disabled={disabled} onClick={onClick}>
      <Icon data-icon="inline-start" />
      <span className="truncate">{label}</span>
    </Button>
  ))
}

function CanvasEditorInner({ canvasId, mobile = false, isActive = true }: CanvasEditorProps) {
  const t = useTranslations('canvas')
  const { resolvedTheme } = useTheme()
  const document = useCanvasStore(state => state.documents[canvasId])
  const updateDocument = useCanvasStore(state => state.updateDocument)
  const updateHistory = useCanvasStore(state => state.updateHistory)
  const loadProject = useCanvasStore(state => state.loadProject)
  const projects = useCanvasStore(state => state.projects)
  const activeCanvasId = useCanvasStore(state => state.activeCanvasId)
  const setCanvasSelectionContext = useCanvasStore(state => state.setSelectionContext)
  const initialHistory = projects.find(project => project.id === canvasId)?.history
  const fileTree = useArticleStore(state => state.fileTree)
  const loadFileTree = useArticleStore(state => state.loadFileTree)
  const canvasGridVisible = useSettingStore(state => state.canvasGridVisible)
  const syncMethod = useSettingStore(state => state.primaryBackupMethod)
  const selfHostedReady = useSyncStore(state => state.selfHostedRuntimeReady)
  const canvasSnapToGrid = useSettingStore(state => state.canvasSnapToGrid)
  const canvasMinimapVisible = useSettingStore(state => state.canvasMinimapVisible)
  const canvasGridStyle = useSettingStore(state => state.canvasGridStyle)
  const canvasGridGap = useSettingStore(state => state.canvasGridGap)
  const canvasDefaultZoom = useSettingStore(state => state.canvasDefaultZoom)
  const canvasWheelBehavior = useSettingStore(state => state.canvasWheelBehavior)
  const canvasInsertBehavior = useSettingStore(state => state.canvasInsertBehavior)
  const setCanvasGridVisible = useSettingStore(state => state.setCanvasGridVisible)
  const setCanvasSnapToGrid = useSettingStore(state => state.setCanvasSnapToGrid)
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<FlowCanvasNode>(
    ((document?.nodes || []) as FlowCanvasNode[]).map(node => (
      node.draggable === false && !node.data.locked ? { ...node, draggable: true } : node
    ))
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(document?.edges || [])
  const [activeTool, setTool] = useState<CanvasTool>('select')
  const [penColor, setPenColor] = useState('#18181b')
  const [penSize, setPenSize] = useState(PEN_STYLE.size)
  const [highlighterColor, setHighlighterColor] = useState('#facc15')
  const [highlighterSize, setHighlighterSize] = useState(HIGHLIGHTER_STYLE.size)
  const [customNodeColor, setCustomNodeColor] = useState('#0f172a')
  const [customFillColor, setCustomFillColor] = useState('#dbeafe')
  const [selectedNodeBorderWidth, setSelectedNodeBorderWidth] = useState(1)
  const [selectedStrokeWidth, setSelectedStrokeWidth] = useState(PEN_STYLE.size)
  const [drawingPoints, setDrawingPoints] = useState<CanvasPoint[]>([])
  const [previewPath, setPreviewPath] = useState('')
  const [canUndo, setCanUndo] = useState(Boolean(initialHistory?.undo.length))
  const [canRedo, setCanRedo] = useState(Boolean(initialHistory?.redo.length))
  const [hasClipboard, setHasClipboard] = useState(false)
  const [hasStyleClipboard, setHasStyleClipboard] = useState(false)
  const [multi, setMulti] = useState(false)
  const [wireSource, setWireSource] = useState<string | null>(null)
  const [newText, setNewText] = useState<{ id: string; onFocus: () => void } | null>(null)
  const [labelDraft, setLabelDraft] = useState<LabelDraft | null>(null)
  const [insertPoint, setInsertPoint] = useState<InsertionPoint | null>(null)
  const [brushOpen, setBrushOpen] = useState(false)
  const lastTap = useRef({ id: '', time: 0 })
  const [erasures, setErasures] = useState<Set<string> | null>(null)
  const inkPointer = useRef<number | null>(null)
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false)
  const [chartEditorOpen, setChartEditorOpen] = useState(false)
  const [toolPanel, setToolPanel] = useState<ToolPanel>(null)
  const toolPanelOpen = !!toolPanel
  const [imageDialog, setImageDialog] = useState<'open' | 'minimized' | null>(null)
  const [spacePressed, setSpacePressed] = useState(false)
  const tool = spacePressed ? 'hand' : activeTool
  const [editingChartNodeId, setEditingChartNodeId] = useState<string | null>(null)
  const [agentPreviewOperations, setAgentPreviewOperations] = useState<unknown[] | null>(null)
  const [isExporting, setIsExporting] = useState(false)
  const [edgeEditorOpen, setEdgeEditorOpen] = useState(false)
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [edgeLabelDraft, setEdgeLabelDraft] = useState('')
  const [importContentOpen, setImportContentOpen] = useState(false)
  const [importContentDraft, setImportContentDraft] = useState('')
  const [customComponents, setCustomComponents] = useState<CanvasCustomComponent[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(CUSTOM_COMPONENTS_KEY) || '[]')
      return Array.isArray(saved) ? saved : []
    } catch {
      return []
    }
  })
  const [customComponentDialogOpen, setCustomComponentDialogOpen] = useState(false)
  const [customComponentName, setCustomComponentName] = useState('')
  const [preferredNodeType, setPreferredNodeType] = useState<InsertableCanvasNodeType>('process')
  const [pendingConnection, setPendingConnection] = useState<{
    sourceId: string
    left: number
    top: number
    clientX: number
    clientY: number
  } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<CanvasSnapshot[]>((initialHistory?.undo || []).map(restoreHistorySnapshot))
  const redoRef = useRef<CanvasSnapshot[]>((initialHistory?.redo || []).map(restoreHistorySnapshot))
  const drawingFlowPointsRef = useRef<CanvasPoint[]>([])
  const erasingIdsRef = useRef(new Set<string>())
  const clipboardRef = useRef<CanvasSnapshot | null>(null)
  const styleClipboardRef = useRef<Partial<CanvasNode['data']> | null>(null)
  const pasteOffsetRef = useRef(0)
  const resizingRef = useRef(false)
  const freehandWidthHistoryRef = useRef(false)
  const groupDragRef = useRef<{
    groupId: string
    start: { x: number; y: number }
    children: Map<string, { x: number; y: number }>
  } | null>(null)
  const persistedNodesRef = useRef(nodes)
  const persistedEdgesRef = useRef(edges)
  const pendingDocumentRef = useRef<CanvasDocument | null>(null)
  const pendingDocumentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const applyingStoreDocumentRef = useRef<{ nodes: FlowCanvasNode[]; edges: Edge[] } | null>(null)
  const chartGenerationRef = useRef(new Map<string, AbortController>())
  const lastStoreDocumentRef = useRef(document)
  const appliedDefaultZoomRef = useRef('')
  const suppressViewportPersistRef = useRef(true)
  const { screenToFlowPosition, getViewport, getNodesBounds, fitView, setViewport, zoomTo } = useReactFlow()
  const pendingFocus = useCanvasStore(state => state.pendingFocus)
  const setPendingFocus = useCanvasStore(state => state.setPendingFocus)
  const viewport = useViewport()
  const viewportIsFinite = isFiniteCanvasViewport(viewport)
  const safeViewportZoom = viewportIsFinite ? viewport.zoom : canvasDefaultZoom
  const activeBrushColor = tool === 'highlighter' ? highlighterColor : penColor
  const activeBrushSize = tool === 'highlighter' ? highlighterSize : penSize
  const activeBrushStyle = useMemo(() => ({
    ...(tool === 'highlighter' ? HIGHLIGHTER_STYLE : PEN_STYLE),
    size: activeBrushSize,
  }), [activeBrushSize, tool])
  const selectedNodes = nodes.filter(node => node.selected)
  const selectedNodeCount = selectedNodes.length
  const selectedEdges = edges.filter(edge => edge.selected)
  const selectedEdgeCount = selectedEdges.length
  const selectedCount = selectedNodeCount + selectedEdgeCount
  const selectedNodesAreLocked = selectedNodeCount > 0
    && selectedNodes.every(node => node.data.locked)
  const selectedFreehandNodes = selectedNodes.filter(node => node.type === 'freehand')
  const selectedFreehandIds = selectedFreehandNodes.map(node => node.id).join(':')
  const selectedOnlyFreehand = selectedNodeCount > 0 && selectedFreehandNodes.length === selectedNodeCount
  const selectedImage = selectedNodeCount === 1 ? selectedNodes.find(node => node.type === 'image') : undefined
  const selectedChartNodes = selectedNodes.filter(node => node.type === 'chart')
  const selectedChartNode = selectedNodeCount === 1 ? selectedChartNodes[0] : undefined
  const selectedChartAppearance = resolveCanvasChartAppearance(selectedChartNode?.data.chartAppearance)
  const styledNodes = selectedNodes.filter(node => node.type !== 'freehand' && node.type !== 'chart')
  const boxNodes = styledNodes.filter(node => node.type !== 'text')
  const selectedBoxNode = boxNodes[0]
  const selectedColor = styledNodes.every(node => node.data.color === styledNodes[0]?.data.color)
    ? styledNodes[0]?.data.color : undefined
  const selectedBorderStyle = selectedBoxNode?.data.borderStyle || (selectedBoxNode?.type === 'group' ? 'dashed' : 'solid')
  const selectedFillColor = boxNodes.every(node => node.data.fillColor === selectedBoxNode?.data.fillColor)
    ? selectedBoxNode?.data.fillColor : undefined
  const isDrawingTool = tool === 'pen' || tool === 'highlighter'
  const brushPanelIsHighlighter = isDrawingTool
    ? tool === 'highlighter'
    : selectedFreehandNodes[0]?.data.drawingTool === 'highlighter'
  const selectedFreehandWidth = typeof selectedFreehandNodes[0]?.data.strokeWidth === 'number'
    ? selectedFreehandNodes[0].data.strokeWidth
    : brushPanelIsHighlighter ? HIGHLIGHTER_STYLE.size : PEN_STYLE.size
  const brushPanelColor = isDrawingTool
    ? activeBrushColor
    : selectedFreehandNodes[0]?.data.color || '#18181b'
  const brushPanelWidth = isDrawingTool ? activeBrushSize : selectedStrokeWidth
  const shortcutModifier = typeof navigator !== 'undefined' && navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'
  const availableNotes = useMemo(() => flattenFileTree(fileTree).filter(entry => (
    entry.isFile && /\.(md|markdown|txt)$/i.test(entry.name)
  )), [fileTree])

  useEffect(() => {
    if (!pendingFocus || pendingFocus.canvasId !== canvasId || nodes.length === 0) return
    const selectedIds = new Set(pendingFocus.nodeIds)
    const matchingNodes = nodes.filter(node => selectedIds.has(node.id))
    if (matchingNodes.length === 0) return
    setPendingFocus(null)
    setNodes(current => current.map(node => ({ ...node, selected: selectedIds.has(node.id) })))
    requestAnimationFrame(() => {
      void fitView({ nodes: matchingNodes, padding: 0.35, duration: 300 })
    })
  }, [canvasId, fitView, nodes, pendingFocus, setNodes, setPendingFocus])

  useEffect(() => {
    if (activeCanvasId !== canvasId) return
    const selectedNodes = nodes.filter(node => node.selected)
    const selectedNodeIds = new Set(selectedNodes.map(node => node.id))
    const selectedEdges = edges.filter(edge => (
      edge.selected
      || (selectedNodeIds.has(edge.source) && selectedNodeIds.has(edge.target))
    ))
    if (selectedNodes.length === 0 && selectedEdges.length === 0) {
      setCanvasSelectionContext(null)
      return
    }
    setCanvasSelectionContext({
      canvasId,
      canvasTitle: projects.find(project => project.id === canvasId)?.title || t('untitled'),
      scope: 'selection',
      nodes: selectedNodes.map(node => ({
        id: node.id,
        type: node.type as CanvasNode['type'],
        label: String(node.data.label || node.type || t('untitled')),
        description: typeof node.data.description === 'string' ? node.data.description : undefined,
        filePath: typeof node.data.filePath === 'string' ? node.data.filePath : undefined,
        recordId: typeof node.data.recordId === 'number' ? node.data.recordId : undefined,
        url: typeof node.data.url === 'string' ? node.data.url : undefined,
        checked: typeof node.data.checked === 'boolean' ? node.data.checked : undefined,
        chart: node.data.chart,
      })),
      edges: selectedEdges.map(edge => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: typeof edge.label === 'string' ? edge.label : undefined,
      })),
    })
  }, [activeCanvasId, canvasId, edges, nodes, projects, setCanvasSelectionContext, t])

  if (mobileInspectorOpen && (selectedCount === 0 || activeTool !== 'select')) setMobileInspectorOpen(false)

  useEffect(() => {
    if (mobile) return
    return () => {
      const selectionContext = useCanvasStore.getState().selectionContext
      if (selectionContext?.canvasId === canvasId) {
        useCanvasStore.getState().setSelectionContext(null)
      }
    }
  }, [canvasId, mobile])

  const editingChartRequest = useMemo(() => {
    if (!editingChartNodeId) return null
    const data = nodes.find(node => node.id === editingChartNodeId)?.data
    if (data?.chart) {
      return {
        title: data.chart.title,
        titleMode: data.chartRequest?.titleMode,
        source: serializeCanvasChartData(data.chart),
        notePaths: [],
        requestedType: data.chart.requestedType,
      }
    }
    return data?.chartRequest || null
  }, [editingChartNodeId, nodes])
  const restoreCanvasNodes = useCallback((nextNodes: FlowCanvasNode[]) => nextNodes.map(node => {
    const defaultSize = getCanvasNodeDefaultSize(node.type)
    const restoredNode = {
      ...node,
      width: node.width || defaultSize.width,
      height: node.height || defaultSize.height,
      draggable: node.data.locked ? false : node.draggable,
    }
    return node.data.chartStatus === 'loading' && !chartGenerationRef.current.has(node.id)
      ? {
          ...restoredNode,
          data: {
            ...node.data,
            chartStatus: 'error' as const,
            chartError: 'CHART_GENERATION_INTERRUPTED',
          },
        }
      : restoredNode
  }), [])
  const previewSnapshot = useMemo(() => {
    if (!document || !agentPreviewOperations) return null
    const currentDocument: CanvasDocument = {
      ...document,
      nodes: serializeNodes(nodes),
      edges: edges.map(serializeEdge),
    }
    const result = applyCanvasOperations(currentDocument, agentPreviewOperations).document
    const currentNodeMap = new Map(currentDocument.nodes.map(node => [node.id, node]))
    const currentFlowNodeMap = new Map(nodes.map(node => [node.id, node]))
    const resultNodeIds = new Set(result.nodes.map(node => node.id))
    const previewNodes = result.nodes.map(node => {
      const current = currentNodeMap.get(node.id)
      const currentFlowNode = currentFlowNodeMap.get(node.id)
      const changed = current && (
        JSON.stringify(current.position) !== JSON.stringify(node.position)
        || JSON.stringify(current.data) !== JSON.stringify(node.data)
      )
      const defaultSize = getCanvasNodeDefaultSize(node.type)
      return {
        ...currentFlowNode,
        ...node,
        ...(!currentFlowNode ? {
          width: node.width || defaultSize.width,
          height: node.height || defaultSize.height,
        } : {}),
        data: {
          ...node.data,
          previewState: current ? (changed ? 'update' : undefined) : 'add',
        },
      } as FlowCanvasNode
    })
    for (const node of currentDocument.nodes) {
      if (!resultNodeIds.has(node.id)) {
        const currentFlowNode = currentFlowNodeMap.get(node.id)
        previewNodes.push({
          ...currentFlowNode,
          ...node,
          data: { ...node.data, previewState: 'delete' },
        } as FlowCanvasNode)
      }
    }

    const currentEdgeMap = new Map(currentDocument.edges.map(edge => [edge.id, edge]))
    const currentFlowEdgeMap = new Map(edges.map(edge => [edge.id, edge]))
    const resultEdgeIds = new Set(result.edges.map(edge => edge.id))
    const previewEdges: Edge[] = result.edges.map(edge => ({
      ...currentFlowEdgeMap.get(edge.id),
      ...edge,
      animated: !currentEdgeMap.has(edge.id),
      style: !currentEdgeMap.has(edge.id)
        ? { stroke: 'var(--primary)', strokeWidth: 2, strokeDasharray: '6 4' }
        : undefined,
    }))
    for (const edge of currentDocument.edges) {
      if (!resultEdgeIds.has(edge.id)) {
        previewEdges.push({
          ...currentFlowEdgeMap.get(edge.id),
          ...edge,
          animated: true,
          style: { stroke: 'var(--destructive)', strokeWidth: 2, strokeDasharray: '6 4' },
        })
      }
    }
    return { nodes: previewNodes, edges: previewEdges }
  }, [agentPreviewOperations, document, edges, nodes])
  const displayEdges = useMemo(() => {
    const entries = previewSnapshot?.edges ?? edges
    return mobile ? entries.map(edge => ({ ...edge, interactionWidth: Math.min(64, 30 / safeViewportZoom) })) : entries
  }, [edges, mobile, previewSnapshot, safeViewportZoom])

  useEffect(() => {
    if (!document || !isActive) return
    if (mobile) {
      suppressViewportPersistRef.current = false
      return
    }
    const preferenceKey = `${canvasId}:${canvasDefaultZoom}`
    if (appliedDefaultZoomRef.current === preferenceKey) return
    appliedDefaultZoomRef.current = preferenceKey
    const currentViewport = getViewport()
    // The initial viewport already uses this zoom. Animating a no-op while
    // a tab has no layout can produce invalid intermediate transforms.
    if (isFiniteCanvasViewport(currentViewport) && currentViewport.zoom === canvasDefaultZoom) {
      suppressViewportPersistRef.current = false
      return
    }
    suppressViewportPersistRef.current = true
    const safeViewport = isFiniteCanvasViewport(currentViewport)
      ? currentViewport
      : getSafeCanvasViewport(document.viewport, canvasDefaultZoom)
    void setViewport(
      { ...safeViewport, zoom: canvasDefaultZoom },
      { duration: 120 },
    ).finally(() => {
      requestAnimationFrame(() => {
        suppressViewportPersistRef.current = false
      })
    })
  }, [canvasDefaultZoom, canvasId, document, getViewport, isActive, mobile, setViewport])

  useEffect(() => {
    if (!document || !isActive || viewportIsFinite) return
    suppressViewportPersistRef.current = true
    void setViewport(getSafeCanvasViewport(document.viewport, canvasDefaultZoom)).finally(() => {
      requestAnimationFrame(() => {
        suppressViewportPersistRef.current = false
      })
    })
  }, [canvasDefaultZoom, document, isActive, setViewport, viewportIsFinite])

  useEffect(() => {
    if (!document) {
      void loadProject(canvasId)
    }
  }, [canvasId, document, loadProject])

  const hasCanvasDocument = Boolean(document)
  useEffect(() => {
    if (!isActive || !hasCanvasDocument || syncMethod !== 'selfHosted' || !selfHostedReady) return
    let cancelled = false
    void import('@/lib/self-hosted-sync/canvas-collaboration').then(({ openCanvasCollaboration }) => {
      const current = useCanvasStore.getState().documents[canvasId]
      if (!cancelled && current) return openCanvasCollaboration(canvasId, current)
    }).catch(error => console.warn('[self-hosted-sync] Unable to open canvas collaboration', { canvasId, error }))
    return () => { cancelled = true }
  }, [canvasId, hasCanvasDocument, isActive, syncMethod, selfHostedReady])

  useEffect(() => {
    const release = useCanvasStore.getState().retainEditor(canvasId)
    return () => {
      endCanvasLocalInteraction(canvasId, 'drawing')
      endCanvasLocalInteraction(canvasId, 'drag')
      endCanvasLocalInteraction(canvasId, 'resize')
      if (pendingDocumentTimerRef.current) clearTimeout(pendingDocumentTimerRef.current)
      const pendingDocument = pendingDocumentRef.current
      if (pendingDocument) {
        useCanvasStore.getState().updateDocument(canvasId, pendingDocument)
        pendingDocumentRef.current = null
      }
      void release().catch(error => console.error('Failed to save canvas on close:', error))
    }
  }, [canvasId])

  useEffect(() => {
    if (!document || document === lastStoreDocumentRef.current) return
    if (pendingDocumentTimerRef.current) clearTimeout(pendingDocumentTimerRef.current)
    pendingDocumentTimerRef.current = null
    pendingDocumentRef.current = null
    lastStoreDocumentRef.current = document
    const nextNodes = (document.nodes as FlowCanvasNode[]).map(node => (
      node.draggable === false ? { ...node, draggable: true } : node
    ))
    const nextEdges = document.edges as Edge[]
    const restoredNodes = restoreCanvasNodes(nextNodes)
    applyingStoreDocumentRef.current = { nodes: restoredNodes, edges: nextEdges }
    persistedNodesRef.current = restoredNodes
    persistedEdgesRef.current = nextEdges
    const savedHistory = useCanvasStore.getState().projects.find(project => project.id === canvasId)?.history
    historyRef.current = (savedHistory?.undo || []).map(restoreHistorySnapshot)
    redoRef.current = (savedHistory?.redo || []).map(restoreHistorySnapshot)
    setCanUndo(historyRef.current.length > 0)
    setCanRedo(redoRef.current.length > 0)
    setNodes(restoredNodes)
    setEdges(nextEdges)
  }, [document, restoreCanvasNodes, setEdges, setNodes])

  useEffect(() => {
    setNodes(current => {
      const restoredNodes = restoreCanvasNodes(current)
      persistedNodesRef.current = restoredNodes
      return restoredNodes
    })
  }, [canvasId, restoreCanvasNodes, setNodes])

  useEffect(() => {
    const showPreview = ({ operations }: { operations: unknown[] }) => setAgentPreviewOperations(operations)
    const clearPreview = () => setAgentPreviewOperations(null)
    emitter.on('canvas-agent-preview', showPreview)
    emitter.on('canvas-agent-preview-clear', clearPreview)
    return () => {
      emitter.off('canvas-agent-preview', showPreview)
      emitter.off('canvas-agent-preview-clear', clearPreview)
    }
  }, [])

  useEffect(() => {
    if (!agentPreviewOperations) return
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.2, duration: 300 })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [agentPreviewOperations, fitView])

  useEffect(() => {
    if (chartEditorOpen && fileTree.length === 0) {
      void loadFileTree({ skipRemoteSync: true })
    }
  }, [chartEditorOpen, fileTree.length, loadFileTree])

  useEffect(() => {
    if (!document) return
    const applyingStoreDocument = applyingStoreDocumentRef.current
    if (applyingStoreDocument) {
      const storeNodesApplied = !havePersistentNodesChanged(applyingStoreDocument.nodes, nodes)
      const storeEdgesApplied = !havePersistentEdgesChanged(applyingStoreDocument.edges, edges)
      if (storeNodesApplied && storeEdgesApplied) {
        persistedNodesRef.current = nodes
        persistedEdgesRef.current = edges
        applyingStoreDocumentRef.current = null
      }
      return
    }
    if (!havePersistentNodesChanged(persistedNodesRef.current, nodes)
      && !havePersistentEdgesChanged(persistedEdgesRef.current, edges)) return
    markCanvasLocalActivity(canvasId)
    persistedNodesRef.current = nodes
    persistedEdgesRef.current = edges
    const nextDocument: CanvasDocument = {
      ...document,
      nodes: serializeNodes(nodes),
      edges: edges.map(serializeEdge),
      viewport: getViewport(),
    }
    pendingDocumentRef.current = nextDocument
    if (pendingDocumentTimerRef.current) clearTimeout(pendingDocumentTimerRef.current)
    pendingDocumentTimerRef.current = setTimeout(() => {
      const pendingDocument = pendingDocumentRef.current
      if (!pendingDocument) return
      pendingDocumentRef.current = null
      pendingDocumentTimerRef.current = null
      lastStoreDocumentRef.current = pendingDocument
      updateDocument(canvasId, pendingDocument)
    }, 180)
  }, [canvasId, document, edges, getViewport, nodes, updateDocument])

  const persistHistory = useCallback(() => {
    updateHistory(canvasId, {
      undo: historyRef.current.map(serializeHistorySnapshot),
      redo: redoRef.current.map(serializeHistorySnapshot),
    })
  }, [canvasId, updateHistory])

  const pushHistory = useCallback(() => {
    const historyLimit = nodes.length > 500 ? 10 : nodes.length > 250 ? 20 : 50
    historyRef.current = [...historyRef.current.slice(-(historyLimit - 1)), cloneSnapshot(nodes, edges)]
    redoRef.current = []
    persistHistory()
    setCanUndo(true)
    setCanRedo(false)
  }, [edges, nodes, persistHistory])

  useEffect(() => {
    const checkpoint = () => {
      if (useCanvasStore.getState().activeCanvasId === canvasId) pushHistory()
    }
    emitter.on('canvas-history-checkpoint', checkpoint)
    return () => emitter.off('canvas-history-checkpoint', checkpoint)
  }, [canvasId, pushHistory])

  useEffect(() => {
    const replaceDocument = ({ canvasId: targetCanvasId, document: nextDocument }: { canvasId: string; document: CanvasDocument }) => {
      if (targetCanvasId !== canvasId) return
      pushHistory()
      setNodes(nextDocument.nodes as FlowCanvasNode[])
      setEdges(nextDocument.edges as Edge[])
      requestAnimationFrame(() => void fitView({ padding: 0.2, duration: 300 }))
    }

    emitter.on('canvas-document-replace', replaceDocument)
    return () => emitter.off('canvas-document-replace', replaceDocument)
  }, [canvasId, fitView, pushHistory, setEdges, setNodes])

  const undo = useCallback(() => {
    const snapshot = historyRef.current.pop()
    if (!snapshot) return
    redoRef.current.push(cloneSnapshot(nodes, edges))
    setNodes(restoreCanvasNodes(snapshot.nodes))
    setEdges(snapshot.edges)
    persistHistory()
    setCanUndo(historyRef.current.length > 0)
    setCanRedo(true)
  }, [edges, nodes, persistHistory, restoreCanvasNodes, setEdges, setNodes])

  const redo = useCallback(() => {
    const snapshot = redoRef.current.pop()
    if (!snapshot) return
    historyRef.current.push(cloneSnapshot(nodes, edges))
    setNodes(restoreCanvasNodes(snapshot.nodes))
    setEdges(snapshot.edges)
    persistHistory()
    setCanUndo(true)
    setCanRedo(redoRef.current.length > 0)
  }, [edges, nodes, persistHistory, restoreCanvasNodes, setEdges, setNodes])

  useEffect(() => {
    const handleUndo = ({ canvasId: targetCanvasId }: { canvasId: string }) => {
      if (targetCanvasId === canvasId) undo()
    }
    const handleRedo = ({ canvasId: targetCanvasId }: { canvasId: string }) => {
      if (targetCanvasId === canvasId) redo()
    }
    const handleCanUndoRedo = ({
      canvasId: targetCanvasId,
      resolve,
    }: {
      canvasId: string
      resolve: (can: { undo: boolean; redo: boolean }) => void
    }) => {
      if (targetCanvasId !== canvasId) return
      resolve({
        undo: historyRef.current.length > 0,
        redo: redoRef.current.length > 0,
      })
    }

    emitter.on('canvas-undo', handleUndo)
    emitter.on('canvas-redo', handleRedo)
    emitter.on('canvas-can-undo-redo', handleCanUndoRedo)
    return () => {
      emitter.off('canvas-undo', handleUndo)
      emitter.off('canvas-redo', handleRedo)
      emitter.off('canvas-can-undo-redo', handleCanUndoRedo)
    }
  }, [canvasId, redo, undo])

  useEffect(() => {
    emitter.emit('canvas-undo-redo-changed', { canvasId, undo: canUndo, redo: canRedo })
  }, [canRedo, canUndo, canvasId])

  const onNodesChange = useCallback((changeset: NodeChangeset<FlowCanvasNode>) => {
    const changes = changeset.toArray()
    const startsResize = changes.some(change => change.type === 'dimensions' && change.resizing === true)
    if (changes.some(change => change.type === 'remove') || (startsResize && !resizingRef.current)) {
      pushHistory()
    }
    if (startsResize && !resizingRef.current) beginCanvasLocalInteraction(canvasId, 'resize')
    if (startsResize) resizingRef.current = true
    if (changes.some(change => change.type === 'dimensions' && change.resizing === false)) {
      resizingRef.current = false
      endCanvasLocalInteraction(canvasId, 'resize')
    }
    onNodesChangeBase(changeset)
  }, [canvasId, onNodesChangeBase, pushHistory])

  const onEdgesChangeTracked = useCallback((changes: EdgeChangeset<Edge>) => {
    if (changes.toArray().some(change => change.type === 'remove')) pushHistory()
    onEdgesChange(changes)
  }, [onEdgesChange, pushHistory])

  const onConnect = useCallback((connection: Connection) => {
    if (mobile && (connection.source === connection.target
      || ![connection.source, connection.target].every(id => nodes.some(node => node.id === id && canWire(node))))) return
    const next = addEdge({ ...connection, type: 'smoothstep' }, edges)
    if (next.length === edges.length) {
      if (mobile) toast(t('mobile.duplicateWire'))
      return
    }
    pushHistory()
    setEdges(next)
    if (mobile) {
      setWireSource(null)
      mobileHaptic('success')
    }
  }, [edges, mobile, nodes, pushHistory, setEdges, setWireSource, t])

  const getSelectedSnapshot = useCallback((): CanvasSnapshot | null => {
    const selectedNodes = nodes.filter(node => node.selected)
    if (selectedNodes.length === 0) return null
    const selectedIds = new Set(selectedNodes.map(node => node.id))
    return cloneSnapshot(
      selectedNodes,
      edges.filter(edge => selectedIds.has(edge.source) && selectedIds.has(edge.target))
    )
  }, [edges, nodes])

  const copySelection = useCallback(() => {
    const snapshot = getSelectedSnapshot()
    if (!snapshot) return
    clipboardRef.current = snapshot
    pasteOffsetRef.current = 0
    setHasClipboard(true)
  }, [getSelectedSnapshot, setHasClipboard])

  const insertSnapshot = useCallback((snapshot: CanvasSnapshot) => {
    pushHistory()
    pasteOffsetRef.current += 32
    const idMap = new Map(snapshot.nodes.map(node => [node.id, crypto.randomUUID()]))
    const offset = pasteOffsetRef.current
    const pastedNodes = snapshot.nodes.map(node => ({
      ...structuredClone(node),
      id: idMap.get(node.id) || crypto.randomUUID(),
      ...(node.data.childIds && {
        data: { ...structuredClone(node.data), childIds: node.data.childIds.flatMap(child => idMap.get(child) ?? []) },
      }),
      position: { x: node.position.x + offset, y: node.position.y + offset },
      selected: true,
    }))
    const pastedEdges = snapshot.edges.map(edge => ({
      ...structuredClone(edge),
      id: crypto.randomUUID(),
      source: idMap.get(edge.source) || edge.source,
      target: idMap.get(edge.target) || edge.target,
      selected: true,
    }))
    setNodes(current => [...current.map(node => ({ ...node, selected: false })), ...pastedNodes])
    setEdges(current => [...current.map(edge => ({ ...edge, selected: false })), ...pastedEdges])
  }, [pushHistory, setEdges, setNodes])

  const pasteSelection = useCallback(() => {
    if (!clipboardRef.current) return
    insertSnapshot(clipboardRef.current)
  }, [insertSnapshot])

  const duplicateSelection = useCallback(() => {
    const snapshot = getSelectedSnapshot()
    if (!snapshot) return
    pasteOffsetRef.current = 0
    insertSnapshot(snapshot)
  }, [getSelectedSnapshot, insertSnapshot])

  const deleteSelection = useCallback(() => {
    const selectedNodeIds = new Set(nodes.filter(node => node.selected && !node.data.locked).map(node => node.id))
    const selectedEdgeIds = new Set(edges.filter(edge => edge.selected).map(edge => edge.id))
    if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) return
    pushHistory()
    setNodes(current => current.filter(node => !selectedNodeIds.has(node.id)))
    setEdges(current => current.filter(edge => (
      !selectedEdgeIds.has(edge.id)
      && !selectedNodeIds.has(edge.source)
      && !selectedNodeIds.has(edge.target)
    )))
  }, [edges, nodes, pushHistory, setEdges, setNodes])

  const selectAll = useCallback(() => {
    setNodes(current => current.map(node => ({ ...node, selected: true })))
    setEdges(current => current.map(edge => ({ ...edge, selected: true })))
  }, [setEdges, setNodes])

  useEffect(() => {
    const releaseCanvasFocus = (event: PointerEvent) => {
      const root = containerRef.current
      if (!root || !(event.target instanceof globalThis.Node) || root.contains(event.target)) return
      if (root.contains(globalThis.document.activeElement)) {
        (globalThis.document.activeElement as HTMLElement | null)?.blur()
      }
    }

    globalThis.document.addEventListener('pointerdown', releaseCanvasFocus, true)
    return () => globalThis.document.removeEventListener('pointerdown', releaseCanvasFocus, true)
  }, [])

  const completeNodeInsertion = useCallback(() => {
    setMobileInspectorOpen(false)
    setToolPanel(null)
    if (mobile) {
      setWireSource(null)
      setMulti(false)
      mobileHaptic('success')
    }
    if (!mobile) containerRef.current?.focus({ preventScroll: true })
    if (mobile || canvasInsertBehavior === 'select') setTool('select')
  }, [canvasInsertBehavior, mobile, setMobileInspectorOpen, setMulti, setTool, setToolPanel, setWireSource])

  const getNodeLabel = useCallback((nodeType: InsertableCanvasNodeType) => {
    const definition = CANVAS_SHAPE_DEFINITIONS.find(item => item.type === nodeType)
    return definition ? t(`nodes.${definition.labelKey}`) : t('nodes.process')
  }, [t])

  const insertNodeAtScreenPosition = useCallback((
    nodeType: InsertableCanvasNodeType,
    clientX: number,
    clientY: number,
    options: Omit<InsertionPoint, 'x' | 'y'> & { select?: boolean; stagger?: boolean } = {}
  ) => {
    pushHistory()
    const position = screenToFlowPosition({ x: clientX, y: clientY })
    const size = getCanvasNodeDefaultSize(nodeType)
    position.x -= size.width / 2
    position.y -= size.height / 2
    if (options.stagger) {
      for (let i = 0; i < 5 && nodes.some(node => Math.hypot(node.position.x - position.x, node.position.y - position.y) < 12); i++) {
        position.x += 24
        position.y += 24
      }
    }
    if (options.select) setEdges(current => current.map(edge => ({ ...edge, selected: false })))
    const id = crypto.randomUUID()
    const label = getNodeLabel(nodeType)
    if (nodeType === 'text') {
      if (mobile) setLabelDraft({ kind: 'node', id, original: label })
      else setNewText({ id, onFocus: () => setNewText(null) })
    }
    setNodes(current => [...current.map(node => options.select ? { ...node, selected: false } : node), {
      id,
      type: nodeType,
      position,
      ...size,
      selected: options.select,
      data: { label },
    }])
    const from = options.sourceId
    if (from) {
      setEdges(current => addEdge({
        id: crypto.randomUUID(),
        source: options.reverse ? id : from,
        target: options.reverse ? from : id,
        sourceHandle: options.reverse ? null : options.handleId ?? null,
        targetHandle: options.reverse ? options.handleId ?? null : null,
        type: 'smoothstep',
      }, current))
    }
    completeNodeInsertion()
  }, [completeNodeInsertion, getNodeLabel, mobile, nodes, pushHistory, screenToFlowPosition, setEdges, setLabelDraft, setNewText, setNodes])

  const addNode = useCallback((nodeType: InsertableCanvasNodeType) => {
    const bounds = containerRef.current?.querySelector('.react-flow')?.getBoundingClientRect()
    insertNodeAtScreenPosition(
      nodeType,
      bounds ? bounds.left + bounds.width / 2 : window.innerWidth / 2,
      bounds ? bounds.top + bounds.height / 2 : window.innerHeight / 2,
      { select: true, stagger: true }
    )
  }, [insertNodeAtScreenPosition])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (useCanvasStore.getState().activeCanvasId !== canvasId) return
      const root = containerRef.current
      if (!root || !(event.target instanceof globalThis.Node) || !root.contains(event.target)) return
      const target = event.target
      const dismissToolbar = event.key === 'Escape' && target instanceof Element && target.closest('[data-canvas-selection-bar]')
      if ((!dismissToolbar && isInteractiveCanvasTarget(target)) || previewSnapshot || inkPointer.current !== null) return

      const modifier = event.metaKey || event.ctrlKey
      const selection = window.getSelection()
      const selectionIsOutsideCanvas = Boolean(
        selection
        && !selection.isCollapsed
        && selection.anchorNode
        && !root.contains(selection.anchorNode)
      )
      if (modifier && selectionIsOutsideCanvas && ['c', 'x'].includes(event.key.toLowerCase())) return

      if (modifier && event.key.toLowerCase() === 'c') {
        event.preventDefault()
        copySelection()
      } else if (modifier && event.key.toLowerCase() === 'v') {
        if (clipboardRef.current) {
          event.preventDefault()
          pasteSelection()
        }
      } else if (modifier && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        duplicateSelection()
      } else if (modifier && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        selectAll()
      } else if (modifier && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (!mobile && !modifier && !event.altKey && !event.shiftKey && event.code === 'Space') {
        event.preventDefault()
        if (!event.repeat) setSpacePressed(true)
      } else if (!mobile && event.key === 'Escape') {
        event.preventDefault()
        if (chartEditorOpen) setChartEditorOpen(false)
        else if (toolPanelOpen) setToolPanel(null)
        else if (activeTool !== 'select') setTool('select')
        else {
          if (dismissToolbar) root.focus({ preventScroll: true })
          setNodes(current => current.map(node => node.selected ? { ...node, selected: false } : node))
          setEdges(current => current.map(edge => edge.selected ? { ...edge, selected: false } : edge))
        }
      } else if (!modifier && !event.altKey && !event.shiftKey && !mobile && !chartEditorOpen && !event.repeat
        && event.key.length === 1) {
        const key = event.key.toLowerCase()
        if (key === 'f') void fitView({ padding: 0.2, duration: 300 })
        else if (key === '1') void zoomTo(1)
        else if (key === 't') addNode('text')
        else if (key === 'r') addNode('process')
        else if (Object.hasOwn(TOOL_SHORTCUTS, key)) {
          setToolPanel(null)
          setTool(TOOL_SHORTCUTS[key as keyof typeof TOOL_SHORTCUTS])
        } else return
        event.preventDefault()
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault()
        deleteSelection()
      }
    }

    const releaseSpace = () => setSpacePressed(false)
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') releaseSpace()
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', releaseSpace)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', releaseSpace)
    }
  }, [activeTool, addNode, canvasId, chartEditorOpen, copySelection, deleteSelection, duplicateSelection, fitView,
    mobile, pasteSelection, previewSnapshot, redo, selectAll, setEdges, setNodes, toolPanelOpen, undo, zoomTo])

  const insertCustomComponentAtScreenPosition = useCallback((
    component: CanvasCustomComponent,
    clientX: number,
    clientY: number
  ) => {
    if (component.nodes.length === 0) return
    pushHistory()
    const origin = screenToFlowPosition({ x: clientX, y: clientY })
    const minX = Math.min(...component.nodes.map(node => node.position.x))
    const minY = Math.min(...component.nodes.map(node => node.position.y))
    const idMap = new Map(component.nodes.map(node => [node.id, crypto.randomUUID()]))
    const maxX = Math.max(...component.nodes.map(node => node.position.x + (node.width ?? getCanvasNodeDefaultSize(node.type).width)))
    const maxY = Math.max(...component.nodes.map(node => node.position.y + (node.height ?? getCanvasNodeDefaultSize(node.type).height)))
    origin.x -= (maxX - minX) / 2
    origin.y -= (maxY - minY) / 2
    const nextNodes = component.nodes.map(node => ({
      ...structuredClone(node),
      id: idMap.get(node.id) || crypto.randomUUID(),
      ...(node.data.childIds && {
        data: { ...structuredClone(node.data), childIds: node.data.childIds.flatMap(child => idMap.get(child) ?? []) },
      }),
      position: {
        x: origin.x + node.position.x - minX,
        y: origin.y + node.position.y - minY,
      },
      selected: true,
      draggable: node.data.locked ? false : undefined,
    })) as FlowCanvasNode[]
    const nextEdges = component.edges.map(edge => ({
      ...structuredClone(edge),
      id: crypto.randomUUID(),
      source: idMap.get(edge.source) || edge.source,
      target: idMap.get(edge.target) || edge.target,
      selected: true,
    })) as Edge[]
    setNodes(current => [...current.map(node => ({ ...node, selected: false })), ...nextNodes])
    setEdges(current => [...current.map(edge => ({ ...edge, selected: false })), ...nextEdges])
    completeNodeInsertion()
  }, [completeNodeInsertion, pushHistory, screenToFlowPosition, setEdges, setNodes])

  const insertCustomComponent = useCallback((component: CanvasCustomComponent) => {
    const bounds = containerRef.current?.querySelector('.react-flow')?.getBoundingClientRect()
    insertCustomComponentAtScreenPosition(
      component,
      bounds ? bounds.left + bounds.width / 2 : window.innerWidth / 2,
      bounds ? bounds.top + bounds.height / 2 : window.innerHeight / 2
    )
  }, [insertCustomComponentAtScreenPosition])

  const insertMarkAtScreenPosition = useCallback((mark: Mark, clientX: number, clientY: number) => {
    const content = (mark.content || '').trim()
    const description = (mark.desc || '').trim()
    const itemContent = getMarkListItemContent(mark)
    const label = (itemContent.title || description || content || t('nodes.record')).slice(0, 120)
    const recordDescription = mark.type === 'todo'
      ? itemContent.todo?.description || ''
      : mark.type === 'link'
        ? ''
        : mark.type === 'image' || mark.type === 'scan'
          ? itemContent.preview || description
          : content || itemContent.preview || description
    const size = mark.type === 'image' || mark.type === 'scan'
      ? { width: 300, height: 220 }
      : mark.type === 'text'
        ? { width: 300, height: 150 }
        : mark.type === 'recording'
          ? { width: 300, height: 140 }
          : { width: 280, height: 112 }
    const position = screenToFlowPosition({ x: clientX, y: clientY })

    pushHistory()
    setNodes(current => [
      ...current.map(node => ({ ...node, selected: false })),
      {
        id: crypto.randomUUID(),
        type: 'record',
        position,
        ...size,
        selected: true,
        data: {
          label,
          description: recordDescription,
          recordId: mark.id,
          recordType: mark.type,
          url: mark.url,
          checked: itemContent.todo?.completed,
        },
      },
    ])
    setEdges(current => current.map(edge => ({ ...edge, selected: false })))
    completeNodeInsertion()
  }, [completeNodeInsertion, pushHistory, screenToFlowPosition, setEdges, setNodes, t])

  const placeImages = useCallback((images: SavedCanvasImage[], fromChat: boolean, replace?: string) => {
    const bounds = containerRef.current?.querySelector('.react-flow')?.getBoundingClientRect()
    if (!bounds?.width || !bounds.height) return
    const zoom = getSafeCanvasViewport(getViewport(), canvasDefaultZoom).zoom
    const center = screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 })
    const slot = bounds.width / zoom / images.length
    const added = images.map((image, index) => createImageNode(image, {
      x: center.x + (index - (images.length - 1) / 2) * Math.min(slot * 0.85, 432), y: center.y,
    }, { width: slot, height: bounds.height / zoom }))
    if (replace) {
      const source = nodes.find(node => node.id === replace && node.type === 'image' && !node.data.locked)
      if (!source || images.length !== 1) return
      pushHistory()
      setNodes(current => current.map(node => node.id === replace
        ? { ...node, data: { ...node.data, ...added[0].data } } : node))
      return [replace]
    }
    pushHistory()
    if (fromChat) {
      setNodes(current => [...current, ...added])
    } else {
      setEdges(current => current.map(edge => ({ ...edge, selected: false })))
      setNodes(current => [...current.map(node => ({ ...node, selected: false })),
        ...added.map(node => ({ ...node, selected: true }))])
      completeNodeInsertion()
    }
    return added.map(node => node.id)
  }, [canvasDefaultZoom, completeNodeInsertion, getViewport, nodes, pushHistory, screenToFlowPosition, setEdges, setNodes])

  useEffect(() => {
    if (!isActive || !hasCanvasDocument) return
    const insert = (request: CanvasImageInsertion) => {
      if (request.canvasId === canvasId && !request.nodeIds) request.nodeIds = placeImages(request.images, true)
    }
    emitter.on('canvas-insert-image', insert)
    return () => emitter.off('canvas-insert-image', insert)
  }, [canvasId, hasCanvasDocument, isActive, placeImages])

  const insertImage = useCallback(async (file: File, dimensions?: { width: number; height: number }) => {
    const natural = dimensions ?? await measureCanvasImage(file)
    const imagePath = await saveCanvasImage(file)
    if (!placeImages([{ ...natural, imagePath, label: file.name || t('nodes.image') }], false)) {
      throw new Error('Canvas viewport is unavailable')
    }
    void loadFileTree({ skipRemoteSync: true }).catch(error => console.warn('Unable to refresh canvas assets:', error))
  }, [loadFileTree, placeImages, t])

  const addImageNode = useCallback(async () => {
    try {
      if (mobile) {
        const [file] = await pickImagesFromPhotoLibrary()
        if (file) await insertImage(file)
        return
      }
      const sourcePath = await open({
        multiple: false,
        filters: [{ name: t('nodes.image'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
      })
      if (!sourcePath || Array.isArray(sourcePath)) return
      const name = sourcePath.split(/[\\/]/).pop() || t('nodes.image')
      const type = name.split('.').pop()?.toLowerCase().replace('svg', 'svg+xml').replace(/^jpg$/, 'jpeg')
      await insertImage(new File([await readFile(sourcePath)], name, { type: `image/${type}` }))
    } catch (error) {
      console.error('Failed to insert image into canvas:', error)
      toast.error(t('selection.imagePasteError'))
    }
  }, [insertImage, mobile, t])

  const openChartCreator = useCallback(() => {
    setEditingChartNodeId(null)
    setChartEditorOpen(true)
  }, [setEditingChartNodeId, setChartEditorOpen])

  const saveChartNode = useCallback((request: CanvasChartRequest) => {
    pushHistory()
    const nodeId = editingChartNodeId || crypto.randomUUID()
    const batchId = editingChartNodeId ? crypto.randomUUID() : nodeId
    const requestId = crypto.randomUUID()
    nodes
      .filter(node => node.id === nodeId || node.data.chartBatchId === batchId)
      .forEach(node => chartGenerationRef.current.get(node.id)?.abort())
    const controller = new AbortController()
    chartGenerationRef.current.set(nodeId, controller)
    if (editingChartNodeId) {
      setNodes(current => current.map(node => (
        node.id === nodeId || node.data.chartBatchId === batchId
          ? {
              ...node,
              data: {
                ...node.data,
                label: request.title || node.data.label || t('nodes.chart'),
                chartRequest: request,
                chartRequestId: requestId,
                chartBatchId: batchId,
                chartStatus: 'loading',
                chartError: undefined,
              },
            }
          : node
      )))
    } else {
      const bounds = containerRef.current?.querySelector('.react-flow')?.getBoundingClientRect()
      const position = screenToFlowPosition(bounds
        ? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 })
      position.x -= 260
      position.y -= 170
      setEdges(current => current.map(edge => ({ ...edge, selected: false })))
      setNodes(current => [
        ...current.map(node => ({ ...node, selected: false })),
        {
          id: nodeId,
          type: 'chart',
          position,
          width: 520,
          height: 340,
          selected: true,
          data: {
            label: request.title || t('nodes.chart'),
            chartRequest: request,
            chartRequestId: requestId,
            chartBatchId: batchId,
            chartBatchIndex: 0,
            chartStatus: 'loading',
            chartAppearance: DEFAULT_CANVAS_CHART_APPEARANCE,
          },
        },
      ])
      completeNodeInsertion()
    }
    const loadSources = async () => {
      const sources: CanvasChartSource[] = []
      if (request.source.trim()) {
        sources.push({ name: t('chart.notes.manualInput'), content: request.source })
      }
      const noteSources = await Promise.all((request.notePaths || []).map(async filePath => {
        try {
          const options = await getFilePathOptions(filePath)
          const content = options.baseDir
            ? await readTextFile(options.path, { baseDir: options.baseDir })
            : await readTextFile(options.path)
          return {
            name: filePath.split('/').pop() || filePath,
            content,
          } satisfies CanvasChartSource
        } catch (error) {
          console.warn(`Failed to read chart source note: ${filePath}`, error)
          return null
        }
      }))
      sources.push(...noteSources.filter((source): source is CanvasChartSource => source !== null))
      return sources
    }
    void loadSources().then(sources => generateCanvasCharts(request, sources, controller.signal)).then(charts => {
      const removedNodeIds = new Set(nodes
        .filter(node => (
          (node.id === nodeId || node.data.chartBatchId === batchId)
          && (node.data.chartBatchIndex || 0) >= charts.length
        ))
        .map(node => node.id))
      if (removedNodeIds.size > 0) {
        setEdges(current => current.filter(edge => (
          !removedNodeIds.has(edge.source) && !removedNodeIds.has(edge.target)
        )))
      }
      setNodes(current => {
        const belongsToBatch = (node: FlowCanvasNode) => (
          node.id === nodeId || node.data.chartBatchId === batchId
        )
        const batchNodes = current
          .filter(belongsToBatch)
          .sort((a, b) => (a.data.chartBatchIndex || 0) - (b.data.chartBatchIndex || 0))
        if (!batchNodes.some(node => node.data.chartRequestId === requestId)) return current
        const anchor = batchNodes[0]
        if (!anchor) return current
        const nodesByIndex = new Map(batchNodes.map(node => [node.data.chartBatchIndex || 0, node]))
        const nextBatch = charts.map((chart, index) => {
          const existing = nodesByIndex.get(index)
          return {
            ...existing,
            id: existing?.id || crypto.randomUUID(),
            type: 'chart' as const,
            position: existing?.position || {
              x: anchor.position.x + (index % 2) * 560,
              y: anchor.position.y + Math.floor(index / 2) * 380,
            },
            width: existing?.width || 520,
            height: existing?.height || 340,
            selected: existing?.selected ?? index === 0,
            data: {
              ...existing?.data,
              label: chart.title || t('nodes.chart'),
              chart,
              chartRequest: request,
              chartRequestId: requestId,
              chartBatchId: batchId,
              chartBatchIndex: index,
              chartStatus: 'ready' as const,
              chartError: undefined,
              chartAppearance: existing?.data.chartAppearance
                || anchor.data.chartAppearance
                || DEFAULT_CANVAS_CHART_APPEARANCE,
            },
          } satisfies FlowCanvasNode
        })
        return [...current.filter(node => !belongsToBatch(node)), ...nextBatch]
      })
    }).catch(error => {
      if (error instanceof Error && error.name === 'AbortError') return
      setNodes(current => current.map(node => (
        (node.id === nodeId || node.data.chartBatchId === batchId)
          && node.data.chartRequestId === requestId
          ? {
              ...node,
              data: {
                ...node.data,
                chartStatus: 'error',
                chartError: getChartErrorCode(error),
              },
            }
          : node
      )))
    }).finally(() => {
      if (chartGenerationRef.current.get(nodeId) === controller) {
        chartGenerationRef.current.delete(nodeId)
      }
    })
  }, [completeNodeInsertion, editingChartNodeId, nodes, pushHistory, screenToFlowPosition, setEdges, setNodes, t])

  useEffect(() => () => {
    chartGenerationRef.current.forEach(controller => controller.abort())
    chartGenerationRef.current.clear()
  }, [])

  useEffect(() => {
    const handlePaste = async (event: ClipboardEvent) => {
      if (useCanvasStore.getState().activeCanvasId !== canvasId) return
      const root = containerRef.current
      if (!root || !(event.target instanceof globalThis.Node) || !root.contains(event.target)) return
      const target = event.target
      if (isInteractiveCanvasTarget(target) || previewSnapshot) return
      const image = [...(event.clipboardData?.files || [])].find(file => file.type.startsWith('image/'))
      if (!image) return
      event.preventDefault()
      try {
        await insertImage(image)
        toast.success(t('selection.imagePasted'))
      } catch (error) {
        console.error('Failed to paste image into canvas:', error)
        toast.error(t('selection.imagePasteError'))
      }
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [canvasId, insertImage, previewSnapshot, t])

  const alignSelection = useCallback((axis: 'horizontal' | 'vertical') => {
    const selected = nodes.filter(node => node.selected && !node.data.locked)
    if (selected.length < 2) return
    pushHistory()
    if (axis === 'horizontal') {
      const centerY = selected.reduce((sum, node) => sum + node.position.y + (node.measured?.height || node.height || 56) / 2, 0) / selected.length
      setNodes(current => current.map(node => node.selected && !node.data.locked ? {
        ...node,
        position: { ...node.position, y: centerY - (node.measured?.height || node.height || 56) / 2 },
      } : node))
    } else {
      const centerX = selected.reduce((sum, node) => sum + node.position.x + (node.measured?.width || node.width || 180) / 2, 0) / selected.length
      setNodes(current => current.map(node => node.selected && !node.data.locked ? {
        ...node,
        position: { ...node.position, x: centerX - (node.measured?.width || node.width || 180) / 2 },
      } : node))
    }
  }, [nodes, pushHistory, setNodes])

  const distributeSelection = useCallback((axis: 'horizontal' | 'vertical') => {
    const selected = nodes.filter(node => node.selected && !node.data.locked)
    if (selected.length < 3) return
    pushHistory()
    const sorted = [...selected].sort((left, right) => axis === 'horizontal'
      ? left.position.x - right.position.x
      : left.position.y - right.position.y)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const distance = axis === 'horizontal'
      ? (last.position.x - first.position.x) / (sorted.length - 1)
      : (last.position.y - first.position.y) / (sorted.length - 1)
    const positions = new Map(sorted.map((node, index) => [node.id, axis === 'horizontal'
      ? { ...node.position, x: first.position.x + distance * index }
      : { ...node.position, y: first.position.y + distance * index }]))
    setNodes(current => current.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node))
  }, [nodes, pushHistory, setNodes])

  const groupSelection = useCallback(() => {
    const selected = nodes.filter(node => node.selected && node.type !== 'group')
    if (selected.length < 2) return
    const bounds = getNodesBounds(selected)
    pushHistory()
    setNodes(current => [{
      id: crypto.randomUUID(),
      type: 'group',
      position: { x: bounds.x - 28, y: bounds.y - 48 },
      width: bounds.width + 56,
      height: bounds.height + 76,
      zIndex: -1,
      data: { label: t('group.defaultLabel'), childIds: selected.map(node => node.id) },
    }, ...current.map(node => ({ ...node, selected: false }))])
  }, [getNodesBounds, nodes, pushHistory, setNodes, t])

  const updateSelectedEdges = useCallback((type: 'smoothstep' | 'straight' | 'default') => {
    if (selectedEdgeCount === 0) return
    pushHistory()
    setEdges(current => current.map(edge => edge.selected ? { ...edge, type } : edge))
  }, [pushHistory, selectedEdgeCount, setEdges])

  const editSelectedEdgeLabel = useCallback(() => {
    const selected = edges.find(edge => edge.selected)
    if (!selected) return
    if (mobile) {
      setLabelDraft({ kind: 'edge', id: selected.id, original: typeof selected.label === 'string' ? selected.label : '' })
      return
    }
    setEditingEdgeId(selected.id)
    setEdgeLabelDraft(typeof selected.label === 'string' ? selected.label : '')
    setEdgeEditorOpen(true)
  }, [edges, mobile, setEditingEdgeId, setEdgeLabelDraft, setEdgeEditorOpen, setLabelDraft])

  const saveEdgeLabel = useCallback(() => {
    if (!editingEdgeId) return
    pushHistory()
    setEdges(current => current.map(edge => edge.id === editingEdgeId ? { ...edge, label: edgeLabelDraft.trim() } : edge))
    setEdgeEditorOpen(false)
  }, [edgeLabelDraft, editingEdgeId, pushHistory, setEdges, setEdgeEditorOpen])

  const updateSelectedNodeStyle = useCallback((style: Partial<Pick<CanvasNode['data'], 'color' | 'borderStyle' | 'borderWidth' | 'fillColor' | 'fillStyle'>>) => {
    if (selectedNodeCount === 0) return
    pushHistory()
    setNodes(current => current.map(node => (
      node.selected && node.type !== 'freehand'
        ? { ...node, data: { ...node.data, ...style } }
        : node
    )))
  }, [pushHistory, selectedNodeCount, setNodes])

  const updateSelectedNodeColor = useCallback((color: string) => {
    updateSelectedNodeStyle({ color })
  }, [updateSelectedNodeStyle])

  const copySelectedNodeStyle = useCallback(() => {
    const selected = nodes.find(node => node.selected && node.type !== 'freehand')
    if (!selected) return
    const { color, borderStyle, borderWidth, fillColor, fillStyle } = selected.data
    styleClipboardRef.current = { color, borderStyle, borderWidth, fillColor, fillStyle }
    setHasStyleClipboard(true)
    toast.success(t('selection.styleCopied'))
  }, [nodes, t, setHasStyleClipboard])

  const pasteSelectedNodeStyle = useCallback(() => {
    if (!styleClipboardRef.current || selectedNodeCount === 0) return
    updateSelectedNodeStyle(styleClipboardRef.current)
    toast.success(t('selection.stylePasted'))
  }, [selectedNodeCount, t, updateSelectedNodeStyle])

  const toggleSelectedNodeLock = useCallback(() => {
    if (selectedNodeCount === 0) return
    pushHistory()
    const shouldLock = nodes.some(node => node.selected && !node.data.locked)
    setNodes(current => current.map(node => node.selected
      ? {
          ...node,
          draggable: shouldLock ? false : undefined,
          data: { ...node.data, locked: shouldLock },
        }
      : node))
  }, [nodes, pushHistory, selectedNodeCount, setNodes])

  const openSaveCustomComponent = useCallback(() => {
    if (selectedNodeCount === 0) return
    setCustomComponentName(t('toolbox.customComponentDefaultName'))
    setCustomComponentDialogOpen(true)
  }, [selectedNodeCount, t, setCustomComponentName, setCustomComponentDialogOpen])

  const saveCustomComponent = useCallback(() => {
    const selectedNodes = nodes.filter(node => node.selected)
    if (selectedNodes.length === 0) return
    const selectedIds = new Set(selectedNodes.map(node => node.id))
    const component: CanvasCustomComponent = {
      id: crypto.randomUUID(),
      name: customComponentName.trim() || t('toolbox.customComponentDefaultName'),
      nodes: serializeNodes(selectedNodes).map(node => ({
        ...node,
        selected: false,
      })),
      edges: edges
        .filter(edge => selectedIds.has(edge.source) && selectedIds.has(edge.target))
        .map(serializeEdge),
      createdAt: Date.now(),
    }
    const next = [component, ...customComponents]
    setCustomComponents(next)
    localStorage.setItem(CUSTOM_COMPONENTS_KEY, JSON.stringify(next))
    setCustomComponentDialogOpen(false)
    toast.success(t('toolbox.customComponentSaved'))
  }, [customComponentName, customComponents, edges, nodes, t, setCustomComponents, setCustomComponentDialogOpen])

  const deleteCustomComponent = useCallback((id: string) => {
    const next = customComponents.filter(component => component.id !== id)
    setCustomComponents(next)
    if (!next.length) setToolPanel(null)
    localStorage.setItem(CUSTOM_COMPONENTS_KEY, JSON.stringify(next))
  }, [customComponents, setCustomComponents, setToolPanel])

  function updateSelectedChartAppearance(appearance: Partial<CanvasChartAppearance>) {
    if (!selectedChartNode) return
    pushHistory()
    setNodes(current => current.map(node => (
      node.id === selectedChartNode.id
        ? {
            ...node,
            data: {
              ...node.data,
              chartAppearance: {
                ...resolveCanvasChartAppearance(node.data.chartAppearance),
                ...appearance,
              },
            },
          }
        : node
    )))
  }

  function updateSelectedFreehandColor(color: string) {
    if (selectedFreehandNodes.length === 0) return
    pushHistory()
    setNodes(current => current.map(node => (
      node.selected && node.type === 'freehand'
        ? { ...node, data: { ...node.data, color } }
        : node
    )))
  }

  const updateSelectedNodeLayer = useCallback((action: 'front' | 'forward' | 'backward' | 'back') => {
    if (selectedNodeCount === 0) return
    pushHistory()
    setNodes(current => {
      const originalIndex = new Map(current.map((node, index) => [node.id, index]))
      const ordered = [...current].sort((left, right) => {
        const layerDifference = (left.zIndex ?? 0) - (right.zIndex ?? 0)
        return layerDifference || (originalIndex.get(left.id) ?? 0) - (originalIndex.get(right.id) ?? 0)
      })
      const selectedIds = new Set(ordered.filter(node => node.selected).map(node => node.id))

      if (action === 'front' || action === 'back') {
        const selected = ordered.filter(node => selectedIds.has(node.id))
        const unselected = ordered.filter(node => !selectedIds.has(node.id))
        ordered.splice(0, ordered.length, ...(action === 'front'
          ? [...unselected, ...selected]
          : [...selected, ...unselected]))
      } else if (action === 'forward') {
        for (let index = ordered.length - 2; index >= 0; index -= 1) {
          if (selectedIds.has(ordered[index].id) && !selectedIds.has(ordered[index + 1].id)) {
            ;[ordered[index], ordered[index + 1]] = [ordered[index + 1], ordered[index]]
          }
        }
      } else {
        for (let index = 1; index < ordered.length; index += 1) {
          if (selectedIds.has(ordered[index].id) && !selectedIds.has(ordered[index - 1].id)) {
            ;[ordered[index], ordered[index - 1]] = [ordered[index - 1], ordered[index]]
          }
        }
      }

      const layerById = new Map(ordered.map((node, index) => [node.id, index]))
      return current.map(node => ({ ...node, zIndex: layerById.get(node.id) ?? 0 }))
    })
  }, [pushHistory, selectedNodeCount, setNodes])

  function updateSelectedFreehandWidth(size: number) {
    if (selectedFreehandNodes.length === 0) return
    setNodes(current => current.map(node => {
      if (!node.selected || node.type !== 'freehand') return node
      if (!Array.isArray(node.data.points) || node.data.points.length === 0) {
        return {
          ...node,
          data: {
            ...node.data,
            pathStrokeWidth: node.data.pathStrokeWidth ?? node.data.strokeWidth ?? (
              node.data.drawingTool === 'highlighter' ? HIGHLIGHTER_STYLE.size : PEN_STYLE.size
            ),
            strokeWidth: size,
          },
        }
      }
      const baseStyle = node.data.drawingTool === 'highlighter' ? HIGHLIGHTER_STYLE : PEN_STYLE
      const geometry = createFreehandGeometry(node.data.points, { ...baseStyle, size })
      if (!geometry) return node
      return {
        ...node,
        position: { x: geometry.x, y: geometry.y },
        width: geometry.width,
        height: geometry.height,
        style: {
          ...node.style,
          width: geometry.width,
          height: geometry.height,
        },
        data: {
          ...node.data,
          path: geometry.path,
          width: geometry.width,
          height: geometry.height,
          strokeWidth: size,
          pathStrokeWidth: undefined,
        },
      }
    }))
  }

  if (useInputsChanged([selectedFreehandWidth, selectedOnlyFreehand], true)) {
    if (selectedOnlyFreehand) setSelectedStrokeWidth(selectedFreehandWidth)
  }

  useEffect(() => {
    freehandWidthHistoryRef.current = false
  }, [selectedFreehandIds])

  if (useInputsChanged([selectedBoxNode?.data.borderWidth, selectedBoxNode?.id], true)) {
    setSelectedNodeBorderWidth(selectedBoxNode?.data.borderWidth || 1)
  }

  const layoutNodes = useCallback(async (recordHistory = true) => {
    if (nodes.length === 0) return
    if (recordHistory) pushHistory()
    const layoutDirection = document?.settings.layoutDirection === 'LR' ? 'RIGHT' : 'DOWN'
    const layoutOptions = {
      'elk.algorithm': 'layered',
      'elk.direction': layoutDirection,
      'elk.spacing.nodeNode': '48',
      'elk.layered.spacing.nodeNodeBetweenLayers': '72',
    }
    const getLayoutSize = (node: FlowCanvasNode) => ({
      width: node.type === 'group'
        ? node.width || node.measured?.width || 360
        : node.measured?.width || node.width || (node.type === 'chart' ? 520 : 180),
      height: node.type === 'group'
        ? node.height || node.measured?.height || 240
        : node.measured?.height || node.height || (node.type === 'chart' ? 340 : 72),
    })
    const arrangedById = new Map(nodes.map(node => [node.id, structuredClone(node)]))
    const groupByChildId = new Map<string, string>()
    for (const group of nodes.filter(node => node.type === 'group')) {
      if (!Array.isArray(group.data.childIds)) continue
      for (const childId of group.data.childIds) {
        if (
          typeof childId === 'string'
          && childId !== group.id
          && arrangedById.has(childId)
          && !groupByChildId.has(childId)
        ) {
          groupByChildId.set(childId, group.id)
        }
      }
    }

    for (const originalGroup of nodes.filter(node => node.type === 'group')) {
      const group = arrangedById.get(originalGroup.id)
      if (!group || !Array.isArray(group.data.childIds)) continue
      const childIds = new Set(group.data.childIds.filter((id): id is string => (
        typeof id === 'string' && arrangedById.has(id)
      )))
      const children = [...childIds]
        .map(id => arrangedById.get(id))
        .filter((node): node is FlowCanvasNode => Boolean(node))
      if (children.length === 0) continue
      const innerGraph = await elk.layout<ElkNode>({
        id: `group-${group.id}`,
        layoutOptions,
        children: children.map(node => ({ id: node.id, ...getLayoutSize(node) })),
        edges: edges
          .filter(edge => childIds.has(edge.source) && childIds.has(edge.target))
          .map(edge => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
      })
      const innerPositions = new Map((innerGraph.children || []).map(child => [child.id, child]))
      const graphWidth = innerGraph.width || Math.max(...children.map(node => {
        const position = innerPositions.get(node.id)
        return (position?.x || 0) + getLayoutSize(node).width
      }))
      const graphHeight = innerGraph.height || Math.max(...children.map(node => {
        const position = innerPositions.get(node.id)
        return (position?.y || 0) + getLayoutSize(node).height
      }))
      const currentSize = getLayoutSize(group)
      const groupWidth = Math.max(currentSize.width, Math.ceil(graphWidth + 56))
      const groupHeight = Math.max(currentSize.height, Math.ceil(graphHeight + 76))
      const contentX = group.position.x + 28 + Math.max(0, (groupWidth - 56 - graphWidth) / 2)
      const contentY = group.position.y + 48 + Math.max(0, (groupHeight - 76 - graphHeight) / 2)
      arrangedById.set(group.id, { ...group, width: groupWidth, height: groupHeight })
      for (const child of children) {
        const position = innerPositions.get(child.id)
        if (!position) continue
        arrangedById.set(child.id, {
          ...child,
          position: {
            x: contentX + (position.x || 0),
            y: contentY + (position.y || 0),
          },
        })
      }
    }

    const arrangedNodes = nodes.map(node => arrangedById.get(node.id) || node)
    const layoutUnits = arrangedNodes.filter(node => !groupByChildId.has(node.id))
    const layoutUnitIds = new Set(layoutUnits.map(node => node.id))
    const layoutEdgeKeys = new Set<string>()
    const layoutEdges = edges.flatMap(edge => {
      const source = groupByChildId.get(edge.source) || edge.source
      const target = groupByChildId.get(edge.target) || edge.target
      const key = `${source}:${target}`
      if (
        source === target
        || !layoutUnitIds.has(source)
        || !layoutUnitIds.has(target)
        || layoutEdgeKeys.has(key)
      ) return []
      layoutEdgeKeys.add(key)
      return [{ id: edge.id, sources: [source], targets: [target] }]
    })
    const graph = await elk.layout({
      id: 'root',
      layoutOptions,
      children: layoutUnits.map(node => ({ id: node.id, ...getLayoutSize(node) })),
      edges: layoutEdges,
    })
    const positions = new Map((graph.children || []).map(child => [child.id, child]))
    for (const group of layoutUnits.filter(node => node.type === 'group')) {
      const position = positions.get(group.id)
      if (!position) continue
      const offset = {
        x: (position.x || 0) - group.position.x,
        y: (position.y || 0) - group.position.y,
      }
      arrangedById.set(group.id, {
        ...group,
        position: { x: position.x || 0, y: position.y || 0 },
      })
      for (const [childId, groupId] of groupByChildId) {
        if (groupId !== group.id) continue
        const child = arrangedById.get(childId)
        if (!child) continue
        arrangedById.set(childId, {
          ...child,
          position: {
            x: child.position.x + offset.x,
            y: child.position.y + offset.y,
          },
        })
      }
    }
    for (const node of layoutUnits.filter(node => node.type !== 'group')) {
      const position = positions.get(node.id)
      if (!position) continue
      arrangedById.set(node.id, {
        ...node,
        position: { x: position.x || 0, y: position.y || 0 },
      })
    }
    setNodes(current => current.map(node => arrangedById.get(node.id) || node))
    requestAnimationFrame(() => void fitView({ padding: 0.2, duration: 300 }))
  }, [document?.settings.layoutDirection, edges, fitView, nodes, pushHistory, setNodes])

  useEffect(() => {
    const autoLayout = ({ recordHistory = true }: { recordHistory?: boolean }) => {
      if (useCanvasStore.getState().activeCanvasId === canvasId) {
        void layoutNodes(recordHistory)
      }
    }
    emitter.on('canvas-auto-layout', autoLayout)
    return () => emitter.off('canvas-auto-layout', autoLayout)
  }, [canvasId, layoutNodes])

  const renderCanvasImage = useCallback(async (
    format: 'png' | 'svg',
    pixelRatio: number
  ) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const viewport = containerRef.current?.querySelector<HTMLElement>('.react-flow__viewport')
    if (!viewport) throw new Error('Canvas viewport is unavailable')
    const bounds = getNodesBounds(nodes)
    const maxCssDimension = Math.floor(8192 / Math.max(1, pixelRatio))
    const imageWidth = Math.min(maxCssDimension, Math.max(1200, Math.ceil(bounds.width + 240)))
    const imageHeight = Math.min(maxCssDimension, Math.max(800, Math.ceil(bounds.height + 240)))
    const exportViewport = getViewportForBounds(bounds, imageWidth, imageHeight, 0.1, 2, 0.12)
    const backgroundColor = globalThis.document.documentElement.classList.contains('dark') ? '#09090b' : '#ffffff'
    const exportOptions = {
      cacheBust: true,
      width: imageWidth,
      height: imageHeight,
      backgroundColor,
      filter: (node: HTMLElement) => {
        if (!(node instanceof HTMLElement)) return true
        return !node.classList.contains('react-flow__handle')
          && !node.classList.contains('react-flow__resize-control')
      },
      style: {
        width: `${imageWidth}px`,
        height: `${imageHeight}px`,
        transform: `translate(${exportViewport.x}px, ${exportViewport.y}px) scale(${exportViewport.zoom})`,
      },
    }
    const dataUrl = format === 'svg'
      ? await toSvg(viewport, exportOptions)
      : await toPng(viewport, { ...exportOptions, pixelRatio })
    const response = await fetch(dataUrl)
    return new Uint8Array(await response.arrayBuffer())
  }, [getNodesBounds, nodes])

  const exportCanvas = useCallback(async (
    format: 'png' | 'svg',
    pixelRatio: number
  ) => {
    setIsExporting(true)
    try {
      const bytes = await renderCanvasImage(format, pixelRatio)
      const projectTitle = projects.find(project => project.id === canvasId)?.title || t('untitled')
      const safeTitle = projectTitle.replace(/[\\/:*?"<>|]/g, '-').trim() || 'NoteGen-Canvas'
      const extension = format

      const path = await save({
        filters: [{ name: format.toUpperCase(), extensions: [extension] }],
        defaultPath: `${safeTitle}.${extension}`,
      })
      if (!path) return
      await writeFile(path, bytes)
      toast.success(t('exportSuccess'))
    } catch (error) {
      console.error('Failed to export canvas:', error)
      toast.error(t('exportError'))
    } finally {
      setIsExporting(false)
    }
  }, [canvasId, projects, renderCanvasImage, t, setIsExporting])

  const exportCanvasAsRecord = useCallback(async () => {
    setIsExporting(true)
    try {
      const bytes = await renderCanvasImage('png', 2)
      const fileName = `canvas-${crypto.randomUUID()}.png`
      if (!await exists('image', { baseDir: BaseDirectory.AppData })) {
        await mkdir('image', { baseDir: BaseDirectory.AppData, recursive: true })
      }
      await writeFile(`image/${fileName}`, bytes, { baseDir: BaseDirectory.AppData })
      const projectTitle = projects.find(project => project.id === canvasId)?.title || t('untitled')
      const tagId = await getDefaultRecordSaveTagId()
      await insertMark({
        tagId,
        type: 'image',
        url: fileName,
        content: '',
        desc: projectTitle,
      })
      await Promise.all([
        useMarkStore.getState().fetchMarks(),
        useMarkStore.getState().fetchAllMarks(),
      ])
      const sidebar = useSidebarStore.getState()
      if (!sidebar.leftSidebarVisible) {
        await sidebar.toggleLeftSidebar()
      }
      await sidebar.setLeftSidebarTab('notes')
    } catch (error) {
      console.error('Failed to export canvas as an illustration record:', error)
      toast.error(t('footer.exportMenu.recordError'))
    } finally {
      setIsExporting(false)
    }
  }, [canvasId, projects, renderCanvasImage, t, setIsExporting])

  const getCurrentDocument = useCallback((): CanvasDocument => ({
    ...document,
    nodes: serializeNodes(nodes),
    edges: edges.map(serializeEdge),
    viewport: getViewport(),
  }), [document, edges, getViewport, nodes])

  const exportPortableFile = useCallback(async (format: 'canvas' | 'mermaid') => {
    try {
      const project = projects.find(item => item.id === canvasId)
      const title = project?.title || t('untitled')
      const safeTitle = title.replace(/[\\/:*?"<>|]/g, '-').trim() || 'NoteGen-Canvas'
      const path = await save({
        defaultPath: `${safeTitle}.${format === 'canvas' ? 'canvas.json' : 'mmd'}`,
        filters: [{ name: format === 'canvas' ? 'NoteGen Canvas' : 'Mermaid', extensions: format === 'canvas' ? ['json'] : ['mmd'] }],
      })
      if (!path) return
      const currentDocument = getCurrentDocument()
      const content = format === 'canvas'
        ? serializeCanvasProject({ title, canvasType: project?.canvasType || 'blank', document: currentDocument })
        : canvasDocumentToMermaid(currentDocument)
      await writeTextFile(path, content)
      toast.success(t('exportSuccess'))
    } catch (error) {
      console.error('Failed to export canvas source:', error)
      toast.error(t('exportError'))
    }
  }, [canvasId, getCurrentDocument, projects, t])

  const applyImportedContent = useCallback((source: string, isMermaidFile = false) => {
    const nextDocument = !isMermaidFile && source.trimStart().startsWith('{')
      ? parseCanvasProjectFile(source.trim()).document
      : mermaidToCanvasDocument(source)
    pushHistory()
    setNodes(nextDocument.nodes as FlowCanvasNode[])
    setEdges(nextDocument.edges as Edge[])
    updateDocument(canvasId, nextDocument)
    requestAnimationFrame(() => void fitView({ padding: 0.2, duration: 300 }))
    toast.success(t('import.success'))
  }, [canvasId, fitView, pushHistory, setEdges, setNodes, t, updateDocument])

  const importCanvasFile = useCallback(async () => {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: t('import.fileType'), extensions: ['json', 'canvas', 'mmd', 'mermaid'] }],
      })
      if (!path || Array.isArray(path)) return
      applyImportedContent(await readTextFile(path), /\.(mmd|mermaid)$/i.test(path))
    } catch (error) {
      console.error('Failed to import canvas:', error)
      toast.error(t('import.error'), {
        description: error instanceof MermaidCanvasParseError
          ? t(`import.mermaid.${error.reason}`, { line: error.lineNumber ?? '' })
          : undefined,
      })
    }
  }, [applyImportedContent, t])

  const importCanvasContent = useCallback(() => {
    try {
      applyImportedContent(importContentDraft)
      setImportContentOpen(false)
      setImportContentDraft('')
    } catch (error) {
      console.error('Failed to import canvas content:', error)
      toast.error(t('import.error'), {
        description: error instanceof MermaidCanvasParseError
          ? t(`import.mermaid.${error.reason}`, { line: error.lineNumber ?? '' })
          : undefined,
      })
    }
  }, [applyImportedContent, importContentDraft, t, setImportContentOpen, setImportContentDraft])

  const drawOverlayEnabled = tool === 'pen' || tool === 'highlighter' || tool === 'eraser'

  const eraseAtPoint = useCallback((point: { x: number; y: number }) => {
    const ids = erasingIdsRef.current
    const previous = ids.size
    for (const node of nodes) {
      if (node.data.locked || node.type !== 'freehand' || ids.has(node.id)) continue
      const width = node.measured?.width || node.width || node.data.width || 0
      const height = node.measured?.height || node.height || node.data.height || 0
      if (point.x >= node.position.x - 8 && point.x <= node.position.x + width + 8
        && point.y >= node.position.y - 8 && point.y <= node.position.y + height + 8) ids.add(node.id)
    }
    if (previous !== ids.size) setErasures(new Set(ids))
  }, [nodes, setErasures])

  const handleDrawingPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!drawOverlayEnabled || !event.isPrimary) return
    inkPointer.current = event.pointerId
    beginCanvasLocalInteraction(canvasId, 'drawing')
    event.currentTarget.setPointerCapture(event.pointerId)
    erasingIdsRef.current.clear()
    const bounds = event.currentTarget.getBoundingClientRect()
    const localPoint = { x: event.clientX - bounds.left, y: event.clientY - bounds.top, pressure: event.pressure || 0.5 }
    const flowPoint = screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const point = { ...flowPoint, pressure: event.pressure || 0.5 }
    if (tool === 'eraser') eraseAtPoint(flowPoint)
    setDrawingPoints([localPoint])
    drawingFlowPointsRef.current = [point]
  }, [canvasId, drawOverlayEnabled, eraseAtPoint, screenToFlowPosition, tool, setDrawingPoints])

  const handleDrawingPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (inkPointer.current !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const pressure = event.pressure || 0.5
    const localPoint = { x: event.clientX - bounds.left, y: event.clientY - bounds.top, pressure }
    const flowPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const flowPoint = { ...flowPosition, pressure }

    if (tool === 'eraser') {
      eraseAtPoint(flowPoint)
      return
    }

    const nextLocalPoints = [...drawingPoints, localPoint]
    drawingFlowPointsRef.current = [...drawingFlowPointsRef.current, flowPoint]
    setDrawingPoints(nextLocalPoints)
    const outline = getFreehandOutline(nextLocalPoints, activeBrushStyle)
    setPreviewPath(getSvgPathFromStroke(outline))
  }, [activeBrushStyle, drawingPoints, eraseAtPoint, screenToFlowPosition, tool, setDrawingPoints, setPreviewPath])

  const handleDrawingPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (inkPointer.current !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    inkPointer.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    if (tool === 'eraser') {
      const removed = new Set(erasingIdsRef.current)
      if (removed.size) {
        pushHistory()
        setNodes(current => current.filter(node => node.data.locked || !removed.has(node.id)))
        setEdges(current => current.filter(edge => !removed.has(edge.source) && !removed.has(edge.target)))
      }
      setErasures(null)
    } else if (drawingFlowPointsRef.current.length > 0) {
      const completedPoints = drawingFlowPointsRef.current.map(point => ({ ...point }))
      const geometry = createFreehandGeometry(completedPoints, activeBrushStyle)
      if (geometry) {
        const drawingTool: 'pen' | 'highlighter' = tool === 'highlighter' ? 'highlighter' : 'pen'
        pushHistory()
        setNodes(current => [...current, {
          id: crypto.randomUUID(),
          type: 'freehand',
          position: { x: geometry.x, y: geometry.y },
          width: geometry.width,
          height: geometry.height,
          connectable: false,
          data: {
            points: completedPoints,
            path: geometry.path,
            width: geometry.width,
            height: geometry.height,
            color: activeBrushColor,
            opacity: tool === 'highlighter' ? 0.28 : 1,
            strokeWidth: activeBrushStyle.size,
            drawingTool,
          },
        }])
      }
    }
    setDrawingPoints([])
    drawingFlowPointsRef.current = []
    setPreviewPath('')
    endCanvasLocalInteraction(canvasId, 'drawing')
  }, [activeBrushColor, activeBrushStyle, canvasId, pushHistory, setEdges, setNodes, tool, setDrawingPoints, setErasures, setPreviewPath])

  const persistViewport = useCallback((viewport: CanvasDocument['viewport']) => {
    if (!document || suppressViewportPersistRef.current || !isFiniteCanvasViewport(viewport)) return
    const currentViewport = pendingDocumentRef.current?.viewport ?? lastStoreDocumentRef.current?.viewport ?? document.viewport
    if (
      currentViewport.x === viewport.x
      && currentViewport.y === viewport.y
      && currentViewport.zoom === viewport.zoom
    ) return
    if (pendingDocumentTimerRef.current) clearTimeout(pendingDocumentTimerRef.current)
    pendingDocumentTimerRef.current = null
    const nextDocument: CanvasDocument = {
      ...(pendingDocumentRef.current || document),
      nodes: serializeNodes(nodes),
      edges: edges.map(serializeEdge),
      viewport,
    }
    pendingDocumentRef.current = null
    lastStoreDocumentRef.current = nextDocument
    updateDocument(canvasId, nextDocument)
  }, [canvasId, document, edges, nodes, updateDocument])

  function cancelInk() {
    if (inkPointer.current === null) return
    inkPointer.current = null
    setErasures(null)
    drawingFlowPointsRef.current = []
    setDrawingPoints([])
    setPreviewPath('')
    endCanvasLocalInteraction(canvasId, 'drawing')
  }

  function clearMobileSelection() {
    lastTap.current = { id: '', time: 0 }
    setMulti(false)
    setMobileInspectorOpen(false)
    setWireSource(null)
    setNodes(current => current.map(node => node.selected ? { ...node, selected: false } : node))
    setEdges(current => current.map(edge => edge.selected ? { ...edge, selected: false } : edge))
  }

  function dismissMobileAction() {
    if (wireSource) setWireSource(null)
    else if (mobileInspectorOpen) setMobileInspectorOpen(false)
    else if (tool !== 'select') setTool('select')
    else clearMobileSelection()
  }

  function selectCanvasTool(next: CanvasTool) {
    if (mobile) {
      cancelInk()
      clearMobileSelection()
      setBrushOpen(next === tool ? !brushOpen : false)
    } else {
      containerRef.current?.focus({ preventScroll: true })
      setBrushOpen(next === tool ? !brushOpen : true)
    }
    setTool(next)
  }

  const singleNode = selectedCount === 1 ? nodes.find(node => node.selected) : undefined
  const singleEdge = selectedCount === 1 ? edges.find(edge => edge.selected) : undefined
  const wireNode = wireSource ? nodes.find(node => node.id === wireSource && canWire(node)) : undefined
  if (wireSource && !wireNode) setWireSource(null)

  function editNode(node: FlowCanvasNode) {
    if (node.data.locked) return
    if (node.type === 'chart' && node.data.chartStatus !== 'loading') {
      setEditingChartNodeId(node.id)
      setChartEditorOpen(true)
    } else if (canEditLabel(node)) {
      setLabelDraft({ kind: 'node', id: node.id, original: node.data.label ?? '' })
    }
  }

  function saveMobileLabel(value: string) {
    if (!labelDraft || previewSnapshot) return false
    const { id, kind, original } = labelDraft
    if (value !== original) {
      if (kind === 'node') {
        const node = nodes.find(item => item.id === id)
        if (!node || !canEditLabel(node) || (node.data.label ?? '') !== original) return false
        pushHistory()
        setNodes(current => current.map(item => item.id === id
          ? { ...item, data: { ...item.data, label: value } } : item))
      } else {
        const edge = edges.find(item => item.id === id)
        if (!edge || (edge.label ?? '') !== original) return false
        pushHistory()
        setEdges(current => current.map(item => item.id === id ? { ...item, label: value } : item))
      }
      mobileHaptic('success')
    }
    setLabelDraft(null)
    return true
  }

  function tapNode(node: FlowCanvasNode, labelHit: boolean) {
    if (!mobile || previewSnapshot || tool !== 'select') return
    if (wireNode) {
      if (node.id === wireNode.id) { setWireSource(null); return }
      if (!canWire(node)) { toast(t('mobile.invalidTarget')); return }
      const right = node.position.x >= wireNode.position.x + (wireNode.measured?.width ?? wireNode.width ?? 0)
      onConnect({ source: wireNode.id, target: node.id, sourceHandle: right ? 'right' : null, targetHandle: right ? 'left' : null })
      return
    }
    setMobileInspectorOpen(false)
    const now = performance.now()
    if (!multi && lastTap.current.id === node.id && now - lastTap.current.time < 330) {
      lastTap.current = { id: '', time: 0 }
      if (labelHit || !hasLinkedContent(node)) editNode(node)
      return
    }
    lastTap.current = { id: node.id, time: now }
    setNodes(current => current.map(item => {
      if (item.id === node.id) return { ...item, selected: !multi || !item.selected }
      return !multi && item.selected ? { ...item, selected: false } : item
    }))
    if (multi) mobileHaptic('selection')
    else setEdges(current => current.map(edge => edge.selected ? { ...edge, selected: false } : edge))
  }

  function tapPane(event: React.MouseEvent) {
    if (toolPanelOpen) setToolPanel(null)
    if (!mobile || previewSnapshot || tool !== 'select') return
    if (wireNode) {
      setInsertPoint({ x: event.clientX, y: event.clientY, sourceId: wireNode.id })
      return
    }
    if (multi) return
    clearMobileSelection()
  }

  const { offsets, box, changingView } = useMobileCanvasGestures({
    root: containerRef, canvasId, active: mobile && isActive && hasCanvasDocument && !previewSnapshot,
    tool, multi, connecting: !!wireNode, grid: canvasSnapToGrid ? canvasGridGap : 0, nodes,
    onViewport: persistViewport, cancelInk,
    onMove(positions, anchorId) {
      if (!nodes.some(node => node.id === anchorId && !node.data.locked)) return
      pushHistory()
      setNodes(current => current.map(node => {
        const position = positions.get(node.id)
        return position && !node.data.locked ? { ...node, position } : node
      }))
      setMobileInspectorOpen(false)
      mobileHaptic('success')
    },
    onBox(ids) {
      const hits = new Set(ids)
      if (!hits.size) return
      setNodes(current => current.map(node => hits.has(node.id) ? { ...node, selected: true } : node))
      mobileHaptic('selection')
    },
    onHold(id, point) {
      if (id) {
        setMobileInspectorOpen(false)
        setMulti(true)
        setNodes(current => current.map(node => node.id === id ? { ...node, selected: true } : node))
      } else if (!multi) setInsertPoint(point)
    },
  })
  const displayNodes = useMemo(() => {
    if (previewSnapshot) return previewSnapshot.nodes
    const visible = erasures ? nodes.filter(node => !erasures.has(node.id)) : nodes
    if (!offsets) return visible
    return visible.map(node => {
      const position = offsets.get(node.id)
      return position ? { ...node, position } : node
    })
  }, [erasures, nodes, offsets, previewSnapshot])

  const selectionToolsVisible = selectedCount > 0 && tool === 'select' && !previewSnapshot && !toolPanelOpen && !chartEditorOpen
  const showMinimap = isActive && viewportIsFinite && canvasMinimapVisible && nodes.length > 0

  let selectionTools: React.ReactNode = null
  if (document && isActive && viewportIsFinite && !isExporting && selectionToolsVisible && (!mobile || mobileInspectorOpen)) {
    const lockAction: SelectionAction = {
      label: t(selectedNodesAreLocked ? 'selection.unlock' : 'selection.lock'),
      icon: selectedNodesAreLocked ? Unlock : Lock,
      onClick: toggleSelectedNodeLock,
    }
    const moreActions: SelectionAction[] = [
      { label: t('toolbox.saveCustomComponent'), icon: Blocks, onClick: openSaveCustomComponent },
      { label: t('selection.copyStyle'), icon: Paintbrush, onClick: copySelectedNodeStyle, disabled: selectedOnlyFreehand },
      { label: t('selection.pasteStyle'), icon: ClipboardPaste, onClick: pasteSelectedNodeStyle, disabled: selectedOnlyFreehand || !hasStyleClipboard },
    ]
    const editImage = () => {
      setMobileInspectorOpen(false)
      setImageDialog('open')
    }
    const commands: SelectionPanel[] = []
    if (selectedNodeCount >= 2) {
      commands.push({
        label: t('arrange.title'),
        description: t('arrange.description'),
        icon: FolderKanban,
        content: <SelectionCommands actions={[
          { label: t('arrange.alignHorizontal'), icon: AlignCenterHorizontal, onClick: () => alignSelection('horizontal') },
          { label: t('arrange.alignVertical'), icon: AlignCenterVertical, onClick: () => alignSelection('vertical') },
          { label: t('arrange.distributeHorizontal'), icon: AlignHorizontalDistributeCenter, onClick: () => distributeSelection('horizontal'), disabled: selectedNodeCount < 3 },
          { label: t('arrange.distributeVertical'), icon: AlignVerticalDistributeCenter, onClick: () => distributeSelection('vertical'), disabled: selectedNodeCount < 3 },
          { label: t('arrange.group'), icon: FolderKanban, onClick: groupSelection },
        ]} />,
      })
    }
    if (selectedEdgeCount > 0) {
      commands.push({
        label: t('edge.title'),
        description: t('edge.description'),
        icon: Route,
        content: <SelectionCommands actions={[
          { label: t('edge.orthogonal'), icon: CornerDownRight, onClick: () => updateSelectedEdges('smoothstep') },
          { label: t('edge.straight'), icon: MoveUpRight, onClick: () => updateSelectedEdges('straight') },
          { label: t('edge.curve'), icon: Spline, onClick: () => updateSelectedEdges('default') },
          { label: t('edge.editLabel'), icon: Type, onClick: editSelectedEdgeLabel },
        ]} />,
      })
    }

    const styles: SelectionPanel[] = []
    if (selectedOnlyFreehand) {
      styles.push({
        label: t('brush.strokeTitle'),
        icon: Pencil,
        color: brushPanelColor,
        content: <>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{t('brush.color')}</span>
            <label
              className="relative size-8 cursor-pointer overflow-hidden rounded-full border shadow-sm"
              style={{ backgroundColor: brushPanelColor }}
            >
              <Input
                type="color"
                value={brushPanelColor}
                aria-label={t('brush.color')}
                onChange={event => updateSelectedFreehandColor(event.target.value)}
                className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
              />
            </label>
          </div>
          <div className="flex flex-col gap-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('brush.size')}</span>
              <span>{brushPanelWidth}px</span>
            </div>
            <Slider
              min={brushPanelIsHighlighter ? 8 : 1}
              max={brushPanelIsHighlighter ? 64 : 32}
              step={1}
              value={[brushPanelWidth]}
              onValueChange={value => {
                const size = value[0] ?? brushPanelWidth
                if (!freehandWidthHistoryRef.current) {
                  pushHistory()
                  freehandWidthHistoryRef.current = true
                }
                setSelectedStrokeWidth(size)
                updateSelectedFreehandWidth(size)
              }}
              onValueCommit={() => {
                freehandWidthHistoryRef.current = false
              }}
              thumbProps={{ 'aria-label': t('brush.size') }}
            />
          </div>
        </>,
      })
    } else if (selectedChartNode) {
      styles.push({
        label: t('chart.appearance.title'),
        icon: ChartNoAxesCombined,
        content: (
          <FieldGroup className="gap-3">
            <Field orientation="horizontal">
              <FieldLabel htmlFor="canvas-chart-variant">{t('chart.appearance.variant')}</FieldLabel>
              <Select
                value={selectedChartAppearance.variant}
                onValueChange={value => updateSelectedChartAppearance({
                  variant: value as CanvasChartAppearance['variant'],
                })}
              >
                <SelectTrigger id="canvas-chart-variant" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="card">{t('chart.appearance.variants.card')}</SelectItem>
                    <SelectItem value="minimal">{t('chart.appearance.variants.minimal')}</SelectItem>
                    <SelectItem value="transparent">{t('chart.appearance.variants.transparent')}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="canvas-chart-palette">{t('chart.appearance.palette')}</FieldLabel>
              <Select
                value={selectedChartAppearance.palette}
                onValueChange={value => updateSelectedChartAppearance({
                  palette: value as CanvasChartAppearance['palette'],
                })}
              >
                <SelectTrigger id="canvas-chart-palette" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="system">{t('chart.appearance.palettes.system')}</SelectItem>
                    <SelectItem value="cool">{t('chart.appearance.palettes.cool')}</SelectItem>
                    <SelectItem value="warm">{t('chart.appearance.palettes.warm')}</SelectItem>
                    <SelectItem value="monochrome">{t('chart.appearance.palettes.monochrome')}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {([
              ['showTitle', 'showTitle'],
              ['showLegend', 'showLegend'],
              ['showGrid', 'showGrid'],
              ['showXAxis', 'showXAxis'],
              ['showYAxis', 'showYAxis'],
            ] as const).map(([key, label]) => (
              <Field key={key} orientation="horizontal">
                <FieldLabel htmlFor={`canvas-chart-${key}`}>{t(`chart.appearance.${label}`)}</FieldLabel>
                <Switch
                  id={`canvas-chart-${key}`}
                  size="sm"
                  checked={selectedChartAppearance[key]}
                  onCheckedChange={checked => updateSelectedChartAppearance({ [key]: checked })}
                />
              </Field>
            ))}
          </FieldGroup>
        ),
      })
    } else if (styledNodes.length && !selectedChartNodes.length) {
      styles.push({
        label: t('selection.color'),
        icon: Palette,
        color: selectedColor,
        content: (
          <CanvasColorPalette
            label={t('selection.color')}
            colors={['#64748b', '#3b82f6', '#8b5cf6', '#22c55e', '#f59e0b', '#ef4444']}
            value={selectedColor}
            customLabel={t('selection.customColor')}
            customColor={customNodeColor}
            onCustomChange={setCustomNodeColor}
            onChange={updateSelectedNodeColor}
            mobile={mobile}
          />
        ),
      })
      if (selectedBoxNode) {
        styles.push({
          label: t('selection.fill'),
          icon: PaintBucket,
          color: selectedFillColor,
          content: (
            <CanvasColorPalette
              label={t('selection.fill')}
              colors={['#ffffff', '#e2e8f0', '#dbeafe', '#ede9fe', '#dcfce7']}
              value={selectedFillColor}
              customLabel={t('selection.customFill')}
              customColor={customFillColor}
              onCustomChange={setCustomFillColor}
              onChange={fillColor => updateSelectedNodeStyle({ fillColor, fillStyle: undefined })}
              mobile={mobile}
            />
          ),
        }, {
          label: t('selection.border'),
          icon: SquareDashed,
          content: <>
            <div className={cn('flex flex-wrap items-center justify-between gap-2', mobile ? 'text-sm' : 'text-xs')}>
              <span className="text-muted-foreground">{t('selection.border')}</span>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                spacing={0}
                aria-label={t('selection.border')}
                value={selectedBorderStyle}
                onValueChange={value => {
                  if (value === 'solid' || value === 'dashed' || value === 'dotted') {
                    updateSelectedNodeStyle({ borderStyle: value })
                  }
                }}
              >
                {(['solid', 'dashed', 'dotted'] as const).map(style => (
                  <ToggleGroupItem key={style} value={style} title={t(`selection.${style}`)} aria-label={t(`selection.${style}`)}>
                    {mobile ? t(`selection.${style}`) : (
                      <span aria-hidden="true" className="w-5 border-t-2 border-current" style={{ borderTopStyle: style }} />
                    )}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className={cn('flex gap-2', mobile ? 'flex-col text-sm' : 'items-center text-xs')}>
              <div className={cn('flex items-center justify-between', !mobile && 'contents')}>
                <span className="shrink-0 text-muted-foreground">{t('selection.borderWidth')}</span>
                <span className={cn('tabular-nums', !mobile && 'order-last')}>{selectedNodeBorderWidth}px</span>
              </div>
              <Slider
                min={1}
                max={4}
                step={1}
                value={[selectedNodeBorderWidth]}
                onValueChange={value => setSelectedNodeBorderWidth(value[0] ?? 1)}
                onValueCommit={value => updateSelectedNodeStyle({ borderWidth: value[0] ?? 1 })}
                thumbProps={{ 'aria-label': t('selection.borderWidth') }}
              />
            </div>
          </>,
        })
      }
    }

    if (!mobile) {
      const panels = [...styles, ...commands]
      if (selectedNodeCount > 0) {
        panels.push({ label: t('more'), icon: Ellipsis, content: <SelectionCommands actions={moreActions} /> })
      }
      const actions: SelectionAction[] = [
        ...(selectedImage ? [{ label: t('imageGeneration.edit'), icon: Sparkles, onClick: editImage }] : []),
        ...(selectedNodeCount > 0 ? [lockAction, { label: t('contextMenu.duplicate'), icon: CopyPlus, onClick: duplicateSelection }] : []),
        ...(!selectedNodesAreLocked || selectedEdgeCount > 0 ? [{ label: t('contextMenu.delete'), icon: Trash2, onClick: deleteSelection }] : []),
      ]
      const nodeIds = selectedNodes.map(node => node.id)
      selectionTools = (
        <CanvasSelectionBar
          key={JSON.stringify([canvasId, nodeIds, selectedEdges.map(edge => edge.id)])}
          nodeIds={nodeIds}
          count={selectedCount}
          minimap={showMinimap ? MINIMAP_SIZE : undefined}
          panels={panels}
          actions={actions}
        />
      )
    } else {
      selectionTools = (
        <div className="absolute inset-x-3 bottom-2 z-10 mx-auto flex max-h-[min(55%,28rem)] max-w-md flex-col overflow-hidden rounded-xl border bg-background shadow-lg">
          <div className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
            <span className="truncate text-sm font-medium">{t(selectedNodeCount ? 'selection.tools' : 'edge.title')}</span>
            <Button variant="ghost" size="icon-sm" aria-label={t('toolbox.close')} onClick={() => setMobileInspectorOpen(false)}>
              <X data-icon="inline-start" />
            </Button>
          </div>
          <Separator />
          <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
            <div className="grid grid-cols-2 gap-1.5 p-2">
              {selectedImage && (
                <Button variant="outline" size="sm" className="col-span-2" onClick={editImage}>
                  <Sparkles data-icon="inline-start" />{t('imageGeneration.edit')}
                </Button>
              )}
              {selectedNodeCount > 0 && <MobileSelectionActions actions={[lockAction, ...moreActions]} />}
              {commands.map(({ label, description, icon: Icon, content }) => (
                <Popover key={label}>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" className="col-span-2 justify-start">
                      <Icon data-icon="inline-start" />{label}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" side="right" className="w-60">
                    <PopoverHeader>
                      <PopoverTitle>{label}</PopoverTitle>
                      <PopoverDescription>{description}</PopoverDescription>
                    </PopoverHeader>
                    {content}
                  </PopoverContent>
                </Popover>
              ))}
            </div>
            {styles.length > 0 && (
              <>
                <Separator />
                <section className="flex flex-col gap-3 p-3">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {selectedOnlyFreehand || selectedChartNode ? styles[0].label : t('selection.style')}
                  </h3>
                  {styles.map(panel => <Fragment key={panel.label}>{panel.content}</Fragment>)}
                </section>
              </>
            )}
          </ScrollArea>
        </div>
      )
    }
  }

  const showMobileBar = mobile && !previewSnapshot && !chartEditorOpen && !toolPanelOpen && !drawOverlayEnabled
  const canEditNode = singleNode && (canEditLabel(singleNode)
    || (singleNode.type === 'chart' && !singleNode.data.locked && singleNode.data.chartStatus !== 'loading'))

  if (!document) {
    return <div className="flex size-full items-center justify-center text-sm text-muted-foreground">{t('loading')}</div>
  }

  return (
    <div data-canvas-editor ref={containerRef} tabIndex={-1} className="flex size-full min-h-0 flex-col bg-background outline-none">
      <div
        className="relative min-h-0 flex-1 overflow-hidden [container-type:size]"
        onPointerDownCapture={event => {
          if (!isInteractiveCanvasTarget(event.target)) {
            containerRef.current?.focus({ preventScroll: true })
          }
        }}
      >
        <NewTextNodeContext.Provider value={newText}>
          <ContextMenu>
          <ContextMenuTrigger asChild disabled={mobile}>
            <div className={cn('size-full min-h-px min-w-px', mobile && 'pt-14')}
              onContextMenuCapture={event => {
                if (!mobile) return
                event.preventDefault()
                event.stopPropagation()
              }}
              onClickCapture={event => {
                // React Flow resets selection after pane clicks, including taps during wiring.
                if (!mobile || (!multi && !wireNode) || !(event.target instanceof Element)) return
                if (!event.target.matches('.react-flow__pane')) return
                event.stopPropagation()
                tapPane(event)
              }}
              onDoubleClickCapture={event => {
                if (!mobile || !(event.target instanceof Element)) return
                const id = event.target.closest<HTMLElement>('.react-flow__node')?.dataset.id
                const node = nodes.find(item => item.id === id)
                if (!node) return
                if (multi || wireNode || tool !== 'select' || previewSnapshot
                  || (canEditLabel(node) && !hasLinkedContent(node))
                  || event.target.closest('[data-canvas-label]')) event.stopPropagation()
              }}>
              <ReactFlow
        className={cn(
          'notegen-canvas',
          mobile && 'touch-none select-none',
          mobile && (multi || wireNode || tool === 'hand') && 'canvas-simple-touch',
          tool === 'select' && '[&_.react-flow__pane]:!cursor-default',
          tool === 'hand' && '[&_.react-flow__node]:!cursor-grab [&_.react-flow__node:active]:!cursor-grabbing [&_.react-flow__pane]:!cursor-grab [&_.react-flow__pane.dragging]:!cursor-grabbing'
        )}
        connectionRadius={mobile ? 42 : 28}
        connectOnClick={!mobile}
        minZoom={0.25}
        zoomOnDoubleClick={!mobile}
        isValidConnection={mobile ? connection => connection.source !== connection.target
          && [connection.source, connection.target].every(id => nodes.some(node => node.id === id && canWire(node))) : undefined}
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChangeTracked}
        onConnect={onConnect}
        onDragOver={(event) => {
          if (
            event.dataTransfer.types.includes('application/x-notegen-canvas-node')
            || event.dataTransfer.types.includes('application/x-notegen-canvas-component')
            || event.dataTransfer.types.includes(CANVAS_MARK_DRAG_TYPE)
          ) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }
        }}
        onDrop={(event) => {
          const markData = event.dataTransfer.getData(CANVAS_MARK_DRAG_TYPE)
          if (markData) {
            event.preventDefault()
            try {
              const mark = JSON.parse(markData) as Mark
              if (typeof mark.id === 'number' && typeof mark.type === 'string') {
                insertMarkAtScreenPosition(mark, event.clientX, event.clientY)
              }
            } catch (error) {
              console.error('Failed to parse dropped record:', error)
            }
            return
          }
          const nodeType = event.dataTransfer.getData('application/x-notegen-canvas-node')
          if (CANVAS_SHAPE_DEFINITIONS.some(item => item.type === nodeType)) {
            event.preventDefault()
            insertNodeAtScreenPosition(nodeType as InsertableCanvasNodeType, event.clientX, event.clientY, { select: true })
            return
          }
          const componentId = event.dataTransfer.getData('application/x-notegen-canvas-component')
          const component = customComponents.find(item => item.id === componentId)
          if (component) {
            event.preventDefault()
            insertCustomComponentAtScreenPosition(component, event.clientX, event.clientY)
          }
        }}
        onConnectEnd={(event, connectionState) => {
          if (connectionState.isValid || !connectionState.fromNode) return
          const clientX = 'clientX' in event ? event.clientX : event.changedTouches[0]?.clientX
          const clientY = 'clientY' in event ? event.clientY : event.changedTouches[0]?.clientY
          if (clientX === undefined || clientY === undefined) return
          if (mobile) {
            const hit = globalThis.document.elementFromPoint(clientX, clientY)
            if (event.type === 'touchcancel' || !hit?.closest('.react-flow__pane')
              || hit.closest('.react-flow__node, .react-flow__edge') || !nodes.some(node => node.id === connectionState.fromNode?.id && canWire(node))) return
            setInsertPoint({
              sourceId: connectionState.fromNode.id, x: clientX, y: clientY,
              reverse: connectionState.fromHandle?.type === 'target', handleId: connectionState.fromHandle?.id,
            })
            return
          }
          const bounds = containerRef.current?.getBoundingClientRect()
          setPendingConnection({
            left: clientX - (bounds?.left ?? 0),
            top: clientY - (bounds?.top ?? 0),
            sourceId: connectionState.fromNode.id,
            clientX,
            clientY,
          })
        }}
        onNodeContextMenu={(_event, targetNode) => {
          if (!targetNode.selected) {
            setNodes(current => current.map(node => ({ ...node, selected: node.id === targetNode.id })))
            setEdges(current => current.map(edge => ({ ...edge, selected: false })))
          }
          if (mobile) setMobileInspectorOpen(true)
        }}
        onEdgeContextMenu={(_event, targetEdge) => {
          if (!targetEdge.selected) {
            setNodes(current => current.map(node => ({ ...node, selected: false })))
            setEdges(current => current.map(edge => ({ ...edge, selected: edge.id === targetEdge.id })))
          }
          if (mobile) setMobileInspectorOpen(true)
        }}
        onNodeClick={(event, targetNode) => {
          if (toolPanelOpen) setToolPanel(null)
          if (!mobile) return
          if (event.target instanceof Element && event.target.closest('button, a, .react-flow__handle, .react-flow__resize-control')) return
          tapNode(targetNode, event.target instanceof Element && !!event.target.closest('[data-canvas-label]'))
        }}
        onEdgeClick={(_event, targetEdge) => {
          if (!mobile || previewSnapshot || tool !== 'select' || wireNode) return
          if (!multi) setNodes(current => current.map(node => node.selected ? { ...node, selected: false } : node))
          setEdges(current => current.map(edge => edge.id === targetEdge.id
            ? { ...edge, selected: !multi || !edge.selected }
            : !multi && edge.selected ? { ...edge, selected: false } : edge))
          setMobileInspectorOpen(false)
          if (multi) mobileHaptic('selection')
        }}
        onPaneClick={tapPane}
        onEdgeDoubleClick={(_event, targetEdge) => {
          if (mobile) {
            if (!multi && !wireNode && !previewSnapshot) setLabelDraft({
              kind: 'edge', id: targetEdge.id, original: typeof targetEdge.label === 'string' ? targetEdge.label : '',
            })
            return
          }
          setEditingEdgeId(targetEdge.id)
          setEdgeLabelDraft(typeof targetEdge.label === 'string' ? targetEdge.label : '')
          setEdgeEditorOpen(true)
        }}
        onNodeDoubleClick={(_event, targetNode) => {
          if (mobile && (multi || wireNode || targetNode.data.locked || previewSnapshot)) return
          if (targetNode.type !== 'chart' || targetNode.data.chartStatus === 'loading') return
          setEditingChartNodeId(targetNode.id)
          setChartEditorOpen(true)
        }}
        onMoveEnd={(_event, viewport) => {
          if (changingView.current) return
          persistViewport(mobile ? getViewport() : viewport)
        }}
        onNodeDragStart={(_event, node) => {
          beginCanvasLocalInteraction(canvasId, 'drag')
          if (mobile) setMobileInspectorOpen(false)
          pushHistory()
          if (node.type !== 'group' || !Array.isArray(node.data.childIds)) return
          const childIds = new Set(node.data.childIds.filter((id): id is string => typeof id === 'string'))
          groupDragRef.current = {
            groupId: node.id,
            start: { ...node.position },
            children: new Map(nodes.filter(item => childIds.has(item.id) && !item.data.locked).map(item => [item.id, { ...item.position }])),
          }
        }}
        onNodeDrag={(_event, node) => {
          const draggedNodes = node.selected
            ? nodes.filter(item => item.selected).map(item => item.id === node.id ? node : item)
            : [node]
          void updateCanvasDragPresence(canvasId, draggedNodes)
          const drag = groupDragRef.current
          if (!drag || drag.groupId !== node.id) return
          const delta = { x: node.position.x - drag.start.x, y: node.position.y - drag.start.y }
          setNodes(current => current.map(item => {
            const start = drag.children.get(item.id)
            return start ? { ...item, position: { x: start.x + delta.x, y: start.y + delta.y } } : item
          }))
        }}
        onNodeDragStop={() => {
          groupDragRef.current = null
          endCanvasLocalInteraction(canvasId, 'drag')
          void clearCanvasDragPresence(canvasId)
        }}
        deleteKeyCode={null}
        nodesDraggable={!previewSnapshot && tool === 'select'}
        nodesConnectable={!previewSnapshot && tool === 'select' && !multi && !wireNode}
        elementsSelectable={!previewSnapshot && tool === 'select' && !mobile}
        nodeDragThreshold={mobile ? 6 : 1}
        panOnDrag={mobile ? tool === 'select' || tool === 'hand' : tool === 'hand'}
        selectionOnDrag={!mobile && tool === 'select'}
        selectionMode={SelectionMode.Partial}
        snapToGrid={canvasSnapToGrid}
        snapGrid={[canvasGridGap, canvasGridGap]}
        defaultViewport={{
          ...getSafeCanvasViewport(document.viewport, canvasDefaultZoom),
          zoom: mobile && (document.nodes.length || document.viewport.x || document.viewport.y || document.viewport.zoom !== 1)
            ? getSafeCanvasViewport(document.viewport, canvasDefaultZoom).zoom : canvasDefaultZoom,
        }}
        zoomOnScroll={canvasWheelBehavior === 'zoom'}
        zoomOnPinch
        panOnScroll={canvasWheelBehavior === 'pan'}
        onlyRenderVisibleElements={!isExporting && nodes.length >= 150}
        forceColorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
        >
          {isActive && viewportIsFinite && canvasGridVisible && (
            <Background
              variant={canvasGridStyle === 'lines' ? BackgroundVariant.Lines : BackgroundVariant.Dots}
              gap={canvasGridGap}
              size={1}
            />
          )}
          {showMinimap && (
            <MiniMap pannable zoomable {...MINIMAP_SIZE}
              className={cn('overflow-hidden rounded-xl border shadow-sm', mobile && 'hidden md:block')} />
          )}
              </ReactFlow>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuGroup>
              <ContextMenuItem onSelect={selectAll}>
                {t('contextMenu.selectAll')}
                <ContextMenuShortcut>{shortcutModifier}A</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={copySelection}>
                <Copy />
                {t('contextMenu.copy')}
                <ContextMenuShortcut>{shortcutModifier}C</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={!hasClipboard} onSelect={pasteSelection}>
                <ClipboardPaste />
                {t('contextMenu.paste')}
                <ContextMenuShortcut>{shortcutModifier}V</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={duplicateSelection}>
                <CopyPlus />
                {t('contextMenu.duplicate')}
                <ContextMenuShortcut>{shortcutModifier}D</ContextMenuShortcut>
              </ContextMenuItem>
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={() => updateSelectedNodeLayer('front')}>
                {t('layer.front')}
              </ContextMenuItem>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={() => updateSelectedNodeLayer('forward')}>
                {t('layer.forward')}
              </ContextMenuItem>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={() => updateSelectedNodeLayer('backward')}>
                {t('layer.backward')}
              </ContextMenuItem>
              <ContextMenuItem disabled={selectedNodeCount === 0} onSelect={() => updateSelectedNodeLayer('back')}>
                {t('layer.back')}
              </ContextMenuItem>
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem variant="destructive" disabled={selectedCount === 0} onSelect={deleteSelection}>
                <Trash2 />
                {t('contextMenu.delete')}
                <ContextMenuShortcut>⌫</ContextMenuShortcut>
              </ContextMenuItem>
            </ContextMenuGroup>
          </ContextMenuContent>
          </ContextMenu>
        </NewTextNodeContext.Provider>

        {box && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-14 bottom-0">
            <div className="absolute rounded border border-primary bg-primary/10" style={box} />
          </div>
        )}

        {previewSnapshot && (
          <Badge variant="secondary" className="absolute left-1/2 top-16 -translate-x-1/2 shadow-sm">
            {t('aiPreview')}
          </Badge>
        )}

        {!nodes.length && !previewSnapshot && !toolPanelOpen && !chartEditorOpen && tool === 'select' && (
          <div className={cn(
            'pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-4',
            mobile ? 'pt-14' : 'pl-20'
          )}>
            <p className="text-sm font-medium text-muted-foreground">{t('empty.start')}</p>
            <div className="pointer-events-auto flex max-w-full flex-wrap justify-center gap-2">
              <Button variant="outline" onClick={() => addNode('text')}><Type />{t('nodes.text')}</Button>
              <Button variant="outline" onClick={() => {
                setToolPanel('shapes')
                if (!mobile) containerRef.current?.focus({ preventScroll: true })
              }}><Shapes />{t('toolbox.shapes')}</Button>
              <Button onClick={() => setImageDialog('open')}><Sparkles />{t('imageGeneration.title')}</Button>
            </div>
            {!mobile && <p className="text-xs text-muted-foreground">{t('empty.shortcuts')}</p>}
          </div>
        )}

        {imageDialog && (
          <ImageGenerationDialog
            mobile={mobile}
            selection={nodes.filter(node => node.selected && node.type !== 'image').map(node => node.data.label?.trim()).filter(Boolean).join('\n')}
            minimized={imageDialog === 'minimized' || !isActive}
            onMinimize={() => setImageDialog('minimized')}
            onRestore={() => {
              setToolPanel(null)
              setImageDialog('open')
            }}
            onClose={() => setImageDialog(null)}
            source={selectedImage?.data.imagePath}
            canReplace={!!selectedImage && !selectedImage.data.locked}
            onInsert={(records, replace) => Boolean(placeImages(records, false, replace ? selectedImage?.id : undefined))}
          />
        )}

        <CanvasToolsSidebar
          tool={tool}
          customComponents={customComponents}
          chartOpen={chartEditorOpen}
          onToolChange={selectCanvasTool}
          onAddNode={addNode}
          onAddImage={() => void addImageNode()}
          onOpenChart={openChartCreator}
          onCloseChart={() => setChartEditorOpen(false)}
          panel={toolPanel}
          onPanelChange={panel => {
            setToolPanel(panel)
            if (!mobile) containerRef.current?.focus({ preventScroll: true })
          }}
          onGenerateImage={() => setImageDialog('open')}
          onInsertCustomComponent={insertCustomComponent}
          onDeleteCustomComponent={deleteCustomComponent}
          onShapePreferenceChange={setPreferredNodeType}
          mobile={mobile}
        />

        <ChartEditorPanel
          open={chartEditorOpen}
          initialRequest={editingChartRequest}
          availableNotes={availableNotes}
          onOpenChange={setChartEditorOpen}
          onSubmit={saveChartNode}
          mobile={mobile}
        />

        {pendingConnection && (
          <Popover open onOpenChange={open => !open && setPendingConnection(null)}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t('toolbox.connectionShape')}
                className="absolute size-1"
                style={{
                  left: pendingConnection.left,
                  top: pendingConnection.top,
                }}
              />
            </PopoverTrigger>
            <PopoverContent align="start" side="bottom" className="w-72">
              <PopoverHeader>
                <PopoverTitle>{t('toolbox.connectionShape')}</PopoverTitle>
                <PopoverDescription>{t('toolbox.connectionShapeDescription')}</PopoverDescription>
              </PopoverHeader>
              <ScrollArea className="mt-2 h-64">
                <div className="grid grid-cols-2 gap-2 pr-3">
                  {[preferredNodeType, ...CANVAS_SHAPE_DEFINITIONS.map(item => item.type)]
                    .filter((type, index, all) => all.indexOf(type) === index && type !== 'text')
                    .map(type => {
                      const definition = CANVAS_SHAPE_DEFINITIONS.find(item => item.type === type)
                      if (!definition) return null
                      const Icon = definition.icon
                      return (
                        <Button
                          key={type}
                          type="button"
                          variant="outline"
                          className="h-16 flex-col gap-1 font-normal"
                          onClick={() => {
                            insertNodeAtScreenPosition(type, pendingConnection.clientX, pendingConnection.clientY, {
                              sourceId: pendingConnection.sourceId,
                              select: true,
                            })
                            setPreferredNodeType(type)
                            setPendingConnection(null)
                          }}
                        >
                          <Icon data-icon="inline-start" />
                          <span className="max-w-full truncate">{t(`nodes.${definition.labelKey}`)}</span>
                        </Button>
                      )
                    })}
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        )}

        {selectionTools}

        {isDrawingTool && brushOpen && !toolPanelOpen && !chartEditorOpen && (
          <div className={cn(
            'absolute z-10 flex flex-col overflow-hidden rounded-xl border bg-background shadow-lg',
            mobile
              ? 'inset-x-3 bottom-2 mx-auto max-h-[min(55%,28rem)] max-w-md'
              : 'left-[4.25rem] top-3 max-h-[calc(100%-1.5rem)] w-[min(18rem,calc(100%-5.5rem))]'
          )}>
            <div className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
              <span className="text-sm font-medium">
                {t(brushPanelIsHighlighter ? 'brush.highlighterTitle' : 'brush.penTitle')}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('toolbox.close')}
                data-mobile-dismiss={mobile ? '' : undefined}
                onClick={() => {
                  setBrushOpen(false)
                  if (!mobile) containerRef.current?.focus({ preventScroll: true })
                }}
              >
                <X data-icon="inline-start" />
              </Button>
            </div>
            <Separator />
            <div className="flex flex-col gap-3 p-3">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{t('brush.color')}</span>
                <label
                  className="relative size-8 cursor-pointer overflow-hidden rounded-full border shadow-sm"
                  style={{ backgroundColor: brushPanelColor }}
                >
                  <Input
                    type="color"
                    value={brushPanelColor}
                    aria-label={t('brush.color')}
                    onChange={event => {
                      if (brushPanelIsHighlighter) {
                        setHighlighterColor(event.target.value)
                      } else {
                        setPenColor(event.target.value)
                      }
                    }}
                    className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
                  />
                </label>
              </div>
              <div className="flex flex-col gap-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t('brush.size')}</span>
                  <span>{brushPanelWidth}px</span>
                </div>
                <Slider
                  min={brushPanelIsHighlighter ? 8 : 1}
                  max={brushPanelIsHighlighter ? 64 : 32}
                  step={1}
                  value={[brushPanelWidth]}
                  onValueChange={value => {
                    const size = value[0] ?? brushPanelWidth
                    if (brushPanelIsHighlighter) {
                      setHighlighterSize(size)
                    } else {
                      setPenSize(size)
                    }
                  }}
                  aria-label={t('brush.size')}
                />
              </div>
            </div>
          </div>
        )}

        {drawOverlayEnabled && (
          <div
            data-canvas-ink
            data-swipe-back-ignore
            className={cn('absolute inset-0 touch-none', mobile && 'top-14')}
            style={{ cursor: DRAWING_CURSORS[tool as keyof typeof DRAWING_CURSORS] }}
            onPointerDown={handleDrawingPointerDown}
            onPointerMove={handleDrawingPointerMove}
            onPointerUp={handleDrawingPointerUp}
            onPointerCancel={event => { if (event.pointerId === inkPointer.current) cancelInk() }}
          >
            {previewPath && (
              <svg className="pointer-events-none size-full overflow-visible">
                <path d={previewPath} fill={activeBrushColor} fillOpacity={tool === 'highlighter' ? 0.28 : 1} />
              </svg>
            )}
          </div>
        )}
      </div>

      {mobile && drawOverlayEnabled && !toolPanelOpen && !chartEditorOpen && (
        <div role="toolbar" data-swipe-back-ignore className="flex shrink-0 items-center justify-between border-t bg-background px-3 py-1">
          {isDrawingTool && (
            <Button variant="ghost" aria-pressed={brushOpen} onClick={() => setBrushOpen(!brushOpen)}>
              {t(brushPanelIsHighlighter ? 'brush.highlighterTitle' : 'brush.penTitle')}
            </Button>
          )}
          <Button variant="secondary" className="ml-auto" data-mobile-dismiss={brushOpen && isDrawingTool ? undefined : ''}
            onClick={() => selectCanvasTool('select')}>{t('mobile.finishDrawing')}</Button>
        </div>
      )}

      {showMobileBar && (
        <MobileCanvasBar
          count={selectedCount}
          zoom={safeViewportZoom}
          multi={multi}
          connecting={!!wireNode}
          inspector={mobileInspectorOpen}
          hand={tool === 'hand'}
          onHand={() => selectCanvasTool(tool === 'hand' ? 'select' : 'hand')}
          onMulti={() => {
            lastTap.current = { id: '', time: 0 }
            if (tool !== 'select') setTool('select')
            setMobileInspectorOpen(false)
            setMulti(!multi)
            mobileHaptic('selection')
          }}
          onSelectAll={selectAll}
          onClose={dismissMobileAction}
          onStyle={() => setMobileInspectorOpen(!mobileInspectorOpen)}
          onZoom={zoom => {
            const el = containerRef.current?.querySelector('.react-flow')
            if (!el) return
            const { width, height } = el.getBoundingClientRect()
            const view = getViewport()
            const clamped = Math.max(0.25, Math.min(2, zoom))
            const ratio = clamped / view.zoom
            void setViewport({
              x: width / 2 - (width / 2 - view.x) * ratio,
              y: height / 2 - (height / 2 - view.y) * ratio,
              zoom: clamped,
            })
          }}
          onFit={() => void fitView({ padding: 0.18, minZoom: 0.25, maxZoom: 1.5,
            duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200 })}
          onEdit={singleNode && canEditNode ? () => editNode(singleNode) : singleEdge ? editSelectedEdgeLabel : undefined}
          onConnect={singleNode && canWire(singleNode) ? () => {
            setMulti(false)
            setMobileInspectorOpen(false)
            setWireSource(singleNode.id)
            mobileHaptic('pickup')
          } : undefined}
          onDelete={selectedEdgeCount || (selectedNodeCount && !selectedNodesAreLocked) ? deleteSelection : undefined}
          onDuplicate={selectedNodeCount ? duplicateSelection : undefined}
          onCopy={selectedNodeCount ? () => { copySelection(); mobileHaptic('selection') } : undefined}
          onPaste={hasClipboard ? pasteSelection : undefined}
        />
      )}
      {mobile && isActive && labelDraft && (
        <MobileLabelDrawer draft={labelDraft} onClose={() => setLabelDraft(null)} onSave={saveMobileLabel} />
      )}
      {mobile && isActive && insertPoint && (
        <MobileInsertDrawer point={insertPoint} onClose={() => setInsertPoint(null)} onInsert={type => {
          setInsertPoint(null)
          const { sourceId, x, y } = insertPoint
          if (previewSnapshot || (sourceId && !nodes.some(node => node.id === sourceId && canWire(node)))) return
          insertNodeAtScreenPosition(type, x, y, { ...insertPoint, select: true })
          setPreferredNodeType(type)
        }} />
      )}

      {!mobile && (
        <MainStatusBarPortal active={isActive}>
          <CanvasFooter
            showGrid={canvasGridVisible}
            snapToGrid={canvasSnapToGrid}
            zoom={safeViewportZoom}
            onToggleGrid={() => void setCanvasGridVisible(!canvasGridVisible)}
            onToggleSnap={() => void setCanvasSnapToGrid(!canvasSnapToGrid)}
            onZoomChange={zoom => void zoomTo(zoom)}
            onFitView={() => void fitView({ padding: 0.2, duration: 300 })}
            onLayout={() => void layoutNodes()}
            onExport={(format, pixelRatio) => void exportCanvas(format, pixelRatio)}
            onExportRecord={() => void exportCanvasAsRecord()}
            onExportSource={format => void exportPortableFile(format)}
            onImportFile={() => void importCanvasFile()}
            onImportContent={() => setImportContentOpen(true)}
            embedded
          />
        </MainStatusBarPortal>
      )}

      <Dialog open={edgeEditorOpen} onOpenChange={setEdgeEditorOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('edge.editLabel')}</DialogTitle>
            <DialogDescription>{t('edge.labelDescription')}</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={edgeLabelDraft}
            onChange={event => setEdgeLabelDraft(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') saveEdgeLabel() }}
            placeholder={t('edge.labelPrompt')}
          />
          <Button onClick={saveEdgeLabel}>{t('edge.saveLabel')}</Button>
        </DialogContent>
      </Dialog>

      <Dialog open={customComponentDialogOpen} onOpenChange={setCustomComponentDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('toolbox.saveCustomComponent')}</DialogTitle>
            <DialogDescription>{t('toolbox.saveCustomComponentDescription')}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="canvas-custom-component-name">{t('toolbox.customComponentName')}</FieldLabel>
              <Input
                id="canvas-custom-component-name"
                autoFocus
                value={customComponentName}
                onChange={event => setCustomComponentName(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') saveCustomComponent() }}
              />
            </Field>
          </FieldGroup>
          <Button disabled={!customComponentName.trim()} onClick={saveCustomComponent}>
            <Blocks data-icon="inline-start" />
            {t('toolbox.saveCustomComponent')}
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog open={importContentOpen} onOpenChange={setImportContentOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('footer.import.contentTitle')}</DialogTitle>
            <DialogDescription>{t('footer.import.contentDescription')}</DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            value={importContentDraft}
            onChange={event => setImportContentDraft(event.target.value)}
            placeholder={t('footer.import.contentPlaceholder')}
            className="min-h-64 resize-y font-mono text-xs"
          />
          <Button disabled={!importContentDraft.trim()} onClick={importCanvasContent}>
            {t('footer.import.confirm')}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function CanvasEditor(props: CanvasEditorProps) {
  return (
    <ReactFlowProvider>
      <CanvasEditorInner {...props} />
    </ReactFlowProvider>
  )
}
