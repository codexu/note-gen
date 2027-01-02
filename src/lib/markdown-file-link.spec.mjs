import test from 'node:test'
import assert from 'node:assert/strict'

import { createRelativeMarkdownHref, listMarkdownPathSuggestions } from './markdown-file-link.ts'

test('encodes parentheses so a link destination is not cut short', () => {
  assert.equal(createRelativeMarkdownHref('notes/index.md', 'notes/1) Intro.md'), '1%29%20Intro.md')
  assert.equal(createRelativeMarkdownHref('notes/index.md', 'other (old)/a.md'), '../other%20%28old%29/a.md')
})

test('browses into a folder whose name has a parenthesis', () => {
  const files = [{ name: 'a.md', relativePath: '1) drafts/a.md' }]
  const [folder] = listMarkdownPathSuggestions({ files, currentFilePath: 'index.md', targetText: './' })
  assert.equal(folder.href, './1%29%20drafts/')
  const [file] = listMarkdownPathSuggestions({ files, currentFilePath: 'index.md', targetText: folder.href })
  assert.equal(file.href, './1%29%20drafts/a.md')
})
