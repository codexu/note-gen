'use client'

import Image from 'next/image'
import type { Editor } from '@tiptap/core'
import { useLayoutEffect, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ClipboardCopy,
  CodeXml,
  Copy,
  Eraser,
  GripVertical,
  Pilcrow,
  CornerDownLeft,
  Trash2,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { PluginEditorToolbar } from '@/components/plugins/plugin-editor-toolbar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export type EditorBlockConversionType =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'

const EDITOR_BLOCK_CONVERSION_TYPES = new Set<EditorBlockConversionType>([
  'paragraph',
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'heading5',
  'heading6',
  'bulletList',
  'orderedList',
  'taskList',
])

function isEditorBlockConversionType(value: string): value is EditorBlockConversionType {
  return EDITOR_BLOCK_CONVERSION_TYPES.has(value as EditorBlockConversionType)
}

interface BlockHandleControlsProps {
  editor: Editor
  pluginsEnabled?: boolean
  getActiveType: () => EditorBlockConversionType | null
  canConvert: () => boolean
  getBlockCount: () => number
  canMoveUp: () => boolean
  canMoveDown: () => boolean
  prepareInsertBelow: () => () => void
  onCopyContent: () => void
  onCopyMarkdown: () => void
  onDuplicate: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onClearFormatting: () => void
  onDelete: () => void
  onConvert: (type: EditorBlockConversionType) => void
  onMenuOpenChange: (open: boolean) => void
}

export function BlockHandleControls({
  editor,
  pluginsEnabled = false,
  getActiveType,
  canConvert,
  getBlockCount,
  canMoveUp,
  canMoveDown,
  prepareInsertBelow,
  onCopyContent,
  onCopyMarkdown,
  onDuplicate,
  onMoveUp,
  onMoveDown,
  onClearFormatting,
  onDelete,
  onConvert,
  onMenuOpenChange,
}: BlockHandleControlsProps) {
  const t = useTranslations('editor')
  const tCommon = useTranslations('common')
  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  const onMenuOpenChangeRef = useRef(onMenuOpenChange)
  const afterCloseRef = useRef<(() => void) | null>(null)
  const blockCount = getBlockCount()
  const activeType = getActiveType() ?? undefined
  const conversionDisabled = !canConvert()
  useLayoutEffect(() => {
    onMenuOpenChangeRef.current = onMenuOpenChange
  })

  useEffect(() => () => {
    if (openRef.current) {
      onMenuOpenChangeRef.current(false)
    }
  }, [])

  const updateOpen = (nextOpen: boolean) => {
    if (nextOpen) {
      afterCloseRef.current = null
    }
    openRef.current = nextOpen
    setOpen(nextOpen)
    onMenuOpenChange(nextOpen)
  }

  const runMenuAction = (action: () => void) => {
    afterCloseRef.current = () => editor.view.focus()
    action()
  }

  const handleGripClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Let the browser start a native drag. Open Radix only on click.
    event.preventDefault()
    updateOpen(!openRef.current)
  }

  const handleConvert = (value: string) => {
    if (isEditorBlockConversionType(value)) {
      runMenuAction(() => onConvert(value))
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={updateOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="relative"
          draggable
          data-editor-block-drag-trigger
          aria-label={t('blockHandle.dragOrOpen')}
          title={t('blockHandle.dragOrOpen')}
          onPointerDownCapture={event => event.stopPropagation()}
          onClick={handleGripClick}
        >
          <GripVertical />
          {/* WebKit only starts a Shift-drag over an image or link. Keep
              the button as the drag source and the icon theme-aware. */}
          <Image
            unoptimized
            alt=""
            draggable={false}
            width={24}
            height={32}
            className="absolute -inset-y-1 inset-x-0 h-8 w-full"
            src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='32'/%3E"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={t('blockHandle.controls')}
        align="start"
        collisionPadding={8}
        className="editor-panel w-48"
        onCloseAutoFocus={(event) => {
          const afterClose = afterCloseRef.current
          if (!afterClose) return
          event.preventDefault()
          afterCloseRef.current = null
          if (!editor.isDestroyed) afterClose()
        }}
      >
        {blockCount > 1 && <div className="px-2 py-1 text-xs text-muted-foreground">
          {t('controls.selectedBlocks', { count: blockCount })}
        </div>}
        {pluginsEnabled && blockCount === 1 ? <PluginEditorToolbar editor={editor} location="editor/block-actions" target={{ nodeKind: activeType?.startsWith('heading') ? 'heading' : activeType?.endsWith('List') ? 'list' : 'paragraph' }} /> : null}
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => {
            // Snapshot the block before unlock, then let Radix release focus
            // before the insert menu focuses its search field.
            afterCloseRef.current = prepareInsertBelow()
          }}>
            <CornerDownLeft />
            {t('blockHandle.addBelow')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runMenuAction(onCopyContent)}>
            <ClipboardCopy />
            {t('blockHandle.copyContent')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runMenuAction(onCopyMarkdown)}>
            <CodeXml />
            {t('blockHandle.copyMarkdown')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runMenuAction(onDuplicate)}>
            <Copy />
            {t('blockHandle.duplicate')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={!canMoveUp()} onSelect={() => runMenuAction(onMoveUp)}>
            <ArrowUp />
            {t('blockHandle.moveUp')}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canMoveDown()} onSelect={() => runMenuAction(onMoveDown)}>
            <ArrowDown />
            {t('blockHandle.moveDown')}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              disabled={conversionDisabled}
              className="data-disabled:pointer-events-none data-disabled:opacity-50"
            >
              <Pilcrow />
              {t('blockHandle.turnInto')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent collisionPadding={8} className="editor-panel min-w-44">
              <DropdownMenuGroup>
                <DropdownMenuRadioGroup value={activeType} onValueChange={handleConvert}>
                  <DropdownMenuRadioItem value="paragraph">
                    {t('blockHandle.paragraph')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading1">
                    {t('slashCommand.items.heading1')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading2">
                    {t('slashCommand.items.heading2')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading3">
                    {t('slashCommand.items.heading3')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading4">
                    {t('slashCommand.items.heading4')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading5">
                    {t('slashCommand.items.heading5')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="heading6">
                    {t('slashCommand.items.heading6')}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={activeType} onValueChange={handleConvert}>
                  <DropdownMenuRadioItem value="bulletList">
                    {t('slashCommand.items.bulletList')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="orderedList">
                    {t('slashCommand.items.orderedList')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="taskList">
                    {t('slashCommand.items.taskList')}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem disabled={conversionDisabled} onSelect={() => runMenuAction(onClearFormatting)}>
            <Eraser />
            {t('blockHandle.clearFormatting')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onSelect={() => runMenuAction(onDelete)}>
            <Trash2 />
            {tCommon('delete')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
