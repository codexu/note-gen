import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeMarkdownPlaceholders } from './markdown-paragraph.js'

test('preserves &nbsp; on table-like lines inside a backtick fence', () => {
  const input = ['```md', '| name | note   |', '| ---- | ------ |', '| a    | &nbsp; |', '```'].join('\n')
  assert.equal(normalizeMarkdownPlaceholders(input), input)
})

test('preserves &nbsp; on table-like lines inside a tilde fence', () => {
  const input = ['~~~', '| a | &nbsp; |', '~~~'].join('\n')
  assert.equal(normalizeMarkdownPlaceholders(input), input)
})

test('still replaces &nbsp; on real table lines outside fences', () => {
  const input = '| a    | &nbsp; |'
  assert.equal(normalizeMarkdownPlaceholders(input), '| a    |   |')
})

test('resumes normalizing after a fence closes', () => {
  const input = ['```', '| a | &nbsp; |', '```', '| b | &nbsp; |'].join('\n')
  const expected = ['```', '| a | &nbsp; |', '```', '| b |   |'].join('\n')
  assert.equal(normalizeMarkdownPlaceholders(input), expected)
})

test('does not treat a longer fence as closed by a shorter one', () => {
  const input = ['````', '```', '| a | &nbsp; |', '````'].join('\n')
  assert.equal(normalizeMarkdownPlaceholders(input), input)
})
