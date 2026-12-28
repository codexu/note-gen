import test from 'node:test'
import assert from 'node:assert/strict'
import { getSchema } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'

import { MarkdownLink, renderLinkedImage } from './markdown-link.ts'
import { MarkdownParagraph } from './markdown-paragraph.ts'

const extensions = [
  StarterKit.configure({ link: false, paragraph: false }),
  MarkdownParagraph,
  MarkdownLink,
  Image.extend({
    renderMarkdown: node => renderLinkedImage(`![${node.attrs.alt}](${node.attrs.src})`, node),
  }).configure({ inline: true }),
]
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions })

function save(source) {
  const doc = schema.nodeFromJSON(markdown.parse(source))
  doc.check()
  return markdown.serialize(doc.toJSON())
}

test('keeps the link of an image', () => {
  const badge = '[![Build](https://example.com/badge.svg)](https://example.com/build)'

  assert.equal(save(badge), badge)
  assert.equal(save(`Status: ${badge} and [text](https://example.com)`), `Status: ${badge} and [text](https://example.com)`)
  assert.equal(save(`- ${badge}`), `- ${badge}`)
})

test('keeps the title of the link of an image', () => {
  const badge = '[![Build](badge.svg)](https://example.com "All \\"builds\\"")'

  assert.equal(save(badge), badge)
})

test('keeps the address of an image and of the text next to it', () => {
  const once = save('[![Icon](icon.svg) Home](https://example.com)')

  assert.equal(once, '[![Icon](icon.svg)](https://example.com) [Home](https://example.com)')
  assert.equal(save(once), once)
})

test('leaves an image without a link as it is', () => {
  assert.equal(save('![Build](badge.svg)'), '![Build](badge.svg)')
})
