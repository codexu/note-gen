'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useState } from 'react'
import type { Editor } from '@tiptap/core'
import { useTranslations } from 'next-intl'
import { TEXT_COLORS, HIGHLIGHT_COLORS } from './color-marks'
import { PluginIcon } from '@/components/plugins/plugin-icon'
import { usePluginEditorCommands } from '@/components/plugins/use-plugin-editor-commands'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { FieldSet, FieldLegend } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import {
  executePluginUserCommand,
  type RegisteredPluginCommand,
} from '@/lib/plugins/command-registry'
import { toast } from '@/hooks/use-toast'

type MobileSheetMode =
  | 'insert'
  | 'format'
  | 'ai'
  | 'ai-write'
  | 'ai-custom'
  | 'mobile-more'
  | 'image-src'
  | 'image-alt'
  | 'table-align'
  | 'table-more'
  | null

interface MobileEditorMoreSheetProps {
  editor?: Editor | null
  pluginsEnabled?: boolean
  open: boolean
  mode: MobileSheetMode
  imageSrc: string
  imageAlt: string
  customAiInstruction: string
  onOpenChange: (open: boolean) => void
  onImageSrcChange: (value: string) => void
  onImageAltChange: (value: string) => void
  onCustomAiInstructionChange: (value: string) => void
  onSubmitImageSrc: () => void
  onSubmitImageAlt: () => void
  onSubmitCustomAiInstruction: () => void
  onAction: (action: string) => void
}

function ActionButton({
  label,
  description,
  onClick,
  destructive = false,
  icon,
  disabled,
}: {
  label: string
  description?: string
  onClick: () => void
  destructive?: boolean
  icon?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={`min-h-11 w-full rounded-lg border px-3 py-3 text-left active:bg-muted ${destructive ? 'border-destructive/30 text-destructive' : 'border-border text-foreground'}`}
      onClick={onClick}
    >
      <span className="flex items-center gap-2 text-sm font-medium">{icon ? <PluginIcon name={icon} className="size-4" /> : null}{label}</span>
      {description ? <span className="mt-1 block text-xs text-muted-foreground">{description}</span> : null}
    </button>
  )
}

// Keep the native long-press menu for selection. Subscribe to plugin changes
// only while this drawer is visible, never on every keystroke in the document.
function MobilePluginActions({ editor, close }: { editor: Editor, close: () => void }) {
  const overflow = usePluginEditorCommands('mobile/writing/overflow', editor)
  const context = usePluginEditorCommands('editor/context', editor)
  const ids = new Set(overflow.map(command => command.id))
  const commands = [...overflow, ...context.filter(command => !ids.has(command.id))]

  function run(command: RegisteredPluginCommand) {
    close()
    const argument = ids.has(command.id) ? undefined : { kind: 'editor', editorKind: 'markdown' } as const
    void executePluginUserCommand(command.id, argument).catch((error) => {
      toast({
        title: command.title,
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    })
  }

  return commands.map(command => (
    <ActionButton
      key={command.id}
      label={command.title}
      description={command.description}
      icon={command.icon}
      disabled={command.disabled}
      onClick={() => run(command)}
    />
  ))
}

export function MobileEditorMoreSheet({
  editor,
  pluginsEnabled = false,
  open,
  mode,
  imageSrc,
  imageAlt,
  customAiInstruction,
  onOpenChange,
  onImageSrcChange,
  onImageAltChange,
  onCustomAiInstructionChange,
  onSubmitImageSrc,
  onSubmitImageAlt,
  onSubmitCustomAiInstruction,
  onAction,
}: MobileEditorMoreSheetProps) {
  const controls = useTranslations('editor.controls')
  const tools = useTranslations('mobile.editorTools')
  const sheet = useTranslations('mobile.editorSheet')
  const [confirmDelete, setConfirmDelete] = useState(false)
  if (useInputsChanged([open, mode, editor])) { setConfirmDelete(false) }
  const colorLabel = useTranslations('editor.bubbleMenu.colors')

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[80vh]" onCloseAutoFocus={event => event.preventDefault()}>
        <DrawerHeader>
          <DrawerTitle>{mode ? sheet(mode) : tools('more')}</DrawerTitle>
        </DrawerHeader>

        <div className="flex shrink-0 flex-col gap-3 px-4 pb-6">
          {mode === 'insert' && (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton label={tools('format-heading-2')} onClick={() => onAction('insert-heading-2')} />
              <ActionButton label={tools('insert-bullet-list')} onClick={() => onAction('insert-bullet-list')} />
              <ActionButton label={tools('insert-ordered-list')} onClick={() => onAction('insert-ordered-list')} />
              <ActionButton label={tools('insert-task-list')} onClick={() => onAction('insert-task-list')} />
              <ActionButton label={tools('insert-blockquote')} onClick={() => onAction('insert-blockquote')} />
              <ActionButton label={tools('insert-code-block')} onClick={() => onAction('insert-code-block')} />
              <ActionButton label={tools('insert-horizontal-rule')} onClick={() => onAction('insert-horizontal-rule')} />
              <ActionButton label={tools('insert-image')} onClick={() => onAction('insert-image')} />
              <ActionButton label={tools('insert-table')} onClick={() => onAction('insert-table')} />
            </div>
          )}

          {mode === 'format' && (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton label={tools('format-paragraph')} onClick={() => onAction('format-paragraph')} />
              <ActionButton label={tools('format-heading-1')} onClick={() => onAction('format-heading-1')} />
              <ActionButton label={tools('format-heading-2')} onClick={() => onAction('format-heading-2')} />
              <ActionButton label={tools('format-heading-3')} onClick={() => onAction('format-heading-3')} />
              <ActionButton label={tools('bold')} onClick={() => onAction('format-bold')} />
              <ActionButton label={tools('italic')} onClick={() => onAction('format-italic')} />
              <ActionButton label={tools('highlight')} onClick={() => onAction('format-highlight')} />
              {(['text-color', 'highlight-color'] as const).map(kind => (
                <FieldSet key={kind} className="col-span-2 gap-2">
                  <FieldLegend>{colorLabel(kind === 'text-color' ? 'text' : 'highlight')}</FieldLegend>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => onAction(`${kind}:clear`)}>{colorLabel('clear')}</Button>
                    {(kind === 'text-color' ? TEXT_COLORS : HIGHLIGHT_COLORS).map((color, index) => (
                      <Button key={color} variant="outline" size="sm" onClick={() => onAction(`${kind}:${color}`)}>
                        <span aria-hidden="true" className="size-4 rounded-sm border" style={{ backgroundColor: color }} />
                        {colorLabel(['red', 'orange', 'yellow', 'green', 'blue', 'purple'][index])}
                      </Button>
                    ))}
                  </div>
                </FieldSet>
              ))}
            </div>
          )}

          {mode === 'ai' && (
            <>
              <ActionButton label={sheet('ai-polish')} onClick={() => onAction('ai-polish')} />
              <ActionButton label={sheet('ai-concise')} onClick={() => onAction('ai-concise')} />
              <ActionButton label={sheet('ai-expand')} onClick={() => onAction('ai-expand')} />
            </>
          )}

          {mode === 'ai-write' && (
            <>
              <ActionButton label={tools('ai-continue')} description={sheet('continueHint')} onClick={() => onAction('ai-continue')} />
              <ActionButton label={tools('ai-generate-section')} description={sheet('sectionHint')} onClick={() => onAction('ai-generate-section')} />
              <ActionButton label={tools('ai-generate-summary')} description={sheet('summaryHint')} onClick={() => onAction('ai-generate-summary')} />
              <Textarea
                aria-label={sheet('ai-custom')}
                value={customAiInstruction}
                onChange={(event) => onCustomAiInstructionChange(event.target.value)}
                placeholder={sheet('prompt')}
                rows={3}
                maxRows={8}
              />
              <Button onClick={onSubmitCustomAiInstruction}>{sheet('run')}</Button>
            </>
          )}

          {mode === 'ai-custom' && (
            <>
              <Textarea
                aria-label={sheet('ai-custom')}
                value={customAiInstruction}
                onChange={(event) => onCustomAiInstructionChange(event.target.value)}
                placeholder={sheet('prompt')}
                rows={3}
                maxRows={8}
              />
              <Button onClick={onSubmitCustomAiInstruction}>{sheet('run')}</Button>
            </>
          )}

          {mode === 'mobile-more' && (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton label={sheet('format')} onClick={() => onAction('open-format-sheet')} />
              <ActionButton label={sheet('search')} onClick={() => onAction('open-search-replace')} />
              <ActionButton label={sheet('outline')} onClick={() => onAction('toggle-outline')} />
              <ActionButton label={tools('insert-inline-math')} onClick={() => onAction('insert-inline-math')} />
              <ActionButton label={tools('insert-block-math')} onClick={() => onAction('insert-block-math')} />
              <ActionButton label={sheet('mermaid')} onClick={() => onAction('insert-mermaid')} />
              {pluginsEnabled && editor && (
                <MobilePluginActions editor={editor} close={() => onOpenChange(false)} />
              )}
            </div>
          )}

          {mode === 'image-src' && (
            <>
              <Input aria-label={sheet('image-src')} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={imageSrc} onChange={(event) => onImageSrcChange(event.target.value)} placeholder={sheet('address')} />
              <Button onClick={onSubmitImageSrc}>{sheet('saveAddress')}</Button>
            </>
          )}

          {mode === 'image-alt' && (
            <>
              <Input aria-label={sheet('image-alt')} value={imageAlt} onChange={(event) => onImageAltChange(event.target.value)} placeholder={sheet('description')} />
              <Button onClick={onSubmitImageAlt}>{sheet('saveDescription')}</Button>
            </>
          )}

          {mode === 'table-align' && (
            <div className="grid grid-cols-3 gap-2">
              <ActionButton label={sheet('left')} onClick={() => onAction('align-left')} />
              <ActionButton label={sheet('center')} onClick={() => onAction('align-center')} />
              <ActionButton label={sheet('right')} onClick={() => onAction('align-right')} />
            </div>
          )}

          {mode === 'table-more' && (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton label={sheet('rowBefore')} onClick={() => onAction('add-row-before')} />
              <ActionButton label={sheet('rowAfter')} onClick={() => onAction('add-row-after')} />
              <ActionButton label={sheet('columnBefore')} onClick={() => onAction('add-column-before')} />
              <ActionButton label={sheet('columnAfter')} onClick={() => onAction('add-column-after')} />
              <ActionButton label={sheet('deleteRow')} onClick={() => onAction('delete-row')} destructive />
              <ActionButton label={sheet('deleteColumn')} onClick={() => onAction('delete-column')} destructive />
              <div className="col-span-2">
                {confirmDelete ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive/5 p-2">
                    <span className="flex-1 text-sm">{controls('deleteTable')}</span>
                    <Button variant="outline" onClick={() => setConfirmDelete(false)}>{controls('cancel')}</Button>
                    <Button variant="destructive" onClick={() => onAction('delete-table')}>{controls('remove')}</Button>
                  </div>
                ) : (
                  <ActionButton label={sheet('deleteTable')} onClick={() => setConfirmDelete(true)} destructive />
                )}
              </div>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

export default MobileEditorMoreSheet
