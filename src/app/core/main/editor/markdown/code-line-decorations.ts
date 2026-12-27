import type { Command, Editor } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Selection } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import type { CodeLineDecoration } from '@/lib/plugins/code-block-contract'
import { getPluginManifestFingerprint } from '@/lib/plugins/internal-types'
import { codeLineProvider, usePluginResources } from '@/lib/plugins/resources'
import { usePluginStore } from '@/stores/plugins'

const lineKey = new PluginKey('codeLineDecorations')
const braced = Symbol('braced')
type Lines = (string | typeof braced | undefined)[]

function activeProvider() {
  const entry = codeLineProvider(usePluginResources.getState())
  if (!entry) return
  const store = usePluginStore.getState()
  const id = entry.plugin.manifest.id
  if (store.isEnabled(id) && store.getWorkspaceState(id)?.enabledFingerprint === getPluginManifestFingerprint(entry.plugin)) return entry
}

function styleId(rule: CodeLineDecoration, value: Lines[number]) {
  return value === braced ? rule.bracedStyle : value
}

// Only consume complete, recognized tokens outside quoted values and titles.
// Keep the original suffix as the source of truth until a range actually changes.
function readRanges(rule: CodeLineDecoration, meta: string, count: number) {
  const lines: Lines = new Array(count).fill(undefined)
  const pattern = /([a-z][a-z0-9-]{0,31})="([^"]*)"|\{([\d,\s-]+)\}|"[^"]*"|'[^']*'|\[[^\]]*\]/g
  let braces: RegExpExecArray | undefined
  let colored: RegExpExecArray | undefined
  for (const match of meta.matchAll(pattern)) {
    const isBraced = match[3] !== undefined
    if (!isBraced && match[1] !== rule.id) continue
    const prefix = meta.slice(0, match.index)
    const suffix = meta.slice(match.index + match[0].length)
    if (isBraced) {
      if (!rule.bracedStyle || braces || !/(?:^|\s|:line-numbers(?:=\d+)?|:no-line-numbers)$/.test(prefix)) continue
    } else if (colored || !/(?:^|\s)$/.test(prefix)) continue
    if (suffix && !/^[\s:\[]/.test(suffix)) continue
    const ranges = (match[2] ?? match[3]).split(',').map((part): { start: number; end: number; color: Lines[number] } | null => {
      const range = /^(\d+)(?:-(\d+))?(?::([a-z][a-z0-9-]*))?$/.exec(part.trim())
      if (!range || (isBraced && range[3])) return null
      const start = Number(range[1])
      const end = Number(range[2] ?? range[1])
      const color = isBraced ? braced : rule.styles.find(style => style.id === range[3])?.id
      return color && start > 0 && end >= start && Number.isSafeInteger(end) ? { start, end, color } : null
    })
    if (ranges.some(range => !range)) continue
    if (isBraced) braces = match
    else colored = match
    // Bound work by the actual block length, even for a range like 1-999999999.
    for (const range of ranges) {
      if (range) lines.fill(range.color, range.start - 1, Math.min(count, range.end))
    }
  }
  return { lines, braces, colored, rule }
}

function writeRanges(meta: string, parsed: ReturnType<typeof readRanges>, lines: Lines) {
  if (lines.length === parsed.lines.length && lines.every((color, i) => color === parsed.lines[i])) return meta
  const braces: string[] = []
  const colored: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const color = lines[i]
    if (!color) continue
    const start = i + 1
    while (lines[i + 1] === color) i++
    const range = start === i + 1 ? String(start) : `${start}-${i + 1}`
    if (color === braced) braces.push(range)
    else colored.push(`${range}:${color}`)
  }
  const tokens = [parsed.braces, parsed.colored].sort((a, b) => (b?.index ?? -1) - (a?.index ?? -1))
  for (const token of tokens) {
    if (!token) continue
    const value = token === parsed.braces
      ? (braces.length ? `{${braces.join(',')}}` : '')
      : (colored.length ? `${parsed.rule.id}="${colored.join(',')}"` : '')
    const prefix = meta.slice(0, token.index)
    meta = (value ? prefix : prefix.trimEnd()) + value + meta.slice(token.index + token[0].length)
  }
  if (!parsed.colored && colored.length) meta += ` ${parsed.rule.id}="${colored.join(',')}"`
  return meta
}

function lineStarts(text: string) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

// The editor, color menu and viewport plugin all read the same immutable node.
const cache = new WeakMap<ProseMirrorNode, { starts: number[]; parsed: ReturnType<typeof readRanges> }>()
function blockRanges(node: ProseMirrorNode, rule: CodeLineDecoration) {
  const cached = cache.get(node)
  if (cached?.parsed.rule === rule) return cached
  const starts = lineStarts(node.textContent)
  const value = { starts, parsed: readRanges(rule, node.attrs.fenceMeta || '', starts.length) }
  cache.set(node, value)
  return value
}

// A single background on the code element spans empty lines and the entire
// scrollable width without adding widgets to the editable text.
export function codeLineBackground(node: ProseMirrorNode, rule: CodeLineDecoration, measure?: (offset: number) => string) {
  const meta: string = node.attrs.fenceMeta
  if (!meta || (!meta.includes('{') && !meta.includes(rule.id + '='))) return ''
  const { starts, parsed: { lines } } = blockRanges(node, rule)
  const boundary = (i: number) => measure
    ? (i === starts.length ? '100%' : measure(starts[i]))
    : `${i}lh`
  const stops: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const color = lines[i]
    if (!color) continue
    const top = boundary(i)
    while (lines[i + 1] === color) i++
    const bottom = boundary(i + 1)
    const style = rule.styles.find(item => item.id === styleId(rule, color))
    if (!style) continue
    const tint = `color-mix(in srgb, ${style.background} var(--code-line-opacity), transparent)`
    stops.push(`transparent ${top}, ${tint} ${top} ${bottom}, transparent ${bottom}`)
  }
  return stops.length ? `linear-gradient(to bottom, ${stops.join(', ')})` : ''
}

function lineAt(starts: number[], offset: number) {
  let lo = 0
  let hi = starts.length
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (starts[mid] <= offset) lo = mid
    else hi = mid
  }
  return lo
}

export function inCodeBlock({ $from, $to }: Selection) {
  return $from.sameParent($to) && $from.parent.type.name === 'codeBlock'
}

export function supportsCodeLines(editor: Editor) {
  return !editor.isDestroyed && !!lineKey.get(editor.state)
}

function selectedLines(selection: Selection, rule: CodeLineDecoration) {
  const { $from, $to } = selection
  const { starts, parsed } = blockRanges($from.parent, rule)
  const first = lineAt(starts, $from.parentOffset)
  // A selection ending at the start of the next line excludes that line.
  const last = lineAt(starts, Math.max($from.parentOffset, $to.parentOffset - 1))
  const meta: string = $from.parent.attrs.fenceMeta || ''
  return { first, last, meta, parsed }
}

export function selectedLineStyle(selection: Selection, rule: CodeLineDecoration) {
  if (!inCodeBlock(selection) || !selection.$from.parent.attrs.fenceMeta) return
  const { first, last, parsed } = selectedLines(selection, rule)
  const id = styleId(rule, parsed.lines[first])
  for (let i = first + 1; i <= last; i++) {
    if (styleId(rule, parsed.lines[i]) !== id) return null
  }
  return rule.styles.find(style => style.id === id)
}

function allMarked({ first, last, parsed }: ReturnType<typeof selectedLines>) {
  for (let i = first; i <= last; i++) {
    if (!parsed.lines[i]) return false
  }
  return true
}

export function selectedLinesMarked(selection: Selection, rule: CodeLineDecoration) {
  return inCodeBlock(selection) && !!selection.$from.parent.attrs.fenceMeta && allMarked(selectedLines(selection, rule))
}

export function setLineStyle(rule: CodeLineDecoration, style: string | null, toggle = false): Command {
  return ({ tr, dispatch, editor }) => {
    if (!editor.isEditable || !lineKey.get(editor.state) || activeProvider()?.codeLines !== rule
      || !inCodeBlock(tr.selection) || (style !== null && !rule.styles.some(item => item.id === style))) return false
    if (dispatch) {
      const selected = selectedLines(tr.selection, rule)
      const { first, last, meta, parsed } = selected
      const clear = !style || (toggle && allMarked(selected))
      const lines = parsed.lines.slice()
      for (let i = first; i <= last; i++) {
        if (!clear && style === rule.bracedStyle && lines[i] === braced) continue
        lines[i] = clear ? undefined : style ?? undefined
      }
      const next = writeRanges(meta, parsed, lines)
      if (next !== meta) tr.setNodeAttribute(tr.selection.$from.before(), 'fenceMeta', next)
    }
    return true
  }
}

export function toggleCodeLineStyle(editor: Editor, buttonRule?: CodeLineDecoration) {
  if (!supportsCodeLines(editor) || !editor.isEditable || editor.view.composing || !inCodeBlock(editor.state.selection)) return false
  const entry = activeProvider()
  const rule = entry?.codeLines
  const setting = entry?.plugin.manifest.contributes.settings?.[0]
  if (!entry || !rule || setting?.type !== 'select') return false
  // Buttons require a selection. Only the optional shortcut can mark the cursor line.
  if (buttonRule ? rule !== buttonRule || editor.state.selection.empty : !rule.shortcut) return false
  const value = usePluginStore.getState().getSetting(entry.plugin.manifest.id, setting.key)
  const style = rule.styles.find(item => item.id === value)?.id ?? setting.default
  return editor.chain().focus(undefined, { scrollIntoView: !buttonRule }).command(setLineStyle(rule, style, true)).run()
}

// Track the original line starts through local text edits. Attribute changes
// share the edit's history event, so undo/redo already carry the correct suffix.
export function codeLineDecorationPlugin() {
  return new Plugin({
    key: lineKey,
    appendTransaction(transactions, oldState, newState) {
      if (!transactions.some(tr => tr.docChanged) || transactions.some(isHistoryTransaction)) return null
      const rule = activeProvider()?.codeLines
      if (!rule) return null
      const mapping = new Mapping()
      const blocks = new Map<number, ProseMirrorNode>()
      for (const tr of transactions) {
        tr.mapping.maps.forEach((map, i) => {
          map.forEach((from, to, newFrom, newTo) => {
            const start = tr.docs[i].resolve(from)
            if (start.parent.type.name !== 'codeBlock' || !start.parent.attrs.fenceMeta || to > start.end()) return
            const after = tr.docs[i + 1] ?? tr.doc
            if (!tr.docs[i].textBetween(from, to).includes('\n')
              && !after.textBetween(newFrom, newTo).includes('\n')) return
            const pos = mapping.invert().map(start.before())
            const node = oldState.doc.nodeAt(pos)
            if (node?.type === start.parent.type) blocks.set(pos, node)
          })
          mapping.appendMap(map)
        })
      }
      const result = newState.tr
      for (const [pos, node] of blocks) {
        const mapped = mapping.mapResult(pos)
        const next = newState.doc.nodeAt(mapped.pos)
        if (mapped.deleted || !next?.sameMarkup(node) || next.content.eq(node.content)) continue
        const meta: string = node.attrs.fenceMeta
        const { starts, parsed } = blockRanges(node, rule)
        if (!parsed.braces && !parsed.colored) continue
        const updated = lineStarts(next.textContent)
        const lines: Lines = new Array(updated.length).fill(undefined)
        parsed.lines.forEach((color, i) => {
          if (!color) return
          const start = mapping.mapResult(pos + 1 + starts[i], 1)
          const end = pos + 1 + (starts[i + 1] === undefined ? node.content.size : starts[i + 1] - 1)
          // Deleting a whole line can include either adjacent newline.
          if ((start.deleted || start.deletedBefore) && mapping.map(end, -1) <= start.pos
            && (start.deletedBefore || mapping.mapResult(end, 1).deleted)) return
          const line = lineAt(updated, start.pos - mapped.pos - 1)
          lines[line] = color
        })
        const suffix = writeRanges(meta, parsed, lines)
        if (suffix !== meta) result.setNodeAttribute(mapped.pos, 'fenceMeta', suffix)
      }
      return result.docChanged ? result : null
    },
  })
}
