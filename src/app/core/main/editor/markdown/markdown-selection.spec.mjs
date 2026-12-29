import test from 'node:test'
import assert from 'node:assert/strict'
import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { AllSelection, EditorState, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'

import { MarkdownParagraph } from './markdown-paragraph.ts'
import { handleMarkdownTripleClick, serializeMarkdownSelection } from './markdown-selection.ts'

const extensions = [StarterKit.configure({ paragraph: false }), MarkdownParagraph]
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions })

function serializeSelection(selection) {
  const slice = selection.$from.doc.slice(selection.from, selection.to)
  return serializeMarkdownSelection(markdown, selection, slice)
}

test('preserves paragraph breaks when copying the whole document', () => {
  const doc = schema.nodeFromJSON(markdown.parse('First paragraph\n\nSecond paragraph'))

  assert.equal(serializeSelection(new AllSelection(doc)), 'First paragraph\n\nSecond paragraph')
})

test('keeps a partial inline selection together across mark boundaries', () => {
  const doc = schema.nodeFromJSON(markdown.parse('First **bold** last'))

  assert.equal(serializeSelection(TextSelection.create(doc, 1, 11)), 'First **bold**')
})

test('copies inline code without Markdown delimiters', () => {
  const doc = schema.nodeFromJSON(markdown.parse('First `code` last'))

  assert.equal(serializeSelection(TextSelection.create(doc, 7, 11)), 'code')
})

function tripleClick(markdownText, pos, modifiers = {}) {
  const doc = schema.nodeFromJSON(markdown.parse(markdownText))
  let state = EditorState.create({ doc })
  const view = { state, dispatch: tr => { state = state.apply(tr) } }
  if (!handleMarkdownTripleClick(view, pos, modifiers)) return null
  return state.doc.textBetween(state.selection.from, state.selection.to, '', '\n')
}

test('triple click stops at line breaks within a Markdown paragraph', () => {
  const text = 'First\nSecond **bold** line  \nThird'
  assert.equal(tripleClick(text, 1), 'First')
  assert.equal(tripleClick(text, 7), 'Second bold line')
  assert.equal(tripleClick(text, 15), 'Second bold line')
  assert.equal(tripleClick(text, 24), 'Third')
})

test('triple click preserves offsets across inline nodes and earlier paragraphs', () => {
  assert.equal(tripleClick('Intro\n\nA  \nB\nC', 10), 'B')
  assert.equal(tripleClick('前一行\n下一行', 4), '前一行')
  assert.equal(tripleClick('前一行\n下一行', 5), '下一行')
})

test('leaves ordinary paragraphs and modified clicks to the editor', () => {
  assert.equal(tripleClick('One line', 2), null)
  assert.equal(tripleClick('One\nTwo', 2, { shiftKey: true }), null)
  assert.equal(tripleClick('One\nTwo', 2, { ctrlKey: true }), null)
  assert.equal(tripleClick('One\nTwo', 2, { metaKey: true }), null)
})
