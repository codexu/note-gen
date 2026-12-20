import { MarkdownManager } from '@tiptap/markdown'
import { Extension, getExtensionField, type AnyExtension, type MarkdownTokenizer } from '@tiptap/core'
import { ColorHighlight, TextColor } from './color-marks'
import { MarkdownOrderedList } from './markdown-ordered-list'
import { MarkdownTaskList } from './markdown-task-list'
import { Table } from '@tiptap/extension-table'
import Underline from '@tiptap/extension-underline'
import { wikiMetadataTokenizer } from './wiki-metadata-tokenizer'
import { Lexer, Tokenizer, type Marked, type MarkedOptions, type TokensList } from 'marked'
import { createCjkMarkdownLexer } from '@/lib/markdown/cjk-emphasis'

// When typing the second currency symbol, the next amount isn't available yet.
// Keep numeric formulas such as $1+2=3$ and $2x$ valid.
export function looksLikeCurrencySpan(content: string): boolean {
  const amount = /^\d+(?:,\d{3})*(?:\.\d+)?/.exec(content)
  if (!amount) return false

  const rest = content.slice(amount[0].length)
  if (/\s$/.test(rest) || /\s[A-Z]{1,3}$/.test(rest)) return true
  return /^\s*(?:[，。；、：！？\p{Script=Han}]|[,;:]\s|[-–—~]$)/u.test(rest)
}

export const inlineMathTokenizer: MarkdownTokenizer = {
  name: 'inline_math',
  level: 'inline',
  start: src => {
    const dollarIndex = src.indexOf('$')
    const bracketIndex = src.indexOf('\\(')
    if (dollarIndex === -1) return bracketIndex
    if (bracketIndex === -1) return dollarIndex
    return Math.min(dollarIndex, bracketIndex)
  },
  tokenize: src => {
    // Marked otherwise emits an unhandled escape token and Tiptap drops the dollar.
    if (src.startsWith('\\$')) return { type: 'escapedDollar', raw: '\\$' }
    const match = /^(?:\$([^$\n]+?)(?<!\\)\$(?!\d)|\\\(([^\n]+?)\\\))/.exec(src)
    if (!match || (match[1] && looksLikeCurrencySpan(match[1]))) return undefined
    return {
      type: 'inline_math',
      raw: match[0],
      content: match[1] ?? match[2] ?? '',
      // Formula source is opaque to Markdown, including LaTeX's own brackets.
      tokens: [],
    }
  },
}

// Tiptap escapes literal [1] as \[1\]. Marked consults start before
// tokenize, so both paths must leave citation text inside its paragraph.
// Explicit $$ blocks and multiline LaTeX remain unambiguous for numeric math.
const escapedCitation = /^\\\[[ \t]*\d+(?:[ \t]*[,，、;；–—][ \t]*\d+)*[ \t]*\\\]/

export const blockMathTokenizer: MarkdownTokenizer = {
  name: 'block_math',
  level: 'block',
  start: src => {
    const dollarIndex = src.indexOf('$$')
    let bracketIndex = src.indexOf('\\[')
    while (bracketIndex !== -1 && escapedCitation.test(src.slice(bracketIndex))) {
      bracketIndex = src.indexOf('\\[', bracketIndex + 2)
    }
    if (dollarIndex === -1) return bracketIndex
    if (bracketIndex === -1) return dollarIndex
    return Math.min(dollarIndex, bracketIndex)
  },
  tokenize: src => {
    if (escapedCitation.test(src)) return undefined
    const match = /^(?:\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\])/.exec(src)
    if (!match) return undefined
    return {
      type: 'block_math',
      raw: match[0],
      content: (match[1] ?? match[2] ?? '').trim(),
      tokens: [],
    }
  },
}

const mermaidDiagramAliases = [
  ['flowchart', ['flowchart', 'flowchart-v2', 'graph', 'td', 'graph TD', 'graph BT', 'graph LR', 'graph RL']],
  ['sequence', ['sequence', 'sequenceDiagram']],
  ['classDiagram', ['class', 'classDiagram']],
  ['stateDiagram', ['state', 'stateDiagram', 'stateDiagram-v2']],
  ['er', ['er', 'erDiagram']],
  ['gantt', ['gantt']],
  ['pie', ['pie']],
  ['journey', ['journey', 'gitGraph']],
] as const

export function detectMermaidDiagramType(code: string): string {
  const trimmed = code.trimStart()
  const newlineIndex = trimmed.indexOf('\n')
  const firstLine = (newlineIndex === -1 ? trimmed : trimmed.slice(0, newlineIndex))
    .trimEnd()
    .toLowerCase()
  for (const [type, aliases] of mermaidDiagramAliases) {
    if (aliases.some(alias => firstLine.startsWith(alias) || firstLine === alias)) {
      return type
    }
  }
  return 'flowchart'
}

export const mermaidTokenizer: MarkdownTokenizer = {
  name: 'mermaid',
  level: 'block',
  start: src => {
    const match = src.match(/^```mermaid\r?\n/)
    return match ? (match.index ?? -1) : -1
  },
  tokenize: src => {
    const match = /^```mermaid\r?\n([\s\S]*?)\r?\n```/.exec(src)
    if (!match) return undefined
    const code = match[1]
    return {
      type: 'mermaid',
      raw: match[0],
      content: code,
      attrs: { type: detectMermaidDiagramType(code) },
      tokens: [],
    }
  },
}

function requireTokenizer(extension: AnyExtension): MarkdownTokenizer {
  const tokenizer = getExtensionField<MarkdownTokenizer | undefined>(extension, 'markdownTokenizer')
  if (!tokenizer) throw new Error(`Markdown tokenizer is unavailable: ${extension.name}`)
  return tokenizer
}

// Checking the first two lines is sufficient. Avoid splitting the whole
// remaining file for every ordinary paragraph in Tiptap's table tokenizer.
const upstreamTable = requireTokenizer(Table)
function tableStart(source: string) {
  const first = source.indexOf('\n')
  if (first < 0 || !source.slice(0, first).includes('|')) return -1
  const second = source.indexOf('\n', first + 1)
  const separator = source.slice(first + 1, second < 0 ? undefined : second)
  return separator.includes('|') && /^[ \t|:]*-[ \t|:-]*$/.test(separator) ? 0 : -1
}
export const tableTokenizer: MarkdownTokenizer = {
  ...upstreamTable, start: tableStart,
  tokenize(source, tokens, helpers) {
    if (tableStart(source) < 0) return undefined
    return upstreamTable.tokenize(source, tokens, helpers)
  },
}

// Match Tiptap's priority-sorted extension order. Marked tries later registrations first.
const markdownTokenizers: readonly MarkdownTokenizer[] = [
  requireTokenizer(MarkdownOrderedList),
  requireTokenizer(MarkdownTaskList),
  requireTokenizer(ColorHighlight),
  requireTokenizer(TextColor),
  requireTokenizer(Underline),
  tableTokenizer,
  inlineMathTokenizer,
  blockMathTokenizer,
  mermaidTokenizer,
  wikiMetadataTokenizer,
]

export const MARKDOWN_TOKENIZER_NAMES = markdownTokenizers.map(tokenizer => tokenizer.name)

const BARE_TASK_MARKER_AT_END = /(?:^|\n)[ \t]*[-+*][ \t]+\[[ xX]\]$/
const TASK_ITEM_PREFIX = /^[ \t]*[-+*][ \t]+\[[ xX]\][ \t]+/
const PADDED_NESTED_TASK_AT_END = /\n[ \t]+[-+*][ \t]+\[[ xX]\][ \t]+(?:\n[ \t]*)*$/

// In a Marked tokenizer override, false delegates to the existing rule and
// undefined reports no match. Leave token creation and extension precedence to Marked.
function blockMarkerCandidate(source: string): false | undefined {
  if (/^[\s<>*_-]/.test(source)) return false
}

function continuationLineCandidate(source: string): false | undefined {
  const newline = source.indexOf('\n')
  if (newline >= 0 && newline + 1 < source.length && source[newline + 1] !== '\n') return false
}

interface LexRequest {
  source: string
  prepared?: TokensList
  capture: (tokens: TokensList) => void
}

export const lexRequests = new WeakMap<object, LexRequest>()

export function createIsolatedMarkdownLexer(): Marked {
  const isolated = createCjkMarkdownLexer()
  isolated.use({
    tokenizer: {
      // These three blocks need a marker before prose. Tables and Setext
      // headings need a following nonempty line. Avoid running their full
      // regexes over the remaining document when that prerequisite is absent.
      blockquote: blockMarkerCandidate,
      hr: blockMarkerCandidate,
      html: blockMarkerCandidate,
      table: continuationLineCandidate,
      lheading: continuationLineCandidate,
      list(source) {
        const list = Tokenizer.prototype.list.call(this, source)
        if (!list) return undefined

        // Marked strips the separator from the last line of a regular list.
        // Restore it before Tiptap classifies an empty task at that boundary.
        const separator = BARE_TASK_MARKER_AT_END.test(list.raw)
          ? /^[ \t]+/.exec(source.slice(list.raw.length))?.[0]
          : undefined
        const lastItem = list.items.at(-1)
        if (lastItem && separator) {
          list.raw += separator
          lastItem.raw += separator
        }

        const hasNestedEmptyTask = !list.ordered && list.items.some(item =>
          TASK_ITEM_PREFIX.test(item.raw) && PADDED_NESTED_TASK_AT_END.test(item.raw)
        )
        const firstTask = hasNestedEmptyTask ? list.items.findIndex(item => TASK_ITEM_PREFIX.test(item.raw)) : -1
        if (firstTask > 0) {
          // Let the task tokenizer consume the task run directly. Tiptap's
          // fallback splitting trims the nested source, losing empty tasks.
          list.items.splice(firstTask)
          list.raw = list.items.map(item => item.raw).join('')
        } else if (lastItem && separator) {
          const nestedList = lastItem.tokens.at(-1)
          if (nestedList?.type === 'list' && BARE_TASK_MARKER_AT_END.test(nestedList.raw)) {
            const previous = lastItem.tokens.at(-2)
            const hasPreviousTaskList = previous?.type === 'taskList'
            const nestedSource = hasPreviousTaskList ? previous.raw + nestedList.raw : nestedList.raw
            const trailingTokens = this.lexer.blockTokens(nestedSource + separator)
            const tokenCount = hasPreviousTaskList ? 2 : 1
            lastItem.tokens.splice(-tokenCount, tokenCount, ...trailingTokens)
          }
        }

        for (const item of list.items) {
          // Tiptap checks raw text when splitting mixed lists. Escape just its
          // view of a bare marker so the following newline is not a separator.
          item.raw = item.raw.replace(/^[ \t]*[-+*][ \t]+\[[ xX]\](?=\n)/, marker => marker.replace('[', '\\['))
        }
        return list
      },
    },
  })
  // Tiptap creates a new Lexer for every parse. Supply the worker result
  // exactly once and keep its link definitions available to nested parsers.
  isolated.Lexer = class EditorLexer<ParserOutput = string, RendererOutput = string>
    extends Lexer<ParserOutput, RendererOutput> {
    constructor(options?: MarkedOptions<ParserOutput, RendererOutput>) {
      super(options ?? (isolated.defaults as unknown as MarkedOptions<ParserOutput, RendererOutput>))
    }

    override lex(source: string): TokensList {
      const request = lexRequests.get(isolated)
      if (!request || request.source !== source) return super.lex(source)
      lexRequests.delete(isolated)
      const tokens = request.prepared ?? super.lex(source)
      this.tokens.links = tokens.links
      request.capture(tokens)
      return tokens
    }
  }
  return isolated
}

export function createMarkdownLexer(): Marked {
  const isolated = createIsolatedMarkdownLexer()
  // Use the same helper lexers, list continuation rules and priority handling
  // as the main thread without importing DOM-dependent editor components.
  new MarkdownManager({
    marked: isolated as unknown as typeof import('marked').marked,
    extensions: markdownTokenizers.map(markdownTokenizer =>
      Extension.create({ name: markdownTokenizer.name, markdownTokenizer })),
  })
  return isolated
}
