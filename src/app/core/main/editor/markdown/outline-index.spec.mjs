import test from 'node:test'
import assert from 'node:assert/strict'

import { buildOutlineMeta } from './outline-index.ts'

function outline(...levels) {
  return buildOutlineMeta(levels.map((level, index) => ({ level, id: String(index) })))
}

test('collapse all targets the same H2 and H3 parents as individual controls', () => {
  const { collapsibleHeadingIds, ancestorIdsById } = outline(1, 2, 3, 4, 5, 2, 4, 2)

  assert.deepEqual([...collapsibleHeadingIds], ['1', '2', '5'])
  const collapsed = new Set(collapsibleHeadingIds)
  const visible = () => [...ancestorIdsById].filter(([, ids]) => !ids.some(id => collapsed.has(id))).map(([id]) => id)

  assert.deepEqual(visible(), ['0', '1', '5', '7'])
  collapsed.delete('1')
  assert.deepEqual(visible(), ['0', '1', '2', '5', '7'])
  collapsed.clear()
  assert.equal(visible().length, 8)
})

test('empty outlines and headings without collapsible children have no targets', () => {
  assert.equal(outline().collapsibleHeadingIds.size, 0)
  assert.equal(outline(1, 2, 2, 1, 3, 3).collapsibleHeadingIds.size, 0)
})
