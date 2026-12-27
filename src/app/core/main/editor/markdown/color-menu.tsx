'use client'

import { useMemo, useRef } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { useLocale, useTranslations } from 'next-intl'
import { Baseline, Highlighter, Ban, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonTooltip } from '@/components/tooltip-button'
import { Popover as RadixPopover } from 'radix-ui'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { TEXT_COLORS, HIGHLIGHT_COLORS, normalizeTextColor } from './color-marks'
import { inCodeBlock, selectedLinesMarked, selectedLineStyle, setLineStyle, toggleCodeLineStyle } from './code-line-decorations'
import { codeLineProvider, usePluginResources, type RegisteredResources } from '@/lib/plugins/resources'
import { getLoadedPluginMessages, usePluginLocalization } from '@/lib/plugins/localization'
import { resolveManifestText } from '@/lib/plugins/manifest'
import type { CodeLineDecoration } from '@/lib/plugins/code-block-contract'

interface MenuProps { editor: Editor; owner: string }
interface LinePalette { rule: CodeLineDecoration; name: string; labels: string[] }

function useLinePalette(entry?: RegisteredResources) {
  const locale = useLocale()
  const plugins = useMemo(() => entry ? [entry.plugin] : [], [entry])
  usePluginLocalization(plugins, locale)
  const rule = entry?.codeLines
  const setting = entry?.plugin.manifest.contributes.settings?.[0]
  if (!entry || !rule || setting?.type !== 'select') return null
  const messages = getLoadedPluginMessages(entry.plugin.manifest.id, locale)
  const name = resolveManifestText(rule.name, messages) ?? rule.id
  const labels = setting.options.map(option => resolveManifestText(option.label, messages) ?? option.value)
  return { rule, name, labels }
}

export function CodeLineMenu(props: MenuProps) {
  const entry = usePluginResources(codeLineProvider)
  const palette = useLinePalette(entry)
  return palette && <ColorMenu key={entry?.plugin.contentHash} {...props} palette={palette} />
}

export function CodeLineButton({ editor, node, getPos, entry }: {
  editor: Editor
  node: ProseMirrorNode
  getPos: () => number | undefined
  entry: RegisteredResources
}) {
  const palette = useLinePalette(entry)
  const hasSelection = () => {
    if (editor.isDestroyed || !editor.isEditable) return false
    const selection = editor.state.selection
    // Avoid resolving every block's document position on each selection update.
    return !selection.empty && inCodeBlock(selection) && node.eq(selection.$from.parent)
      && selection.$from.before() === getPos()
  }
  const pressed = useEditorState({
    editor,
    selector: () => palette && hasSelection() ? selectedLinesMarked(editor.state.selection, palette.rule) : null,
  })
  if (!palette) return null
  return (
    <button type="button" className="code-line-highlight-button" title={palette.name} aria-label={palette.name} aria-pressed={pressed === true}
      disabled={pressed === null} onMouseDown={event => event.preventDefault()}
      onClick={() => { if (hasSelection()) toggleCodeLineStyle(editor, palette.rule) }}>
      <Highlighter className="size-4" />
    </button>
  )
}

export function ColorMenu({ editor, owner, palette }: MenuProps & { palette?: LinePalette }) {
  const t = useTranslations('editor.bubbleMenu.colors')
  const menuLabel = useTranslations('editor.bubbleMenu')
  const names = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const
  const line = palette && selectedLineStyle(editor.state.selection, palette.rule)
  const marked = palette && selectedLinesMarked(editor.state.selection, palette.rule)
  const label = palette?.name ?? (t('text') + ' / ' + t('highlight'))
  const pickerLabel = palette ? t('highlight') : label
  const marks: ('textColor' | 'highlight')[] = palette ? ['highlight'] : ['textColor', 'highlight']
  const currentColor = normalizeTextColor(editor.getAttributes('textColor').color)
  const highlight = palette ? line?.background
    : normalizeTextColor(editor.getAttributes('highlight').color)
  const selection = useRef<{ from: number; to: number; doc: Editor['state']['doc'] } | null>(null)
  const restoreFocus = useRef(false)
  const choose = (mark: 'textColor' | 'highlight', color: string | null) => {
    const saved = selection.current
    if (!saved || editor.isDestroyed || !editor.isEditable || saved.doc !== editor.state.doc) return
    restoreFocus.current = true
    const chain = editor.chain().focus().setTextSelection({ from: saved.from, to: saved.to })
    if (palette) chain.command(setLineStyle(palette.rule, color)).run()
    else if (color === null) chain.unsetMark(mark).run()
    else chain.setMark(mark, { color: color === 'default' ? null : color }).run()
  }
  return (
    <Popover onOpenChange={open => {
      if (!open) return
      const { anchor, head } = editor.state.selection
      selection.current = { from: anchor, to: head, doc: editor.state.doc }
      restoreFocus.current = false
    }}>
      {palette && (
        <ButtonTooltip label={label}>
          <Button type="button" aria-label={label} aria-pressed={marked} variant={marked ? 'secondary' : 'ghost'} size="icon-sm"
            onMouseDown={event => event.preventDefault()} onClick={() => toggleCodeLineStyle(editor, palette.rule)}>
            <Highlighter style={{ borderBottom: highlight ? `3px solid ${highlight}` : undefined }} />
          </Button>
        </ButtonTooltip>
      )}
      <ButtonTooltip label={pickerLabel}>
        <PopoverTrigger asChild>
          <Button type="button" aria-label={pickerLabel} variant={!palette && (currentColor || editor.isActive('highlight')) ? 'secondary' : 'ghost'}
            size="icon-sm" className={palette ? 'w-5' : undefined}>
            {palette ? <ChevronDown className="size-3.5" />
              : <Baseline style={{ color: currentColor || undefined, backgroundColor: highlight || undefined }} />}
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
        {marks.map(mark => {
          const background = mark === 'highlight'
          const colors = palette
            ? palette.rule.styles.map((style, i) => ({ value: style.id, swatch: style.background, label: palette.labels[i] }))
            : (background ? HIGHLIGHT_COLORS : TEXT_COLORS).map((color, i) => ({ value: color, swatch: color, label: t(names[i]) }))
          const active = palette ? line?.id : background ? highlight : currentColor
          const options = [
            { value: null, label: t('clear'), swatch: null },
            ...colors,
            ...(background && !palette ? [{ value: 'default', label: menuLabel('highlight'), swatch: null }] : []),
          ]
          return (
            <div key={mark}>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{palette ? label : t(background ? 'highlight' : 'text')}</p>
              <div className="flex flex-wrap gap-1">
                {options.map(({ value, label, swatch }) => (
                  <RadixPopover.Close key={value ?? ''} asChild>
                    <button type="button" title={label} aria-label={label} onClick={() => choose(mark, value)}
                      aria-pressed={line !== null && value === (active || (!palette && editor.isActive(mark) ? 'default' : null))}
                      className="grid size-7 place-items-center rounded-md hover:bg-muted aria-pressed:ring-1 aria-pressed:ring-foreground">
                      {swatch ? <span className="size-5 rounded-md border" style={{ backgroundColor: swatch }} />
                        : value === null ? <Ban className="size-4" /> : <Highlighter className="size-4" />}
                    </button>
                  </RadixPopover.Close>
                ))}
              </div>
            </div>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
