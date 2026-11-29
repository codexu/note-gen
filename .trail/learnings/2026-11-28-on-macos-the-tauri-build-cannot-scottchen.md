---
title: "On macOS the Tauri build cannot move files into .almanac-trash, so file delete and undo-of-create fail while mocked E2E passes"
author: Scottchen
date: 2026-11-28
branch: almanac/vam-96-10-p10
cost: { minutes: 29, tokens: 337041 }
touches:
  - src/lib/trash/types.ts
  - tests/e2e/tauri-mock.ts
---

## Decided
- Found by native UAT of the research PoC (ALMNC-96.10). Fixed by ALMNC-100 (c104d897, two explicit .almanac-trash allows in capabilities/default.json) and re-verified natively on 2026-11-29: file-tree delete, restore from Recently Deleted, and undo of a research-created note all work. See 2026-11-29-tauri-fs-wildcards-do-not-match-scottchen.md.

## Tried and ruled out
- Suspected the research undo order/state machine: a Playwright run with the same order undid the created note fine.
- Ruled out content conflict: the file on disk was identical to the journal's `after`.
- Control: deleting an unrelated note from the file tree in the same PoC also failed; no .almanac-trash dir, 0 trash_items rows.

## Watch out
- Likely cause (read from source, native error string not captured, no rebuild with a config change): TRASH_DIR_NAME '.almanac-trash' (src/lib/trash/types.ts) + Tauri 2.11.6 require_literal_leading_dot defaults to true on unix, so capabilities `**` does not match dot dirs; no plugins.fs.requireLiteralLeadingDot in tauri.conf.json.
- tests/e2e/tauri-mock.ts has no fs scope, so unit and E2E tests cannot see this. Verify delete/undo-create in a real Tauri build.
