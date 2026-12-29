import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyManualOrder, manualDropEdge, moveSibling, parseManualOrder } from './manual-order.js'

const note = name => ({ name, isFile: true, isDirectory: false, isLocale: true })
const folder = (name, children) => ({ ...note(name), isFile: false, isDirectory: true, children })
const entry = (path, item) => ({ path, item })
const names = items => items.map(item => item.name)
const fixed = (item, path) => path === 'Wiki' || item.name === 'skills'

test('the middle of a folder stays a move target and only siblings of the same kind reorder', () => {
  const source = entry('project/a', folder('a'))
  const target = entry('project/b', folder('b'))
  assert.equal(manualDropEdge(source, target, 0.1), 'before')
  assert.equal(manualDropEdge(source, target, 0.9), 'after')
  assert.equal(manualDropEdge(source, target, 0.5), null)
  assert.equal(manualDropEdge(source, source, 0.1), null)
  assert.equal(manualDropEdge(source, entry('b', folder('b')), 0.1), null)
  assert.equal(manualDropEdge(source, entry('project/b', note('b')), 0.1), null)
  assert.equal(manualDropEdge(source, entry('project/b', { ...folder('b'), isLocale: false }), 0.1), null)
  assert.equal(manualDropEdge(entry('a', note('a')), entry('b', note('b')), 0.6), 'after')
})

test('moving down uses the target after removal and never mutates the original siblings', () => {
  const list = ['a', 'b', 'c', 'd']
  assert.deepEqual(moveSibling(list, 'a', 'c', 'after'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(moveSibling(list, 'd', 'b', 'before'), ['a', 'd', 'b', 'c'])
  assert.equal(moveSibling(list, 'a', 'missing', 'before'), null)
  assert.deepEqual(list, ['a', 'b', 'c', 'd'])
})

test('restoring saved positions keeps fixed folders first and new siblings below ranked ones', () => {
  const children = [note('new'), note('a'), note('b')]
  const items = [folder('Wiki'), folder('skills'), folder('new'), folder('x', children), folder('y', children), note('b'), note('a')]
  const order = parseManualOrder(JSON.stringify({ '': ['y', 'x', 'a', 'b'], x: ['b', 'old', 'a'] }))
  const sorted = applyManualOrder(items, order, fixed)
  assert.deepEqual(names(sorted), ['Wiki', 'skills', 'y', 'x', 'new', 'a', 'b'])
  assert.deepEqual(names(sorted[3].children), ['b', 'a', 'new'])
  assert.deepEqual(names(sorted[2].children), ['new', 'a', 'b'])
  assert.deepEqual(names(children), ['new', 'a', 'b'])
  assert.equal(applyManualOrder(items, parseManualOrder('bad'), fixed), items)
  assert.equal(applyManualOrder(items, parseManualOrder('{"x":42}'), fixed), items)
})
