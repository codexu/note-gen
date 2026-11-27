// ALMNC-96.2（R4）：expectedRows 不符的穩定前綴——只靠前綴分類，畫面拿掉前綴、原句保留。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatSyncDataError } from '@/lib/sync/remote-file'
import { isExpectedRowsMismatch, RECORD_EXPECTED_ROWS_MISMATCH, stripRecordErrorCode } from './index'

const SENTENCE = 'Record tags changed. Reopen the tag editor and try again.'
const NATIVE = `RECORD_EXPECTED_ROWS_MISMATCH: ${SENTENCE}`

describe('isExpectedRowsMismatch', () => {
  it('認得 Tauri 的字串拒絕與 Error 物件', () => {
    expect(isExpectedRowsMismatch(NATIVE)).toBe(true)
    expect(isExpectedRowsMismatch(new Error(NATIVE))).toBe(true)
  })

  it('不依原句或其他文案猜測', () => {
    expect(isExpectedRowsMismatch(SENTENCE)).toBe(false)
    expect(isExpectedRowsMismatch(new Error('database changed: expected 1 rows'))).toBe(false)
    expect(isExpectedRowsMismatch(`wrapped ${NATIVE}`)).toBe(false)
    expect(isExpectedRowsMismatch(undefined)).toBe(false)
  })
})

describe('stripRecordErrorCode', () => {
  it('只拿掉內部前綴，原句保留', () => {
    expect(stripRecordErrorCode(NATIVE)).toBe(SENTENCE)
    expect(stripRecordErrorCode(new Error(NATIVE))).toBe(`Error: ${SENTENCE}`)
    expect(stripRecordErrorCode(`本地已重命名，selfHosted 远端重命名待重试：${NATIVE}`)).toBe(`本地已重命名，selfHosted 远端重命名待重试：${SENTENCE}`)
  })

  it('其他錯誤原樣', () => {
    expect(stripRecordErrorCode(new Error('Record not found'))).toBe('Error: Record not found')
  })
})

describe('formatSyncDataError', () => {
  it('同步畫面不顯示內部前綴', () => {
    expect(formatSyncDataError(NATIVE, key => key)).toBe(SENTENCE)
    expect(formatSyncDataError(`first\n${NATIVE}`, key => key)).toBe(`first\n${SENTENCE}`)
  })
})

describe('Rust 與 TypeScript 的契約', () => {
  it('native 原始碼用同一個常數與原句', () => {
    const source = readFileSync('src-tauri/src/record_transaction.rs', 'utf8')
    expect(source).toContain(`= "${RECORD_EXPECTED_ROWS_MISMATCH}";`)
    expect(source).toContain(SENTENCE)
  })
})
