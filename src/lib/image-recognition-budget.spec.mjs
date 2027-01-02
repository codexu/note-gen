import test from 'node:test'
import assert from 'node:assert/strict'

import {
  RECORD_IMAGE_RECOGNITION_MAX_TOKENS,
  resolveImageRecognitionMaxTokens,
} from './image-recognition-budget.js'

test('uses an explicit recognition token limit', () => {
  assert.equal(resolveImageRecognitionMaxTokens(800, 2048), 800)
})

test('uses the configured model token limit when the caller does not pass one', () => {
  assert.equal(resolveImageRecognitionMaxTokens(undefined, 2048), 2048)
})

test('uses the record recognition budget when neither limit is set', () => {
  assert.equal(resolveImageRecognitionMaxTokens(undefined, undefined), RECORD_IMAGE_RECOGNITION_MAX_TOKENS)
  assert.equal(resolveImageRecognitionMaxTokens(0, 0), RECORD_IMAGE_RECOGNITION_MAX_TOKENS)
})
