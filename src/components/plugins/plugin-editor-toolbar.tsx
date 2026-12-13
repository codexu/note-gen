'use client'

import type { Editor } from '@tiptap/core'
import type { PluginMenuContext, PluginMenuLocation } from '@notegen/plugin-api'
import { Fragment, useId, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonTooltip } from '@/components/tooltip-button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { executePluginUserCommand } from '@/lib/plugins/command-registry'
import { toast } from 'sonner'
import { PluginIcon } from './plugin-icon'
import { usePluginEditorCommands } from './use-plugin-editor-commands'
import { issuePluginEditorTarget } from '@/lib/plugins/editor-targets'
import { cn } from '@/lib/utils'

export function PluginEditorToolbar({ editor, location, owner, target, display = 'toolbar' }: { editor: Editor; location: Extract<PluginMenuLocation, 'editor/selection' | 'editor/toolbar' | 'editor/node-actions' | 'editor/block-actions'>; owner?: string; target?: Pick<PluginMenuContext, 'nodeKind'> & { nodePosition?: number }; display?: 'toolbar' | 'inline' }) {
  const instance = useId()
  const commands = usePluginEditorCommands(location, editor, target)
  const busy = useRef(false)
  const [pending, setPending] = useState(false)
  const t = useTranslations('settings.plugins.ui')
  if (!commands.length) return null
  async function run(id: string) {
    if (busy.current || editor.isDestroyed) return
    const current = commands.find(command => command.id === id)
    if (!current || current.disabled) return
    const document = editor.state.doc
    const selection = editor.state.selection
    busy.current = true; setPending(true)
    // Focus the existing selection; never restore an old selection after an
    // asynchronous command has changed the document.
    editor.view.focus()
    try {
      const targetToken = issuePluginEditorTarget(current.pluginId, editor, target?.nodeKind, target?.nodePosition)
      await executePluginUserCommand(id, { kind: 'editor', editorKind: 'markdown', location, ...(target?.nodeKind ? { nodeKind: target.nodeKind } : {}), targetToken }, () => !editor.isDestroyed && editor.state.doc === document && editor.state.selection.eq(selection) && (target?.nodePosition === undefined || editor.state.doc.nodeAt(target.nodePosition)?.type.name === target.nodeKind))
    }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
    finally { busy.current = false; setPending(false) }
  }
  return <div className={cn('flex items-center gap-0.5', display === 'inline' && 'flex-wrap')} onMouseDown={event => event.preventDefault()}>
    {commands.slice(0, display === 'inline' ? commands.length : 3).map(command => (
      <ButtonTooltip key={command.id} label={command.title}>
        <Button type="button" variant="ghost" size="icon-sm" disabled={pending || command.disabled} onClick={() => void run(command.id)}>
          <PluginIcon name={command.icon} />
        </Button>
      </ButtonTooltip>
    ))}
    {display !== 'inline' && commands.length > 3 ? <DropdownMenu>
      <ButtonTooltip label={t('moreActions')}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm"><MoreHorizontal /></Button>
        </DropdownMenuTrigger>
      </ButtonTooltip>
      <DropdownMenuContent data-plugin-menu-owner={owner ?? instance} onCloseAutoFocus={event => event.preventDefault()}><DropdownMenuGroup>
      {commands.slice(3).map((command, index, items) => <Fragment key={command.id}>{index > 0 && command.group !== items[index - 1].group ? <DropdownMenuSeparator /> : null}<DropdownMenuItem disabled={pending || command.disabled} onSelect={() => void run(command.id)}><PluginIcon name={command.icon} />{command.title}</DropdownMenuItem></Fragment>)}
    </DropdownMenuGroup></DropdownMenuContent></DropdownMenu> : null}
  </div>
}
