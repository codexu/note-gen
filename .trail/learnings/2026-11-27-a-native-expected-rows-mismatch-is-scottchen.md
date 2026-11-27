---
title: A native expected_rows mismatch is classified only by the RECORD_EXPECTED_ROWS_MISMATCH prefix; the old sentence stays after it
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-2-p02
cost: { minutes: 13, tokens: 226316 }
touches:
  - src-tauri/src/record_transaction.rs
  - src/app/core/main/mark/record-tag-editor.tsx
  - src/components/record-sync-status-banner.tsx
  - src/components/wiki/use-wiki-data.ts
  - src/db/index.ts
  - src/db/wiki.ts
  - src/lib/sync/remote-file.ts
  - tests/e2e/tauri-mock.ts
  - src/app/core/main/mark/record-tag-editor.test.tsx
  - src/components/record-sync-status-banner.test.tsx
---

## Decided
- `src-tauri/src/record_transaction.rs` returns `RECORD_EXPECTED_ROWS_MISMATCH: <old sentence>`. TypeScript mirrors the code in `src/db/record-errors.ts` (re-exported by `src/db/index.ts`); a contract test in `src/db/record-errors.test.ts` keeps them equal.
- Classify with `isExpectedRowsMismatch`; never match the English text. `src/db/wiki.ts` used `/changed|expected.*rows/i`, which also swallowed unrelated errors.
- Strip the code only where text is shown (`stripRecordErrorCode`); logs and persisted recovery errors keep it. The helper lives in a dependency-free file so tests that mock `@/db` do not lose it.
- `src/lib/self-hosted-sync/switch-backup.ts` still matches the old sentence with `includes`, so the sentence must not change.

## Watch out
- Tauri rejects a `Result<_, String>` command with a plain string, not an `Error`; handlers gated on `instanceof Error` never see the native text.
- The `common` namespace used by `record-tag-editor.tsx` is absent from `messages/*.json` (seen at f613a363); its test supplies those keys.
- In vitest, `beforeEach(() => mock.mockReset())` returns the mock, which then runs as teardown and rethrows its mocked rejection; use a block body.
