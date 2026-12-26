'use client'

import { useTranslations } from 'next-intl'
import { useRef, useState, type ReactNode } from 'react'
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, MoreHorizontal } from 'lucide-react'
import type { PluginCommandArgument, PluginItemListBlock, PluginUiAction } from '@notegen/plugin-api'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { PluginIcon } from './plugin-icon'
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/enhanced-context-menu'
import { executePluginUserCommand } from '@/lib/plugins/command-registry'
import { cn } from '@/lib/utils'
import { usePluginSettingsLayout } from './plugin-settings-layout'
import { Item as SettingsItem, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { toast } from 'sonner'

type Item = PluginItemListBlock['items'][number]

function HighlightedDescription({ text, highlight }: { text: string; highlight?: string }) {
  if (!highlight) return text
  const expression = new RegExp(highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(expression)) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index))
    parts.push(<mark key={match.index} className="rounded-sm bg-primary/15 px-0.5 font-medium text-foreground">{match[0]}</mark>)
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts.length ? parts : text
}

function ItemRow({ item, block, pending, spacious, run }: {
  item: Item
  block: PluginItemListBlock
  pending: boolean
  spacious: boolean
  run: (command: string, argument: PluginCommandArgument) => Promise<void>
}) {
  const settingsLayout = usePluginSettingsLayout()
  const RowContainer = settingsLayout ? 'div' : 'li'
  const t = useTranslations('settings.plugins.ui')
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: pending || !block.reorderCommand || item.disabled })
  const dragFileRow = Boolean(block.reorderCommand) && item.checked === undefined
  const argument = { generation: block.generation, itemId: item.id }
  const [confirmationGeneration, setConfirmationGeneration] = useState(block.generation)
  const [confirmation, setConfirmation] = useState<PluginUiAction | null>(null)
  const inlineAction = block.inlineActions && !block.reorderCommand ? block.actions?.[0] : undefined
  const compactRow = block.compact && !block.reorderCommand && item.checked === undefined && Boolean(item.icon)
  const quickAction = compactRow && block.actions?.[0]?.iconOnly ? block.actions[0] : undefined
  const menuActions = quickAction ? block.actions?.slice(1) : block.actions
  const descriptionClamp = block.descriptionLines === 3 ? 'line-clamp-3' : block.descriptionLines === 2 ? 'line-clamp-2' : block.descriptionLines === 1 ? 'line-clamp-1' : spacious ? 'line-clamp-none' : 'truncate'
  const invoke = (action: PluginUiAction) => run(action.command, { ...argument, ...(action.argument === undefined ? {} : { argument: action.argument }), actionId: action.id })
  const select = (action: PluginUiAction) => { if (action.confirmation) { setConfirmationGeneration(block.generation); setConfirmation(action) } else void invoke(action) }
  return <RowContainer role={settingsLayout ? 'listitem' : undefined} ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('list-none', isDragging && 'opacity-40')}>
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={!block.actions?.length}>
        {settingsLayout ? <SettingsItem variant="outline" data-disabled={pending || item.disabled}>
          {block.reorderCommand ? <Button ref={setActivatorNodeRef} type="button" variant="ghost" size="icon-sm" {...attributes} {...listeners} aria-label={`${block.reorderLabel}: ${item.label}`} disabled={pending || item.disabled} className="touch-none cursor-grab"><GripVertical /></Button> : null}
          {item.checked !== undefined && block.toggleCommand ? <Checkbox checked={item.checked} aria-label={item.label} disabled={pending || item.disabled} onCheckedChange={checked => void run(block.toggleCommand!, { ...argument, checked: checked === true })} /> : null}
          {item.icon ? <ItemMedia variant="icon"><PluginIcon name={item.icon} /></ItemMedia> : null}
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-none break-words">{block.openCommand ? <button type="button" className="text-left underline-offset-4 hover:underline focus-visible:outline-ring" disabled={pending || item.disabled} onClick={() => !isDragging && block.openCommand && void run(block.openCommand, argument)}>{item.label}</button> : item.label}</ItemTitle>
            {item.description ? <ItemDescription className="line-clamp-none whitespace-pre-wrap break-words">{item.description}</ItemDescription> : null}
            {item.metadata ? <ItemDescription className="line-clamp-none break-words">{item.metadata}</ItemDescription> : null}
          </ItemContent>
          {block.actions?.length ? <ItemActions className="ml-auto">
            <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`${t('moreActions')}: ${item.label}`} disabled={pending || item.disabled}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuGroup>{block.actions.map(action => <DropdownMenuItem key={action.id} disabled={pending || item.disabled || action.disabled} onSelect={() => select(action)}>{action.icon ? <PluginIcon name={action.icon} /> : null}{action.label}</DropdownMenuItem>)}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu>
          </ItemActions> : null}
        </SettingsItem> : inlineAction ? <div className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" disabled={pending || item.disabled || !block.openCommand} onClick={() => block.openCommand && void run(block.openCommand, argument)} title={item.label}
              className="flex h-6 min-w-0 flex-1 items-center rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"><span className="truncate">{item.label}</span></button>
            <Button type="button" variant={inlineAction.variant ?? 'secondary'} size="xs" disabled={pending || item.disabled || inlineAction.disabled} className={cn('shrink-0', (inlineAction.variant ?? 'secondary') === 'secondary' && 'hover:bg-secondary')} onMouseDown={event => event.preventDefault()} onClick={() => select(inlineAction)}>{inlineAction.icon ? <PluginIcon name={inlineAction.icon} data-icon="inline-start" /> : null}{inlineAction.label}</Button>
          </div>
          {item.description ? <button type="button" disabled={pending || item.disabled || !block.openCommand} onClick={() => block.openCommand && void run(block.openCommand, argument)} title={item.description}
            className="w-full rounded-sm text-left text-xs leading-5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"><span className={cn('block overflow-hidden whitespace-pre-wrap break-words', descriptionClamp, block.descriptionLines === 3 ? 'max-h-[3.75rem]' : block.descriptionLines === 2 ? 'max-h-[2.5rem]' : block.descriptionLines === 1 ? 'max-h-[1.25rem]' : '')}><HighlightedDescription text={item.description} highlight={item.descriptionHighlight} /></span></button> : null}
        </div> : <div ref={dragFileRow ? setActivatorNodeRef : undefined}
          {...(dragFileRow ? attributes : { tabIndex: compactRow ? undefined : 0 })} {...(dragFileRow ? listeners : {})}
          aria-label={dragFileRow ? `${block.reorderLabel}: ${item.label}` : undefined}
          className={cn('group relative flex min-h-8 min-w-0 items-center gap-2 rounded-md hover:bg-accent focus-within:bg-accent', spacious ? 'min-h-16 px-3 py-2.5' : block.compact ? 'px-1 py-1' : 'px-1', dragFileRow && 'touch-none select-none',
            compactRow && 'gap-1 rounded-lg px-1.5 py-1.5 transition-colors motion-reduce:transition-none')}>
          {block.reorderCommand && !dragFileRow ? <button ref={setActivatorNodeRef} type="button" {...attributes} {...listeners}
            aria-label={`${block.reorderLabel}: ${item.label}`} disabled={pending || item.disabled}
            className="flex size-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-sm text-muted-foreground opacity-60 outline-none focus-visible:ring-2 focus-visible:ring-ring md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 active:cursor-grabbing disabled:pointer-events-none">
            <GripVertical className="size-3.5" aria-hidden="true" />
          </button> : null}
          {item.checked !== undefined && block.toggleCommand ? <Checkbox checked={item.checked} aria-label={item.label} disabled={pending || item.disabled} onCheckedChange={checked => void run(block.toggleCommand!, { ...argument, checked: checked === true })} /> : null}
          <button type="button" disabled={pending || item.disabled || !block.openCommand} onClick={() => !isDragging && block.openCommand && void run(block.openCommand, argument)} title={item.label}
            className={cn('flex min-h-8 min-w-0 flex-1 gap-2 rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60', spacious ? 'items-start gap-3' : block.compact ? 'items-start py-0.5 pr-2' : 'items-center pr-2',
              compactRow && 'items-center gap-2.5 pr-0 text-[13px]')}>
            {item.icon && compactRow ? (
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground',
                quickAction && 'bg-primary/5 text-foreground')}>
                <PluginIcon name={item.icon} className="size-4" />
              </span>
            ) : item.icon ? <PluginIcon name={item.icon} className={cn('size-4 shrink-0 text-muted-foreground', spacious && 'mt-0.5')} /> : null}
            <span className={cn('min-w-0 flex-1', (spacious || block.compact) && 'flex flex-col gap-0.5')}>
              <span className={cn('block truncate', (spacious || block.compact) && 'font-medium leading-5', spacious && block.actions?.length && 'pr-7')}>{item.label}</span>
              {item.description ? <span className={cn('block whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground', descriptionClamp)} title={item.description}><HighlightedDescription text={item.description} highlight={item.descriptionHighlight} /></span> : null}
              {item.metadata ? <span className="block truncate text-[11px] leading-4 text-muted-foreground" title={item.metadata}>{item.metadata}</span> : null}
            </span>
          </button>
          {quickAction ? (
            <Button type="button" size="icon-sm" variant={quickAction.variant ?? 'outline'}
              title={quickAction.label} aria-label={`${quickAction.label}: ${item.label}`}
              disabled={pending || item.disabled || quickAction.disabled}
              className={cn('shrink-0 rounded-full shadow-none', quickAction.icon === 'check' && 'border-success/30 text-success-foreground hover:bg-success/15 hover:text-success-foreground')}
              onClick={() => select(quickAction)}>
              <PluginIcon name={quickAction.icon} className="size-3.5" />
            </Button>
          ) : null}
          {menuActions?.length && (!dragFileRow || spacious) ? <span className={cn('shrink-0', spacious && 'absolute right-2 top-2')} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon-sm" title={t('moreActions')}
                  aria-label={`${t('moreActions')}: ${item.label}`} disabled={pending || item.disabled}
                  className={compactRow ? 'text-muted-foreground' : 'md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 data-[state=open]:opacity-100'}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end"><DropdownMenuGroup>
                {menuActions.map(action => <DropdownMenuItem key={action.id} disabled={pending || item.disabled || action.disabled} onSelect={() => select(action)}>
                  {action.icon ? <PluginIcon name={action.icon} /> : null}{action.label}
                </DropdownMenuItem>)}
              </DropdownMenuGroup></DropdownMenuContent>
            </DropdownMenu>
          </span> : null}
        </div>}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuGroup>
          {(block.actions ?? []).map(action => <ContextMenuItem key={action.id} disabled={pending || item.disabled || action.disabled} onClick={() => select(action)}>
            {action.icon ? <PluginIcon name={action.icon} /> : null}{action.label}
          </ContextMenuItem>)}
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
    {confirmation?.confirmation && confirmationGeneration === block.generation ? <AlertDialog open onOpenChange={open => { if (!open) setConfirmation(null) }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirmation.confirmation.title}</AlertDialogTitle><AlertDialogDescription>{confirmation.confirmation.description ?? confirmation.confirmation.title}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{confirmation.confirmation.cancelLabel}</AlertDialogCancel><AlertDialogAction onClick={() => void invoke(confirmation)}>{confirmation.confirmation.confirmLabel}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog> : null}
  </RowContainer>
}

export function PluginItemList({ block, scope }: { block: PluginItemListBlock; scope: string }) {
  const settingsLayout = usePluginSettingsLayout()
  const List = settingsLayout ? ItemGroup : 'ul'
  // Sortable note lists keep consistent spacing even when a note has no preview.
  const spacious = !block.compact && block.items.every(item => item.checked === undefined)
    && (Boolean(block.reorderCommand) || block.items.some(item => Boolean(item.description || item.metadata)))
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  const dragGeneration = useRef<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  async function run(command: string, argument: PluginCommandArgument) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    try { await executePluginUserCommand(command, argument) }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
    finally { busy.current = false; setPending(false) }
  }
  function reorder({ active, over }: DragEndEvent) {
    const startedGeneration = dragGeneration.current
    dragGeneration.current = null
    if (!block.reorderCommand || !over || active.id === over.id || busy.current || startedGeneration !== block.generation) return
    const ids = block.items.map(item => item.id), from = ids.indexOf(String(active.id)), to = ids.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    // The plugin publishes a new document only after persistence succeeds.
    void run(block.reorderCommand, { generation: block.generation, itemIds: arrayMove(ids, from, to) })
  }
  return <section aria-label={block.label} aria-busy={pending} className="min-w-0">
    {settingsLayout ? <h3 className="mb-3 text-base font-semibold">{block.label}</h3> : null}
    {block.items.length ? <DndContext id={`${scope}:${block.id}`} sensors={sensors} collisionDetection={closestCenter} onDragStart={() => { dragGeneration.current = block.generation }} onDragCancel={() => { dragGeneration.current = null }} onDragEnd={reorder}>
      <SortableContext items={block.items.map(item => item.id)} strategy={verticalListSortingStrategy}>
        <List aria-label={block.label} className={cn('flex min-w-0 flex-col', settingsLayout ? 'gap-3' : spacious ? 'gap-1 py-1' : 'gap-0.5')}>
          {block.items.map(item => <ItemRow key={item.id} item={item} block={block} pending={pending} spacious={spacious} run={run} />)}
        </List>
      </SortableContext>
    </DndContext> : <p className="px-3 py-8 text-center text-sm text-muted-foreground">{block.emptyText}</p>}
  </section>
}
