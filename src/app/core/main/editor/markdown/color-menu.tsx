'use client'

import { useRef } from 'react'
import type { Editor } from '@tiptap/core'
import { useTranslations } from 'next-intl'
import { Baseline, Highlighter, Ban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonTooltip } from '@/components/tooltip-button'
import { Popover as RadixPopover } from 'radix-ui'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { TEXT_COLORS, HIGHLIGHT_COLORS, normalizeTextColor } from './color-marks'

export function ColorMenu({ editor, owner }: { editor: Editor; owner: string }) {
  const t = useTranslations('editor.bubbleMenu.colors')
  const menuLabel = useTranslations('editor.bubbleMenu')
  const names = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const
  const currentColor = normalizeTextColor(editor.getAttributes('textColor').color)
  const highlight = normalizeTextColor(editor.getAttributes('highlight').color)
  const selection = useRef<{ from: number; to: number; doc: Editor['state']['doc'] } | null>(null)
  const restoreFocus = useRef(false)
  const choose = (mark: 'textColor' | 'highlight', color: string) => {
    const saved = selection.current
    if (!saved || editor.isDestroyed || saved.doc !== editor.state.doc) return
    restoreFocus.current = true
    const chain = editor.chain().focus().setTextSelection({ from: saved.from, to: saved.to })
    if (color === 'clear') chain.unsetMark(mark).run()
    else chain.setMark(mark, { color: color === 'default' ? null : color }).run()
  }
  return (
    <Popover onOpenChange={open => {
      if (!open) return
      const { from, to } = editor.state.selection
      selection.current = { from, to, doc: editor.state.doc }
      restoreFocus.current = false
    }}>
      <ButtonTooltip label={t('text') + ' / ' + t('highlight')}>
        <PopoverTrigger asChild>
          <Button type="button" variant={currentColor || editor.isActive('highlight') ? 'secondary' : 'ghost'} size="icon-sm">
            <Baseline style={{ color: currentColor || undefined, backgroundColor: highlight || undefined }} />
          </Button>
        </PopoverTrigger>
      </ButtonTooltip>
      <PopoverContent data-editor-bubble-menu-owner={owner} align="center" collisionPadding={8}
        className="editor-panel w-fit max-w-[calc(100vw-1rem)] gap-3"
        onEscapeKeyDown={() => { restoreFocus.current = true }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (restoreFocus.current && !editor.isDestroyed) editor.view.focus()
        }}>
        {(['textColor', 'highlight'] as const).map(mark => {
          const background = mark === 'highlight'
          const colors = background ? HIGHLIGHT_COLORS : TEXT_COLORS
          const active = background ? highlight : currentColor
          return (
            <div key={mark}>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t(background ? 'highlight' : 'text')}</p>
              <div className="flex flex-wrap gap-1">
                {['clear', ...colors, ...(background ? ['default'] : [])].map((color, index) => {
                  const label = color === 'clear' ? t('clear') : color === 'default' ? menuLabel('highlight') : t(names[index - 1])
                  return (
                    <RadixPopover.Close key={color} asChild>
                      <button type="button" title={label} aria-label={label} onClick={() => choose(mark, color)}
                        aria-pressed={color === (active || (editor.isActive(mark) ? 'default' : 'clear'))}
                        className="grid size-7 place-items-center rounded-md hover:bg-muted aria-pressed:ring-1 aria-pressed:ring-foreground">
                        {color === 'clear' ? <Ban className="size-4" /> : color === 'default' ? <Highlighter className="size-4" /> :
                          <span className="size-5 rounded-md border" style={{ backgroundColor: color }} />}
                      </button>
                    </RadixPopover.Close>
                  )
                })}
              </div>
            </div>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
