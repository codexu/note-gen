import { WritingFocus } from './use-writing-modes'
import { Extension, markInputRule } from '@tiptap/core'
import { createMarkdownTable, MarkdownTableCell, MarkdownTableHeader } from './editor-clipboard'
import StarterKit from '@tiptap/starter-kit'
import { CurrentNodePlaceholder } from './current-node-placeholder'
import { PendingEditorUploads } from './async-editor-operations'
import { isAllowedUri } from '@tiptap/extension-link'
import { MarkdownLink } from './markdown-link'
import { MarkdownListItem, MarkdownTaskItem } from './markdown-list-item'
import { MarkdownOrderedList } from './markdown-ordered-list'
import { MarkdownTaskList } from './markdown-task-list'
import { ColorHighlight, TextColor } from './color-marks'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import Typography from '@tiptap/extension-typography'
import Dropcursor from '@tiptap/extension-dropcursor'
import { TableRow } from '@tiptap/extension-table-row'
import { SchemaMarkdown } from './schema-markdown'
import { SearchAndReplace } from './search-extension'
import { MarkdownParagraph } from './markdown-paragraph'
import { GitHubAlertBlockquoteEditor } from './github-alert-blockquote-view'
import { StableCodeBlockLowlight } from './code-block-extension'

// StarterKit's input rules require a space before the opening delimiter.
// Match only the delimiter and content so the preceding CJK glyph survives.
const CjkMarks = Extension.create({
  name: 'cjkMarks',
  addInputRules() {
    const { bold, italic, strike } = this.editor.schema.marks
    return [
      markInputRule({ type: bold, find: /(?<=[\p{Script=Han}，。？！、：；“”《》（）])\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*$/u }),
      markInputRule({ type: italic, find: /(?<=[\p{Script=Han}，。？！、：；“”《》（）])\*(?!\s)([^*\n]+?)(?<!\s)\*$/u }),
      markInputRule({ type: strike, find: /(?<=[\p{Script=Han}，。？！、：；“”《》（）])~~(?!\s)([^~\n]+?)(?<!\s)~~$/u }),
    ]
  },
})

export function editorExtensions(placeholderText: string | (() => string), shouldHighlight: () => boolean, lineDecorations = false) {
  return [
    GitHubAlertBlockquoteEditor,
    StarterKit.configure({
      blockquote: false,
      listItem: false,
      orderedList: false,
      heading: {
        levels: [1, 2, 3, 4, 5, 6],
      },
      codeBlock: false,
      link: false,
      paragraph: false,
      underline: false,
      dropcursor: false,
    }),
    CjkMarks,
    WritingFocus,
    MarkdownParagraph,
    MarkdownListItem,
    MarkdownOrderedList,
    PendingEditorUploads,
    CurrentNodePlaceholder.configure({
      placeholder: placeholderText,
      showOnlyCurrent: true,
    }),
    MarkdownLink.configure({
      openOnClick: false,
      // Linkify already recognizes file URLs. Only extend Tiptap's URI allowlist.
      isAllowedUri: (url, { protocols }) => !!isAllowedUri(url, [...protocols, 'file']),
    }),
    MarkdownTaskList,
    MarkdownTaskItem.configure({
      nested: true,
    }),
    StableCodeBlockLowlight.configure({
      enableTabIndentation: true,
      tabSize: 2,
      shouldHighlight,
      lineDecorations,
    }),
    ColorHighlight.configure({
      multicolor: true,
    }),
    TextColor,
    Underline,
    TextAlign.configure({
      types: ['heading', 'paragraph'],
    }),
    Typography,
    SearchAndReplace,
    Dropcursor,
    createMarkdownTable().configure({
      resizable: true,
      renderWrapper: true,
    }),
    TableRow,
    MarkdownTableHeader,
    MarkdownTableCell,
    SchemaMarkdown.configure({
      indentation: {
        style: 'space',
        size: 2,
      },
    }),
  ]
}
