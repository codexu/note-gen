import test from 'node:test'
import assert from 'node:assert/strict'

import { blocksPlatformSwitchWrites, canReplaceTerminalPlatformSwitch, isPlatformSwitchBusy } from './platform-switch-status.ts'

test('a stopped or finished platform switch does not keep sync settings busy', () => {
  for (const step of ['completed', 'error', 'cancelled']) {
    assert.equal(isPlatformSwitchBusy({ platform: 'webdav', step }), false)
  }
  for (const step of ['local', 'currentRemote', 'nextRemote', 'review', 'confirm', 'preparing', 'saving', 'starting', 'reconciling']) {
    assert.equal(isPlatformSwitchBusy({ platform: 'webdav', step }), true)
  }
  assert.equal(isPlatformSwitchBusy({ platform: null, step: 'local' }), false)
})

test('only a mutated in-flight or unfinished switch blocks provider writes', () => {
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'cancelled', mutated: true }), true)
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'error', mutated: true }), true)
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'cancelled', mutated: false }), false)
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'error', mutated: false }), false)
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'completed', mutated: true }), false)
  assert.equal(blocksPlatformSwitchWrites({ platform: 'webdav', step: 'review', mutated: false }), true)
})

test('only an unmutated stopped attempt or an unskipped completed attempt can be replaced', () => {
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'error', mutated: false }), true)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'cancelled', mutated: false }), true)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'error', mutated: true }), false)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'cancelled', mutated: true }), false)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'completed', skipped: false }), true)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'completed', skipped: true }), false)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: 'webdav', step: 'review', mutated: false }), false)
  assert.equal(canReplaceTerminalPlatformSwitch({ platform: null, step: 'completed' }), false)
})
