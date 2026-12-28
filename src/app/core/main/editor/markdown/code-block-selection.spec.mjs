import assert from 'node:assert/strict'
import test from 'node:test'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { history, undo } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { SelectionCodeBlock } from './code-block-selection.ts'

const text = text => ({ type: 'text', text })
const paragraph = (...content) => ({ type: 'paragraph', content })

function createEditor(t, content) {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit.configure({ codeBlock: false }), SelectionCodeBlock],
    content: { type: 'doc', content },
  })
  t.after(() => editor.destroy())
  return editor
}

test('converts consecutive paragraphs to one code block, preserving blank lines and hard breaks', t => {
  const editor = createEditor(t, [
    paragraph(text('one'), { type: 'hardBreak' }, text('two')),
    paragraph(),
    paragraph(text('three')),
  ])
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
  assert.ok(editor.can().toggleCodeBlock())
  assert.equal(editor.state.doc.childCount, 3)
  assert.ok(editor.commands.toggleCodeBlock({ language: 'sh' }))
  const { doc } = editor.state
  assert.equal(doc.childCount, 1)
  assert.equal(doc.firstChild.type.name, 'codeBlock')
  assert.equal(doc.firstChild.attrs.language, 'sh')
  assert.equal(doc.firstChild.textContent, 'one\ntwo\n\nthree')
  assert.ok(editor.commands.toggleCodeBlock())
  assert.equal(editor.state.doc.firstChild.type.name, 'paragraph')
})

test('preserves a backwards selection and leaves neighboring code blocks alone', t => {
  const code = { type: 'codeBlock', content: [text('keep')] }
  const editor = createEditor(t, [code, paragraph(text('abc')), paragraph(text('def')), code])
  editor.registerPlugin(history())
  const { doc, tr } = editor.state
  const start = doc.firstChild.nodeSize + 1
  const original = TextSelection.create(doc, start + 7, start + 1)
  editor.view.dispatch(tr.setSelection(original))
  editor.commands.toggleCodeBlock()
  const { doc: result, selection } = editor.state
  assert.equal(result.childCount, 3)
  assert.equal(result.child(1).textContent, 'abc\ndef')
  assert.equal(selection.anchor, start + 6)
  assert.equal(selection.head, start + 1)
  assert.ok(result.firstChild.eq(doc.firstChild))
  assert.ok(result.lastChild.eq(doc.lastChild))
  assert.ok(undo(editor.state, transaction => editor.view.dispatch(transaction)))
  assert.ok(editor.state.doc.eq(doc))
  assert.ok(editor.state.selection.eq(original))
})

test('keeps the regular block toggle for a mixed selection', t => {
  const editor = createEditor(t, [
    { type: 'heading', attrs: { level: 2 }, content: [text('title')] },
    paragraph(text('body')),
  ])
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
  editor.commands.toggleCodeBlock()
  assert.equal(editor.state.doc.childCount, 2)
  assert.equal(editor.state.doc.firstChild.type.name, 'codeBlock')
})
