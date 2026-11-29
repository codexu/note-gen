// ALMNC-96.2（R4）：native 交易 expectedRows 不符的穩定代碼。獨立成無相依的檔案，
// UI、同步模組與 E2E mock 都能直接引用，不必載入資料庫。

/** 必須和 src-tauri/src/record_transaction.rs 的同名常數一致。 */
export const RECORD_EXPECTED_ROWS_MISMATCH = 'RECORD_EXPECTED_ROWS_MISMATCH'
const PREFIX = `${RECORD_EXPECTED_ROWS_MISMATCH}: `

/** 只認訊息開頭的代碼，不依後面的英文原句或其他文案猜測。 */
export function isExpectedRowsMismatch(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)).startsWith(PREFIX)
}

/** 給畫面顯示用：只拿掉內部前綴（同步訊息可能把它包在句子中間）。診斷紀錄仍用原錯誤。 */
export function stripRecordErrorCode(error: unknown): string {
  return String(error).replaceAll(PREFIX, '')
}
