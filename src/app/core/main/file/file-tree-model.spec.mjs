import test from 'node:test'
import assert from 'node:assert/strict'
import { getNoteToReveal } from './file-tree-model.ts'

const visibility = { showAssetsFolders: false, assetsFolderName: 'media' }
const note = path => ({ path, isFolder: false })

test('targets the active Markdown tab by full path, even before its folders load', () => {
  for (const path of ['root.md', '项目/笔记/Today.MD']) {
    assert.equal(getNoteToReveal(path, note(path), visibility), path)
  }
})

test('rejects a stale tab, a folder, a non-note or an empty editor', () => {
  assert.equal(getNoteToReveal('a/today.md', note('b/today.md'), visibility), null)
  assert.equal(getNoteToReveal('folder.md', { path: 'folder.md', isFolder: true }, visibility), null)
  assert.equal(getNoteToReveal('image.png', note('image.png'), visibility), null)
  assert.equal(getNoteToReveal('', undefined, visibility), null)
})

test('respects hidden asset folders without hiding similarly named folders', () => {
  const path = 'project/media/draft.md'
  assert.equal(getNoteToReveal(path, note(path), visibility), null)
  assert.equal(getNoteToReveal(path, note(path), { ...visibility, showAssetsFolders: true }), path)
  const other = 'project/media-old/draft.md'
  assert.equal(getNoteToReveal(other, note(other), visibility), other)
})
