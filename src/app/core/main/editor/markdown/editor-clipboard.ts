import { tableTokenizer } from './markdown-tokenizers'
import { renderTableToMarkdown, Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { Extension, type JSONContent, type MarkdownToken } from '@tiptap/core'
import { DOMSerializer, Fragment, Slice, type Node as ProseMirrorNode, type NodeType, type Schema } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { stripUnsupportedMarkdownControlCharacters } from './markdown-paragraph'

function promoteFirstTableRowInMarkdown(node: JSONContent): JSONContent {
  const [firstRow, ...remainingRows] = node.content ?? []
  if (!firstRow?.content?.length) return node

  const hasHeader = firstRow.content.some(cell => cell.type === 'tableHeader')
  if (hasHeader) return node

  return {
    ...node,
    content: [
      {
        ...firstRow,
        content: firstRow.content.map(cell => (
          cell.type === 'tableCell' ? { ...cell, type: 'tableHeader' } : cell
        )),
      },
      ...remainingRows,
    ],
  }
}

const MarkdownTable = Table.extend({
  markdownTokenizer: tableTokenizer,
  parseMarkdown: (token, helpers) => {
    const tableToken = token as {
      header?: Array<{ tokens: MarkdownToken[] }>
      rows?: Array<Array<{ tokens: MarkdownToken[] }>>
      align?: Array<string | null>
    }
    const alignmentForColumn = (index: number) => {
      const alignment = tableToken.align?.[index]
      return alignment === 'left' || alignment === 'center' || alignment === 'right' ? alignment : null
    }
    const rows: JSONContent[] = []

    if (tableToken.header) {
      rows.push(helpers.createNode('tableRow', {}, tableToken.header.map((cell, index) => (
        helpers.createNode('tableHeader', { align: alignmentForColumn(index) }, [
          { type: 'paragraph', content: helpers.parseInline(cell.tokens) },
        ])
      ))))
    }

    tableToken.rows?.forEach(row => {
      rows.push(helpers.createNode('tableRow', {}, row.map((cell, index) => (
        helpers.createNode('tableCell', { align: alignmentForColumn(index) }, [
          { type: 'paragraph', content: helpers.parseInline(cell.tokens) },
        ])
      ))))
    })

    return helpers.createNode('table', undefined, rows)
  },
  renderMarkdown: (node, helpers) => {
    const promotedNode = promoteFirstTableRowInMarkdown(node)
    // Preserve cell breaks before the table renderer collapses whitespace.
    const markdown = renderTableToMarkdown(promotedNode, {
      ...helpers,
      renderChildren: (children, separator) => {
        const single = Array.isArray(children) ? (children.length === 1 ? children[0] : undefined) : children
        if (single?.type === 'paragraph' && !single.content?.length) {
          return ''
        }
        return helpers.renderChildren(children, separator).replace(/ {2}\n|\n/g, '<br>')
      },
    }, { cellLineSeparator: '<br>' })
    const columnCount = Math.max(0, ...(promotedNode.content ?? []).map(row => row.content?.length ?? 0))
    if (columnCount === 0) return markdown

    const alignments = Array.from({ length: columnCount }, (_, columnIndex) => {
      for (const row of promotedNode.content ?? []) {
        const alignment = row.content?.[columnIndex]?.attrs?.align
        if (alignment === 'left' || alignment === 'center' || alignment === 'right') return alignment
      }
      return null
    })
    if (alignments.every(alignment => alignment === null)) return markdown

    const lines = markdown.split('\n')
    lines[2] = `| ${alignments.map(alignment => (
      alignment === 'left' ? ':---' : alignment === 'center' ? ':---:' : alignment === 'right' ? '---:' : '---'
    )).join(' | ')} |`
    return lines.join('\n')
  },
})

// Pipe tables cannot distinguish literal "- text" from a list, or
// preserve multiple paragraphs and merged cells. Emit a standard HTML
// table only for those cases. Use the current editor's schema so that
// node views, resize handles and other editor UI never enter the file.
function requiresHtmlTable(table: JSONContent) {
  return table.content?.some(row => row.content?.some(cell =>
    cell.content?.length !== 1 || cell.content[0].type !== 'paragraph'
    || cell.attrs?.rowspan > 1 || cell.attrs?.colspan > 1
  ))
}

export function createMarkdownTable() {
  let schema: Schema
  return MarkdownTable.extend({
    onBeforeCreate() {
      schema = this.editor.schema
    },
    renderMarkdown(node, helpers, context) {
      if (!requiresHtmlTable(node)) return this.parent?.(node, helpers, context) ?? ''
      const table = document.createElement('table')
      const body = table.createTBody()
      const model = schema.nodeFromJSON(node)
      DOMSerializer.fromSchema(schema).serializeFragment(model.content, { document }, body)
      // A blank line would end a Markdown HTML block, even inside a pre.
      return table.outerHTML.replace(/\r?\n/g, '&#10;')
    },
  })
}

function addTableCellAlignment() {
  return {
    align: {
      default: null,
      parseHTML: (element: HTMLElement) => {
        const value = element.getAttribute('data-align') ?? element.style.textAlign
        return value === 'left' || value === 'center' || value === 'right' ? value : null
      },
      renderHTML: (attributes: { align?: string | null }) => (
        attributes.align === 'left' || attributes.align === 'center' || attributes.align === 'right'
          ? { 'data-align': attributes.align }
          : {}
      ),
    },
  }
}

export const MarkdownTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...addTableCellAlignment() }
  },
})

export const MarkdownTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...addTableCellAlignment() }
  },
})

function normalizePastedTableNode(
  node: ProseMirrorNode,
  tableCellType: NodeType,
  tableHeaderType: NodeType
): ProseMirrorNode {
  if (node.type.name === 'table' && node.childCount > 0) {
    const firstRow = node.firstChild
    const isHeaderlessTable = firstRow
      && firstRow.childCount > 0
      && Array.from({ length: firstRow.childCount }, (_, index) => firstRow.child(index))
        .every(cell => cell.type === tableCellType)

    if (firstRow && isHeaderlessTable) {
      const headerCells = Array.from({ length: firstRow.childCount }, (_, index) => {
        const cell = firstRow.child(index)
        return tableHeaderType.create(cell.attrs, cell.content, cell.marks)
      })
      const rows = [firstRow.copy(Fragment.fromArray(headerCells))]

      for (let index = 1; index < node.childCount; index += 1) {
        rows.push(node.child(index))
      }

      return node.copy(Fragment.fromArray(rows))
    }
  }

  if (node.isLeaf) return node

  const content = normalizePastedTableFragment(node.content, tableCellType, tableHeaderType)
  return content.eq(node.content) ? node : node.copy(content)
}

function normalizePastedTableFragment(
  fragment: Fragment,
  tableCellType: NodeType,
  tableHeaderType: NodeType
): Fragment {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach(node => {
    nodes.push(normalizePastedTableNode(node, tableCellType, tableHeaderType))
  })
  return Fragment.fromArray(nodes)
}

// 自定义扩展：处理粘贴 Markdown 文本
function detectCodeLanguage(text: string) {
  if (!text.includes('\n')) return
  const source = text.trimStart()
  if (/^(?:async )?def [A-Za-z_]\w*\([^\n]*\)\s*:\s*\n[ \t]+/.test(source)) return 'python'
  if (/^(?:pub )?(?:async )?fn \w+\([^\n]*\)[^{\n]*\{/.test(source)) return 'rust'
  if (/^(?:export )?(?:interface|type) \w+[^\n]*\{/.test(source)) return 'typescript'
  if (/^(?:export )?(?:(?:async )?function \w+\([^\n]*\)\s*\{|(?:let|var|const) \w+\s*=)/.test(source)) return 'javascript'
  if (/^#!.*\b(?:bash|sh|zsh)\b/.test(source)) return 'bash'
}

export const PasteMarkdown = Extension.create({
  name: 'pasteMarkdown',

  addProseMirrorPlugins() {
    const { editor } = this
    return [
      new Plugin({
        props: {
          // Clean the native fallback too, including plain text which does
          // not trigger any Markdown paste rules.
          transformPastedText: stripUnsupportedMarkdownControlCharacters,
          transformPastedHTML: stripUnsupportedMarkdownControlCharacters,
          transformPasted(slice) {
            const { tableCell, tableHeader } = editor.schema.nodes
            if (!tableCell || !tableHeader) return slice

            const content = normalizePastedTableFragment(slice.content, tableCell, tableHeader)
            return content.eq(slice.content)
              ? slice
              : new Slice(content, slice.openStart, slice.openEnd)
          },
          handlePaste(_view, event) {
            const clipboard = event.clipboardData
            const rawText = clipboard?.getData('text/plain')

            if (!rawText) {
              return false
            }

            const text = stripUnsupportedMarkdownControlCharacters(rawText)

            if (_view.composing) return false
            const { selection, schema } = _view.state
            const codeBlockType = schema.nodes.codeBlock
            const isPastingInsideCodeBlock =
              codeBlockType != null &&
              selection.$from.parent.type === codeBlockType &&
              selection.$to.parent.type === codeBlockType

            if (isPastingInsideCodeBlock) {
              _view.dispatch(_view.state.tr.insertText(text, selection.from, selection.to))
              return true
            }

            if (clipboard?.files.length && !/<table\b/i.test(clipboard.getData('text/html'))) return false
            const html = clipboard?.getData('text/html') ?? ''
            if (html.includes('data-pm-slice=')) return false

            // Editors such as VS Code provide the original language on copy.
            const metadata = clipboard?.getData('vscode-editor-data')
            let language: unknown = html ? undefined : detectCodeLanguage(text)
            if (metadata) {
              try { language = JSON.parse(metadata)?.mode } catch { /* Treat invalid metadata as ordinary text. */ }
            }
            if (typeof language === 'string' && /^[\w.+-]+$/.test(language)
              && !['markdown', 'plaintext'].includes(language) && text.includes('\n') && codeBlockType) {
              return editor.commands.insertContent({
                type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }],
              })
            }

            if (/<(?:table|pre|ul|ol|blockquote|h[1-6]|img|a|strong|em|b|i|u|del|code)\b/i.test(html)) return false

            const table = parseStandaloneMarkdownTable(text)
            if (table) {
              try {
                const parsed = editor.markdown?.parse(text)
                if (parsed?.content?.length === 1 && parsed.content[0].type === 'table') {
                  return editor.commands.insertContent(parsed.content[0])
                }
              } catch {
                // Keep a plain-text table available for malformed Markdown.
              }
              return editor.commands.insertContent(table)
            }

            if (looksLikeMarkdown(text)) {
              try {
                return editor.commands.insertContent(text, { contentType: 'markdown' })
              } catch {
                // Fall through to ProseMirror's original clipboard slice.
                return false
              }
            }

            return false
          },
        },
      }),
    ]
  },
})

const MARKDOWN_TABLE_SEPARATOR_CELL_RE = /^:?-+:?$/
const EMPTY_MARKDOWN_PLACEHOLDER_LINES = new Set(['&nbsp;', '&#x20;', '&#32;'])

function isEmptyMarkdownPlaceholderLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed === '' || EMPTY_MARKDOWN_PLACEHOLDER_LINES.has(trimmed)
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null

  return trimmed
    .slice(1, -1)
    .split('|')
    .map(cell => cell.trim())
}

function parseStandaloneMarkdownTable(markdown: string): JSONContent | null {
  const allLines = markdown.split(/\r?\n/)
  let firstContentLine = 0
  let lastContentLine = allLines.length

  while (firstContentLine < lastContentLine && isEmptyMarkdownPlaceholderLine(allLines[firstContentLine] ?? '')) {
    firstContentLine += 1
  }
  while (lastContentLine > firstContentLine && isEmptyMarkdownPlaceholderLine(allLines[lastContentLine - 1] ?? '')) {
    lastContentLine -= 1
  }

  const lines = allLines.slice(firstContentLine, lastContentLine)
  if (lines.length < 2) return null

  const header = splitMarkdownTableRow(lines[0] ?? '')
  const separator = splitMarkdownTableRow(lines[1] ?? '')
  if (
    !header
    || !separator
    || header.length === 0
    || header.length !== separator.length
    || !separator.every(cell => MARKDOWN_TABLE_SEPARATOR_CELL_RE.test(cell))
  ) {
    return null
  }

  const rows = lines.slice(2).map(splitMarkdownTableRow)
  if (rows.some(row => !row || row.length !== header.length)) return null

  const createCell = (type: 'tableHeader' | 'tableCell', text: string): JSONContent => ({
    type,
    content: [{
      type: 'paragraph',
      content: text ? [{ type: 'text', text }] : [],
    }],
  })

  return {
    type: 'table',
    content: [
      {
        type: 'tableRow',
        content: header.map(cell => createCell('tableHeader', cell)),
      },
      ...rows.map(row => ({
        type: 'tableRow',
        content: row!.map(cell => createCell('tableCell', cell)),
      })),
    ],
  }
}

export function getPlainTextTableClipboardContent(slice: Slice): string | null {
  let isPlainText = true
  slice.content.descendants(node => {
    if (
      node.marks.length > 0
      || (node.type.name !== 'paragraph' && node.type.name !== 'text' && node.type.name !== 'hardBreak')
    ) {
      isPlainText = false
    }
    return isPlainText
  })
  if (!isPlainText) return null

  // Paragraph serialization adds blank lines between rows. Preserve the literal
  // line structure only when the complete plain-text selection forms a table.
  const text = slice.content.textBetween(0, slice.content.size, '\n', '\n')
  return parseStandaloneMarkdownTable(text) ? text : null
}

function containsMarkdownTable(text: string): boolean {
  const lines = text.split(/\r?\n/)

  return lines.some((line, index) => {
    // A table needs a header followed by a delimiter row. A pipe in prose
    // alone should not switch the paste to Markdown parsing.
    if (index === 0 || !lines[index - 1].includes('|') || !line.includes('|')) return false

    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
    return cells.every(cell => MARKDOWN_TABLE_SEPARATOR_CELL_RE.test(cell.trim()))
  })
}

// 简单的启发式函数：检查文本是否看起来像 Markdown
function looksLikeMarkdown(text: string): boolean {
  return (
    containsMarkdownTable(text) || // 表格，包括前后带正文的 Markdown
    /^ {0,3}#{1,6}[ \t]/m.test(text) || // 标题
    /\*\*[^*]+\*\*/.test(text) || // 粗体
    /\*[^*]+\*/.test(text) || // 斜体
    /\[.+\]\(.+\)/.test(text) || // 链接
    /^[-*+]\s/.test(text) || // 无序列表
    /^\d+\.\s/.test(text) || // 有序列表
    /^>\s/.test(text) || // 引用
    /^ {0,3}(?:`{3,}|~{3,})/m.test(text) || // 代码块
    /`[^`]+`/.test(text) || // 行内代码
    text.includes('\\$') || // 转义的美元符号
    /\$\$[\s\S]+?\$\$/.test(text) || // 块级公式
    /(^|[^\$])\$[^\$\n]+\$(?!\$)/.test(text) // 行内公式
  )
}

export async function writeClipboardText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }

  const textArea = document.createElement('textarea')
  textArea.value = text
  textArea.setAttribute('readonly', '')
  textArea.style.position = 'fixed'
  textArea.style.inset = '0 auto auto 0'
  textArea.style.opacity = '0'
  document.body.appendChild(textArea)
  textArea.select()

  try {
    if (!document.execCommand('copy')) {
      throw new Error('Copy command failed')
    }
  } finally {
    document.body.removeChild(textArea)
  }
}
