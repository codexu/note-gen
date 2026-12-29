import test from 'node:test'
import assert from 'node:assert/strict'
import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { AllSelection, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'

import { MarkdownParagraph } from './markdown-paragraph.ts'
import { serializeMarkdownSelection } from './markdown-selection.ts'

const extensions = [StarterKit.configure({ paragraph: false }), MarkdownParagraph]
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions })

function serializeSelection(selection) {
  const slice = selection.$from.doc.slice(selection.from, selection.to)
  return serializeMarkdownSelection(markdown, selection, slice)
}

test('copies unformatted text without Markdown escapes or HTML entities', () => {
  const text = 'user_name > 3 && a < b'
  const doc = schema.node('doc', null, [schema.node('paragraph', null, schema.text(text))])

  assert.equal(serializeSelection(TextSelection.create(doc, 1, 10)), 'user_name')
  assert.equal(serializeSelection(TextSelection.create(doc, 1, text.length + 1)), text)
  assert.equal(serializeSelection(new AllSelection(doc)), text)
})

test('keeps literal Markdown characters and existing backslashes intact', () => {
  const text = String.raw`_literal_ > a\_b`
  const doc = schema.node('doc', null, [schema.node('paragraph', null, schema.text(text))])

  assert.equal(serializeSelection(TextSelection.create(doc, 1, text.length + 1)), text)
})

test('still serializes formatted and multi-paragraph selections as Markdown', () => {
  const doc = schema.nodeFromJSON(markdown.parse('**user_name**\n\nnext_name'))

  assert.equal(serializeSelection(TextSelection.create(doc, 1, 10)), '**user\\_name**')
  assert.equal(serializeSelection(new AllSelection(doc)), '**user\\_name**\n\nnext\\_name')
})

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
